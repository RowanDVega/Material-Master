"""Changing tasks: editing, submitting for review, publishing, combos, collection claims.

Lifecycle (one status column):
    draft ──submit──▶ in_review ──decide──▶ approved ──publish──▶ published
      ▲                 │  ▲                   ▲  │                  │
      └──save/withdraw──┘  └─ on_hold ◀────────┘  └───unpublish──────┘
                        └──▶ rejected ──edit──▶ draft
Editing an approved/published task keeps it approved (confirmed rule); a content change takes a
published task back to approved so it is re-published deliberately.
"""
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from uuid import UUID

from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from ..enums import DEFAULT_UNIT
from ..errors import AppError, conflict, invalid
from ..models import Area, Material, Review, Scene, Task, TaskMaterial, TaskStep
from . import tasks as reads
from .ai import AI
from .common import check_version, clean, get, task_event

MAX_STEPS = 200
MAX_MATERIALS = 300


def now():
    return datetime.now(timezone.utc)


# ── content helpers ───────────────────────────────────────────────────────────

def _parse_materials(db: Session, items: list[dict]) -> list[dict]:
    result, seen = [], set()
    for item in items[:MAX_MATERIALS]:
        try:
            material_id = UUID(str(item["material_id"]))
            quantity = Decimal(str(item.get("quantity", 1)))
        except (KeyError, ValueError, InvalidOperation):
            raise invalid("物料或数量格式不正确。") from None
        if quantity <= 0 or quantity > Decimal("999999"):
            raise invalid("物料数量必须大于 0。")
        material = get(db, Material, material_id, "物料")
        if material.merged_into_id:
            material = get(db, Material, material.merged_into_id, "物料")
        unit = clean(item.get("unit")) or DEFAULT_UNIT
        if material.id in seen:
            raise invalid(f"物料「{material.name}」重复添加，请合并为一行并修改数量。")
        seen.add(material.id)
        result.append({"material_id": material.id, "quantity": quantity, "unit": unit[:20],
                       "note": clean(item.get("note"))[:2000], "reuse": bool(item.get("reuse"))})
    return result


def _content_key(name_zh, name_en, notes, steps, materials) -> tuple:
    return (name_zh, name_en, notes, tuple((s["text_zh"], s["text_en"]) for s in steps),
            tuple(sorted((str(m["material_id"]), str(Decimal(m["quantity"]).normalize()), m["unit"], m["reuse"])
                         for m in materials)))


def _current_content(db: Session, task: Task) -> tuple:
    steps = [{"text_zh": s.text_zh, "text_en": s.text_en}
             for s in db.scalars(select(TaskStep).where(TaskStep.task_id == task.id).order_by(TaskStep.position))]
    materials = [{"material_id": m.material_id, "quantity": m.quantity, "unit": m.unit, "reuse": m.reuse}
                 for m in db.scalars(select(TaskMaterial).where(TaskMaterial.task_id == task.id))]
    return _content_key(task.name_zh, task.name_en, task.notes, steps, materials)


def _write_content(db: Session, task: Task, steps: list[dict], materials: list[dict]):
    db.execute(delete(TaskStep).where(TaskStep.task_id == task.id))
    db.execute(delete(TaskMaterial).where(TaskMaterial.task_id == task.id))
    db.flush()
    for i, s in enumerate(steps):
        db.add(TaskStep(task_id=task.id, position=i, text_zh=s["text_zh"], text_en=s["text_en"]))
    for i, m in enumerate(materials):
        db.add(TaskMaterial(task_id=task.id, position=i, **m))


def _place(db: Session, area_id, scene_id) -> tuple[UUID, UUID | None]:
    area = get(db, Area, area_id, "场景区")
    if area.archived_at:
        raise invalid("该场景区已归档。")
    if scene_id:
        scene = get(db, Scene, scene_id, "场景")
        if scene.area_id != area.id:
            raise invalid("所选场景不属于该场景区。")
        return area.id, scene.id
    return area.id, None


def snapshot(db: Session, task: Task) -> dict:
    """The immutable copy a reviewer sees."""
    detail = reads.detail(db, task.id)
    return {k: detail[k] for k in ("code", "kind", "name_zh", "name_en", "notes", "area", "scene", "submitter",
                                   "steps", "materials", "content_version")} | {"members": [
        {"id": m["id"], "code": m["code"], "name_zh": m["name_zh"]} for m in detail.get("members", [])]}


