"""Materials catalogue."""
from uuid import UUID

from fastapi import APIRouter, Body, Depends, Request
from sqlalchemy.orm import Session

from ..deps import get_actor, get_db
from ..events import bus
from ..services import materials as svc

router = APIRouter(prefix="/api/materials", tags=["materials"])


def _done(db: Session):
    db.commit()
    bus.publish("materials", "purchasing", "tasks")


@router.get("")
def list_materials(db: Session = Depends(get_db), q: str = "", category: str | None = None,
                   structure: str | None = None, manager: str | None = None, purchase: str | None = None,
                   has_link: bool | None = None, pose: str | None = None, archived: bool = False,
                   review: bool = False, sort: str = "code", page: int = 1, page_size: int = 50,
                   duplicates: str = ""):
    stmt = svc.query(db, q=q, category=category, structure=structure, manager=manager, has_link=has_link,
                     pose=pose, archived=archived, review=review, sort=sort, duplicates=duplicates)
    return svc.page(db, stmt, page, page_size, purchase)


@router.get("/facets")
def facets(db: Session = Depends(get_db), q: str = "", category: str | None = None, structure: str | None = None,
           manager: str | None = None, purchase: str | None = None, pose: str | None = None, archived: bool = False,
           review: bool = False, duplicates: str = ""):
    return svc.facets(db, q=q, archived=archived, review=review, duplicates=duplicates, category=category,
                      structure=structure, manager=manager, purchase=purchase, pose=pose)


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


@router.get("/{material_id}")
def get_material(material_id: str, db: Session = Depends(get_db)):
    return svc.detail(db, material_id)


@router.post("")
def create_material(payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    m = svc.create(db, payload, actor)
    if isinstance(wanted := payload.get("add_to_list"), dict):  # 注册后加入采购清单 — same transaction
        from ..services import purchasing
        purchasing.add_request(db, {"material_id": m.id, "quantity": wanted.get("quantity", 1),
                                    "unit": wanted.get("unit"), "note": wanted.get("note")}, actor)
    _done(db)
    return svc.detail(db, m.id)


@router.patch("/{material_id}")
def update_material(material_id: UUID, payload: dict = Body(...), db: Session = Depends(get_db),
                    actor: str = Depends(get_actor)):
    m = svc.update_material(db, material_id, payload, actor)
    _done(db)
    return svc.detail(db, m.id)


@router.post("/{material_id}/archive")
def archive(material_id: UUID, payload: dict = Body(default={}), db: Session = Depends(get_db),
            actor: str = Depends(get_actor)):
    m = svc.set_archived(db, material_id, payload.get("archived", True), actor)
    _done(db)
    return svc.detail(db, m.id)


@router.post("/{material_id}/links")
def add_link(material_id: UUID, payload: dict = Body(...), db: Session = Depends(get_db),
             actor: str = Depends(get_actor)):
    svc.save_link(db, material_id, payload, actor)
    _done(db)
    return svc.detail(db, material_id)


@router.put("/{material_id}/links/{link_id}")
def update_link(material_id: UUID, link_id: UUID, payload: dict = Body(...), db: Session = Depends(get_db),
                actor: str = Depends(get_actor)):
    svc.save_link(db, material_id, payload, actor, link_id)
    _done(db)
    return svc.detail(db, material_id)


@router.post("/{material_id}/merge")
def merge(material_id: UUID, payload: dict = Body(...), db: Session = Depends(get_db),
          actor: str = Depends(get_actor)):
    target = svc.merge(db, material_id, payload.get("target_id"), actor)
    _done(db)
    return svc.detail(db, target.id)


@router.post("/{material_id}/unmerge")
def unmerge(material_id: UUID, db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    source = svc.unmerge(db, material_id, actor)
    _done(db)
    return svc.detail(db, source.id)


@router.post("/distinct")
def distinct(payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    svc.mark_distinct(db, UUID(payload["a"]), UUID(payload["b"]), actor)
    _done(db)
    return {"ok": True}
