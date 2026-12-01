"""Purchasing views and facts (purchases, manual extra requests)."""
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from uuid import UUID

from sqlalchemy import func, or_, select, true
from sqlalchemy.orm import Session, aliased

from ..enums import DEFAULT_UNIT, TASK_STATUSES
from ..errors import invalid
from ..models import Area, AuditLog, Material, MaterialLink, Purchase, PurchaseRequest, StoredFile, Task, TaskMaterial
from . import coverage
from .common import audit, clean, get, norm, num
from .materials import code as material_code
from .materials import duplicate_targets, resolve, summary as material_summary


def now():
    return datetime.now(timezone.utc)


def task_links(db: Session, material_ids) -> dict[UUID, dict]:
    """Which tasks name each material, straight from task lines (a combo member counts as published
    when its combo is). Unlike coverage this also sees unpublished and reuse-only tasks."""
    combo = aliased(Task)
    rows = db.execute(select(TaskMaterial.material_id, TaskMaterial.task_id, TaskMaterial.reuse, Task.status, combo.status)
                      .join(Task, Task.id == TaskMaterial.task_id)
                      .outerjoin(combo, combo.id == Task.combo_id)
                      .where(TaskMaterial.material_id.in_(material_ids), Task.archived_at.is_(None),
                             or_(combo.id.is_(None), combo.archived_at.is_(None))))
    result: dict[UUID, dict] = {}
    for mid, task_id, reuse, status, combo_status in rows:
        r = result.setdefault(mid, {"published": set(), "reuse": set(), "other": {}})
        if "published" in (status, combo_status):
            (r["reuse"] if reuse else r["published"]).add(task_id)
        else:
            st = combo_status or status
            r["other"].setdefault(st, set()).add(task_id)
    return result


def link_info(links: dict | None) -> dict:
    """state: published | reuse (published tasks, but all reuse something on hand) | unpublished | none."""
    if not links:
        return {"state": "none", "label": "无关联任务", "tasks": 0}
    if links["published"]:
        return {"state": "published", "label": f"{len(links['published'])} 个已发布任务", "tasks": len(links["published"])}
    if links["reuse"]:
        return {"state": "reuse", "label": f"{len(links['reuse'])} 个已发布任务（复用已有，不计采购）", "tasks": len(links["reuse"])}
    parts = [f"{TASK_STATUSES.get(st, st)} {len(ids)}" for st, ids in sorted(links["other"].items(), key=lambda x: -len(x[1]))]
    return {"state": "unpublished", "label": "仅未发布任务：" + "、".join(parts),
            "tasks": sum(len(ids) for ids in links["other"].values())}


def _with_instance_photo(db: Session, ids) -> set:
    """Materials with a 实例照片 (a photo of the real object; 示范照片 from shops do not count)."""
    return set(db.scalars(select(StoredFile.material_id).where(
        StoredFile.material_id.in_(ids), StoredFile.kind == "photo", StoredFile.role == "instance",
        StoredFile.deleted_at.is_(None))))


def _extras(db: Session, ids) -> tuple[dict, dict]:
    links: dict[UUID, MaterialLink] = {}
    for link in db.scalars(select(MaterialLink).where(MaterialLink.material_id.in_(ids), MaterialLink.archived_at.is_(None))
                           .order_by(MaterialLink.created_at)):
        if link.url and link.material_id not in links:
            links[link.material_id] = link
    photos = {}
    for f in db.scalars(select(StoredFile).where(StoredFile.material_id.in_(ids), StoredFile.kind == "photo",
                                                  StoredFile.deleted_at.is_(None)).order_by(StoredFile.created_at.desc())):
        photos.setdefault(f.material_id, f"/api/files/{f.id}?thumb=1")
    return links, photos


