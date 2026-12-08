"""Materials catalogue."""
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Body, Depends, File, Form, Request, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..deps import get_actor, get_db
from ..errors import invalid
from ..events import bus
from ..models import AuditLog, Material, MaterialLink, StoredFile
from ..services import files as storage
from ..services import purchasing as purchases
from ..services.common import audit, check_version, get
from ..services import materials as svc

router = APIRouter(prefix="/api/materials", tags=["materials"])
PHOTO_REGISTRATION = "photo_registered"
PHOTO_AREA_REFRESH = "物料已改为按场景区归属，请刷新页面后重试。"
PHOTO_PURCHASE_LINK_MESSAGE = "请先填写有效的购买链接（以 http:// 或 https:// 开头）。"


def _done(db: Session):
    db.commit()
    bus.publish("materials", "purchasing", "tasks")


@router.get("")
def list_materials(db: Session = Depends(get_db), q: str = "", category: str | None = None,
                   structure: str | None = None, manager: str | None = None, purchase: str | None = None,
                   has_link: bool | None = None, pose: str | None = None, archived: bool = False,
                   review: bool = False, sort: str = "code", page: int = 1, page_size: int = 50,
                   duplicates: str = "", area_id: UUID | None = None, scene_id: UUID | None = None):
    stmt = svc.query(db, q=q, category=category, structure=structure, manager=manager, has_link=has_link,
                     pose=pose, archived=archived, review=review, sort=sort, duplicates=duplicates,
                     area_id=area_id, scene_id=scene_id)
    return svc.page(db, stmt, page, page_size, purchase)


@router.get("/facets")
def facets(db: Session = Depends(get_db), q: str = "", category: str | None = None, structure: str | None = None,
           manager: str | None = None, purchase: str | None = None, pose: str | None = None, archived: bool = False,
           review: bool = False, duplicates: str = "", area_id: UUID | None = None, scene_id: UUID | None = None):
    return svc.facets(db, q=q, archived=archived, review=review, duplicates=duplicates, category=category,
                      structure=structure, manager=manager, purchase=purchase, pose=pose,
                      area_id=area_id, scene_id=scene_id)


@router.get("/similar")
def similar(db: Session = Depends(get_db), name: str = "", exclude: UUID | None = None):
    return svc.similar(db, name, exclude=exclude)


@router.get("/duplicates")
def duplicates(db: Session = Depends(get_db)):
    return svc.suspected_duplicates(db)


@router.get("/drafts")
def drafts(db: Session = Depends(get_db)):
    return svc.drafts(db)


@router.post("/drafts/{draft_id}/suggest")
def suggest_draft(draft_id: str, request: Request, db: Session = Depends(get_db)):
    result = svc.suggest_draft_category(db, request.app.state.ai, draft_id)
    _done(db)
    return result


@router.post("/drafts/{draft_id}")
def resolve_draft(draft_id: str, payload: dict = Body(...), db: Session = Depends(get_db),
                  actor: str = Depends(get_actor)):
    result = svc.resolve_draft(db, draft_id, payload, actor)
    _done(db)
    return result


@router.get("/managers")
def managers(db: Session = Depends(get_db)):
    from sqlalchemy import func, select
    from ..models import Material
    return [m for m in db.scalars(select(Material.manager).where(Material.manager != "", Material.merged_into_id.is_(None))
                                  .group_by(Material.manager).order_by(func.count().desc()))]


@router.post("/suggest-category")
def suggest_category(request: Request, payload: dict = Body(...)):
    return request.app.state.ai.classify_material(payload.get("name", ""), payload.get("spec", ""),
                                                  payload.get("brand", ""), payload.get("notes", ""))


@router.post("/ai-compare")
def ai_compare(request: Request, payload: dict = Body(...), db: Session = Depends(get_db)):
    candidates = svc.similar(db, payload.get("name", ""), exclude=payload.get("exclude"), limit=10)
    verdicts = request.app.state.ai.compare_materials(
        {"name": payload.get("name", ""), "spec": payload.get("spec", ""), "brand": payload.get("brand", "")},
        [{"id": c["id"], "name": c["name"], "spec": c["spec"], "brand": c["brand"], "category": c["category_label"]}
         for c in candidates])
    by_id = {v["id"]: v for v in verdicts}
    return [c | {"ai": by_id.get(c["id"])} for c in candidates]


