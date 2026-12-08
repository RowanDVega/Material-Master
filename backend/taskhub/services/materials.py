"""Materials: catalogue, similar-item lookup, creation with duplicate guard, merging."""
import re
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo
from urllib.parse import urlsplit
from uuid import UUID

from rapidfuzz import fuzz, process
from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.orm import Session, aliased

from ..enums import CATEGORY_BY_CODE, FOOD_NOTICE, STRUCTURES
from ..errors import AppError, invalid
from ..models import (Area, AuditLog, Material, MaterialAlias, MaterialDistinctPair, MaterialDraft, MaterialLink,
                      Purchase, PurchaseRequest, Scene, StoredFile, Task, TaskMaterial)
from . import coverage
from .common import audit, check_version, clean, get, like, norm, num


PURCHASE_URL_PATTERN = r"https?://[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?:[:/?#]|\s|$)"
PURCHASE_URL_FILTER = MaterialLink.url.op("~*")(PURCHASE_URL_PATTERN)


def has_purchase_url(text: str) -> bool:
    return bool(re.search(PURCHASE_URL_PATTERN, text, re.IGNORECASE))


def now():
    return datetime.now(timezone.utc)


def code(m: Material) -> str:
    return f"M{m.code:04d}"


def resolve(db: Session, material_id) -> Material:
    """Follow merges so old links keep working."""
    m = get(db, Material, material_id, "物料")
    seen = set()
    while m.merged_into_id and m.id not in seen:
        seen.add(m.id)
        m = get(db, Material, m.merged_into_id, "物料")
    return m


# ── reading ───────────────────────────────────────────────────────────────────

def summary(m: Material, cov: list | None = None, extra: dict | None = None) -> dict:
    status = coverage.material_status(cov)
    required = sum((c.required for c in cov or []), start=0)
    bought = sum((c.bought for c in cov or []), start=0)
    outstanding = sum((c.outstanding for c in cov or []), start=0)
    return {
        "id": str(m.id), "code": code(m), "name": m.name, "category": m.category,
        "category_label": CATEGORY_BY_CODE[m.category].name, "category_review": m.category_review,
        "structure": m.structure,
        "structure_label": STRUCTURES.get(m.structure, m.structure), "brand": m.brand, "spec": m.spec,
        "manager": m.manager, "memo": m.memo, "requires_pose": m.requires_pose, "reusable": m.reusable, "ordering": m.ordering,
        "ordering_link": m.ordering_link,
        "unsuitable": m.unsuitable, "unsuitable_reason": m.unsuitable_reason,
        "archived": m.archived_at is not None and not m.merged_into_id,
        "merged_into_id": str(m.merged_into_id) if m.merged_into_id else None,
        "photo_area_id": str(m.photo_area_id) if m.photo_area_id else None,
        "storage_box": m.storage_box, "storage_week": m.storage_week,
        "parent_material_id": str(m.parent_material_id) if m.parent_material_id else None,
        "has_children": m.has_children,
        "purchase": {"status": status, "label": coverage.STATUS_LABELS.get(status, "无需求"),
                     "required": num(required) if cov else 0, "bought": num(bought) if cov else 0,
                     "outstanding": num(outstanding) if cov else 0},
        "version": m.version, "updated_at": m.updated_at,
        **(extra or {}),
    }


def _filter_place(stmt, area_id: UUID | None, scene_id: UUID | None):
    active_areas = select(Area.id).where(Area.archived_at.is_(None))
    if area_id:
        active_areas = active_areas.where(Area.id == area_id)
    combo = aliased(Task)
    task_place = Task.area_id.in_(active_areas)
    combo_place = combo.area_id.in_(active_areas)
    if scene_id:
        scene_areas = select(Scene.area_id).where(Scene.id == scene_id, Scene.archived_at.is_(None))
        active_areas = active_areas.where(Area.id.in_(scene_areas))
        task_place = and_(Task.area_id.in_(active_areas), Task.scene_id == scene_id)
        combo_place = and_(combo.area_id.in_(active_areas), combo.scene_id == scene_id)
    used = (select(TaskMaterial.material_id).join(Task, Task.id == TaskMaterial.task_id)
            .outerjoin(combo, combo.id == Task.combo_id)
            .where(Task.archived_at.is_(None), combo.archived_at.is_(None), or_(task_place, combo_place)))
    registered_here = Material.photo_area_id.in_(active_areas)
    no_registration_area = Material.photo_area_id.is_(None)
    if scene_id:
        return stmt.where(Material.id.in_(used), or_(registered_here, no_registration_area))
    return stmt.where(or_(registered_here, and_(no_registration_area, Material.id.in_(used))))


