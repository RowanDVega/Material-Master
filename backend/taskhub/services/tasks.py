"""Reading tasks: lists with filters, details, readiness for collection."""
from collections import defaultdict
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from ..enums import TASK_STATUSES
from ..models import Area, Material, Review, Scene, StoredFile, Task, TaskEvent, TaskMaterial, TaskStep
from . import ai_review, coverage
from .common import get, like, num


def code(task: Task) -> str:
    return f"T{task.code:04d}"


def material_code(material: Material) -> str:
    return f"M{material.code:04d}"


class Context:
    """Batch-loaded lookups so that serialising a page of tasks costs a handful of queries."""

    def __init__(self, db: Session, tasks: list[Task]):
        self.db = db
        ids = {t.id for t in tasks}
        combo_ids = {t.id for t in tasks if t.kind == "combo"} | {t.combo_id for t in tasks if t.combo_id}
        self.areas = {a.id: a for a in db.scalars(select(Area))}
        self.scenes = {s.id: s for s in db.scalars(select(Scene))}
        self.members: dict[UUID, list[Task]] = defaultdict(list)
        if combo_ids:
            for t in db.scalars(select(Task).where(Task.combo_id.in_(combo_ids)).order_by(Task.combo_position)):
                self.members[t.combo_id].append(t)
        self.combos = {t.id: t for t in db.scalars(select(Task).where(Task.id.in_(combo_ids)))} if combo_ids else {}
        all_ids = ids | {m.id for ms in self.members.values() for m in ms}
        self.lines: dict[UUID, list[TaskMaterial]] = defaultdict(list)
        self.steps: dict[UUID, int] = defaultdict(int)
        if all_ids:
            for line in db.scalars(select(TaskMaterial).where(TaskMaterial.task_id.in_(all_ids)).order_by(TaskMaterial.position)):
                self.lines[line.task_id].append(line)
            for task_id, n in db.execute(select(TaskStep.task_id, func.count()).where(TaskStep.task_id.in_(all_ids)).group_by(TaskStep.task_id)):
                self.steps[task_id] = n
        material_ids = {line.material_id for ls in self.lines.values() for line in ls}
        self.materials = {m.id: m for m in db.scalars(select(Material).where(Material.id.in_(material_ids)))} if material_ids else {}
        self.coverage = coverage.by_material(db, material_ids) if material_ids else {}

    def task_lines(self, task: Task) -> list[TaskMaterial]:
        if task.kind == "combo":
            return [line for member in self.members.get(task.id, []) for line in self.lines.get(member.id, [])]
        return self.lines.get(task.id, [])

    def issues(self, task: Task) -> list[dict]:
        """Material problems that block collection, worst first."""
        found = []
        for line in self.task_lines(task):
            m = self.materials.get(line.material_id)
            if m is None:
                continue
            label = f"{m.name}（{material_code(m)}）"
            if m.archived_at:
                found.append({"level": "error", "material_id": str(m.id), "text": f"{label} 已归档"})
            elif m.unsuitable:
                found.append({"level": "error", "material_id": str(m.id), "text": f"{label} 不适用：{m.unsuitable_reason or '需更换'}"})
            elif line.reuse:
                continue
            else:
                status = coverage.material_status(self.coverage.get(m.id))
                if status in ("pending", "partial"):
                    found.append({"level": "warn", "material_id": str(m.id),
                                  "text": f"{label} {coverage.STATUS_LABELS[status]}"})
        return found

    def collection(self, task: Task) -> str:
        if task.status != "published" or task.combo_id or task.archived_at:
            return "none"
        if task.completed_at:
            return "done"
        if task.claimed_at:
            return "claimed"
        return "blocked" if self.issues(task) else "ready"


