"""Domain errors carry a stable code, a Chinese message for people, and optional details."""
from typing import Any


class AppError(Exception):
    def __init__(self, code: str, message: str, status: int = 400, details: dict[str, Any] | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.details = details or {}


def not_found(what: str = "记录") -> AppError:
    return AppError("not_found", f"{what}不存在或已被删除。", 404)


def conflict(message: str = "内容已被他人修改，请刷新后再试。", **details) -> AppError:
    return AppError("version_conflict", message, 409, details)


def invalid(message: str, **details) -> AppError:
    return AppError("invalid", message, 422, details)