def query(db: Session, *, q: str = "", category: str | None = None, structure: str | None = None,
          manager: str | None = None, purchase: str | None = None, has_link: bool | None = None,
          pose: str | None = None, archived: bool = False, review: bool = False, sort: str = "code",
          duplicates: str = "", area_id: UUID | None = None, scene_id: UUID | None = None):
    """`duplicates`: "" hides materials merged into another one, "include" lists them too (they stay
    visible, marked with what they reuse), "only" lists nothing else."""
    if duplicates == "only":
        stmt = select(Material).where(Material.merged_into_id.is_not(None))
    elif duplicates == "include" and not archived:
        stmt = select(Material).where(or_(Material.merged_into_id.is_not(None), Material.archived_at.is_(None)))
    else:
        stmt = select(Material).where(Material.merged_into_id.is_(None))
        stmt = stmt.where(Material.archived_at.is_not(None) if archived else Material.archived_at.is_(None))
    if area_id or scene_id:
        stmt = _filter_place(stmt, area_id, scene_id)
    if category:
        stmt = stmt.where(Material.category == category)
    if structure:
        stmt = stmt.where(Material.structure == structure)
    if review:
        stmt = stmt.where(Material.category_review.is_(True))
    if manager is not None:
        stmt = stmt.where(Material.manager == manager)
    if pose in ("yes", "no", "unset"):
        stmt = stmt.where(Material.requires_pose.is_(None) if pose == "unset" else Material.requires_pose.is_(pose == "yes"))
    if has_link is not None:
        linked = select(MaterialLink.material_id).where(MaterialLink.archived_at.is_(None), MaterialLink.url != "")
        stmt = stmt.where(Material.id.in_(linked) if has_link else Material.id.not_in(linked))
    if q := q.strip():
        pattern = like(q)
        conditions = [Material.name.ilike(pattern), Material.spec.ilike(pattern), Material.brand.ilike(pattern),
                      Material.memo.ilike(pattern), Material.manager.ilike(pattern),
                      Material.id.in_(select(MaterialAlias.material_id).where(MaterialAlias.alias.ilike(pattern)))]
        digits = q.upper().removeprefix("M")
        if digits.isdigit():
            conditions.append(Material.code == int(digits))
        stmt = stmt.where(or_(*conditions))
    order = {"code": (Material.code.desc(),), "name": (Material.name, Material.code),
             "updated": (Material.updated_at.desc(),)}.get(sort, (Material.code.desc(),))
    return stmt.order_by(*order)


FACETS = ("category", "purchase", "structure", "pose", "manager")


def facets(db: Session, *, q: str = "", archived: bool = False, review: bool = False, duplicates: str = "",
           area_id: UUID | None = None, scene_id: UUID | None = None, **active) -> dict:
    """Counts for every filter value. Each facet honours all *other* active filters, so the numbers
    always say how many rows clicking that value would show."""
    base = query(db, q=q, archived=archived, duplicates=duplicates, area_id=area_id, scene_id=scene_id).order_by(None).subquery()
    rows = db.execute(select(base.c.id, base.c.category, base.c.structure, base.c.manager, base.c.requires_pose,
                             base.c.category_review)).all()
    cov = coverage.by_material(db, {r.id for r in rows}) if rows else {}

    def values(r) -> dict:
        pose = "unset" if r.requires_pose is None else ("yes" if r.requires_pose else "no")
        return {"category": r.category, "purchase": coverage.material_status(cov.get(r.id)),
                "structure": r.structure, "pose": pose, "manager": r.manager}

    out: dict[str, dict[str, int]] = {f: {} for f in FACETS}
    total = review_count = 0
    for r in rows:
        v = values(r)
        misses = [f for f in FACETS if active.get(f) not in (None, "") and v[f] != active[f]]
        if review and not r.category_review:
            misses.append("review")
        if not misses:
            total += 1
        if r.category_review and not [f for f in misses if f not in ("category", "review")]:
            review_count += 1
        for f in FACETS:
            if not misses or misses == [f]:
                out[f][v[f]] = out[f].get(v[f], 0) + 1
    dup_count = db.scalar(select(func.count()).select_from(
        query(db, q=q, duplicates="only", area_id=area_id, scene_id=scene_id).order_by(None).subquery()))
    return {"total": total, "review": review_count, "duplicates": dup_count, **out}