def summary(task: Task, ctx: Context) -> dict:
    area = ctx.areas.get(task.area_id)
    scene = ctx.scenes.get(task.scene_id) if task.scene_id else None
    combo = ctx.combos.get(task.combo_id) if task.combo_id else None
    lines = ctx.task_lines(task)
    members = ctx.members.get(task.id, []) if task.kind == "combo" else []
    issues = ctx.issues(task)
    return {
        "id": str(task.id),
        "code": code(task),
        "kind": task.kind,
        "name_zh": task.name_zh,
        "name_en": task.name_en,
        "area": {"id": str(area.id), "name": area.name} if area else None,
        "scene": {"id": str(scene.id), "name": scene.name} if scene else None,
        "submitter": task.submitter,
        "status": task.status,
        "status_label": TASK_STATUSES[task.status],
        "score": task.score,
        "review_comment": task.review_comment,
        "step_count": sum(ctx.steps.get(m.id, 0) for m in members) if members else ctx.steps.get(task.id, 0),
        "material_count": len({line.material_id for line in lines}),
        "member_count": len(members),
        "combo": {"id": str(combo.id), "code": code(combo), "name_zh": combo.name_zh} if combo else None,
        "collection": ctx.collection(task),
        "issues": issues,
        "claimed_by": task.claimed_by,
        "claimed_at": task.claimed_at,
        "completed_at": task.completed_at,
        "has_video": bool(task.video_path),
        "archived": task.archived_at is not None,
        "version": task.version,
        "content_version": task.content_version,
        "created_at": task.created_at,
        "updated_at": task.updated_at,
    }


def steps_of(db: Session, task: Task) -> list[dict]:
    if task.kind == "combo":
        result = []
        for member in db.scalars(select(Task).where(Task.combo_id == task.id).order_by(Task.combo_position)):
            for s in db.scalars(select(TaskStep).where(TaskStep.task_id == member.id).order_by(TaskStep.position)):
                result.append({"text_zh": s.text_zh, "text_en": s.text_en, "member_id": str(member.id),
                               "member_code": code(member)})
        return result
    return [{"text_zh": s.text_zh, "text_en": s.text_en}
            for s in db.scalars(select(TaskStep).where(TaskStep.task_id == task.id).order_by(TaskStep.position))]


def material_lines(task: Task, ctx: Context) -> list[dict]:
    """Task materials with purchase status. A combo adds up a material across members (units are
    labels only, so 件 and 条 of one material add up too; the first line's unit is shown)."""
    merged: dict[tuple, dict] = {}
    for line in ctx.task_lines(task):
        m = ctx.materials[line.material_id]
        key = line.material_id
        if key in merged:
            merged[key]["quantity"] += num(line.quantity)
            continue
        merged[key] = {
            "material_id": str(m.id), "code": material_code(m), "name": m.name, "category": m.category,
            "structure": m.structure, "spec": m.spec, "requires_pose": m.requires_pose,
            "quantity": num(line.quantity), "unit": line.unit, "note": line.note, "reuse": line.reuse,
            "archived": m.archived_at is not None, "unsuitable": m.unsuitable,
            "purchase_status": "reuse" if line.reuse else coverage.material_status(ctx.coverage.get(m.id)),
        }
    return list(merged.values())


def detail(db: Session, task_id) -> dict:
    task = get(db, Task, task_id, "任务")
    ctx = Context(db, [task])
    result = summary(task, ctx)
    result.update(
        notes=task.notes,
        video_path=task.video_path,
        steps=steps_of(db, task),
        materials=material_lines(task, ctx),
        members=[summary(m, ctx) for m in ctx.members.get(task.id, [])] if task.kind == "combo" else [],
        video=_video(db, task),
        request_id=str(task.request_id) if task.request_id else None,
        ai_review=ai_review.view(task),
    )
    return result


def _video(db: Session, task: Task) -> dict | None:
    f = db.scalar(select(StoredFile).where(StoredFile.task_id == task.id, StoredFile.kind == "video",
                                           StoredFile.deleted_at.is_(None)).order_by(StoredFile.created_at.desc()))
    if f:
        return {"id": str(f.id), "name": f.original_name, "size": f.size, "url": f"/api/files/{f.id}"}
    return None


def history(db: Session, task_id) -> list[dict]:
    task = get(db, Task, task_id, "任务")
    items = []
    for r in db.scalars(select(Review).where(Review.task_id == task.id).order_by(Review.submitted_at)):
        items.append({"type": "review", "id": str(r.id), "at": r.decided_at or r.submitted_at, "status": r.status,
                      "reviewer": r.decided_by_name, "score": r.score, "comment": r.comment,
                      "submitted_at": r.submitted_at, "content_version": r.content_version})
    for e in db.scalars(select(TaskEvent).where(TaskEvent.task_id == task.id,
                                                TaskEvent.kind.not_in(("approved", "rejected", "on_hold")))):
        items.append({"type": "event", "kind": e.kind, "at": e.created_at, "actor": e.actor, "data": e.data})
    items.sort(key=lambda x: x["at"], reverse=True)
    return items


