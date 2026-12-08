"""Areas, scenes, shared vocabularies, dashboard numbers and global search."""
from collections import defaultdict
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Body, Depends, Request
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from ..deps import get_actor, get_db
from .. import icons
from ..enums import CATEGORIES, REVIEW_STATUSES, STRUCTURES, TASK_STATUSES
from ..errors import AppError, invalid
from ..events import bus
from ..models import Area, Material, MaterialDraft, Review, Scene, Task, TaskMaterial
from ..services import coverage
from ..services import tasks as task_reads
from ..services.common import audit, clean, get, like
from ..services.materials import code as material_code

router = APIRouter(prefix="/api", tags=["places"])


@router.get("/meta")
def meta(request: Request):
    return {
        "categories": [{"code": c.code, "name": c.name, "definition": c.definition} for c in CATEGORIES],
        "structures": [{"code": k, "name": v} for k, v in STRUCTURES.items()],
        "place_icons": list(icons.PLACE_ICONS),
        "task_statuses": TASK_STATUSES,
        "review_statuses": REVIEW_STATUSES,
        "purchase_statuses": coverage.STATUS_LABELS,
        "purchase_rule": coverage.RULE,
        "ai_enabled": request.app.state.ai.enabled,
    }


def _area_stats(db: Session) -> dict:
    stats: dict = defaultdict(lambda: defaultdict(int))
    base = (Task.combo_id.is_(None), Task.archived_at.is_(None))
    for area_id, status, n in db.execute(select(Task.area_id, Task.status, func.count()).where(*base)
                                         .group_by(Task.area_id, Task.status)):
        stats[area_id][status] += n
        stats[area_id]["total"] += n
    for area_id, n in db.execute(select(Task.area_id, func.count()).where(*base, Task.status == "published",
                                                                         Task.claimed_at.is_not(None))
                                 .group_by(Task.area_id)):
        stats[area_id]["claimed"] = n
    for area_id, n in db.execute(select(Task.area_id, func.count()).where(*base, Task.completed_at.is_not(None))
                                 .group_by(Task.area_id)):
        stats[area_id]["done"] = n
    materials: dict = defaultdict(set)
    for mid, _unit, area_id, _task, _q in coverage.demand_rows(db):
        materials[area_id].add(mid)
    cov = coverage.by_material(db)
    owner = coverage.owners(db, cov)
    for area_id, mids in materials.items():
        stats[area_id]["materials"] = len(mids)
        stats[area_id]["materials_outstanding"] = sum(  # a shared material is bought by its owner area only
            1 for mid in mids if owner.get(mid) == area_id and coverage.material_status(cov.get(mid)) in ("pending", "partial"))
    return stats


@router.get("/areas")
def areas(db: Session = Depends(get_db), archived: bool = False):
    stats = _area_stats(db)
    scenes = defaultdict(list)
    scene_counts = dict(db.execute(select(Task.scene_id, func.count()).where(
        Task.combo_id.is_(None), Task.archived_at.is_(None)).group_by(Task.scene_id)).all())
    for s in db.scalars(select(Scene).where(Scene.archived_at.is_(None)).order_by(Scene.name)):
        scenes[s.area_id].append({"id": str(s.id), "name": s.name, "description": s.description, "icon": s.icon,
                                  "task_count": scene_counts.get(s.id, 0)})
    stmt = select(Area).order_by(Area.position, Area.name)
    stmt = stmt.where(Area.archived_at.is_not(None) if archived else Area.archived_at.is_(None))
    return [{"id": str(a.id), "name": a.name, "description": a.description, "icon": a.icon,
             "archived": a.archived_at is not None,
             "scenes": scenes.get(a.id, []), "stats": {k: v for k, v in stats.get(a.id, {}).items()}}
            for a in db.scalars(stmt)]