@router.get("/storage-boxes")
def storage_boxes(request: Request, with_materials: bool = False, db: Session = Depends(get_db)):
    options = request.app.state.settings.storage_boxes
    if not with_materials:
        return options
    week = svc.current_storage_week()
    by_box: dict[str, list[dict]] = {box: [] for box in options}
    occupants = db.execute(select(Material.id, Material.code, Material.name, Material.storage_box).where(
        Material.storage_week == week, Material.storage_box.in_(options),
        Material.archived_at.is_(None), Material.merged_into_id.is_(None), ~Material.has_children
    ).order_by(Material.code))
    for ident, code, name, box in occupants:
        by_box[box].append({"id": str(ident), "code": f"M{code:04d}", "name": name})
    return {"week": week, "boxes": [{"code": box, "materials": by_box[box]} for box in options]}


@router.get("/photo-registrations")
def photo_registrations(q: str = "", page: int = 1, page_size: int = 40, area_id: UUID | None = None,
                        include_all: bool = False, has_link: bool | None = None,
                        purchase: Literal["ordering"] | None = None, db: Session = Depends(get_db)):
    stmt = svc.query(db, q=q, area_id=area_id)
    if purchase == "ordering":
        stmt = stmt.where(Material.ordering.is_(True))
    if has_link is not None:
        linked = select(MaterialLink.material_id).where(MaterialLink.archived_at.is_(None), svc.PURCHASE_URL_FILTER)
        stmt = stmt.where(Material.id.in_(linked) if has_link else Material.id.not_in(linked))
    if not area_id and not include_all:
        registered = select(AuditLog.entity_id).where(AuditLog.entity == "material", AuditLog.action == PHOTO_REGISTRATION)
        stmt = stmt.where(Material.id.in_(registered), Material.photo_area_id.is_(None))
    return svc.page(db, stmt, page, page_size, purchase, purchase_url_only=True, include_child_photos=True)


