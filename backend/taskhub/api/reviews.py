"""Review queue for logged-in reviewers."""
from fastapi import APIRouter, Body, Depends, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..deps import current_account, get_db, require_reviewer
from ..events import bus
from ..models import Account
from ..services import reviews as svc

router = APIRouter(prefix="/api/reviews", tags=["reviews"])


@router.get("/stats")
def stats(db: Session = Depends(get_db)):
    return svc.stats(db)


@router.get("")
def list_reviews(db: Session = Depends(get_db), account: Account | None = Depends(current_account),
                 status: str = "pending", submitter: str | None = None, q: str = "", page: int = 1,
                 page_size: int = 50):
    stmt = svc.query(db, status, submitter, q)
    page, page_size = max(page, 1), min(max(page_size, 1), 200)
    total = db.scalar(select(func.count()).select_from(stmt.order_by(None).subquery()))
    rows = db.scalars(stmt.offset((page - 1) * page_size).limit(page_size))
    return {"items": [svc.serialize(db, r, account) for r in rows], "total": total, "page": page,
            "page_size": page_size}


@router.get("/mine")
def mine(db: Session = Depends(get_db), account: Account = Depends(require_reviewer)):
    review = svc.held_by(db, account)
    return {"review": svc.serialize(db, review, account, full=True) if review else None}


@router.get("/{review_id}")
def get_review(review_id: str, db: Session = Depends(get_db), account: Account | None = Depends(current_account)):
    return svc.serialize(db, svc.get(db, svc.Review, review_id, "审核记录"), account, full=True)


@router.post("/next")
def claim_next(request: Request, payload: dict = Body(default={}), db: Session = Depends(get_db),
               account: Account = Depends(require_reviewer)):
    review = svc.claim_next(db, account, request.app.state.settings.review_claim_minutes,
                            payload.get("submitter"), payload.get("skip"))
    db.commit()
    bus.publish("reviews")
    return {"review": svc.serialize(db, review, account, full=True) if review else None}


@router.post("/{review_id}/claim")
def claim(review_id: str, request: Request, db: Session = Depends(get_db),
          account: Account = Depends(require_reviewer)):
    review = svc.claim(db, review_id, account, request.app.state.settings.review_claim_minutes)
    db.commit()
    bus.publish("reviews")
    return {"review": svc.serialize(db, review, account, full=True)}


@router.post("/{review_id}/release")
def release(review_id: str, db: Session = Depends(get_db), account: Account = Depends(require_reviewer)):
    svc.release(db, review_id, account)
    db.commit()
    bus.publish("reviews")
    return {"ok": True}


@router.post("/{review_id}/decision")
def decide(review_id: str, payload: dict = Body(...), db: Session = Depends(get_db),
           account: Account = Depends(require_reviewer)):
    review = svc.decide(db, review_id, account, payload)
    db.commit()
    bus.publish("reviews", "tasks", "materials")
    return {"review": svc.serialize(db, review, account)}
