"""Uploading and serving photos and videos."""
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, Depends, File, Request, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from ..deps import get_actor, get_db
from ..errors import not_found
from ..events import bus
from ..models import Purchase, StoredFile, Task
from ..services import files as storage
from ..services.common import audit, get, task_event
from ..services.materials import resolve

router = APIRouter(prefix="/api", tags=["files"])


def _root(request: Request) -> Path:
    return request.app.state.settings.files_dir


@router.get("/files/{file_id}")
def serve(file_id: UUID, request: Request, thumb: bool = False, db: Session = Depends(get_db)):
    f = db.get(StoredFile, file_id)
    if f is None or f.deleted_at:
        raise not_found("文件")
    root = _root(request)
    if thumb:
        path = storage.thumb_path(root, f.storage_key)
        if path:
            return FileResponse(path, headers={"Cache-Control": "public, max-age=86400"})
    path = root / f.storage_key
    if not path.is_file():
        raise not_found("文件")
    return FileResponse(path, media_type=f.mime, filename=None if f.kind == "photo" else f.original_name or None,
                        headers={"Cache-Control": "public, max-age=86400"})


@router.post("/materials/{material_id}/photos")
async def upload_photos(material_id: UUID, request: Request, files: list[UploadFile] = File(...),
                        purchase_id: UUID | None = None, db: Session = Depends(get_db),
                        actor: str = Depends(get_actor)):
    material = resolve(db, material_id)
    if purchase_id:
        purchase = get(db, Purchase, purchase_id, "采购记录")
        if purchase.material_id != material.id:
            purchase_id = None
    saved = []
    for upload in files[:20]:
        data = await upload.read()
        meta = storage.save_photo(_root(request), data)
        row = StoredFile(kind="photo", material_id=material.id, purchase_id=purchase_id,
                         original_name=(upload.filename or "")[:300], **meta)
        db.add(row)
        saved.append(row)
    audit(db, "material", material.id, "photos_added", actor, count=len(saved))
    db.commit()
    bus.publish("materials", "purchasing")
    return {"ids": [str(r.id) for r in saved]}


@router.post("/tasks/{task_id}/video")
def upload_video(task_id: UUID, request: Request, file: UploadFile = File(...), db: Session = Depends(get_db),
                 actor: str = Depends(get_actor)):
    task = get(db, Task, task_id, "任务")
    meta = storage.save_video(_root(request), file.filename, file.file)
    row = StoredFile(kind="video", task_id=task.id, original_name=(file.filename or "")[:300], **meta)
    db.add(row)
    db.flush()
    task.video_path = f"file:{row.id}"
    task.version += 1
    task_event(db, task.id, "video_uploaded", actor, name=row.original_name, size=row.size)
    db.commit()
    bus.publish("tasks")
    return {"id": str(row.id)}


@router.delete("/files/{file_id}")
def delete_file(file_id: UUID, db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    f = get(db, StoredFile, file_id, "文件", lock=True)
    f.deleted_at = datetime.now(timezone.utc)
    if f.task_id:
        task = db.get(Task, f.task_id)
        if task and task.video_path == f"file:{f.id}":
            task.video_path = ""
            task.version += 1
    audit(db, "file", f.id, "deleted", actor)
    db.commit()
    bus.publish("materials", "tasks", "purchasing")
    return {"ok": True}