def others(db: Session, cov: dict, q: str = "") -> list[dict]:
    """Every material that is NOT on the purchase list: registered but needed by no published task,
    plus duplicates (merged into another material, shown with what they reuse). Order: materials of
    unpublished tasks, then materials of no task, then duplicates."""
    rows = [m for m in db.scalars(select(Material).where(Material.id.not_in(cov) if cov else true(),
                                                         or_(Material.archived_at.is_(None), Material.merged_into_id.is_not(None)))
                                  .order_by(Material.code))]
    key = norm(q)
    if key:
        rows = [m for m in rows if key in norm(m.name) or key in norm(m.spec) or key == norm(material_code(m))]
    if not rows:
        return []
    ids = [m.id for m in rows]
    tl = task_links(db, ids)
    reused = duplicate_targets(db, rows)
    links, photos = _extras(db, ids)
    real = _with_instance_photo(db, ids)
    rank = {"reuse": 0, "unpublished": 1, "none": 2}
    items = []
    for m in rows:
        info = link_info(tl.get(m.id))
        link = links.get(m.id)
        items.append(material_summary(m, None, {
            "link": link.url if link else None, "link_spec": link.spec if link else "", "photo": photos.get(m.id),
            "has_instance_photo": m.id in real, "notes": m.notes,
            "unit": DEFAULT_UNIT, "task_count": info["tasks"], "areas": [], "area_required": None, "extra": 0,
            "task_link": info, "duplicate_of": reused.get(m.id),
            "_rank": 3 if m.merged_into_id else rank[info["state"]]}))
    items.sort(key=lambda x: (x.pop("_rank"), 1 if x.get("link") else 0, x["code"]))
    return items


def overview(db: Session, area_id: UUID | None = None, status: str | None = None, q: str = "",
             include_others: bool = False) -> dict:
    """Materials that published tasks or manual requests need, with coverage, optionally per area.
    With `include_others` (and no area/status filter) every other material follows in `others`."""
    cov = coverage.by_material(db)
    if area_id:
        cov = {mid: entries for mid, entries in cov.items() if any(area_id in c.by_area for c in entries)}
    rest = others(db, cov, q) if include_others and not area_id else []
    extra_counts = {"unlinked": sum(1 for x in rest if not x["duplicate_of"]),
                    "duplicate": sum(1 for x in rest if x["duplicate_of"])} if include_others and not area_id else {}
    if not cov:
        return {"items": [], "counts": extra_counts, "others": rest}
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
    real = _with_instance_photo(db, list(cov))
    key = norm(q)
    tl = task_links(db, list(cov))
    owner = coverage.owners(db, cov)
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
            "photo": photos.get(mid), "has_instance_photo": mid in real, "notes": m.notes,
            "unit": entries[0].unit if len(entries) == 1 else "、".join(c.unit for c in entries),
            "task_count": len(set().union(*(c.tasks for c in entries))),
            "areas": sorted(({"id": str(a), "name": areas.get(a, "?"), "required": num(q)} for a, q in by_area.items()),
                            key=lambda x: x["name"]),
            "area_required": num(by_area.get(area_id, 0)) if area_id else None,
            "extra": num(sum((c.extra for c in entries), start=Decimal(0))),
            "task_link": link_info(tl.get(mid)), "duplicate_of": None,
            "owner_area": {"id": str(owner[mid]), "name": areas.get(owner[mid], "?")} if owner.get(mid) else None,
        }))
    order = {"unsuitable": 0, "pending": 1, "partial": 2, "ordering": 3, "covered": 4, "reuse": 5}
    items.sort(key=lambda x: (order.get(x["purchase"]["status"], 9), 1 if x.get("link") else 0, x["name"]))
    return {"items": items, "counts": counts | extra_counts, "others": rest}


def area_summary(db: Session) -> list[dict]:
    cov = coverage.by_material(db)
    owner = coverage.owners(db, cov)
    result = []
    for area in db.scalars(select(Area).where(Area.archived_at.is_(None)).order_by(Area.position, Area.name)):
        mids = [mid for mid, entries in cov.items() if any(area.id in c.by_area for c in entries)]
        owned = [mid for mid in mids if owner.get(mid) == area.id]  # shared materials count only where they are bought
        statuses = [coverage.material_status(cov[mid]) for mid in owned]
        result.append({"id": str(area.id), "name": area.name, "materials": len(mids), "owned_elsewhere": len(mids) - len(owned),
                       "pending": statuses.count("pending"), "partial": statuses.count("partial"),
                       "ordering": statuses.count("ordering"),
                       "covered": statuses.count("covered") + statuses.count("reuse"),
                       "unsuitable": statuses.count("unsuitable")})
    return result


