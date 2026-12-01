"""FastAPI application: JSON API under /api, the legacy-compatible /api/v1, SSE, and the web UI."""
import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException

from .config import Settings
from .db import Database
from .errors import AppError
from .events import bus
from .services import demo_photos
from .services.ai import AI

log = logging.getLogger("taskhub")
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


async def _demo_photo_sweeper(app: FastAPI) -> None:
    """Fetch 示范照片 for new purchase links, a few at a time, so no link save waits on a shop's page."""
    await asyncio.sleep(60)
    while True:
        tried = 0
        try:
            done = await asyncio.to_thread(demo_photos.sweep, app.state.db, app.state.settings.files_dir)
            tried = done["tried"]
            if done["fetched"]:
                bus.publish("materials", "purchasing")
        except Exception:
            log.exception("demo photo sweep failed")
        await asyncio.sleep(60 if tried else 600)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        bus.bind(asyncio.get_running_loop())
        sweeper = asyncio.create_task(_demo_photo_sweeper(app)) if settings.demo_photo_sweep else None
        yield
        if sweeper:
            sweeper.cancel()

    app = FastAPI(title="任务与物料工作台", version="1.0.0", lifespan=lifespan, docs_url="/api/docs",
                  openapi_url="/api/openapi.json")
    app.state.settings = settings
    app.state.db = Database(settings.database_url)
    app.state.ai = AI(settings)
    settings.files_dir.mkdir(parents=True, exist_ok=True)

    @app.middleware("http")
    async def same_origin_writes(request: Request, call_next):
        """Browsers always send Origin on writes; reject writes coming from another site."""
        if request.method not in SAFE_METHODS and request.url.path.startswith("/api"):
            origin = request.headers.get("origin")
            if origin and origin != "null":
                host = request.headers.get("host", "")
                if urlsplit(origin).netloc != host and origin not in settings.allowed_origins:
                    return JSONResponse({"error": {"code": "cross_origin", "message": "拒绝来自其他站点的写请求。"}},
                                        status_code=403)
        return await call_next(request)

    @app.exception_handler(AppError)
    async def app_error(_, exc: AppError):
        return JSONResponse(jsonable_encoder({"error": {"code": exc.code, "message": exc.message, "details": exc.details}}),
                            status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_, exc: RequestValidationError):
        fields = [{"loc": list(e["loc"]), "message": e["msg"]} for e in exc.errors()]
        return JSONResponse({"error": {"code": "invalid", "message": "请检查填写内容。", "details": {"fields": fields}}},
                            status_code=422)

    @app.exception_handler(IntegrityError)
    async def integrity_error(_, exc: IntegrityError):
        log.warning("integrity error: %s", exc.orig)
        return JSONResponse({"error": {"code": "data_conflict", "message": "数据冲突，请刷新后再试。"}}, status_code=409)

    @app.exception_handler(HTTPException)
    async def http_error(_, exc: HTTPException):
        return JSONResponse({"error": {"code": "http_error", "message": str(exc.detail)}}, status_code=exc.status_code)

    from .api import accounts, compat_v1, files, materials, places, purchasing, reviews, tasks
    for module in (accounts, places, tasks, reviews, materials, purchasing, files, compat_v1):
        app.include_router(module.router)

    @app.get("/api/events")
    async def events():
        return StreamingResponse(bus.stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    @app.get("/healthz")
    def health():
        with app.state.db.engine.connect() as conn:
            conn.execute(text("select 1"))
        return {"ok": True, "files": settings.files_dir.is_dir(), "ai": app.state.ai.enabled}

    frontend = settings.frontend_dir

    @app.get("/{path:path}", include_in_schema=False)
    def web(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, "接口不存在")
        candidate = (frontend / path).resolve()
        if path and candidate.is_file() and candidate.is_relative_to(frontend.resolve()):
            cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
            return FileResponse(candidate, headers={"Cache-Control": cache})
        index = frontend / "index.html"
        if index.is_file():
            return FileResponse(index, headers={"Cache-Control": "no-cache"})
        return JSONResponse({"message": "前端尚未构建。"}, status_code=503)

    return app


def factory() -> FastAPI:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    return create_app()