def translate_missing(ai: AI, name_zh: str, name_en: str, steps: list[dict]) -> tuple[str, list[dict]]:
    fields = {}
    if not name_en:
        fields["name"] = name_zh
    for i, s in enumerate(steps):
        if not s["text_en"]:
            fields[f"step{i}"] = s["text_zh"]
    if not fields:
        return name_en, steps
    out = ai.translate(fields)
    steps = [s | ({"text_en": out[f"step{i}"]} if f"step{i}" in out else {}) for i, s in enumerate(steps)]
    return out.get("name", name_en), steps


# ── reviews bookkeeping ───────────────────────────────────────────────────────

def open_review(db: Session, task: Task) -> Review | None:
    return db.scalar(select(Review).where(Review.task_id == task.id, Review.status.in_(("pending", "on_hold")))
                     .with_for_update())


def close_open_review(db: Session, task: Task, status: str):
    review = open_review(db, task)
    if review:
        review.status = status
        review.claimed_by = None
        review.claim_expires_at = None


def start_review(db: Session, task: Task, actor: str):
    close_open_review(db, task, "superseded")
    db.flush()
    db.add(Review(task_id=task.id, content_version=task.content_version, snapshot=snapshot(db, task),
                  status="pending", submitted_by=actor))
    task.status = "in_review"


# ── save ──────────────────────────────────────────────────────────────────────

def save(db: Session, ai: AI, payload: dict, actor: str, task_id: UUID | None = None) -> Task:
    """Create or edit a single task. payload["action"] is "save" (draft) or "submit"."""
    action = payload.get("action", "save")
    if action not in ("save", "submit"):
        raise invalid("未知操作。")
    request_id = payload.get("request_id")
    if task_id is None and request_id:
        existing = db.scalar(select(Task).where(Task.request_id == UUID(str(request_id))))
        if existing:
            return existing  # a retried create
    name_zh = clean(payload.get("name_zh"))[:300]
    name_en = clean(payload.get("name_en"))[:300]
    notes = clean(payload.get("notes"))[:20000]
    steps = [{"text_zh": clean(s.get("text_zh")), "text_en": clean(s.get("text_en"))}
             for s in payload.get("steps", [])[:MAX_STEPS]]
    steps = [s for s in steps if s["text_zh"] or s["text_en"]]
    materials = _parse_materials(db, payload.get("materials", []))
    area_id, scene_id = _place(db, payload.get("area_id"), payload.get("scene_id"))

    task = get(db, Task, task_id, "任务", lock=True) if task_id else None
    if task:
        check_version(task, payload.get("expected_version"))
        if task.kind != "single":
            raise invalid("组合任务请在组合编辑中修改。")
        if task.archived_at:
            raise invalid("任务已归档，请先恢复。")
    keeps_approval = task is not None and task.status in ("approved", "published")
    if action == "submit" or keeps_approval:
        if not name_zh:
            raise invalid("请填写任务中文名称。")
        if not steps:
            raise invalid("请至少填写一个步骤。")
        if any(not s["text_zh"] for s in steps):
            raise invalid("每个步骤都需要中文内容。")
        name_en, steps = translate_missing(ai, name_zh, name_en, steps)
    elif not name_zh and not name_en:
        raise invalid("请至少填写任务名称。")

    is_new = task is None
    if is_new:
        task = Task(kind="single", status="draft", area_id=area_id, scene_id=scene_id,
                    request_id=UUID(str(request_id)) if request_id else None)
        db.add(task)
        db.flush()
        content_changed = True
        task_event(db, task.id, "created", actor)
    else:
        content_changed = _current_content(db, task) != _content_key(name_zh, name_en, notes, steps, materials)
    task.name_zh, task.name_en, task.notes = name_zh, name_en, notes
    task.area_id, task.scene_id = area_id, scene_id
    task.submitter = clean(payload.get("submitter"))[:100] or task.submitter or actor
    if content_changed:
        _write_content(db, task, steps, materials)
    if not is_new:
        task.version += 1
        if content_changed:
            task.content_version += 1
    task.updated_at = now()
    db.flush()

    if keeps_approval:
        if content_changed:
            task_event(db, task.id, "edited_after_approval", actor, content_version=task.content_version)
            if task.status == "published":
                task.status = "approved"
                task_event(db, task.id, "unpublished", actor, reason="内容修改后需重新发布")
            touch_combo(db, task, actor)
    elif action == "submit":
        if content_changed or task.status not in ("in_review", "on_hold"):
            start_review(db, task, actor)
            task_event(db, task.id, "submitted", actor, content_version=task.content_version)
    else:
        if task.status in ("in_review", "on_hold", "rejected"):
            close_open_review(db, task, "withdrawn")
            task.status = "draft"
            task_event(db, task.id, "withdrawn", actor)
    db.flush()
    return task