def set_owner(db: Session, material_id, area_id, reason: str, actor: str) -> Material:
    """Hand a shared material's purchase to another area by hand. Kept like an automatic assignment."""
    m = resolve(db, material_id)
    area = get(db, Area, area_id, "场景区")
    if not any(area.id in c.by_area for c in coverage.by_material(db, {m.id}).get(m.id, [])):
        raise invalid("只能归属到有已发布任务用到这个物料的场景区。")
    if m.purchase_area_id != area.id:
        old = m.purchase_area_id
        m.purchase_area_id = area.id
        audit(db, "material", m.id, "purchase_area_assigned", actor,
              **{"from": str(old) if old else None, "to": str(area.id), "manual": True, "reason": clean(reason)[:2000]})
    return m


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
    edits = dict(db.execute(select(AuditLog.entity_id, func.count()).where(
        AuditLog.entity == "purchase", AuditLog.action == "purchase_edited",
        AuditLog.entity_id.in_([p.id for p in rows])).group_by(AuditLog.entity_id)).all())
    photos: dict[UUID, list] = {}
    for f in db.scalars(select(StoredFile).where(StoredFile.purchase_id.in_([p.id for p in rows]),
                                                  StoredFile.deleted_at.is_(None))):
        photos.setdefault(f.purchase_id, []).append({"id": str(f.id), "thumb": f"/api/files/{f.id}?thumb=1",
                                                     "url": f"/api/files/{f.id}"})
    return [{"id": str(p.id), "material_id": str(p.material_id), "material_name": names[p.material_id][0],
             "material_code": names[p.material_id][1], "area": {"id": str(p.area_id), "name": areas.get(p.area_id)}
             if p.area_id else None, "quantity": num(p.quantity), "unit": p.unit, "purchased_on": p.purchased_on,
             "note": p.note, "source": p.source, "actor": p.actor, "voided": p.voided_at is not None,
             "void_reason": p.void_reason, "photos": photos.get(p.id, []), "created_at": p.created_at,
             "edits": edits.get(p.id, 0)}
            for p in rows]


EDIT_LABELS = {"quantity": "数量", "unit": "单位", "purchased_on": "采购日期", "area": "场景区", "note": "备注"}


def _editable(p: Purchase, areas: dict) -> dict[str, str]:
    return {"quantity": str(num(p.quantity)), "unit": p.unit, "purchased_on": p.purchased_on.isoformat(),
            "area": areas.get(p.area_id, "") if p.area_id else "", "note": p.note}


def edit(db: Session, purchase_id, payload: dict, actor: str) -> Purchase:
    """Change a recorded purchase. The record stays the same row; every change is kept in its history."""
    p = get(db, Purchase, purchase_id, "采购记录", lock=True)
    if p.voided_at:
        raise invalid("已作废的采购记录不能修改。")
    areas = {a.id: a.name for a in db.scalars(select(Area))}
    before = _editable(p, areas)
    if "quantity" in payload:
        p.quantity = _quantity(payload["quantity"])
    if "unit" in payload:
        p.unit = clean(payload["unit"])[:20] or DEFAULT_UNIT
    if "purchased_on" in payload:
        try:
            p.purchased_on = date.fromisoformat(str(payload["purchased_on"]))
        except ValueError:
            raise invalid("采购日期格式应为 YYYY-MM-DD。") from None
    if "area_id" in payload:
        p.area_id = get(db, Area, payload["area_id"], "场景区").id if payload["area_id"] else None
    if "note" in payload:
        p.note = clean(payload["note"])[:5000]
    after = _editable(p, areas)
    changes = {k: [before[k], after[k]] for k in before if before[k] != after[k]}
    if changes:
        reason = clean(payload.get("reason"))[:2000]
        audit(db, "purchase", p.id, "purchase_edited", actor, changes=changes, reason=reason)
        audit(db, "material", p.material_id, "purchase_edited", actor, purchase=str(p.id), changes=changes, reason=reason)
        db.flush()
    return p


def history(db: Session, purchase_id) -> dict:
    """Creation, each edit (field: before → after) and voiding of one purchase record, oldest first."""
    p = get(db, Purchase, purchase_id, "采购记录")
    events = [{"action": "created", "actor": p.actor, "at": p.created_at, "source": p.source}]
    for log in db.scalars(select(AuditLog).where(AuditLog.entity == "purchase", AuditLog.entity_id == p.id,
                                                 AuditLog.action == "purchase_edited").order_by(AuditLog.created_at, AuditLog.id)):
        changes = log.data.get("changes", {})
        events.append({"action": "edited", "actor": log.actor, "at": log.created_at, "reason": log.data.get("reason", ""),
                       "changes": [{"field": k, "label": EDIT_LABELS.get(k, k), "before": v[0], "after": v[1]}
                                   for k, v in changes.items()]})
    if p.voided_at:
        voider = next((log.actor for log in db.scalars(select(AuditLog).where(
            AuditLog.entity == "material", AuditLog.entity_id == p.material_id, AuditLog.action == "purchase_voided"))
            if log.data.get("purchase") == str(p.id)), "")
        events.append({"action": "voided", "actor": voider, "at": p.voided_at, "reason": p.void_reason})
    return {"id": str(p.id), "events": events}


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
