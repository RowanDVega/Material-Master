"""Purchasing: derived needs, purchase records, extra requests, Excel workbook round-trip."""
from uuid import UUID

from fastapi import APIRouter, Body, Depends
from sqlalchemy.orm import Session

from ..deps import get_actor, get_db
from ..events import bus
from ..services import purchasing as svc

router = APIRouter(prefix="/api/purchasing", tags=["purchasing"])


def _done(db: Session):
    db.commit()
    bus.publish("purchasing", "materials", "tasks")


@router.get("/overview")
def overview(db: Session = Depends(get_db), area_id: UUID | None = None, status: str | None = None, q: str = ""):
    return svc.overview(db, area_id, status, q)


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


@router.post("/purchases/{purchase_id}/void")
def void(purchase_id: UUID, payload: dict = Body(default={}), db: Session = Depends(get_db),
         actor: str = Depends(get_actor)):
    svc.void(db, purchase_id, payload.get("reason", ""), actor)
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