def page(db: Session, stmt, page_no: int, page_size: int, purchase: str | None = None, *,
         purchase_url_only: bool = False, include_child_photos: bool = False) -> dict:
    page_no, page_size = max(page_no, 1), min(max(page_size, 1), 200)
    if purchase:
        rows = list(db.scalars(stmt))
        cov = coverage.by_material(db, {m.id for m in rows})
        rows = [m for m in rows if coverage.material_status(cov.get(m.id)) == purchase]
        total, chosen = len(rows), rows[(page_no - 1) * page_size: page_no * page_size]
    else:
        total = db.scalar(select(func.count()).select_from(stmt.order_by(None).subquery()))
        chosen = list(db.scalars(stmt.offset((page_no - 1) * page_size).limit(page_size)))
        cov = coverage.by_material(db, {m.id for m in chosen}) if chosen else {}
    ids = [m.id for m in chosen]
    usage = dict(db.execute(select(TaskMaterial.material_id, func.count(func.distinct(TaskMaterial.task_id)))
                            .join(Task, Task.id == TaskMaterial.task_id)
                            .where(TaskMaterial.material_id.in_(ids), Task.archived_at.is_(None))
                            .group_by(TaskMaterial.material_id)).all()) if ids else {}
    links = {}
    link_rows = select(MaterialLink).where(
        MaterialLink.material_id.in_(ids), MaterialLink.archived_at.is_(None), MaterialLink.url != ""
    ).order_by(MaterialLink.created_at)
    if purchase_url_only:
        link_rows = link_rows.where(PURCHASE_URL_FILTER)
    for link in db.scalars(link_rows):
        links.setdefault(link.material_id, link.url)
    photos, instances = {}, set()
    files = select(StoredFile.id, StoredFile.material_id, StoredFile.role).where(
        StoredFile.material_id.in_(ids), StoredFile.kind == "photo", StoredFile.deleted_at.is_(None)
    ).order_by(StoredFile.created_at.desc())
    for file_id, material_id, role in db.execute(files):
        photos.setdefault(material_id, f"/api/files/{file_id}?thumb=1")
        if role == "instance":
            instances.add(material_id)
    child_photos = child_photo_tiles(db, {m.id for m in chosen if m.has_children}) if include_child_photos else {}
    reused = duplicate_targets(db, chosen)
    items = [summary(m, cov.get(m.id), {"task_count": usage.get(m.id, 0), "link": links.get(m.id),
                                        "photo": photos.get(m.id), "has_instance_photo": m.id in instances
                                        or any(tile["role"] == "instance" for tile in child_photos.get(m.id, [])),
                                        "duplicate_of": reused.get(m.id),
                                        **({"child_photos": child_photos.get(m.id, [])} if include_child_photos else {})})
             for m in chosen]
    return {"items": items, "total": total, "page": page_no, "page_size": page_size}


def duplicate_targets(db: Session, rows) -> dict[UUID, dict]:
    """For merged materials: the material each one now reuses (following chains of merges)."""
    result = {}
    for m in rows:
        if m.merged_into_id:
            t = resolve(db, m.id)
            result[m.id] = {"id": str(t.id), "code": code(t), "name": t.name}
    return result


def active_children(db: Session, parent_id: UUID, *, lock: bool = False) -> list[Material]:
    stmt = select(Material).where(Material.parent_material_id == parent_id,
                                  Material.archived_at.is_(None), Material.merged_into_id.is_(None)).order_by(Material.code)
    return list(db.scalars(stmt.with_for_update() if lock else stmt))


def child_photo_tiles(db: Session, parent_ids: set[UUID]) -> dict[UUID, list[dict]]:
    if not parent_ids:
        return {}
    photo = (
        select(StoredFile.id)
        .where(StoredFile.material_id == Material.id, StoredFile.kind == "photo", StoredFile.deleted_at.is_(None))
        .order_by((StoredFile.role == "instance").desc(), StoredFile.created_at.desc(), StoredFile.id)
        .limit(1)
        .correlate(Material)
        .scalar_subquery()
    )
    children = select(Material.parent_material_id, Material.id, Material.name, StoredFile.id, StoredFile.role).outerjoin(
        StoredFile, StoredFile.id == photo
    ).where(
        Material.parent_material_id.in_(parent_ids), Material.archived_at.is_(None), Material.merged_into_id.is_(None)
    ).order_by(Material.code)
    tiles: dict[UUID, list[dict]] = {}
    for parent_id, child_id, name, photo_id, role in db.execute(children):
        url = f"/api/files/{photo_id}" if photo_id else None
        tiles.setdefault(parent_id, []).append({
            "id": str(child_id), "name": name, "url": url, "thumb": f"{url}?thumb=1" if url else None, "role": role,
        })
    return tiles


def link_recency():
    return func.coalesce(MaterialLink.updated_at, MaterialLink.created_at).desc(), MaterialLink.id.desc()


def default_purchase_link(db: Session, material_id: UUID) -> MaterialLink | None:
    return db.scalar(select(MaterialLink).where(
        MaterialLink.material_id == material_id, MaterialLink.archived_at.is_(None),
        MaterialLink.url != ""
    ).order_by(*link_recency()).limit(1))


def purchase_link_snapshot(link: MaterialLink | None) -> dict:
    return {"id": str(link.id), "url": link.url} if link else {"id": None, "url": ""}


