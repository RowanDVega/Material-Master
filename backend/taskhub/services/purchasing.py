"""Purchasing views and facts (purchases, manual extra requests)."""
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..enums import DEFAULT_UNIT
from ..errors import invalid
from ..models import Area, Material, MaterialLink, Purchase, PurchaseRequest, StoredFile
from . import coverage
from .common import audit, clean, get, norm, num
from .materials import code as material_code
from .materials import resolve, summary as material_summary


def now():
    return datetime.now(timezone.utc)


def overview(db: Session, area_id: UUID | None = None, status: str | None = None, q: str = "") -> dict:
    """Materials that published tasks or manual requests need, with coverage, optionally per area."""
    cov = coverage.by_material(db)
    if area_id:
        cov = {mid: entries for mid, entries in cov.items() if any(area_id in c.by_area for c in entries)}
    if not cov:
        return {"items": [], "counts": {}}
    materials = {m.id: m for m in db.scalars(select(Material).where(Material.id.in_(cov)))}
    areas = {a.id: a.name for a in db.scalars(select(Area))}
    links: dict[UUID, MaterialLink] = {}
    for link in db.scalars(select(MaterialLink).where(MaterialLink.material_id.in_(cov), MaterialLink.archived_at.is_(None))
                           .order_by(MaterialLink.created_at)):
        if link.url and link.material_id not in links:
            links[link.material_id] = link
    photos = {}
    for f in db.scalars(select(StoredFile).where(StoredFile.material_id.in_(cov), StoredFile.kind == "photo",
                                                  StoredFile.deleted_at.is_(None)).order_by(StoredFile.created_at.desc())):
        photos.setdefault(f.material_id, f"/api/files/{f.id}?thumb=1")
    key = norm(q)
    items, counts = [], {}
    for mid, entries in cov.items():
        m = materials.get(mid)
        if m is None:
            continue
        st = coverage.material_status(entries)
        counts[st] = counts.get(st, 0) + 1
        if status and st != status:
            continue
        if key and key not in norm(m.name) and key not in norm(m.spec) and key != norm(material_code(m)):
            continue
        by_area = {}
        for c in entries:
            for aid, qty in c.by_area.items():
                by_area[aid] = by_area.get(aid, 0) + qty
        link = links.get(mid)
        items.append(material_summary(m, entries, {
            "link": link.url if link else None, "link_spec": link.spec if link else "",
            "photo": photos.get(mid),
            "unit": entries[0].unit if len(entries) == 1 else "、".join(c.unit for c in entries),
            "task_count": len(set().union(*(c.tasks for c in entries))),
            "areas": sorted(({"id": str(a), "name": areas.get(a, "?"), "required": num(q)} for a, q in by_area.items()),
                            key=lambda x: x["name"]),
            "area_required": num(by_area.get(area_id, 0)) if area_id else None,
            "extra": num(sum((c.extra for c in entries), start=Decimal(0))),
        }))
    order = {"unsuitable": 0, "pending": 1, "partial": 2, "covered": 3, "reuse": 4}
    items.sort(key=lambda x: (order.get(x["purchase"]["status"], 9), x["name"]))
    return {"items": items, "counts": counts}


def area_summary(db: Session) -> list[dict]:
    cov = coverage.by_material(db)
    result = []
    for area in db.scalars(select(Area).where(Area.archived_at.is_(None)).order_by(Area.position, Area.name)):
        mids = [mid for mid, entries in cov.items() if any(area.id in c.by_area for c in entries)]
        statuses = [coverage.material_status(cov[mid]) for mid in mids]
        result.append({"id": str(area.id), "name": area.name, "materials": len(mids),
                       "pending": statuses.count("pending"), "partial": statuses.count("partial"),
                       "covered": statuses.count("covered") + statuses.count("reuse"),
                       "unsuitable": statuses.count("unsuitable")})
    return result


def _quantity(value) -> Decimal:
    try:
        q = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise invalid("数量格式不正确。") from None
    if q <= 0 or q > Decimal("999999"):
        raise invalid("数量必须大于 0。")
    return q


