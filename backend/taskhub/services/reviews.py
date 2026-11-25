"""Review queue: claim with a time-limited lease, decide, record per-material pose choices.

Rules carried over from the confirmed legacy behaviour:
- Only logged-in reviewers claim and decide; a reviewer holds at most one claim at a time.
- A claim lasts one hour and is not renewed; expired claims return to the queue.
- “待定” (on_hold) stays out of the automatic next-queue but can be opened and decided.
- Score (1–5) is optional and only saved with an approval; a rejection needs a reason.
- Approval records whether each material needs pose estimation, onto the material itself.
"""
from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from ..errors import AppError, conflict, invalid
from ..models import Account, Material, Review, Task
from . import ai_review
from . import tasks as reads
from .common import audit, clean, get, task_event


def now():
    return datetime.now(timezone.utc)


def _claim_valid(review: Review, account: Account | None = None) -> bool:
    if review.claimed_by is None or review.claim_expires_at is None or review.claim_expires_at <= now():
        return False
    return account is None or review.claimed_by == account.id


def serialize(db: Session, review: Review, account: Account | None = None, full: bool = False) -> dict:
    task = db.get(Task, review.task_id)
    claimer = db.get(Account, review.claimed_by) if _claim_valid(review) else None
    snap = review.snapshot or {}
    result = {
        "id": str(review.id),
        "task_id": str(review.task_id),
        "task_code": reads.code(task),
        "task_status": task.status,
        "task_archived": task.archived_at is not None,
        "name_zh": snap.get("name_zh", task.name_zh),
        "area": snap.get("area"),
        "scene": snap.get("scene"),
        "submitter": snap.get("submitter", task.submitter),
        "kind": snap.get("kind", task.kind),
        "status": review.status,
        "submitted_at": review.submitted_at,
        "submitted_by": review.submitted_by,
        "decided_at": review.decided_at,
        "decided_by": review.decided_by_name,
        "score": review.score,
        "comment": review.comment,
        "content_version": review.content_version,
        "stale": review.content_version != task.content_version,
        "claim": {"by": claimer.username, "mine": bool(account and claimer.id == account.id),
                  "expires_at": review.claim_expires_at} if claimer else None,
        "step_count": len(snap.get("steps", [])),
        "material_count": len(snap.get("materials", [])),
        # Shown on every queue row so reviewers can scan the AI pre-review without opening the task.
        "ai_review": ai_review.view(task),
    }
    if full:
        material_ids = [m["material_id"] for m in snap.get("materials", [])]
        current = {str(m.id): m for m in db.scalars(select(Material).where(Material.id.in_(material_ids)))} if material_ids else {}
        result["snapshot"] = snap
        result["pose_current"] = {mid: current[mid].requires_pose for mid in material_ids if mid in current}
        result["pose_choices"] = review.pose_choices
        result["history"] = review.history
    return result


def stats(db: Session) -> dict:
    open_counts = dict(db.execute(select(Review.status, func.count()).where(Review.status.in_(("pending", "on_hold")))
                                  .group_by(Review.status)).all())
    task_counts = reads.counts(db)
    return {"pending": open_counts.get("pending", 0), "on_hold": open_counts.get("on_hold", 0),
            "approved": task_counts["approved"] + task_counts["published"], "rejected": task_counts["rejected"]}


def query(db: Session, status: str = "pending", submitter: str | None = None, q: str = ""):
    stmt = select(Review).join(Task, Task.id == Review.task_id)
    if status == "decided":
        stmt = stmt.where(Review.status.in_(("approved", "rejected")))
    elif status != "all":
        stmt = stmt.where(Review.status == status)
    if submitter is not None:
        stmt = stmt.where(Task.submitter == submitter)
    if q := q.strip():
        digits = q.upper().removeprefix("T")
        stmt = stmt.where(or_(Task.name_zh.ilike(f"%{q}%"), Task.code == int(digits)) if digits.isdigit()
                          else Task.name_zh.ilike(f"%{q}%"))
    if status in ("pending", "on_hold"):
        return stmt.order_by(Review.submitted_at, Review.id)
    return stmt.order_by(func.coalesce(Review.decided_at, Review.submitted_at).desc())


def held_by(db: Session, account: Account) -> Review | None:
    return db.scalar(select(Review).where(Review.claimed_by == account.id, Review.claim_expires_at > now(),
                                          Review.status.in_(("pending", "on_hold"))))


def _take(db: Session, review: Review, account: Account, minutes: int):
    review.claimed_by = account.id
    review.claim_expires_at = now() + timedelta(minutes=minutes)


