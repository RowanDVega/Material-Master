"""Tasks: list/detail, edit, submit, publish, combos, collection claims, verdict changes."""
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Body, Depends, Query, Request
from sqlalchemy.orm import Session

from ..deps import get_actor, get_db, require_reviewer
from ..events import bus
from ..models import Account
from ..services import ai_review
from ..services import task_writes as writes
from ..services import tasks as reads

router = APIRouter(prefix="/api/tasks", tags=["tasks"])


def _done(db: Session, *topics: str):
    db.commit()
    bus.publish("tasks", *topics)


@router.get("")
def list_tasks(db: Session = Depends(get_db), q: str = "", status: list[str] = Query(default=[]),
               area_id: UUID | None = None, scene_id: UUID | None = None, kind: str | None = None,
               submitter: str | None = None, min_score: int | None = None, archived: bool = False,
               collection: str | None = None, material_id: UUID | None = None, members: bool = False,
               sort: str = "updated", page: int = 1, page_size: int = 50):
    stmt = reads.query(db, q=q, status=status, area_id=area_id, scene_id=scene_id, kind=kind, submitter=submitter,
                       min_score=min_score, archived=archived, top_level=not members, collection=collection,
                       material_id=material_id, sort=sort)
    return reads.page(db, stmt, page, page_size, collection)


@router.get("/counts")
def task_counts(db: Session = Depends(get_db), area_id: UUID | None = None):
    return reads.counts(db, area_id)


@router.get("/submitters")
def submitters(db: Session = Depends(get_db)):
    return writes.submitters(db)


@router.get("/{task_id}")
def get_task(task_id: str, db: Session = Depends(get_db)):
    return reads.detail(db, task_id)


@router.get("/{task_id}/history")
def task_history(task_id: str, db: Session = Depends(get_db)):
    return reads.history(db, task_id)


def _prereview_later(request: Request, background: BackgroundTasks, task):
    """A freshly submitted task gets an advisory AI pre-review once the response is sent."""
    if task.status == "in_review" and task.kind == "single" and request.app.state.ai.enabled \
            and (not task.ai_review or task.ai_review.get("content_version") != task.content_version):
        background.add_task(ai_review.run_in_background, request.app, task.id)


@router.post("")
def create_task(request: Request, background: BackgroundTasks, payload: dict = Body(...), db: Session = Depends(get_db),
                actor: str = Depends(get_actor)):
    task = writes.save(db, request.app.state.ai, payload, actor)
    _done(db, "reviews")
    _prereview_later(request, background, task)
    return reads.detail(db, task.id)


@router.put("/{task_id}")
def update_task(task_id: UUID, request: Request, background: BackgroundTasks, payload: dict = Body(...),
                db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    task = writes.save(db, request.app.state.ai, payload, actor, task_id)
    _done(db, "reviews", "purchasing")
    _prereview_later(request, background, task)
    return reads.detail(db, task.id)


@router.post("/submit")
def submit_many(request: Request, background: BackgroundTasks, payload: dict = Body(...), db: Session = Depends(get_db),
                actor: str = Depends(get_actor)):
    """Batch “提交审核” for selected drafts; all-or-nothing."""
    tasks = writes.submit_many(db, request.app.state.ai, payload.get("tasks", []), actor)
    _done(db, "reviews")
    for task in tasks:
        _prereview_later(request, background, task)
    return {"task_ids": [str(t.id) for t in tasks], "count": len(tasks)}


@router.post("/{task_id}/ai-review")
def run_ai_review(task_id: UUID, request: Request, db: Session = Depends(get_db)):
    """Run (or re-run) the advisory pre-review now. It never changes the task's status."""
    result = ai_review.run(db, request.app.state.ai, task_id)
    _done(db, "reviews")
    return result


@router.post("/{task_id}/withdraw")
def withdraw(task_id: UUID, payload: dict = Body(default={}), db: Session = Depends(get_db),
             actor: str = Depends(get_actor)):
    task = writes.withdraw(db, task_id, payload.get("expected_version"), actor)
    _done(db, "reviews")
    return reads.detail(db, task.id)


@router.post("/{task_id}/archive")
def archive(task_id: UUID, payload: dict = Body(default={}), db: Session = Depends(get_db),
            actor: str = Depends(get_actor)):
    task = writes.set_archived(db, task_id, payload.get("archived", True), payload.get("expected_version"), actor)
    _done(db, "reviews", "purchasing")
    return reads.detail(db, task.id)


@router.post("/{task_id}/verdict")
def change_verdict(task_id: UUID, payload: dict = Body(...), db: Session = Depends(get_db),
                   reviewer: Account = Depends(require_reviewer)):
    task = writes.change_verdict(db, task_id, payload, reviewer.username)
    _done(db, "reviews", "purchasing")
    return reads.detail(db, task.id)


@router.post("/publication")
def publication(payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    force = bool(payload.get("force", False))
    changed = writes.set_published(db, payload.get("tasks", []), payload.get("published", True), actor, force=force)
    _done(db, "reviews", "purchasing") if force else _done(db, "purchasing")
    return {"changed": [str(t.id) for t in changed], "count": len(changed)}


@router.post("/combos")
def create_combo(request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                 actor: str = Depends(get_actor)):
    combo = writes.save_combo(db, request.app.state.ai, payload, actor)
    _done(db, "purchasing")
    return reads.detail(db, combo.id)


@router.put("/combos/{combo_id}")
def update_combo(combo_id: UUID, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                 actor: str = Depends(get_actor)):
    combo = writes.save_combo(db, request.app.state.ai, payload, actor, combo_id)
    _done(db, "purchasing")
    return reads.detail(db, combo.id)


@router.post("/collection/claim")
def claim(payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    tasks = writes.claim(db, payload.get("tasks", []), payload.get("claimer", ""), actor)
    _done(db)
    return {"task_ids": [str(t.id) for t in tasks], "claimed_count": len(tasks)}


@router.post("/{task_id}/collection/release")
def release(task_id: UUID, db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    task = writes.release(db, task_id, actor)
    _done(db)
    return reads.detail(db, task.id)


@router.post("/{task_id}/collection/complete")
def complete(task_id: UUID, payload: dict = Body(default={}), db: Session = Depends(get_db),
             actor: str = Depends(get_actor)):
    task = writes.complete(db, task_id, payload.get("done", True), actor)
    _done(db)
    return reads.detail(db, task.id)