def query(db: Session, *, q: str = "", status: list[str] | None = None, area_id: UUID | None = None,
          scene_id: UUID | None = None, kind: str | None = None, submitter: str | None = None,
          min_score: int | None = None, archived: bool = False, top_level: bool = True,
          collection: str | None = None, material_id: UUID | None = None, sort: str = "updated"):
    stmt = select(Task)
    if top_level:
        stmt = stmt.where(Task.combo_id.is_(None))
    stmt = stmt.where(Task.archived_at.is_not(None) if archived else Task.archived_at.is_(None))
    if status:
        stmt = stmt.where(Task.status.in_(status))
    if area_id:
        stmt = stmt.where(Task.area_id == area_id)
    if scene_id:
        stmt = stmt.where(Task.scene_id == scene_id)
    if kind in ("single", "combo"):
        stmt = stmt.where(Task.kind == kind)
    if submitter is not None:
        stmt = stmt.where(Task.submitter == submitter)
    if min_score:
        stmt = stmt.where(Task.score >= min_score)
    if material_id:
        direct = select(TaskMaterial.task_id).where(TaskMaterial.material_id == material_id)
        stmt = stmt.where(or_(Task.id.in_(direct), Task.id.in_(select(Task.combo_id).where(Task.id.in_(direct)))))
    if collection == "claimed":
        stmt = stmt.where(Task.status == "published", Task.claimed_at.is_not(None), Task.completed_at.is_(None))
    elif collection == "done":
        stmt = stmt.where(Task.completed_at.is_not(None))
    elif collection in ("ready", "blocked", "open"):
        stmt = stmt.where(Task.status == "published", Task.claimed_at.is_(None))
    if q := q.strip():
        pattern = like(q)
        conditions = [Task.name_zh.ilike(pattern), Task.name_en.ilike(pattern), Task.submitter.ilike(pattern),
                      Task.id.in_(select(TaskStep.task_id).where(TaskStep.text_zh.ilike(pattern)))]
        digits = q.upper().removeprefix("T")
        if digits.isdigit():
            conditions.append(Task.code == int(digits))
        try:
            conditions.append(Task.id == UUID(q))
        except ValueError:
            pass
        stmt = stmt.where(or_(*conditions))
    order = {
        "updated": (Task.updated_at.desc(), Task.code.desc()),
        "created": (Task.created_at.desc(), Task.code.desc()),
        "code": (Task.code,),
        "score": (Task.score.desc().nulls_last(), Task.code),
        "name": (Task.name_zh, Task.code),
    }.get(sort, (Task.updated_at.desc(),))
    return stmt.order_by(*order)


def page(db: Session, stmt, page: int, page_size: int, collection: str | None = None) -> dict:
    page = max(page, 1)
    page_size = min(max(page_size, 1), 200)
    if collection in ("ready", "blocked"):
        # Readiness depends on derived purchase coverage, so filter after loading the candidates.
        tasks = list(db.scalars(stmt))
        ctx = Context(db, tasks)
        tasks = [t for t in tasks if ctx.collection(t) == collection]
        total = len(tasks)
        chosen = tasks[(page - 1) * page_size: page * page_size]
    else:
        total = db.scalar(select(func.count()).select_from(stmt.order_by(None).subquery()))
        chosen = list(db.scalars(stmt.offset((page - 1) * page_size).limit(page_size)))
        ctx = Context(db, chosen)
    return {"items": [summary(t, ctx) for t in chosen], "total": total, "page": page, "page_size": page_size}


def counts(db: Session, area_id: UUID | None = None) -> dict:
    stmt = select(Task.status, func.count()).where(Task.combo_id.is_(None), Task.archived_at.is_(None))
    if area_id:
        stmt = stmt.where(Task.area_id == area_id)
    by_status = dict(db.execute(stmt.group_by(Task.status)).all())
    return {s: by_status.get(s, 0) for s in TASK_STATUSES}