def detail(db: Session, material_id) -> dict:
    m = resolve(db, material_id)
    cov = coverage.by_material(db, {m.id}).get(m.id, [])
    raw_links = list(db.scalars(select(MaterialLink).where(MaterialLink.material_id == m.id)
                                .order_by(MaterialLink.archived_at.nulls_first(), *link_recency())))
    aliases = [a.alias for a in db.scalars(select(MaterialAlias).where(MaterialAlias.material_id == m.id))]
    merged = [{"id": str(x.id), "code": code(x), "name": x.name, "spec": x.spec}
              for x in db.scalars(select(Material).where(Material.merged_into_id == m.id).order_by(Material.code))]
    requested = get(db, Material, material_id, "物料")
    photos = [{"id": str(f.id), "url": f"/api/files/{f.id}", "thumb": f"/api/files/{f.id}?thumb=1",
               "link_id": str(f.link_id) if f.link_id else None, "role": f.role,
               "purchase_id": str(f.purchase_id) if f.purchase_id else None, "created_at": f.created_at,
               "name": f.original_name}
              for f in db.scalars(select(StoredFile).where(StoredFile.material_id == m.id, StoredFile.kind == "photo",
                                                            StoredFile.deleted_at.is_(None)).order_by(StoredFile.created_at.desc()))]
    photos_by_link: dict[str, list[dict]] = {}
    for ph in photos:
        if ph["link_id"]:
            photos_by_link.setdefault(ph["link_id"], []).append(ph)
    links = [link_dict(link) | {"photos": photos_by_link.get(str(link.id), [])} for link in raw_links]
    usage = [{"area_id": str(c_area), "required": num(q)} for c in cov for c_area, q in c.by_area.items()]
    by_task: dict[str, dict] = {}  # what each task (and each combo, its members added up) uses of this material
    for line, combo_id in db.execute(select(TaskMaterial, Task.combo_id).join(Task, Task.id == TaskMaterial.task_id)
                                     .where(TaskMaterial.material_id == m.id)):
        for tid in filter(None, (line.task_id, combo_id)):
            u = by_task.setdefault(str(tid), {"quantity": 0, "unit": line.unit, "reuse": True})
            u["quantity"] += num(line.quantity)
            u["reuse"] = u["reuse"] and line.reuse
    result = summary(m, cov, {
        "notes": m.notes, "provenance": m.provenance, "aliases": aliases, "links": links, "merged": merged,
        "photos": photos, "mesh_path": m.mesh_path, "reusable_note": m.reusable_note,
        "children": [summary(child) for child in active_children(db, m.id)] if m.has_children else [],
        "child_photos": child_photo_tiles(db, {m.id}).get(m.id, []) if m.has_children else [],
        "food_notice": FOOD_NOTICE if m.category == "food" else "", "usage_by_area": usage,
        "usage_by_task": by_task,
        "requested_id": str(material_id),
        "requested": {"id": str(requested.id), "code": code(requested), "name": requested.name}
        if requested.id != m.id else None,
    })
    return result


def link_dict(link: MaterialLink) -> dict:
    return {"id": str(link.id), "kind": link.kind, "url": link.url, "shop": link.shop, "spec": link.spec,
            "notes": link.notes, "archived": link.archived_at is not None}


# ── similar items ─────────────────────────────────────────────────────────────

def similar(db: Session, name: str, spec: str = "", exclude: UUID | None = None, limit: int = 8) -> list[dict]:
    """Fuzzy match on names and aliases of active materials (about a thousand rows: done in memory)."""
    key = norm(name)
    if len(key) < 1:
        return []
    choices: dict[str, tuple[UUID, str]] = {}
    for mid, mname in db.execute(select(Material.id, Material.name).where(Material.merged_into_id.is_(None),
                                                                           Material.archived_at.is_(None))):
        choices[f"{mid}:n"] = (mid, norm(mname))
    for mid, alias in db.execute(select(MaterialAlias.material_id, MaterialAlias.alias)):
        choices[f"{mid}:a:{alias}"] = (mid, norm(alias))
    scored: dict[UUID, float] = {}
    for _, score, k in process.extract(key, {k: v[1] for k, v in choices.items()}, scorer=fuzz.WRatio, limit=60):
        mid = choices[k][0]
        exact = choices[k][1] == key
        value = 100.0 if exact else score
        if mid != exclude and value >= 60:
            scored[mid] = max(scored.get(mid, 0), value)
    best = sorted(scored.items(), key=lambda x: -x[1])[:limit]
    if not best:
        return []
    mids = [mid for mid, _ in best]
    rows = {m.id: m for m in db.scalars(select(Material).where(Material.id.in_(mids)))}
    cov = coverage.by_material(db, set(rows))
    links: dict[UUID, str] = {}
    links_by_mat: dict[UUID, list[MaterialLink]] = {}
    for ln in db.scalars(select(MaterialLink).where(MaterialLink.material_id.in_(mids), MaterialLink.archived_at.is_(None),
                                                    MaterialLink.url != "").order_by(MaterialLink.created_at)):
        links.setdefault(ln.material_id, ln.url)
        links_by_mat.setdefault(ln.material_id, []).append(ln)
    photos: dict[UUID, tuple[str, str]] = {}
    photos_by_mat: dict[UUID, list[StoredFile]] = {}
    for f in db.scalars(select(StoredFile).where(StoredFile.material_id.in_(mids), StoredFile.kind == "photo",
                                                 StoredFile.deleted_at.is_(None)).order_by(StoredFile.created_at.desc())):
        photos.setdefault(f.material_id, (f"/api/files/{f.id}?thumb=1", f"/api/files/{f.id}"))
        photos_by_mat.setdefault(f.material_id, []).append(f)
    bought_map = dict(db.execute(select(Purchase.material_id, func.coalesce(func.sum(Purchase.quantity), 0))
                                 .where(Purchase.material_id.in_(mids), Purchase.voided_at.is_(None))
                                 .group_by(Purchase.material_id)).all())
    out = []
    for mid, score in best:
        m = rows[mid]
        entries = cov.get(mid)
        st = coverage.material_status(entries)
        bought_qty = num(bought_map.get(mid) or coverage.ZERO)
        thumb, full = photos.get(mid, (None, None))
        m_photos = photos_by_mat.get(mid, [])
        paired_by_link: dict[UUID, StoredFile] = {}
        unpaired: list[StoredFile] = []
        for f in m_photos:
            if f.link_id:
                paired_by_link.setdefault(f.link_id, f)
            else:
                unpaired.append(f)
        pairs = []
        for ln in links_by_mat.get(mid, []):
            pf = paired_by_link.get(ln.id)
            pairs.append({
                "link_id": str(ln.id), "url": ln.url,
                "photo": f"/api/files/{pf.id}?thumb=1" if pf else None,
                "photo_full": f"/api/files/{pf.id}" if pf else None,
            })
        for f in unpaired:
            pairs.append({
                "link_id": None, "url": None,
                "photo": f"/api/files/{f.id}?thumb=1",
                "photo_full": f"/api/files/{f.id}",
            })
        out.append(summary(m, entries, {
            "similarity": round(score), "exact": score >= 100,
            "photo": thumb, "photo_full": full, "link": links.get(mid),
            "pairs": pairs,
            "bought_qty": bought_qty,
            "has_purchased": bought_qty > 0 or st == "covered",
        }))
    return out


