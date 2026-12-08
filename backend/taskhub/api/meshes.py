"""3D Mesh asset & refinement review API endpoints."""
import asyncio
import json

from fastapi import APIRouter, Body, Depends, Request
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from ..deps import get_actor, get_db
from ..errors import invalid
from ..services import meshes as svc

router = APIRouter(prefix="/api/meshes", tags=["meshes"])

FILE_MIME = {
    ".obj": "text/plain; charset=utf-8",
    ".mtl": "text/plain; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".tga": "application/octet-stream",
    ".stl": "application/octet-stream",
    ".ply": "application/octet-stream",
    ".md": "text/plain; charset=utf-8",
    ".urdf": "text/plain; charset=utf-8",
    ".xml": "text/plain; charset=utf-8",
    ".json": "application/json; charset=utf-8",
}


@router.get("/runs")
def list_runs(request: Request):
    return {"runs": svc.candidate_runs(request.app.state.settings)}


@router.post("/runs/open")
def open_run(request: Request, payload: dict = Body(...)):
    return svc.open_custom_run(request.app.state.settings, payload.get("path", ""))


@router.get("/run")
def get_run(request: Request, run: str):
    return svc.run_detail(request.app.state.settings, run)


@router.get("/catalog")
def get_catalog(request: Request, q: str = "", status: str = "all", db: Session = Depends(get_db)):
    return svc.catalog(db, request.app.state.settings, q=q, status=status)


@router.get("/objects/{obj}")
def get_object(obj: str, request: Request, ver: str | None = None, run: str | None = None, db: Session = Depends(get_db)):
    return svc.object_detail(db, request.app.state.settings, obj, ver=ver, run=run)


@router.get("/objects/{obj}/file")
def get_object_file(obj: str, request: Request, ver: str, name: str):
    target = svc.resolve_version_file(request.app.state.settings, obj, ver, name)
    ctype = FILE_MIME.get(target.suffix.lower(), "application/octet-stream")
    return FileResponse(target, media_type=ctype, headers={"Cache-Control": "no-store"})


@router.post("/objects/{obj}/set-main")
def set_main(obj: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    return svc.set_main_version(db, request.app.state.settings, obj, str(payload.get("ver") or ""), actor=actor)


@router.post("/objects/{obj}/approve")
def approve(obj: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    settings = request.app.state.settings
    rid, _ = svc.resolve_run(settings, str(payload.get("run") or ""))
    return svc.set_main_version(db, settings, obj, f"run:{rid}", actor=actor)


@router.post("/objects/{obj}/discard")
def discard(obj: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    return svc.discard_run_object(
        db,
        request.app.state.settings,
        obj,
        str(payload.get("run") or ""),
        str(payload.get("confirm") or ""),
        actor=actor,
    )


@router.post("/objects/{obj}/rework")
def rework(obj: str, request: Request, payload: dict = Body(...), actor: str = Depends(get_actor)):
    return svc.start_rework(
        request.app.state.settings,
        obj,
        str(payload.get("run") or ""),
        payload.get("comment"),
        payload.get("agent"),
        bool(payload.get("use_joints")),
        actor=actor,
    )


@router.get("/objects/{obj}/joints")
def get_joints(obj: str, request: Request):
    return svc.joints_view(request.app.state.settings, obj)


@router.post("/objects/{obj}/joints")
async def save_joints(obj: str, request: Request):
    raw = await request.body()
    try:
        payload = json.loads(raw or b"{}")
    except ValueError:
        raise invalid("活动关节数据格式错误。")
    return svc.save_joints_text(request.app.state.settings, obj, payload)


@router.post("/objects/{obj}/joint-videos")
async def upload_joint_video(obj: str, request: Request, name: str = "", actor: str = Depends(get_actor)):
    settings = request.app.state.settings
    expected = int(request.headers.get("content-length") or 0)
    part = svc.prepare_joint_video_part(settings, obj, name, expected)
    total = 0
    try:
        with open(part, "wb") as f:
            async for chunk in request.stream():
                if not chunk:
                    continue
                total += len(chunk)
                if total > svc.VIDEO_MAX:
                    raise invalid("视频大小不能超过 2 GB。")
                f.write(chunk)
        if expected and total != expected:
            raise invalid("视频上传中断，请重试。")
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    return await asyncio.to_thread(svc.finalize_joint_video, settings, obj, name, part, total, actor)


@router.post("/objects/{obj}/joint-videos/delete")
def delete_joint_video(obj: str, request: Request, payload: dict = Body(...), actor: str = Depends(get_actor)):
    return svc.delete_joint_video(request.app.state.settings, obj, str(payload.get("file") or ""), actor=actor)


@router.get("/objects/{obj}/joint-media")
def get_joint_media(obj: str, request: Request, file: str):
    path, ctype = svc.resolve_joint_media(request.app.state.settings, obj, file)
    return FileResponse(path, media_type=ctype, headers={"Cache-Control": "max-age=3600"})


@router.post("/objects/{obj}/bind-material")
def bind_material(obj: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    return svc.bind_material_capture(db, request.app.state.settings, obj, str(payload.get("material_id") or ""), actor=actor)