def submit_many(db: Session, ai: AI, items: list[dict], actor: str) -> list[Task]:
    """Submit selected drafts for review, as if each were opened and “提交审核” clicked unchanged.

    All-or-nothing: any outdated or unsubmittable item rejects the whole batch. Tasks already in
    review are skipped. Missing English is translated in parallel before anything is written.
    """
    if not items:
        raise invalid("请先选择任务。")
    tasks, seen = [], set()
    for item in items:
        task = get(db, Task, item.get("task_id"), "任务", lock=True)
        if task.id in seen:
            continue
        seen.add(task.id)
        if item.get("expected_version") is not None and task.version != item["expected_version"]:
            raise conflict(f"任务 {reads.code(task)} 已被修改，请刷新后核对再操作。", task_id=str(task.id))
        if task.status in ("in_review", "on_hold"):
            continue
        if task.kind != "single" or task.archived_at or task.status != "draft":
            raise invalid(f"任务 {reads.code(task)} 不是可提交的草稿。", task_id=str(task.id))
        tasks.append(task)
    payloads = []
    for task in tasks:
        steps = [{"text_zh": s.text_zh, "text_en": s.text_en}
                 for s in db.scalars(select(TaskStep).where(TaskStep.task_id == task.id).order_by(TaskStep.position))]
        steps = [s for s in steps if s["text_zh"] or s["text_en"]]
        if not task.name_zh or not steps or any(not s["text_zh"] for s in steps):
            raise invalid(f"任务 {reads.code(task)} 缺少中文名称或步骤，请单独编辑后提交。", task_id=str(task.id))
        materials = [{"material_id": m.material_id, "quantity": m.quantity, "unit": m.unit, "note": m.note, "reuse": m.reuse}
                     for m in db.scalars(select(TaskMaterial).where(TaskMaterial.task_id == task.id)
                                         .order_by(TaskMaterial.position))]
        payloads.append({"action": "submit", "expected_version": task.version, "name_zh": task.name_zh,
                         "name_en": task.name_en, "notes": task.notes, "submitter": task.submitter,
                         "area_id": str(task.area_id), "scene_id": str(task.scene_id) if task.scene_id else None,
                         "steps": steps, "materials": materials})
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=4) as pool:
        translated = list(pool.map(lambda p: translate_missing(ai, p["name_zh"], p["name_en"], p["steps"]), payloads))
    for task, payload, (name_en, steps) in zip(tasks, payloads, translated):
        save(db, ai, payload | {"name_en": name_en, "steps": steps}, actor, task.id)
    return tasks


def touch_combo(db: Session, member: Task, actor: str):
    """A member changed: the combo's content changed too."""
    if not member.combo_id:
        return
    combo = get(db, Task, member.combo_id, "组合任务", lock=True)
    combo.content_version += 1
    combo.version += 1
    combo.updated_at = now()
    if combo.status == "published":
        combo.status = "approved"
        task_event(db, combo.id, "unpublished", actor, reason=f"成员 {reads.code(member)} 已修改")


def withdraw(db: Session, task_id, expected_version: int | None, actor: str) -> Task:
    task = get(db, Task, task_id, "任务", lock=True)
    check_version(task, expected_version)
    if task.status not in ("in_review", "on_hold"):
        raise invalid("只有审核中的任务可以撤回。")
    close_open_review(db, task, "withdrawn")
    task.status = "draft"
    task.version += 1
    task_event(db, task.id, "withdrawn", actor)
    return task


# ── verdict changes on approved tasks (reviewer only) ─────────────────────────

def change_verdict(db: Session, task_id, payload: dict, reviewer_name: str) -> Task:
    task = get(db, Task, task_id, "任务", lock=True)
    check_version(task, payload.get("expected_version"))
    if task.status not in ("approved", "published"):
        raise invalid("只有已通过的任务可以修改评分或改为退回。")
    reject_reason = clean(payload.get("reject_reason"))
    if reject_reason:
        _reject(db, task, reject_reason, reviewer_name)
    elif "score" in payload:
        score = payload["score"]
        if score is not None and score not in (1, 2, 3, 4, 5):
            raise invalid("评分必须是 1～5 的整数。")
        before, task.score = task.score, score
        task_event(db, task.id, "score_changed", reviewer_name, before=before, after=score)
    task.version += 1
    task.updated_at = now()
    return task


