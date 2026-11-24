"""Request-scoped dependencies: database session, acting person, reviewer account."""
import hashlib
from collections.abc import Iterator
from datetime import datetime, timezone
from urllib.parse import unquote

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from .errors import AppError
from .models import Account, AccountSession

SESSION_COOKIE = "taskhub_session"


def get_db(request: Request) -> Iterator[Session]:
    """Handlers that write must call `db.commit()` themselves; anything else is rolled back."""
    session = request.app.state.db.sessions()
    try:
        yield session
    finally:
        session.rollback()
        session.close()


def get_actor(request: Request) -> str:
    """Who is acting, for history only. Browsers send the name chosen in “我是谁”."""
    name = unquote(request.headers.get("x-actor", "")).strip()
    return name[:100]


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def current_account(request: Request, db: Session = Depends(get_db)) -> Account | None:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        return None
    row = db.get(AccountSession, token_hash(token))
    if row is None or row.expires_at <= datetime.now(timezone.utc):
        return None
    return db.scalar(select(Account).where(Account.id == row.account_id))


def require_reviewer(account: Account | None = Depends(current_account)) -> Account:
    if account is None:
        raise AppError("login_required", "请先登录审核员账号。", 401)
    return account