def record(db: Session, payload: dict, actor: str, source: str = "manual", workbook_key: str | None = None) -> Purchase:
    m = resolve(db, payload.get("material_id"))
    try:
        purchased_on = date.fromisoformat(str(payload.get("purchased_on") or date.today().isoformat()))
    except ValueError:
        raise invalid("采购日期格式应为 YYYY-MM-DD。") from None
    area_id = get(db, Area, payload["area_id"], "场景区").id if payload.get("area_id") else None
    link = db.scalar(select(MaterialLink).where(MaterialLink.material_id == m.id, MaterialLink.archived_at.is_(None),
                                                MaterialLink.url != "").order_by(MaterialLink.created_at))
    p = Purchase(material_id=m.id, area_id=area_id, quantity=_quantity(payload.get("quantity", 1)),
                 unit=clean(payload.get("unit")) or DEFAULT_UNIT, purchased_on=purchased_on,
                 note=clean(payload.get("note"))[:5000], source=source, workbook_key=workbook_key, actor=actor,
                 snapshot={"name": m.name, "spec": m.spec, "code": material_code(m), "url": link.url if link else ""})
    db.add(p)
    db.flush()
    audit(db, "material", m.id, "purchase_recorded", actor, purchase=str(p.id), quantity=str(p.quantity))
    return p


def void(db: Session, purchase_id, reason: str, actor: str) -> Purchase:
    p = get(db, Purchase, purchase_id, "采购记录", lock=True)
    if p.voided_at:
        return p
    p.voided_at, p.void_reason = now(), clean(reason)[:2000]
    audit(db, "material", p.material_id, "purchase_voided", actor, purchase=str(p.id), reason=p.void_reason)
    return p


def purchases(db: Session, material_id: UUID | None = None, limit: int = 200) -> list[dict]:
    stmt = select(Purchase).order_by(Purchase.purchased_on.desc(), Purchase.created_at.desc()).limit(limit)
    if material_id:
        stmt = stmt.where(Purchase.material_id == resolve(db, material_id).id)
    rows = list(db.scalars(stmt))
    if not rows:
        return []
    areas = {a.id: a.name for a in db.scalars(select(Area))}
    names = {m.id: (m.name, material_code(m)) for m in db.scalars(select(Material).where(
        Material.id.in_({p.material_id for p in rows})))}
    photos: dict[UUID, list] = {}
    for f in db.scalars(select(StoredFile).where(StoredFile.purchase_id.in_([p.id for p in rows]),
                                                  StoredFile.deleted_at.is_(None))):
        photos.setdefault(f.purchase_id, []).append({"id": str(f.id), "thumb": f"/api/files/{f.id}?thumb=1",
                                                     "url": f"/api/files/{f.id}"})
    return [{"id": str(p.id), "material_id": str(p.material_id), "material_name": names[p.material_id][0],
             "material_code": names[p.material_id][1], "area": {"id": str(p.area_id), "name": areas.get(p.area_id)}
             if p.area_id else None, "quantity": num(p.quantity), "unit": p.unit, "purchased_on": p.purchased_on,
             "note": p.note, "source": p.source, "actor": p.actor, "voided": p.voided_at is not None,
             "void_reason": p.void_reason, "photos": photos.get(p.id, []), "created_at": p.created_at}
            for p in rows]


def add_request(db: Session, payload: dict, actor: str) -> PurchaseRequest:
    m = resolve(db, payload.get("material_id"))
    area_id = get(db, Area, payload["area_id"], "场景区").id if payload.get("area_id") else None
    r = PurchaseRequest(material_id=m.id, area_id=area_id, quantity=_quantity(payload.get("quantity", 1)),
                        unit=clean(payload.get("unit")) or DEFAULT_UNIT, note=clean(payload.get("note"))[:2000],
                        actor=actor)
    db.add(r)
    db.flush()
    audit(db, "material", m.id, "extra_requested", actor, quantity=str(r.quantity))
    return r


def requests(db: Session, material_id: UUID) -> list[dict]:
    m = resolve(db, material_id)
    return [{"id": str(r.id), "quantity": num(r.quantity), "unit": r.unit, "note": r.note, "actor": r.actor,
             "created_at": r.created_at, "closed": r.closed_at is not None}
            for r in db.scalars(select(PurchaseRequest).where(PurchaseRequest.material_id == m.id)
                                .order_by(PurchaseRequest.created_at.desc()))]


def close_request(db: Session, request_id, actor: str):
    r = get(db, PurchaseRequest, request_id, "补购需求", lock=True)
    r.closed_at = now()
    audit(db, "material", r.material_id, "extra_closed", actor, request=str(r.id))
