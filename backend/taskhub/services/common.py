"""Small helpers shared by the services."""
import re
import unicodedata
from decimal import Decimal
from typing import TypeVar
from uuid import UUID

from sqlalchemy.orm import Session

from ..errors import conflict, not_found
from ..models import AuditLog, TaskEvent

T = TypeVar("T")


def get(db: Session, model: type[T], id: UUID | str, what: str = "记录", lock: bool = False) -> T:
    try:
        key = UUID(str(id))
    except ValueError:
        raise not_found(what) from None
    row = db.get(model, key, with_for_update=lock)
    if row is None:
        raise not_found(what)
    return row


def check_version(row, expected: int | None):
    if expected is not None and row.version != expected:
        raise conflict(current_version=row.version)


def audit(db: Session, entity: str, entity_id, action: str, actor: str = "", **data):
    db.add(AuditLog(entity=entity, entity_id=entity_id, action=action, actor=actor, data=jsonable(data)))


def task_event(db: Session, task_id, kind: str, actor: str = "", **data):
    db.add(TaskEvent(task_id=task_id, kind=kind, actor=actor, data=jsonable(data)))


def jsonable(value):
    if isinstance(value, dict):
        return {str(k): jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [jsonable(v) for v in value]
    if isinstance(value, (UUID, Decimal)):
        return str(value)
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return value


_space = re.compile(r"\s+")


def norm(text: str) -> str:
    """Comparison key: NFKC, case-folded, whitespace collapsed."""
    return _space.sub(" ", unicodedata.normalize("NFKC", text or "")).strip().casefold()


def clean(text: str | None) -> str:
    return (text or "").strip()


def like(q: str) -> str:
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def num(value: Decimal | None) -> float | int | None:
    if value is None:
        return None
    return int(value) if value == value.to_integral_value() else float(value)
