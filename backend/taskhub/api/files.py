"""Uploading and serving photos and videos."""
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, Body, Depends, File, Form, Request, UploadFile
from fastapi.responses import FileResponse, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..deps import get_actor, get_db
from ..errors import invalid, not_found
from ..events import bus
from ..models import MaterialLink, Purchase, StoredFile, Task
from ..services import demo_photos, files as storage, materials as mat_svc, purchasing, station_browser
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


def _resolve_demo_link(db: Session, material, link_id: UUID | None) -> MaterialLink | None:
    if link_id:
        ln = db.get(MaterialLink, link_id)
        if ln and ln.material_id == material.id and ln.archived_at is None:
            return ln
    selected = material.ordering_link
    if isinstance(selected, dict) and selected.get("id"):
        try:
            ln = db.get(MaterialLink, UUID(str(selected["id"])))
            if ln and ln.material_id == material.id and ln.archived_at is None:
                return ln
        except ValueError:
            pass
    return mat_svc.default_purchase_link(db, material.id)


@router.get("/materials/demo-photos/pending")
def pending_demo_photos(scope: str = "ordering", area_id: UUID | None = None, limit: int = 100,
                        db: Session = Depends(get_db)):
    if scope not in ("ordering", "all"):
        raise invalid("scope 只能是 ordering 或 all。")
    limit = max(1, min(limit, 300))
    items = demo_photos.pending_for_browser(db, scope=scope, area_id=area_id, limit=limit)
    return {"items": items, "total": len(items)}