def claim_next(db: Session, account: Account, minutes: int, submitter: str | None = None,
               skip: list[str] | None = None) -> Review | None:
    current = held_by(db, account)
    if current:
        return current
    stmt = (select(Review).join(Task, Task.id == Review.task_id)
            .where(Review.status == "pending", Task.archived_at.is_(None),
                   or_(Review.claimed_by.is_(None), Review.claim_expires_at <= now()))
            .order_by(Review.submitted_at, Review.id).limit(1).with_for_update(skip_locked=True, of=Review))
    if submitter is not None:
        stmt = stmt.where(Task.submitter == submitter)
    if skip:
        stmt = stmt.where(Review.id.not_in(skip))
    review = db.scalar(stmt)
    if review:
        _take(db, review, account, minutes)
    return review


def claim(db: Session, review_id, account: Account, minutes: int) -> Review:
    review = get(db, Review, review_id, "审核记录", lock=True)
    if review.status not in ("pending", "on_hold"):
        raise invalid("该审核已结束。")
    if _claim_valid(review) and review.claimed_by != account.id:
        other = db.get(Account, review.claimed_by)
        raise AppError("claimed_by_other", f"已被 {other.username} 领取，请稍后再试。", 409)
    current = held_by(db, account)
    if current and current.id != review.id:
        current.claimed_by = current.claim_expires_at = None
    if not _claim_valid(review, account):
        _take(db, review, account, minutes)
    return review


def release(db: Session, review_id, account: Account):
    review = get(db, Review, review_id, "审核记录", lock=True)
    if review.claimed_by == account.id:
        review.claimed_by = review.claim_expires_at = None


def decide(db: Session, review_id, account: Account, payload: dict) -> Review:
    decision = payload.get("decision")
    if decision not in ("approve", "reject", "hold"):
        raise invalid("请选择通过、退回或待定。")
    review = get(db, Review, review_id, "审核记录", lock=True)
    if review.status not in ("pending", "on_hold"):
        raise conflict("该审核已被处理，请刷新。")
    if not _claim_valid(review, account):
        raise AppError("claim_required", "领取已失效，请重新领取后再提交。", 409)
    task = get(db, Task, review.task_id, "任务", lock=True)
    if task.content_version != review.content_version or task.status not in ("in_review", "on_hold"):
        raise conflict("任务内容在审核期间被修改，请重新领取最新版本。")
    comment = clean(payload.get("comment"))[:5000]
    score = payload.get("score")
    if decision == "reject" and not comment:
        raise invalid("退回时请填写原因。")
    if score is not None and (decision != "approve" or score not in (1, 2, 3, 4, 5)):
        raise invalid("评分只能在通过时填写 1～5 分。")

    poses = {str(k): bool(v) for k, v in (payload.get("poses") or {}).items()}
    material_ids = [m["material_id"] for m in (review.snapshot or {}).get("materials", [])]
    if decision == "approve":
        missing = [mid for mid in material_ids if mid not in poses]
        if missing:
            raise invalid("请为每个物料选择是否需要估计 pose。", missing=missing)
        materials = {str(m.id): m for m in db.scalars(select(Material).where(Material.id.in_(material_ids)).with_for_update())}
        conflicts = [{"material_id": mid, "name": materials[mid].name, "current": materials[mid].requires_pose,
                      "chosen": poses[mid]} for mid in material_ids
                     if mid in materials and materials[mid].requires_pose is not None
                     and materials[mid].requires_pose != poses[mid]]
        if conflicts and not payload.get("confirm_pose_override"):
            raise AppError("pose_conflict", "部分物料的 pose 设置与物料库不一致，请确认是否覆盖。", 409,
                           {"conflicts": conflicts})
        for mid in material_ids:
            m = materials.get(mid)
            if m and m.requires_pose != poses[mid]:
                audit(db, "material", m.id, "pose_set", account.username, before=m.requires_pose,
                      after=poses[mid], review_id=str(review.id))
                m.requires_pose = poses[mid]
                m.version += 1

    status = {"approve": "approved", "reject": "rejected", "hold": "on_hold"}[decision]
    review.status = status
    review.decided_by, review.decided_by_name, review.decided_at = account.id, account.username, now()
    review.score = score if decision == "approve" else None
    review.comment = comment
    review.pose_choices = poses
    review.history = [*(review.history or []), {"decision": decision, "reviewer": account.username,
                                                "decided_at": now().isoformat(), "score": score, "comment": comment}]
    review.claimed_by = review.claim_expires_at = None
    if decision == "hold":
        task.status = "on_hold"
    else:
        task.status = status
        task.score = review.score
        task.review_comment = comment
    task.version += 1
    task.updated_at = now()
    task_event(db, task.id, {"approve": "approved", "reject": "rejected", "hold": "on_hold"}[decision],
               account.username, score=score, comment=comment)
    return review