# ── writing ───────────────────────────────────────────────────────────────────

def _validate_link(item: dict) -> dict:
    kind = item.get("kind", "online")
    url = clean(item.get("url"))
    if kind not in ("online", "offline"):
        raise invalid("购买方式只能是网购或线下。")
    if kind == "online" and not url:
        raise invalid("请填写购买链接或购买信息。")
    return {"kind": kind, "url": url[:4000], "shop": clean(item.get("shop"))[:300],
            "spec": clean(item.get("spec"))[:3000], "notes": clean(item.get("notes"))[:5000]}


def _fields(payload: dict, partial: bool = False) -> dict:
    out = {}
    if not partial or "name" in payload:
        name = clean(payload.get("name"))[:300]
        if not name:
            raise invalid("请填写物料名称。")
        out["name"] = name
    if not partial or "category" in payload:
        if payload.get("category") not in CATEGORY_BY_CODE:
            raise invalid("请选择分类。")
        out["category"] = payload["category"]
    if not partial or "structure" in payload:
        if payload.get("structure") not in STRUCTURES:
            raise invalid("请选择结构类型。")
        out["structure"] = payload["structure"]
    for field, limit in (("brand", 200), ("spec", 3000), ("notes", 20000), ("memo", 5000), ("manager", 100),
                         ("mesh_path", 4000), ("unsuitable_reason", 2000), ("reusable_note", 2000)):
        if field in payload:
            out[field] = clean(payload.get(field))[:limit]
    for field in ("reusable", "unsuitable", "ordering"):
        if field in payload:
            out[field] = bool(payload[field])
    if "requires_pose" in payload:
        value = payload["requires_pose"]
        out["requires_pose"] = None if value is None else bool(value)
    return out


def _set_aliases(db: Session, m: Material, aliases: list[str]):
    db.execute(delete(MaterialAlias).where(MaterialAlias.material_id == m.id))
    seen = set()
    for alias in aliases[:50]:
        alias = clean(alias)[:300]
        key = norm(alias)
        if alias and key not in seen and key != norm(m.name):
            seen.add(key)
            db.add(MaterialAlias(material_id=m.id, alias=alias, alias_key=key))


def create(db: Session, payload: dict, actor: str) -> Material:
    fields = _fields(payload)
    if not payload.get("confirm_distinct"):
        exact = [s for s in similar(db, fields["name"]) if s["exact"]]
        if exact:
            raise AppError("possible_duplicate", "物料库中已有同名物料，请确认是否为同一款。", 409, {"candidates": exact})
    links = [_validate_link(link) for link in payload.get("links", [])]
    m = Material(**fields)
    db.add(m)
    db.flush()
    _set_aliases(db, m, payload.get("aliases", []))
    for link in links:
        db.add(MaterialLink(material_id=m.id, **link))
    for other in payload.get("distinct_from", []):
        mark_distinct(db, m.id, UUID(str(other)), actor)
    audit(db, "material", m.id, "created", actor, name=m.name)
    db.flush()
    return m


