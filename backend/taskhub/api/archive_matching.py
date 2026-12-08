"""Phone intake for photo matching, with a separate human confirmation step."""
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..deps import get_actor, get_db
from ..errors import AppError, conflict, invalid
from ..events import bus
from ..models import Material, MaterialLink, PhotoArchiveMatch, StoredFile
from ..services import files as storage, materials, purchasing
from ..services.common import audit, get

router = APIRouter(prefix="/api/photo-archive", tags=["photo-archive"])


def _photo_urls(photo):
    if photo is None or photo.deleted_at:
        return None
    return {"url": f"/api/files/{photo.id}", "thumb": f"/api/files/{photo.id}?thumb=1"}


@router.get("")
def results(area_id: UUID, request: Request, db: Session = Depends(get_db)):
    jobs = list(db.scalars(
        select(PhotoArchiveMatch).where(PhotoArchiveMatch.area_id == area_id)
        .order_by(PhotoArchiveMatch.created_at.desc(), PhotoArchiveMatch.id).limit(100)
    ))
    ids = {job.material_id for job in jobs if job.material_id}
    rows = materials.page(db, materials.query(db).where(Material.id.in_(ids)), 1, len(ids), include_child_photos=True)["items"] if ids else []
    matched = {row["id"]: row for row in rows}
    files = {row.id: row for row in db.scalars(select(StoredFile).where(StoredFile.id.in_(
        {job.file_id for job in jobs} | {job.demo_file_id for job in jobs if job.demo_file_id}
    )))} if jobs else {}
    return {"available": request.app.state.settings.gpt_ready, "items": [{
        "id": str(job.id), "status": job.status, "message": job.message, "candidates": job.candidates,
        "material": matched.get(str(job.material_id)), "captured": _photo_urls(files.get(job.file_id)),
        "product": _photo_urls(files.get(job.demo_file_id)),
    } for job in jobs]}


@router.post("", status_code=202)
def submit(request: Request, area_id: UUID = Form(...), files: list[UploadFile] = File(...),
           db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    if not request.app.state.settings.gpt_ready:
        raise AppError("archive_ai_unavailable", "自动匹配暂时不可用，请使用手动归档。", 503)
    materials.validate_photo_area(db, area_id)
    if not 1 <= len(files) <= 8:
        raise invalid("每次请选择 1 至 8 张照片。")
    root = request.app.state.settings.files_dir
    saved, jobs = [], []
    try:
        for upload in files:
            data = upload.file.read(storage.MAX_PHOTO_BYTES + 1)
            meta = storage.save_photo(root, data)
            saved.append(meta["storage_key"])
            photo = StoredFile(kind="photo", role="instance", original_name=(upload.filename or "")[:300], **meta)
            db.add(photo)
            db.flush()
            job = PhotoArchiveMatch(area_id=area_id, file_id=photo.id)
            db.add(job)
            jobs.append(job)
            audit(db, "file", photo.id, "archive_photo_queued", actor, area_id=area_id)
        db.commit()
    except Exception:
        db.rollback()
        for key in saved:
            storage.remove_photo(root, key)
        raise
    return {"ids": [str(job.id) for job in jobs]}


@router.post("/{job_id}/retry", status_code=202)
def retry(job_id: UUID, request: Request, db: Session = Depends(get_db)):
    if not request.app.state.settings.gpt_ready:
        raise AppError("archive_ai_unavailable", "自动匹配暂时不可用。", 503)
    job = get(db, PhotoArchiveMatch, job_id, "归档照片", lock=True)
    if job.status not in ("review", "failed"):
        raise conflict("这张照片当前不能重新匹配。")
    job.status, job.candidates, job.message = "queued", [], ""
    db.commit()
    return {"id": str(job.id)}


class ConfirmArchive(BaseModel):
    material_id: UUID


@router.post("/{job_id}/confirm")
def confirm(job_id: UUID, payload: ConfirmArchive, db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    job = get(db, PhotoArchiveMatch, job_id, "归档照片", lock=True)
    if job.material_id != payload.material_id or job.status not in ("matched", "archived"):
        raise conflict("匹配结果已变化，请刷新后确认。")
    if job.status == "archived":
        return {"id": str(job.id), "file_id": str(job.file_id), "order_completed": False}
    material = get(db, Material, job.material_id, "物料")
    parent = purchasing.lock_photo_material(db, material)
    if material.archived_at or material.merged_into_id:
        raise conflict("该物料当前无法归档照片。")
    photo = get(db, StoredFile, job.file_id, "照片", lock=True)
    if photo.deleted_at or photo.material_id is not None:
        raise conflict("照片已被处理或移除。")
    photo.material_id = material.id
    selected = material.ordering_link
    if selected and selected.get("id"):
        link = db.get(MaterialLink, UUID(selected["id"]))
        if link and link.material_id == material.id and not link.archived_at and link.url == selected.get("url"):
            photo.link_id = link.id
    material.version += 1
    material.updated_at = datetime.now(timezone.utc)
    completed = purchasing.complete_uploaded_photo(db, material, photo, actor, parent)
    job.status = "archived"
    audit(db, "material", material.id, "matched_photo_archived", actor, job_id=job.id, photo_id=photo.id, demo_photo_id=job.demo_file_id)
    db.commit()
    bus.publish("materials", "purchasing", "tasks")
    return {"id": str(job.id), "file_id": str(photo.id), "order_completed": completed}
