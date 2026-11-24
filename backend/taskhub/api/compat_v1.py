"""Legacy-compatible endpoints (/api/v1) used by the collection backend on port 8765.

Contract observed in its material_task_sync.py:
  GET  /api/v1/tasks?collection_claimable=true&page=N&page_size=100   → {items:[{id,...}], total}
  GET  /api/v1/tasks/{id}            → name_zh/en, subtasks, materials[{material_id,name,quantity,thumbnail_url}],
                                       version, content_version, video_path, notes, submitter, scene_*, subscene_*,
                                       collection_claimable, archived
  GET  /api/v1/materials/{id}        → name, requires_pose, mesh_path, sources
  GET  /api/v1/attachments/{id}/content?variant=thumbnail|original
  POST /api/v1/collection/claims/batch {claimant, request_key, tasks:[{task_id, expected_version}]}
       → {task_ids, claimed_count}; 409 on conflict; idempotent per request_key
  POST /api/v1/tasks/{id}/archive {expected_version}
Ids are the legacy UUIDs (kept by the migration); "scene" in v1 means our area, "subscene" our scene.
"""
import hashlib
import json
from uuid import UUID

from fastapi import APIRouter, Body, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..deps import get_db
from ..errors import AppError
from ..events import bus
from ..models import IdempotencyKey, MaterialLink, StoredFile, Task
from ..services import materials as material_svc
from ..services import task_writes as writes
from ..services import tasks as reads
from . import files as file_api

router = APIRouter(prefix="/api/v1", tags=["compat v1"])


def _photo(db: Session, material_id) -> str | None:
    f = db.scalar(select(StoredFile).where(StoredFile.material_id == material_id, StoredFile.kind == "photo",
                                           StoredFile.deleted_at.is_(None)).order_by(StoredFile.created_at.desc()))
    return f"/api/v1/attachments/{f.id}/content?variant=thumbnail" if f else None


def _task(db: Session, task: Task, ctx: reads.Context, full: bool) -> dict:
    s = reads.summary(task, ctx)
    result = {
        "id": s["id"], "code": s["code"], "name_zh": task.name_zh, "name_en": task.name_en, "notes": task.notes,
        "submitter": task.submitter, "version": task.version, "content_version": task.content_version,
        "video_path": task.video_path, "archived": task.archived_at is not None,
        "scene_id": str(task.area_id), "scene_name": s["area"]["name"] if s["area"] else "",
        "subscene_id": str(task.scene_id) if task.scene_id else None,
        "subscene_name": s["scene"]["name"] if s["scene"] else None,
        "is_composite": task.kind == "combo", "review_comment": task.review_comment, "review_score": task.score,
        "review_state": "approved" if task.status in ("approved", "published") else
                        {"in_review": "pending", "on_hold": "deferred", "draft": "unsubmitted"}.get(task.status, task.status),
        "publication_state": "published" if task.status == "published" else "pending",
        "collection_status": {"ready": "unclaimed", "blocked": "unclaimed", "claimed": "claimed",
                              "done": "completed"}.get(s["collection"], "unavailable"),
        "collection_claimable": s["collection"] == "ready",
        "collection_claimant": task.claimed_by, "collection_claimed_at": task.claimed_at,
        "materials_ready": not s["issues"], "created_at": task.created_at,
    }
    if full:
        steps = reads.steps_of(db, task)
        result["subtasks"] = [{"position": i, "text_zh": st["text_zh"], "text_en": st["text_en"]}
                              for i, st in enumerate(steps)]
        result["materials"] = [{"material_id": m["material_id"], "name": m["name"], "quantity": f"{m['quantity']:.3f}",
                                "unit": m["unit"], "archived": m["archived"], "requires_pose": m["requires_pose"],
                                "reuse_unresolved": m["reuse"], "reuse_note": m["note"],
                                "thumbnail_url": _photo(db, m["material_id"])}
                               for m in reads.material_lines(task, ctx)]
    return result


@router.get("/tasks")
def tasks(db: Session = Depends(get_db), collection_claimable: bool | None = None, q: str = "",
          scene_id: UUID | None = None, subscene_id: UUID | None = None, archived: bool = False,
          page: int = 1, page_size: int = 25):
    stmt = reads.query(db, q=q, area_id=scene_id, scene_id=subscene_id, archived=archived, sort="created")
    page, page_size = max(page, 1), min(max(page_size, 1), 100)
    candidates = list(db.scalars(stmt))
    ctx = reads.Context(db, candidates)
    if collection_claimable is not None:
        candidates = [t for t in candidates if (ctx.collection(t) == "ready") == collection_claimable]
    chosen = candidates[(page - 1) * page_size: page * page_size]
    return {"items": [_task(db, t, ctx, False) for t in chosen], "total": len(candidates), "page": page,
            "page_size": page_size}


@router.get("/tasks/{task_id}")
def task(task_id: str, db: Session = Depends(get_db)):
    row = reads.get(db, Task, task_id, "任务")
    return _task(db, row, reads.Context(db, [row]), True)


@router.post("/tasks/{task_id}/archive")
def archive(task_id: UUID, payload: dict = Body(default={}), db: Session = Depends(get_db)):
    row = writes.set_archived(db, task_id, True, payload.get("expected_version"), "8765采集后端")
    db.commit()
    bus.publish("tasks", "purchasing")
    return _task(db, row, reads.Context(db, [row]), True)


@router.get("/materials/{material_id}")
def material(material_id: str, db: Session = Depends(get_db)):
    m = material_svc.resolve(db, material_id)
    sources = [{"id": str(s.id), "kind": s.kind, "url": s.url, "shop": s.shop, "specification": s.spec,
                "notes": s.notes, "archived": s.archived_at is not None}
               for s in db.scalars(select(MaterialLink).where(MaterialLink.material_id == m.id,
                                                              MaterialLink.archived_at.is_(None)))]
    return {"id": str(m.id), "name": m.name, "requires_pose": m.requires_pose, "mesh_path": m.mesh_path,
            "specification": m.spec, "brand": m.brand, "sources": sources, "archived": m.archived_at is not None,
            "thumbnail_url": _photo(db, m.id), "version": m.version}


@router.get("/attachments/{file_id}/content")
def attachment(file_id: UUID, request: Request, variant: str = "original", db: Session = Depends(get_db)):
    return file_api.serve(file_id, request, variant == "thumbnail", db)


@router.post("/collection/claims/batch")
def claim_batch(payload: dict = Body(...), db: Session = Depends(get_db)):
    key = str(payload.get("request_key") or "")
    fingerprint = hashlib.sha256(json.dumps({"c": payload.get("claimant"), "t": payload.get("tasks")},
                                            sort_keys=True, default=str).encode()).hexdigest()
    if key:
        previous = db.get(IdempotencyKey, "claims:" + key)
        if previous:
            if previous.fingerprint != fingerprint:
                raise AppError("request_key_conflict", "request_key 已用于不同的领取请求。", 409)
            return previous.response
    claimed = writes.claim(db, payload.get("tasks", []), payload.get("claimant", ""), payload.get("claimant", ""))
    response = {"task_ids": [str(t.id) for t in claimed], "claimed_count": len(claimed),
                "claimant": payload.get("claimant", ""), "request_key": key}
    if key:
        db.add(IdempotencyKey(key="claims:" + key, scope="claims", fingerprint=fingerprint, response=response))
    db.commit()
    bus.publish("tasks")
    return response