def validate_photo_area(db: Session, value: UUID | str | None) -> UUID | None:
    if value is None:
        return None
    try:
        area_id = UUID(str(value))
    except ValueError:
        raise invalid("所选场景区编号无效。") from None
    if not db.scalar(select(Area.id).where(Area.id == area_id, Area.archived_at.is_(None))):
        raise invalid("所选场景区不存在或已归档，请重新选择。")
    return area_id


STORAGE_WEEK_START = date(2026, 11, 30)
BEIJING = ZoneInfo("Asia/Shanghai")


def current_storage_week(at: datetime | None = None) -> int:
    day = (at or datetime.now(BEIJING)).astimezone(BEIJING).date()
    return max(0, (day - STORAGE_WEEK_START).days // 7)


def validate_storage_week(expected, current: int) -> None:
    if expected is not None and (type(expected) is not int or expected != current):
        raise AppError("storage_week_changed", "箱号周次已更新，请重新选择本周箱号。", 409)


def validate_storage_box(value: str | None, storage_boxes: tuple[str, ...]) -> str | None:
    if value is not None and (not isinstance(value, str) or value not in storage_boxes):
        raise invalid("所选箱号不可用，请重新选择。")
    return value


def update_material(db: Session, material_id, payload: dict, actor: str, *,
                    storage_boxes: tuple[str, ...]) -> Material:
    m = get(db, Material, material_id, "物料", lock=True)
    if m.merged_into_id:
        raise invalid("该物料已合并到其他物料，请编辑合并后的物料。")
    check_version(m, payload.get("expected_version"))
    fields = _fields(payload, partial=True)
    if "purchase_link_url" in payload:
        if m.archived_at:
            raise invalid("该物料已归档，无法修改购买链接。")
        value = payload["purchase_link_url"]
        if not isinstance(value, str):
            raise invalid("购买链接格式不正确。")
        _update_default_purchase_link(db, m, value, actor)
    if "photo_area_id" in payload:
        fields["photo_area_id"] = validate_photo_area(db, payload["photo_area_id"])
    if "storage_box" in payload:
        box = validate_storage_box(payload["storage_box"], storage_boxes)
        fields["storage_box"] = box
        fields["storage_week"] = None
        if box is not None:
            if m.has_children:
                raise invalid("请为拆分出的每个子条目分别选择箱号。")
            week = current_storage_week()
            validate_storage_week(payload.get("storage_week"), week)
            fields["storage_week"] = week
            fields["requires_pose"] = True
    if "ordering_link_id" in payload and not fields.get("ordering", m.ordering):
        raise invalid("请先标记为采购中。")
    if "ordering_link_id" in payload or fields.get("ordering") and not m.ordering:
        if "ordering_link_id" not in payload:
            link = default_purchase_link(db, m.id)
        elif payload["ordering_link_id"] is None:
            link = None
        else:
            link = get(db, MaterialLink, payload["ordering_link_id"], "购买链接")
            if link.material_id != m.id or link.archived_at or not link.url:
                raise invalid("请选择该物料的有效购买链接。")
        fields["ordering_link"] = purchase_link_snapshot(link)
        if fields.get("ordering", m.ordering) and payload.get("require_demo_photo", True):
            has_demo = bool(db.scalar(select(StoredFile.id).where(
                StoredFile.material_id == m.id,
                StoredFile.kind == "photo",
                StoredFile.role == "demo",
                StoredFile.deleted_at.is_(None),
            ).limit(1)))
            if not has_demo:
                raise invalid("标记为采购中前，请先粘贴或导入购买页面的商品截图。")
    elif fields.get("ordering") is False:
        fields["ordering_link"] = None
    before = {k: getattr(m, k) for k in fields}
    for k, v in fields.items():
        setattr(m, k, v)
    if m.category_review and ("category" in fields and fields["category"] != before["category"]
                              or payload.get("confirm_category")):
        m.category_review = False
        fields["category_review"], before["category_review"] = False, True
    if "aliases" in payload:
        _set_aliases(db, m, payload["aliases"])
    m.version += 1
    m.updated_at = now()
    changed = {k: [before[k], v] for k, v in fields.items() if before[k] != v}
    if changed:
        audit(db, "material", m.id, "updated", actor, changes=changed)
    return m


def _update_default_purchase_link(db: Session, material: Material, value: str, actor: str) -> None:
    url = clean(value)
    current = default_purchase_link(db, material.id)
    if current and current.url != url:
        payload = link_dict(current) | {"url": url or current.url, "archived": not url}
        _save_material_link(db, material, payload, actor, current.id)
    elif not current and url:
        _save_material_link(db, material, {"kind": "online", "url": url}, actor)


def save_link(db: Session, material_id, payload: dict, actor: str, link_id=None) -> MaterialLink:
    m = resolve(db, material_id)
    db.refresh(m, with_for_update=True)
    link = _save_material_link(db, m, payload, actor, link_id)
    m.updated_at = link.updated_at
    m.version += 1
    return link


def _save_material_link(db: Session, m: Material, payload: dict, actor: str, link_id=None) -> MaterialLink:
    data = _validate_link(payload)
    previous_url = None
    if link_id:
        link = get(db, MaterialLink, link_id, "购买链接", lock=True)
        if link.material_id != m.id:
            raise invalid("链接不属于该物料。")
        previous_url = link.url
        for k, v in data.items():
            setattr(link, k, v)
        if "archived" in payload:
            link.archived_at = now() if payload["archived"] else None
    else:
        link = MaterialLink(material_id=m.id, **data)
        db.add(link)
    link.updated_at = now()
    db.flush()
    audit(db, "material", m.id, "link_saved", actor, url=data["url"], link_id=str(link.id),
          previous_url=previous_url, archived=link.archived_at is not None)
    return link


def set_archived(db: Session, material_id, archived: bool, actor: str) -> Material:
    m = get(db, Material, material_id, "物料", lock=True)
    m.archived_at = now() if archived else None
    m.version += 1
    audit(db, "material", m.id, "archived" if archived else "restored", actor)
    return m


def mark_distinct(db: Session, a: UUID, b: UUID, actor: str):
    a, b = sorted((a, b), key=str)
    if a != b and not db.get(MaterialDistinctPair, (a, b)):
        db.add(MaterialDistinctPair(a_id=a, b_id=b, actor=actor))


def merge(db: Session, source_id, target_id, actor: str) -> Material:
    """Fold `source` into `target`: links, aliases, task lines, purchases and photos move over."""
    source = get(db, Material, source_id, "物料", lock=True)
    target = resolve(db, target_id)
    if source.id == target.id:
        raise invalid("不能合并到自身。")
    if source.merged_into_id:
        raise invalid("该物料已经合并过。")
    db.execute(update(MaterialLink).where(MaterialLink.material_id == source.id).values(material_id=target.id))
    target_aliases = {a.alias_key for a in db.scalars(select(MaterialAlias).where(MaterialAlias.material_id == target.id))}
    for alias in [source.name] + [a.alias for a in db.scalars(select(MaterialAlias).where(MaterialAlias.material_id == source.id))]:
        key = norm(alias)
        if key not in target_aliases and key != norm(target.name):
            db.add(MaterialAlias(material_id=target.id, alias=alias, alias_key=key))
            target_aliases.add(key)
    db.execute(delete(MaterialAlias).where(MaterialAlias.material_id == source.id))
    moved = []
    for line in list(db.scalars(select(TaskMaterial).where(TaskMaterial.material_id == source.id))):
        existing = db.get(TaskMaterial, (line.task_id, target.id))
        moved.append({"task_id": str(line.task_id), "quantity": str(line.quantity), "unit": line.unit,
                      "position": line.position, "note": line.note, "reuse": line.reuse,
                      "combined": existing is not None})
        if existing:  # units are labels only: 件 and 条 of the same thing add up
            existing.quantity += line.quantity
            db.delete(line)
        else:
            db.execute(update(TaskMaterial).where(TaskMaterial.task_id == line.task_id,
                                                  TaskMaterial.material_id == source.id).values(material_id=target.id))
    for model in (Purchase, PurchaseRequest, StoredFile):
        db.execute(update(model).where(model.material_id == source.id).values(material_id=target.id))
    if source.requires_pose is not None and target.requires_pose is None:
        target.requires_pose = source.requires_pose
    if not target.manager and source.manager:
        target.manager = source.manager
    source.merged_into_id = target.id
    source.archived_at = now()
    source.version += 1
    target.version += 1
    target.updated_at = now()
    audit(db, "material", target.id, "merged", actor, source=str(source.id), source_name=source.name, lines=moved)
    db.flush()
    return target


def unmerge(db: Session, material_id, actor: str, lines: list[dict] | None = None, note: str = "") -> Material:
    """Undo a merge ("其实不是同一款"): the material becomes active again and the pair is never re-flagged.
    Task lines go back only when the merge recorded which ones moved; otherwise they stay on the target
    and the task owners re-pick the material."""
    source = get(db, Material, material_id, "物料", lock=True)
    if not source.merged_into_id:
        raise invalid("该物料没有被合并，无需拆分。")
    target = resolve(db, source.id)
    record = db.scalar(select(AuditLog).where(AuditLog.entity == "material", AuditLog.entity_id == target.id,
                                              AuditLog.action == "merged", AuditLog.data["source"].astext == str(source.id))
                       .order_by(AuditLog.created_at.desc()).limit(1))
    if lines is None:
        lines = (record.data.get("lines") or []) if record else []
    restored = restore_lines(db, source, target, lines)
    source.merged_into_id = None
    source.archived_at = None
    source.version += 1
    target.version += 1
    target.updated_at = now()
    db.execute(delete(MaterialAlias).where(MaterialAlias.material_id == target.id,
                                           MaterialAlias.alias_key == norm(source.name)))
    mark_distinct(db, source.id, target.id, actor)
    audit(db, "material", source.id, "unmerged", actor, target=str(target.id), target_name=target.name,
          restored_lines=restored, note=note)
    db.flush()
    return source


def restore_lines(db: Session, source: Material, target: Material, lines: list[dict]) -> list[dict]:
    """Move recorded task lines back from `target` to `source` (splitting a combined quantity)."""
    from decimal import Decimal
    restored = []
    for item in lines:
        task_id = UUID(item["task_id"])
        line = db.get(TaskMaterial, (task_id, target.id))
        if line is None or db.get(TaskMaterial, (task_id, source.id)):
            continue
        qty = Decimal(str(item.get("quantity") or 1))
        if item.get("combined") and line.quantity > qty:
            line.quantity -= qty
            db.add(TaskMaterial(task_id=task_id, material_id=source.id, quantity=qty, unit=item.get("unit") or line.unit,
                                position=item.get("position") or line.position, note=item.get("note") or "",
                                reuse=bool(item.get("reuse"))))
        else:
            db.execute(update(TaskMaterial).where(TaskMaterial.task_id == task_id, TaskMaterial.material_id == target.id)
                       .values(material_id=source.id))
        restored.append({"task_id": str(task_id), "quantity": str(qty)})
    return restored


def suspected_duplicates(db: Session, limit: int = 100) -> list[dict]:
    """Pairs of active materials with near-identical names that nobody has ruled out yet."""
    rows = list(db.execute(select(Material.id, Material.name, Material.code).where(
        Material.merged_into_id.is_(None), Material.archived_at.is_(None))))
    distinct = {(a, b) for a, b in db.execute(select(MaterialDistinctPair.a_id, MaterialDistinctPair.b_id))}
    names = [norm(name) for _, name, _ in rows]
    pairs = []
    matrix = process.cdist(names, names, scorer=fuzz.ratio, score_cutoff=88, workers=1)
    for i in range(len(rows)):
        for j in range(i + 1, len(rows)):
            score = matrix[i][j]
            if score:
                a, b = sorted((rows[i][0], rows[j][0]), key=str)
                if (a, b) not in distinct:
                    pairs.append((score, rows[i], rows[j]))
    pairs.sort(key=lambda x: -x[0])
    return [{"score": round(float(s)), "a": {"id": str(x[0]), "name": x[1], "code": f"M{x[2]:04d}"},
             "b": {"id": str(y[0]), "name": y[1], "code": f"M{y[2]:04d}"}} for s, x, y in pairs[:limit]]


def drafts(db: Session) -> list[dict]:
    result = []
    for d in db.scalars(select(MaterialDraft).where(MaterialDraft.resolved_at.is_(None)).order_by(MaterialDraft.created_at)):
        ids = [c.get("material_id") for c in d.candidates if c.get("material_id")]
        known = {str(m.id): m for m in db.scalars(select(Material).where(Material.id.in_(ids)))} if ids else {}
        result.append({"id": str(d.id), "data": d.data, "note": d.note, "created_at": d.created_at,
                       "suggestion": (d.data or {}).get("suggestion"),
                       "candidates": [{"id": c["material_id"], "reason": c.get("reason", ""),
                                       "name": known[c["material_id"]].name, "code": code(known[c["material_id"]])}
                                      for c in d.candidates if c.get("material_id") in known]})
    return result


def suggest_draft_category(db: Session, ai, draft_id) -> dict:
    """Ask the model for a category once and keep the answer on the draft, so nobody has to pick it by hand."""
    draft = get(db, MaterialDraft, draft_id, "待确认物料", lock=True)
    data = dict(draft.data or {})
    if data.get("suggestion"):
        return data["suggestion"]
    suggestion = ai.classify_material(data.get("name", ""), data.get("specification", ""), data.get("brand", ""),
                                      data.get("notes", ""))
    data["suggestion"] = {"category": suggestion.get("category"), "reason": suggestion.get("reason", "")}
    draft.data = data  # reassign so the JSONB change is persisted
    db.flush()
    return data["suggestion"]


def resolve_draft(db: Session, draft_id, payload: dict, actor: str) -> dict:
    draft = get(db, MaterialDraft, draft_id, "待确认物料", lock=True)
    if draft.resolved_at:
        raise invalid("该条目已处理。")
    action = payload.get("action")
    if action == "use":
        target = resolve(db, payload.get("material_id"))
        source = (draft.data or {}).get("source") or {}
        if source.get("url"):
            db.add(MaterialLink(material_id=target.id, **_validate_link(source)))
        draft.resolution = {"action": "use", "material_id": str(target.id)}
    elif action == "create":
        m = create(db, payload.get("material") or {}, actor)
        draft.resolution = {"action": "create", "material_id": str(m.id)}
    elif action == "dismiss":
        draft.resolution = {"action": "dismiss"}
    else:
        raise invalid("未知操作。")
    draft.resolved_at = now()
    audit(db, "material_draft", draft.id, "resolved", actor, resolution=draft.resolution)
    return draft.resolution
