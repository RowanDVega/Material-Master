"""Reviewer accounts: open registration, login with a 7-day HttpOnly cookie."""
import secrets
import unicodedata
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Body, Depends, Request, Response
from pwdlib import PasswordHash
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..deps import SESSION_COOKIE, current_account, get_db, token_hash
from ..errors import AppError, invalid
from ..models import Account, AccountSession, Review

router = APIRouter(prefix="/api/auth", tags=["accounts"])
hasher = PasswordHash.recommended()
DUMMY_HASH = hasher.hash("taskhub-timing-guard")


def username_key(name: str) -> str:
    return unicodedata.normalize("NFKC", name).strip().casefold()


def _account(a: Account | None) -> dict | None:
    return {"id": str(a.id), "username": a.username} if a else None


def _login(db: Session, request: Request, response: Response, account: Account):
    token = secrets.token_urlsafe(32)
    days = request.app.state.settings.session_days
    db.add(AccountSession(token_hash=token_hash(token), account_id=account.id,
                          expires_at=datetime.now(timezone.utc) + timedelta(days=days)))
    account.last_login_at = datetime.now(timezone.utc)
    response.set_cookie(SESSION_COOKIE, token, max_age=days * 86400, httponly=True, samesite="strict", path="/api")


@router.get("/me")
def me(account: Account | None = Depends(current_account)):
    return {"account": _account(account)}


@router.post("/register")
def register(request: Request, response: Response, payload: dict = Body(...), db: Session = Depends(get_db)):
    username = (payload.get("username") or "").strip()[:100]
    password = payload.get("password") or ""
    if not username or not password:
        raise invalid("请填写用户名和密码。")
    key = username_key(username)
    if db.scalar(select(Account).where(Account.username_key == key)):
        raise AppError("username_taken", "该用户名已被注册。", 409)
    account = Account(username=username, username_key=key, password_hash=hasher.hash(password))
    db.add(account)
    db.flush()
    _login(db, request, response, account)
    db.commit()
    return {"account": _account(account)}


@router.post("/login")
def login(request: Request, response: Response, payload: dict = Body(...), db: Session = Depends(get_db)):
    key = username_key(payload.get("username") or "")
    password = payload.get("password") or ""
    account = db.scalar(select(Account).where(Account.username_key == key))
    valid = hasher.verify(password, account.password_hash) if account else hasher.verify(password, DUMMY_HASH)
    if not account or not valid:
        raise AppError("bad_credentials", "用户名或密码不正确。", 401)
    _login(db, request, response, account)
    db.commit()
    return {"account": _account(account)}


@router.post("/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db),
           account: Account | None = Depends(current_account)):
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        db.execute(delete(AccountSession).where(AccountSession.token_hash == token_hash(token)))
    if account:  # free any review this reviewer was holding
        for review in db.scalars(select(Review).where(Review.claimed_by == account.id)):
            review.claimed_by = review.claim_expires_at = None
    db.commit()
    response.delete_cookie(SESSION_COOKIE, path="/api")
    return {"account": None}