def _reject(db: Session, task: Task, reason: str, actor: str):
    was_published = task.status == "published"
    task.status, task.score, task.review_comment = "rejected", None, reason
    task_event(db, task.id, "rejected_after_approval", actor, reason=reason, was_published=was_published)
    if task.combo_id:
        combo = get(db, Task, task.combo_id, "组合任务", lock=True)
        if combo.status in ("approved", "published"):
            combo.status, combo.score = "rejected", None
            combo.review_comment = f"成员 {reads.code(task)} 被退回：{reason}"
            combo.version += 1
            task_event(db, combo.id, "rejected_after_approval", actor, reason=combo.review_comment)


# ── archive ───────────────────────────────────────────────────────────────────

def set_archived(db: Session, task_id, archived: bool, expected_version: int | None, actor: str) -> Task:
    task = get(db, Task, task_id, "任务", lock=True)
    check_version(task, expected_version)
    if archived:
        if task.combo_id:
            raise invalid("该任务属于组合任务，请先从组合中移出。")
        if task.archived_at:
            return task
        task.archived_at = now()
        if task.status == "published":
            task.status = "approved"
            task_event(db, task.id, "unpublished", actor, reason="归档")
        if task.status in ("in_review", "on_hold"):
            close_open_review(db, task, "withdrawn")
            task.status = "draft"
        task_event(db, task.id, "archived", actor)
    else:
        task.archived_at = None
        task_event(db, task.id, "restored", actor)
    task.version += 1
    return task


# ── publishing ────────────────────────────────────────────────────────────────

def set_published(db: Session, items: list[dict], publish: bool, actor: str, force: bool = False) -> list[Task]:
    """All-or-nothing: any invalid or outdated item rejects the whole batch."""
    if not items:
        raise invalid("请先选择任务。")
    changed = []
    for item in items:
        task = get(db, Task, item.get("task_id"), "任务", lock=True)
        if item.get("expected_version") is not None and task.version != item["expected_version"]:
            raise conflict(f"任务 {reads.code(task)} 已被修改，请刷新后核对再操作。", task_id=str(task.id))
        if publish:
            if task.status == "published":
                continue
            if not force:
                if task.status != "approved" or task.archived_at or task.combo_id:
                    raise invalid(f"任务 {reads.code(task)} 不是可发布的已通过任务。", task_id=str(task.id))
                if task.kind == "combo":
                    members = list(db.scalars(select(Task).where(Task.combo_id == task.id)))
                    if not members or any(m.status != "approved" for m in members):
                        raise invalid(f"组合 {reads.code(task)} 的成员并非全部已通过。")
                task.status = "published"
                task_event(db, task.id, "published", actor)
            else:
                if task.combo_id:
                    raise invalid(f"任务 {reads.code(task)} 属于组合任务，不能单独发布。", task_id=str(task.id))
                if task.kind == "combo":
                    members = list(db.scalars(select(Task).where(Task.combo_id == task.id).with_for_update()))
                    if not members:
                        raise invalid(f"组合 {reads.code(task)} 没有成员任务。", task_id=str(task.id))
                    for m in members:
                        if m.status in ("in_review", "on_hold"):
                            close_open_review(db, m, "withdrawn")
                        if m.status != "approved" or m.archived_at:
                            m.status = "approved"
                            m.archived_at = None
                            m.version += 1
                            m.updated_at = now()
                if task.archived_at:
                    task.archived_at = None
                    task_event(db, task.id, "restored", actor, reason="一键发布")
                if task.status in ("in_review", "on_hold"):
                    close_open_review(db, task, "withdrawn")
                prev_status = task.status
                task.status = "published"
                task_event(db, task.id, "published", actor, force=True, previous_status=prev_status, reason="一键发布")
        else:
            if task.status != "published":
                continue
            task.status = "approved"
            task_event(db, task.id, "unpublished", actor, reason="手动撤回发布")
        task.version += 1
        task.updated_at = now()
        changed.append(task)
    return changed


# ── combos ────────────────────────────────────────────────────────────────────