@router.post("/materials/{material_id}/demo-photos/capture")
async def capture_demo_photo(material_id: UUID, request: Request, file: UploadFile = File(...),
                             link_id: str = Form(""), link_url: str = Form(""), save_link: bool = Form(False),
                             db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    """Save a product demo photo captured by the buyer browser (or pasted from clipboard), optionally saving its URL."""
    material = resolve(db, material_id)
    if material.archived_at:
        raise invalid("目标物料已归档，无法更新。")
    data = await file.read()
    if not data:
        raise invalid("请提供商品图片。")
    raw_link_id = link_id.strip()
    parsed_link_id: UUID | None = None
    if raw_link_id and raw_link_id != "__none__":
        try:
            parsed_link_id = UUID(raw_link_id)
        except ValueError:
            parsed_link_id = None
    clean_url = link_url.strip()
    target_link = None if raw_link_id == "__none__" else _resolve_demo_link(db, material, parsed_link_id)
    if save_link and clean_url:
        validated = mat_svc._validate_link({"kind": "online", "url": clean_url})
        existing = db.scalar(select(MaterialLink).where(
            MaterialLink.material_id == material.id,
            MaterialLink.archived_at.is_(None),
            MaterialLink.url == validated["url"],
        ))
        if existing:
            target_link = existing
        else:
            target_link = MaterialLink(material_id=material.id, **validated)
            db.add(target_link)
            db.flush()
        if material.ordering:
            material.ordering_link = mat_svc.purchase_link_snapshot(target_link)
    root = _root(request)
    meta = storage.save_photo(root, data)
    try:
        row = StoredFile(kind="photo", role="demo", material_id=material.id,
                         link_id=target_link.id if target_link else None,
                         original_name=(file.filename or "商品图.jpg")[:300], **meta)
        db.add(row)
        db.flush()
        if target_link:
            audit(db, "material_link", target_link.id, demo_photos.FETCHED, actor or "browser",
                  url=target_link.url, material_id=str(material.id), file_id=str(row.id))
        audit(db, "material", material.id, "photos_added", actor or "browser", count=1, role="demo",
              link_id=str(target_link.id) if target_link else None)
        material.version += 1
        material.updated_at = datetime.now(timezone.utc)
        db.commit()
    except Exception:
        db.rollback()
        storage.remove_photo(root, meta["storage_key"])
        raise
    bus.publish("materials", "purchasing", "tasks")
    return {
        "id": str(row.id),
        "url": f"/api/files/{row.id}",
        "thumb": f"/api/files/{row.id}?thumb=1",
        "link_id": str(target_link.id) if target_link else None,
        "version": material.version,
    }


@router.post("/materials/{material_id}/photos")
async def upload_photos(material_id: UUID, request: Request, files: list[UploadFile] = File(...),
                        purchase_id: UUID | None = None, link_id: UUID | None = None,
                        role: str = "instance", db: Session = Depends(get_db),
                        actor: str = Depends(get_actor)):
    if role not in ("demo", "instance"):
        raise invalid("照片类型只能是示范照片或实例照片。")
    material = resolve(db, material_id)
    if purchase_id:
        purchase = get(db, Purchase, purchase_id, "采购记录")
        if purchase.material_id != material.id:
            purchase_id = None
    demo_link = _resolve_demo_link(db, material, link_id) if role == "demo" else None
    saved = []
    root = _root(request)
    try:
        for upload in files[:20]:
            data = await upload.read()
            meta = storage.save_photo(root, data)
            row = StoredFile(kind="photo", role=role, material_id=material.id, purchase_id=purchase_id,
                             link_id=demo_link.id if demo_link else None,
                             original_name=(upload.filename or "")[:300], **meta)
            db.add(row)
            saved.append(row)
        db.flush()
        if role == "demo" and demo_link and saved:
            audit(db, "material_link", demo_link.id, demo_photos.FETCHED, actor,
                  url=demo_link.url, material_id=str(material.id), file_id=str(saved[0].id))
        order_completed = False
        if saved and role == "instance" and purchase_id is None:
            parent = purchasing.lock_photo_material(db, material)
            order_completed = purchasing.complete_uploaded_photo(db, material, saved[0], actor, parent)
            if saved[0].purchase_id:
                for row in saved[1:]:
                    row.purchase_id = saved[0].purchase_id
        audit(db, "material", material.id, "photos_added", actor, count=len(saved), role=role)
        db.commit()
    except Exception:
        keys = [row.storage_key for row in saved]
        db.rollback()
        for key in keys:
            storage.remove_photo(root, key)
        raise
    bus.publish("materials", "purchasing", "tasks")
    return {"ids": [str(r.id) for r in saved], "order_completed": order_completed}


@router.post("/materials/{material_id}/demo-photos/fetch")
def fetch_demo_photos(material_id: UUID, request: Request, db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    """Fetch 示范照片 now from every purchase link that has none (retries earlier failures)."""
    material = resolve(db, material_id)
    result = demo_photos.fetch_material(db, _root(request), material.id, actor,
                                        getattr(request.app.state, "demo_photo_transport", None))
    db.commit()
    if result["fetched"]:
        bus.publish("materials", "purchasing")
    return result


@router.post("/files/{file_id}/role")
def set_photo_role(file_id: UUID, payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    """Mark a material photo as 示范照片 or 实例照片."""
    role = payload.get("role")
    if role not in ("demo", "instance"):
        raise invalid("照片类型只能是示范照片或实例照片。")
    f = get(db, StoredFile, file_id, "文件", lock=True)
    if f.kind != "photo" or f.deleted_at:
        raise not_found("照片")
    if f.role != role:
        audit(db, "file", f.id, "photo_role_changed", actor, **{"from": f.role, "to": role})
        f.role = role
    db.commit()
    bus.publish("materials", "purchasing")
    return {"ok": True}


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


@router.get("/demo-photos/station/status")
def station_fetch_status(scope: str = "ordering", db: Session = Depends(get_db)):
    pending = demo_photos.pending_for_browser(db, scope=scope if scope in ("ordering", "all") else "ordering", limit=300)
    return {
        "pending_count": len(pending),
        "login": station_browser.login_status(),
        "sweep": station_browser.sweep_status(),
    }


@router.post("/demo-photos/station/login/start")
def station_login_start(request: Request, payload: dict = Body(default={}), db: Session = Depends(get_db)):
    site = str(payload.get("site") or "taobao").strip().lower()
    auto_sweep = payload.get("auto_sweep", True)

    def _after_login():
        if auto_sweep:
            station_browser.start_sweep(request.app.state.db, _root(request), scope="ordering")

    return station_browser.start_login(site=site, on_logged_in=_after_login)


@router.post("/demo-photos/station/login/stop")
def station_login_stop():
    return station_browser.stop_login()


@router.get("/demo-photos/station/login/qr.png")
def station_login_qr():
    png = station_browser.login_qr_png()
    if not png:
        raise not_found("登录二维码")
    return Response(content=png, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.post("/demo-photos/station/sweep/start")
def station_sweep_start(request: Request, payload: dict = Body(default={})):
    scope = str(payload.get("scope") or "ordering").strip().lower()
    if scope not in ("ordering", "all"):
        raise invalid("scope 只能是 ordering 或 all。")
    area_raw = payload.get("area_id")
    area_id = UUID(str(area_raw)) if area_raw else None
    return station_browser.start_sweep(request.app.state.db, _root(request), scope=scope, area_id=area_id)


@router.post("/demo-photos/station/sweep/stop")
def station_sweep_stop():
    return station_browser.stop_sweep()