@router.post("/photo-registrations")
def register_with_photo(request: Request, name: str = Form(""), file: UploadFile = File(...),
                        link: str = Form(""), overwrite_material_id: str = Form(""),
                        mode: str = Form("create"), link_id: str = Form(""), area_id: UUID | None = Form(None),
                        require_purchase_link: bool = Form(False), scene_id: str = Form("", include_in_schema=False),
                        storage_box: str | None = Form(None), storage_week: int | None = Form(None),
                        requires_pose: bool | None = Form(None),
                        db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    if scene_id:
        raise invalid(PHOTO_AREA_REFRESH)
    data = file.file.read(storage.MAX_PHOTO_BYTES + 1)
    if not data:
        raise invalid("请拍摄或选择物料照片。")
    clean_link = link.strip()
    target_id = overwrite_material_id.strip()
    raw_link_id = link_id.strip()
    effective_mode = mode.strip().lower()
    if target_id and effective_mode not in ("supplement", "overwrite", "append"):
        effective_mode = "overwrite"
    settings = request.app.state.settings
    root = settings.files_dir
    box = svc.validate_storage_box(storage_box, settings.storage_boxes)
    week = svc.current_storage_week() if box is not None else None
    if week is not None:
        svc.validate_storage_week(storage_week, week)

    if target_id:
        material = svc.resolve(db, target_id)
        parent = purchases.lock_photo_material(db, material)
        if material.archived_at:
            raise invalid("目标物料已归档，无法更新。")
        if box is not None and material.has_children:
            raise invalid("请为拆分出的每个子条目分别选择箱号。")
        active_links = list(db.scalars(select(MaterialLink).where(
            MaterialLink.material_id == material.id, MaterialLink.archived_at.is_(None)
        ).order_by(MaterialLink.created_at.asc())))
        if require_purchase_link:
            if clean_link and effective_mode != "supplement":
                if not svc.has_purchase_url(clean_link[:4000]):
                    raise invalid(PHOTO_PURCHASE_LINK_MESSAGE)
            else:
                purchase_links = [item for item in active_links if svc.has_purchase_url(item.url)]
                if not purchase_links:
                    raise invalid(PHOTO_PURCHASE_LINK_MESSAGE)
                if effective_mode == "supplement":
                    active_links = purchase_links
        explicit_link_id: UUID | None = None
        if raw_link_id and raw_link_id != "__none__":
            try:
                parsed_lid = UUID(raw_link_id)
            except ValueError:
                raise invalid("指定的购买链接编号无效。")
            if not any(ln.id == parsed_lid for ln in active_links):
                raise invalid("指定的购买链接不存在或已归档。")
            explicit_link_id = parsed_lid

        validated_link = (
            svc._validate_link({"kind": "online", "url": clean_link})
            if (clean_link and effective_mode != "supplement") else None
        )
        meta = storage.save_photo(root, data)
        try:
            ts = datetime.now(timezone.utc)
            replaced_photos = 0
            new_link_id: UUID | None = None
            if effective_mode == "supplement":
                if raw_link_id == "__none__":
                    new_link_id = None
                elif explicit_link_id is not None:
                    new_link_id = explicit_link_id
                elif active_links:
                    paired_ids = set(db.scalars(select(StoredFile.link_id).where(
                        StoredFile.material_id == material.id,
                        StoredFile.kind == "photo",
                        StoredFile.role == "instance",
                        StoredFile.deleted_at.is_(None),
                        StoredFile.link_id.is_not(None),
                    )))
                    unpaired = [ln for ln in active_links if ln.id not in paired_ids]
                    new_link_id = unpaired[0].id if unpaired else active_links[-1].id
            else:
                if effective_mode == "overwrite":
                    old_photos = list(db.scalars(select(StoredFile).where(  # 实例照片 only; 示范照片 stay
                        StoredFile.material_id == material.id, StoredFile.kind == "photo", StoredFile.role == "instance",
                        StoredFile.deleted_at.is_(None))))
                    for pf in old_photos:
                        pf.deleted_at = ts
                    replaced_photos = len(old_photos)
                    if validated_link:
                        for ln in active_links:
                            ln.archived_at = ts
                if validated_link:
                    new_link = MaterialLink(material_id=material.id, **validated_link)
                    db.add(new_link)
                    db.flush()
                    new_link_id = new_link.id
                elif effective_mode == "overwrite":
                    if explicit_link_id is not None:
                        new_link_id = explicit_link_id
                    elif len(active_links) == 1:
                        new_link_id = active_links[0].id
            saved = StoredFile(kind="photo", role="instance", material_id=material.id, link_id=new_link_id,
                               original_name=(file.filename or "")[:300], **meta)
            db.add(saved)
            if box is not None:
                material.storage_box = box
                material.storage_week = week
            if box is not None or requires_pose is not None:
                material.requires_pose = bool(material.storage_box or requires_pose)
            material.version += 1
            material.updated_at = ts
            action = {
                "supplement": "photo_supplemented",
                "append": "photo_appended",
                "overwrite": "photo_overwritten",
            }[effective_mode]
            audit(db, "material", material.id, action, actor,
                  replaced_photos=replaced_photos, link_saved=bool(validated_link),
                  link_id=str(new_link_id) if new_link_id else None,
                  storage_box=material.storage_box, storage_week=material.storage_week, requires_pose=material.requires_pose)
            order_completed = purchases.complete_uploaded_photo(db, material, saved, actor, parent)
            db.commit()
        except Exception:
            db.rollback()
            storage.remove_photo(root, meta["storage_key"])
            raise
        bus.publish("materials", "purchasing", "tasks")
        return svc.summary(material) | {"order_completed": order_completed}

    area_id = svc.validate_photo_area(db, area_id)
    if (require_purchase_link or clean_link) and not svc.has_purchase_url(clean_link[:4000]):
        raise invalid(PHOTO_PURCHASE_LINK_MESSAGE)
    links = [{"kind": "online", "url": clean_link}] if clean_link else []
    material = svc.create(db, {"name": name, "category": "other", "structure": "other", "links": links}, actor)
    material.photo_area_id = area_id
    material.storage_box = box
    material.storage_week = week
    material.requires_pose = bool(box or requires_pose)
    material.category_review = True
    first_link = db.scalar(select(MaterialLink).where(
        MaterialLink.material_id == material.id, MaterialLink.archived_at.is_(None)).order_by(MaterialLink.created_at))
    meta = storage.save_photo(root, data)
    try:
        db.add(StoredFile(kind="photo", material_id=material.id, link_id=first_link.id if first_link else None,
                          original_name=(file.filename or "")[:300], **meta))
        audit(db, "material", material.id, PHOTO_REGISTRATION, actor, area_id=area_id,
              storage_box=box, storage_week=week, requires_pose=material.requires_pose)
        db.commit()
    except Exception:
        storage.remove_photo(root, meta["storage_key"])
        raise
    bus.publish("materials", "purchasing")
    return svc.summary(material)


@router.post("/{material_id}/split")
def split_material(material_id: UUID, request: Request, expected_version: int = Form(...),
                   names: list[str] = Form(...), files: list[UploadFile] = File(...),
                   db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    parent = get(db, Material, material_id, "物料", lock=True)
    check_version(parent, expected_version)
    if parent.archived_at or parent.merged_into_id or parent.parent_material_id:
        raise invalid("该物料当前无法拆分。")
    minimum_parts = 1 if parent.has_children else 2
    if len(names) < minimum_parts or len(names) != len(files) or any(not name.strip() for name in names):
        raise invalid(f"请填写至少 {minimum_parts} 个子条目，并为每个子条目提供名称和照片。")
    root = request.app.state.settings.files_dir
    keys = []
    children = []
    photos = []
    try:
        for name, file in zip(names, files, strict=True):
            image = file.file.read(storage.MAX_PHOTO_BYTES + 1)
            if not image:
                raise invalid("请为每个子条目拍摄或选择照片。")
            child = svc.create(db, {"name": name, "category": "other", "structure": "other",
                                    "requires_pose": False, "confirm_distinct": True}, actor)
            child.parent_material_id = parent.id
            child.photo_area_id = parent.photo_area_id
            child.category_review = True
            meta = storage.save_photo(root, image)
            keys.append(meta["storage_key"])
            photo = StoredFile(kind="photo", role="instance", material_id=child.id,
                               original_name=(file.filename or "")[:300], **meta)
            db.add(photo)
            photos.append(photo)
            audit(db, "material", child.id, PHOTO_REGISTRATION, actor, parent_material_id=parent.id)
            children.append(child)
        parent.version += 1
        audit(db, "material", parent.id, "split_children", actor, children=[str(child.id) for child in children])
        order_completed = purchases.complete_group_order_from_photo(db, parent, photos[0], actor)
        if photos[0].purchase_id:
            for photo in photos[1:]:
                photo.purchase_id = photos[0].purchase_id
        db.commit()
    except Exception:
        db.rollback()
        for key in keys:
            storage.remove_photo(root, key)
        raise
    bus.publish("materials", "purchasing", "tasks")
    return {"children": [svc.summary(child) for child in children], "order_completed": order_completed}


class ChildBoxChoice(BaseModel):
    id: UUID
    storage_box: str
    expected_version: int


class ChildBoxes(BaseModel):
    storage_week: int
    boxes: list[ChildBoxChoice] = Field(min_length=1)


@router.patch("/{material_id}/child-boxes")
def assign_child_boxes(material_id: UUID, payload: ChildBoxes, request: Request,
                       db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    parent = get(db, Material, material_id, "物料", lock=True)
    if parent.archived_at or parent.merged_into_id:
        raise invalid("该物料当前无法登记子条目箱号。")
    children = svc.active_children(db, parent.id, lock=True)
    choices = {choice.id: choice for choice in payload.boxes}
    children_by_id = {child.id: child for child in children}
    if len(choices) != len(payload.boxes) or not choices.keys() <= children_by_id.keys():
        raise invalid("只能为该组合的子条目登记箱号，每项仅可提交一次。")
    week = svc.current_storage_week()
    svc.validate_storage_week(payload.storage_week, week)
    options = request.app.state.settings.storage_boxes
    for child_id, choice in choices.items():
        child = children_by_id[child_id]
        check_version(child, choice.expected_version)
        box = svc.validate_storage_box(choice.storage_box, options)
        previous = [child.storage_week, child.storage_box]
        child.storage_box, child.storage_week, child.requires_pose = box, week, True
        child.version += 1
        audit(db, "material", child.id, "storage_box_assigned", actor,
              previous=previous, storage_box=box, storage_week=week)
    _done(db)
    return {"children": [svc.summary(child) for child in children]}


def _detail_with_meshes(request: Request, db: Session, material_id) -> dict:
    from ..services import meshes
    d = svc.detail(db, material_id)
    d["mesh_assets"] = meshes.material_mesh_summary(request.app.state.settings, d.get("mesh_path", ""))
    return d


@router.get("/{material_id}")
def get_material(material_id: str, request: Request, db: Session = Depends(get_db)):
    return _detail_with_meshes(request, db, material_id)


@router.post("")
def create_material(request: Request, payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    m = svc.create(db, payload, actor)
    if isinstance(wanted := payload.get("add_to_list"), dict):  # 注册后加入采购清单 — same transaction
        from ..services import purchasing
        purchasing.add_request(db, {"material_id": m.id, "quantity": wanted.get("quantity", 1),
                                    "unit": wanted.get("unit"), "note": wanted.get("note")}, actor)
    _done(db)
    return _detail_with_meshes(request, db, m.id)


@router.patch("/{material_id}")
def update_material(material_id: UUID, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                    actor: str = Depends(get_actor)):
    if "photo_scene_id" in payload:
        raise invalid(PHOTO_AREA_REFRESH)
    m = svc.update_material(db, material_id, payload, actor, storage_boxes=request.app.state.settings.storage_boxes)
    keys = set(payload.keys()) - {"expected_version"}
    if keys and keys <= {"notes", "purchase_link_url"}:
        db.commit()
        bus.publish("materials", "purchasing")
    else:
        _done(db)
    return _detail_with_meshes(request, db, m.id)


@router.post("/{material_id}/archive")
def archive(material_id: UUID, request: Request, payload: dict = Body(default={}), db: Session = Depends(get_db),
            actor: str = Depends(get_actor)):
    m = svc.set_archived(db, material_id, payload.get("archived", True), actor)
    _done(db)
    return _detail_with_meshes(request, db, m.id)


@router.post("/{material_id}/links")
def add_link(material_id: UUID, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
             actor: str = Depends(get_actor)):
    svc.save_link(db, material_id, payload, actor)
    db.commit()
    bus.publish("materials", "purchasing")
    return _detail_with_meshes(request, db, material_id)


@router.put("/{material_id}/links/{link_id}")
def update_link(material_id: UUID, link_id: UUID, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                actor: str = Depends(get_actor)):
    svc.save_link(db, material_id, payload, actor, link_id)
    db.commit()
    bus.publish("materials", "purchasing")
    return _detail_with_meshes(request, db, material_id)


@router.post("/{material_id}/merge")
def merge(material_id: UUID, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
          actor: str = Depends(get_actor)):
    target = svc.merge(db, material_id, payload.get("target_id"), actor)
    _done(db)
    return _detail_with_meshes(request, db, target.id)


@router.post("/{material_id}/unmerge")
def unmerge(material_id: UUID, request: Request, db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    source = svc.unmerge(db, material_id, actor)
    _done(db)
    return _detail_with_meshes(request, db, source.id)


@router.post("/distinct")
def distinct(payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    svc.mark_distinct(db, UUID(payload["a"]), UUID(payload["b"]), actor)
    _done(db)
    return {"ok": True}
