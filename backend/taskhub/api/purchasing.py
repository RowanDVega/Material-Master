"""Purchasing: derived needs, purchase records, extra requests, Excel workbook round-trip."""
from uuid import UUID

from urllib.parse import quote

from fastapi import APIRouter, Body, Depends, File, Form, Request, UploadFile
from fastapi.responses import Response
from sqlalchemy.orm import Session

from ..deps import get_actor, get_db
from ..events import bus
from ..services import purchasing as svc
from ..services import workbook

router = APIRouter(prefix="/api/purchasing", tags=["purchasing"])


def _done(db: Session):
    db.commit()
    bus.publish("purchasing", "materials", "tasks")


@router.get("/overview")
def overview(db: Session = Depends(get_db), area_id: UUID | None = None, status: str | None = None, q: str = "",
             include_others: bool = False):
    return svc.overview(db, area_id, status, q, include_others)


@router.get("/areas")
def areas(db: Session = Depends(get_db)):
    return svc.area_summary(db)


@router.get("/purchases")
def purchases(db: Session = Depends(get_db), material_id: UUID | None = None):
    return svc.purchases(db, material_id)


@router.post("/purchases")
def record(payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    p = svc.record(db, payload, actor)
    _done(db)
    return {"id": str(p.id)}


@router.patch("/purchases/{purchase_id}")
def edit(purchase_id: UUID, payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    svc.edit(db, purchase_id, payload, actor)
    _done(db)
    return {"ok": True}


@router.get("/purchases/{purchase_id}/history")
def history(purchase_id: UUID, db: Session = Depends(get_db)):
    return svc.history(db, purchase_id)


@router.post("/purchases/{purchase_id}/void")
def void(purchase_id: UUID, payload: dict = Body(default={}), db: Session = Depends(get_db),
         actor: str = Depends(get_actor)):
    svc.void(db, purchase_id, payload.get("reason", ""), actor)
    _done(db)
    return {"ok": True}


@router.post("/materials/{material_id}/owner")
def set_owner(material_id: UUID, payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    svc.set_owner(db, material_id, payload.get("area_id"), payload.get("reason", ""), actor)
    _done(db)
    return {"ok": True}


@router.get("/requests")
def requests(material_id: UUID, db: Session = Depends(get_db)):
    return svc.requests(db, material_id)


@router.post("/requests")
def add_request(payload: dict = Body(...), db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    r = svc.add_request(db, payload, actor)
    _done(db)
    return {"id": str(r.id)}


@router.post("/requests/{request_id}/close")
def close_request(request_id: UUID, db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    svc.close_request(db, request_id, actor)
    _done(db)
    return {"ok": True}


@router.post("/workbook/export")
def workbook_export(payload: dict = Body(...), db: Session = Depends(get_db)):
    area_ids = [UUID(str(a)) for a in payload.get("area_ids", [])]
    data, filename = workbook.export(db, area_ids)
    return Response(data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f"attachment; filename=purchase.xlsx; filename*=UTF-8''{quote(filename)}"})


@router.post("/workbook/preview")
async def workbook_preview(file: UploadFile = File(...), db: Session = Depends(get_db)):
    data = await file.read(workbook.MAX_FILE + 1)
    return workbook.preview(db, data)


@router.post("/workbook/import")
async def workbook_import(request: Request, file: UploadFile = File(...), preview_hash: str = Form(...),
                          db: Session = Depends(get_db), actor: str = Depends(get_actor)):
    data = await file.read(workbook.MAX_FILE + 1)
    root = request.app.state.settings.files_dir
    result = workbook.apply(db, data, preview_hash, root, actor)
    try:
        db.commit()
    except Exception:
        workbook.cleanup(root, result["_written"])
        raise
    bus.publish("purchasing", "materials", "tasks")
    return {"counts": result["counts"]}
