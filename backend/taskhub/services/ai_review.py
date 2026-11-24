"""Advisory model pre-review of tasks. It only stores a score and comment; reviewers still decide."""
import logging
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Area, Material, Scene, Task, TaskMaterial, TaskStep
from .common import get

log = logging.getLogger(__name__)


def _code(task: Task) -> str:
    return f"T{task.code:04d}"


def payload(db: Session, task: Task) -> dict:
    areas = {a.id: a.name for a in db.scalars(select(Area))}
    steps = [s.text_zh for s in db.scalars(select(TaskStep).where(TaskStep.task_id == task.id).order_by(TaskStep.position))]
    materials = []
    for line in db.scalars(select(TaskMaterial).where(TaskMaterial.task_id == task.id).order_by(TaskMaterial.position)):
        m = db.get(Material, line.material_id)
        materials.append({"name": m.name, "structure": m.structure, "quantity": float(line.quantity), "unit": line.unit})
    existing = [f"{_code(t)} {areas.get(t.area_id, '')} {t.name_zh}" for t in db.scalars(
        select(Task).where(Task.status.in_(["approved", "published"]), Task.kind == "single",
                           Task.archived_at.is_(None), Task.id != task.id).order_by(Task.code))]
    scene = db.get(Scene, task.scene_id).name if task.scene_id else ""
    return {"task": {"code": _code(task), "area": areas.get(task.area_id, ""), "scene": scene, "name": task.name_zh,
                     "notes": task.notes, "steps": steps, "materials": materials},
            "existing_tasks": existing}


def run(db: Session, ai, task_id) -> dict:
    task = get(db, Task, task_id, "任务")
    result = ai.review_task(payload(db, task))
    task.ai_review = result | {"content_version": task.content_version,
                               "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    db.flush()
    return view(task)


def view(task: Task) -> dict | None:
    if not task.ai_review:
        return None
    return task.ai_review | {"stale": task.ai_review.get("content_version") != task.content_version}


def run_in_background(app, task_id):
    """After a submit: pre-review without holding up the request. Failures only log."""
    from ..events import bus
    try:
        with app.state.db.session() as db:
            task = db.get(Task, task_id)
            if task is None or task.kind != "single" or task.status != "in_review":
                return
            run(db, app.state.ai, task_id)
        bus.publish("tasks", "reviews")
    except Exception as exc:  # noqa: BLE001 — advisory only
        log.warning("AI pre-review of %s failed: %s", task_id, exc)