def save_combo(db: Session, ai: AI, payload: dict, actor: str, combo_id: UUID | None = None) -> Task:
    name_zh = clean(payload.get("name_zh"))[:300]
    if not name_zh:
        raise invalid("请填写组合任务名称。")
    name_en = clean(payload.get("name_en"))[:300] or (ai.translate({"name": name_zh})["name"] if ai.enabled else "")
    area_id, scene_id = _place(db, payload.get("area_id"), payload.get("scene_id"))
    combo = get(db, Task, combo_id, "组合任务", lock=True) if combo_id else None
    if combo:
        check_version(combo, payload.get("expected_version"))
        if combo.kind != "combo":
            raise invalid("这不是组合任务。")
    entries = payload.get("members", [])
    minimum = 2 if combo is None else 1
    if len(entries) < minimum:
        raise invalid(f"组合任务至少需要 {minimum} 个成员。")
    members = []
    for entry in entries:
        member = get(db, Task, entry.get("task_id"), "任务", lock=True)
        if entry.get("expected_version") is not None and member.version != entry["expected_version"]:
            raise conflict(f"任务 {reads.code(member)} 已被修改，请刷新后重试。")
        if member.kind != "single" or member.archived_at:
            raise invalid(f"{reads.code(member)} 不能加入组合。")
        if member.combo_id and member.combo_id != (combo.id if combo else None):
            raise invalid(f"{reads.code(member)} 已属于另一个组合。")
        if member.status not in ("approved", "published"):
            raise invalid(f"{reads.code(member)} 尚未审核通过。")
        members.append(member)
    if len({m.id for m in members}) != len(members):
        raise invalid("同一任务不能重复加入。")

    if combo is None:
        combo = Task(kind="combo", status="approved", area_id=area_id, scene_id=scene_id, submitter=actor)
        db.add(combo)
        db.flush()
        task_event(db, combo.id, "created", actor, members=[reads.code(m) for m in members])
        old_ids = []
        structure_changed = True
    else:
        old_ids = [t.id for t in db.scalars(select(Task).where(Task.combo_id == combo.id).order_by(Task.combo_position))]
        structure_changed = old_ids != [m.id for m in members]
    combo.name_zh, combo.name_en = name_zh, name_en
    combo.notes = clean(payload.get("notes"))[:20000]
    combo.area_id, combo.scene_id = area_id, scene_id
    if structure_changed:
        db.execute(update(Task).where(Task.combo_id == combo.id).values(combo_id=None, combo_position=None))
        db.flush()
        for position, member in enumerate(members):
            if member.status == "published":
                member.status = "approved"
                task_event(db, member.id, "unpublished", actor, reason=f"并入组合 {reads.code(combo)}")
            member.combo_id, member.combo_position = combo.id, position
            member.version += 1
        removed = set(old_ids) - {m.id for m in members}
        for task_id in removed:
            task_event(db, task_id, "left_combo", actor, combo=reads.code(combo))
        if old_ids:
            combo.content_version += 1
            if combo.status == "published":
                combo.status = "approved"
                task_event(db, combo.id, "unpublished", actor, reason="组合成员变化")
    combo.version += 1
    combo.updated_at = now()
    db.flush()
    return combo


# ── collection (采集领取) ─────────────────────────────────────────────────────

def claim(db: Session, items: list[dict], claimer: str, actor: str) -> list[Task]:
    claimer = clean(claimer)[:100]
    if not claimer:
        raise invalid("请填写领取人。")
    tasks = []
    for item in items:
        task = get(db, Task, item.get("task_id"), "任务", lock=True)
        if item.get("expected_version") is not None and task.version != item["expected_version"]:
            raise conflict(f"任务 {reads.code(task)} 已被修改，请刷新后重试。", task_id=str(task.id))
        tasks.append(task)
    ctx = reads.Context(db, tasks)
    for task in tasks:
        state = ctx.collection(task)
        if state != "ready":
            reason = {"claimed": "已被领取", "done": "已完成", "blocked": "物料未备齐", "none": "未发布"}[state]
            raise AppError("not_claimable", f"任务 {reads.code(task)} {reason}，不能领取。", 409,
                           {"task_id": str(task.id), "state": state})
    for task in tasks:
        task.claimed_by, task.claimed_at, task.completed_at = claimer, now(), None
        task.version += 1
        task_event(db, task.id, "claimed", actor or claimer, claimer=claimer)
    return tasks


def release(db: Session, task_id, actor: str) -> Task:
    task = get(db, Task, task_id, "任务", lock=True)
    if not task.claimed_at:
        raise invalid("任务未被领取。")
    task_event(db, task.id, "released", actor, claimer=task.claimed_by)
    task.claimed_by, task.claimed_at, task.completed_at = "", None, None
    task.version += 1
    return task


def complete(db: Session, task_id, done: bool, actor: str) -> Task:
    task = get(db, Task, task_id, "任务", lock=True)
    if not task.claimed_at:
        raise invalid("请先领取任务。")
    task.completed_at = now() if done else None
    task.version += 1
    task_event(db, task.id, "completed" if done else "reopened", actor)
    return task


def submitters(db: Session) -> list[str]:
    return [s for s in db.scalars(select(Task.submitter).where(Task.submitter != "").group_by(Task.submitter)
                                  .order_by(func.count().desc()))]