@router.post("/areas")
def create_area(payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    name = clean(payload.get("name"))[:100]
    if not name:
        raise invalid("请填写场景区名称。")
    if db.scalar(select(Area).where(Area.name == name)):
        raise AppError("duplicate", "已有同名场景区。", 409)
    area = Area(name=name, description=clean(payload.get("description")),
                icon=icons.valid(payload.get("icon")) or icons.guess(name, area=True),
                position=(db.scalar(select(func.max(Area.position))) or 0) + 1)
    db.add(area)
    db.flush()
    audit(db, "area", area.id, "created", actor, name=name)
    db.commit()
    bus.publish("areas")
    return {"id": str(area.id)}


@router.patch("/areas/{area_id}")
def update_area(area_id: UUID, payload: dict = Body(...), db: Session = Depends(get_db),
                actor: str = Depends(get_actor)):
    area = get(db, Area, area_id, "场景区", lock=True)
    if "name" in payload and clean(payload["name"]):
        area.name = clean(payload["name"])[:100]
    if "description" in payload:
        area.description = clean(payload["description"])
    if icons.valid(payload.get("icon")):
        area.icon = payload["icon"]
    if "archived" in payload:
        if payload["archived"] and db.scalar(select(func.count()).where(Task.area_id == area.id,
                                                                          Task.status == "published",
                                                                          Task.archived_at.is_(None))):
            raise invalid("该场景区还有已发布任务，请先撤回发布或移动任务。")
        area.archived_at = datetime.now(timezone.utc) if payload["archived"] else None
    audit(db, "area", area.id, "updated", actor, changes=payload)
    db.commit()
    bus.publish("areas")
    return {"ok": True}


@router.post("/scenes")
def create_scene(payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    area = get(db, Area, payload.get("area_id"), "场景区")
    name = clean(payload.get("name"))[:100]
    if not name:
        raise invalid("请填写场景名称。")
    existing = db.scalar(select(Scene).where(Scene.area_id == area.id, Scene.name == name))
    if existing:
        raise AppError("duplicate", "该场景区已有同名场景。", 409, {"scene_id": str(existing.id)})
    scene = Scene(area_id=area.id, name=name, description=clean(payload.get("description")),
                  icon=icons.valid(payload.get("icon")) or icons.guess(name))
    db.add(scene)
    db.flush()
    audit(db, "scene", scene.id, "created", actor, name=name, area=area.name)
    db.commit()
    bus.publish("areas")
    return {"id": str(scene.id), "name": scene.name, "area_id": str(area.id)}


@router.patch("/scenes/{scene_id}")
def update_scene(scene_id: UUID, payload: dict = Body(...), db: Session = Depends(get_db),
                 actor: str = Depends(get_actor)):
    scene = get(db, Scene, scene_id, "场景", lock=True)
    if "name" in payload and clean(payload["name"]):
        scene.name = clean(payload["name"])[:100]
    if "description" in payload:
        scene.description = clean(payload["description"])
    if icons.valid(payload.get("icon")):
        scene.icon = payload["icon"]
    if "area_id" in payload:
        scene.area_id = get(db, Area, payload["area_id"], "场景区").id
    if "archived" in payload:
        scene.archived_at = datetime.now(timezone.utc) if payload["archived"] else None
    audit(db, "scene", scene.id, "updated", actor, changes=payload)
    db.commit()
    bus.publish("areas")
    return {"ok": True}


@router.post("/scenes/suggest-area")
def suggest_area(request: Request, payload: dict = Body(...), db: Session = Depends(get_db)):
    choices = [{"id": str(a.id), "name": a.name, "description": a.description}
               for a in db.scalars(select(Area).where(Area.archived_at.is_(None)))]
    return request.app.state.ai.suggest_area(clean(payload.get("name")), clean(payload.get("description")), choices)


@router.get("/dashboard")
def dashboard(db: Session = Depends(get_db)):
    counts = task_reads.counts(db)
    open_reviews = dict(db.execute(select(Review.status, func.count()).where(
        Review.status.in_(("pending", "on_hold"))).group_by(Review.status)).all())
    base = (Task.combo_id.is_(None), Task.archived_at.is_(None), Task.status == "published")
    claimed = db.scalar(select(func.count()).where(*base, Task.claimed_at.is_not(None), Task.completed_at.is_(None)))
    done = db.scalar(select(func.count()).where(*base, Task.completed_at.is_not(None)))
    open_tasks = list(db.scalars(select(Task).where(*base, Task.claimed_at.is_(None))))
    ctx = task_reads.Context(db, open_tasks)
    ready = sum(1 for task in open_tasks if ctx.collection(task) == "ready")
    cov = coverage.by_material(db)
    purchase = defaultdict(int)
    for entries in cov.values():
        purchase[coverage.material_status(entries)] += 1
    outstanding_units = sum((c.outstanding for entries in cov.values() for c in entries), start=0)
    return {
        "tasks": counts,
        "reviews": {"pending": open_reviews.get("pending", 0), "on_hold": open_reviews.get("on_hold", 0)},
        "collection": {"published": counts["published"], "claimed": claimed, "done": done, "ready": ready,
                       "blocked": len(open_tasks) - ready},
        "purchasing": dict(purchase) | {"outstanding_units": float(outstanding_units)},
        "materials": db.scalar(select(func.count()).where(Material.merged_into_id.is_(None),
                                                           Material.archived_at.is_(None))),
        "material_drafts": db.scalar(select(func.count()).where(MaterialDraft.resolved_at.is_(None))),
        "areas": areas(db),
    }


@router.get("/search")
def search(request: Request, q: str = "", db: Session = Depends(get_db)):
    q = q.strip()
    if not q:
        return {"tasks": [], "materials": [], "scenes": []}
    stmt = task_reads.query(db, q=q, top_level=False, sort="updated").limit(8)
    tasks = list(db.scalars(stmt))
    ctx = task_reads.Context(db, tasks)
    pattern = like(q)
    digits = q.upper().removeprefix("M")
    mat_cond = [Material.name.ilike(pattern), Material.spec.ilike(pattern), Material.mesh_path.ilike(pattern)]
    if digits.isdigit():
        mat_cond.append(Material.code == int(digits))
    materials = list(db.scalars(select(Material).where(Material.merged_into_id.is_(None), or_(*mat_cond))
                                .order_by(Material.archived_at.nulls_first(), Material.code.desc()).limit(8)))
    scenes = db.execute(select(Scene, Area).join(Area, Area.id == Scene.area_id)
                        .where(or_(Scene.name.ilike(pattern), Area.name.ilike(pattern)), Scene.archived_at.is_(None))
                        .limit(6)).all()
    from ..services import meshes as mesh_svc
    return {
        "tasks": [task_reads.summary(t, ctx) for t in tasks],
        "materials": [{"id": str(m.id), "code": material_code(m), "name": m.name, "spec": m.spec,
                       "archived": m.archived_at is not None,
                       "capture_id": mesh_svc.capture_id_from_mesh_path(request.app.state.settings, m.mesh_path)} for m in materials],
        "scenes": [{"id": str(s.id), "name": s.name, "area": {"id": str(a.id), "name": a.name}} for s, a in scenes],
    }
