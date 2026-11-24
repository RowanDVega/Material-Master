"""How much of each material is needed, bought and still outstanding.

Demand is derived on every read from published tasks (a combo counts its members' materials),
plus open manual extra requests. Nothing is materialised, so publishing, editing or withdrawing a
task can never leave stale purchase needs behind.

RULE selects how task quantities turn into a purchase quantity:
  "pool": items form one shared pool. Within an area, tasks add up; across areas the largest
          area wins (an item serves every area). Outstanding = required − bought.
  "any":  the legacy behaviour: any valid purchase covers the material completely.
"""
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal
from uuid import UUID

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session, aliased

from ..models import Material, Purchase, PurchaseRequest, Task, TaskMaterial

RULE = "pool"
ZERO = Decimal(0)


@dataclass
class Coverage:
    material_id: UUID
    unit: str = "件"
    by_area: dict[UUID, Decimal] = field(default_factory=dict)   # task demand per area
    tasks: set[UUID] = field(default_factory=set)
    extra: Decimal = ZERO                                          # open manual requests
    bought: Decimal = ZERO
    reusable: bool = False
    unsuitable: bool = False

    @property
    def required(self) -> Decimal:
        task_need = max(self.by_area.values(), default=ZERO) if RULE == "pool" else sum(self.by_area.values(), ZERO)
        return task_need + self.extra

    @property
    def outstanding(self) -> Decimal:
        if self.reusable:
            return ZERO
        if RULE == "any":
            return ZERO if self.bought > 0 else self.required
        return max(self.required - self.bought, ZERO)

    @property
    def status(self) -> str:
        if self.unsuitable:
            return "unsuitable"
        if self.reusable:
            return "reuse"
        if self.outstanding <= 0:
            return "covered"
        return "partial" if self.bought > 0 else "pending"


STATUS_LABELS = {"covered": "已备齐", "partial": "部分到货", "pending": "待采购", "reuse": "复用已有", "unsuitable": "不适用"}


def demand_rows(db: Session, area_id: UUID | None = None):
    """(material_id, unit, area_id, root_task_id, quantity) for every published task line."""
    root = aliased(Task)
    member = aliased(Task)
    published = and_(root.status == "published", root.combo_id.is_(None), root.archived_at.is_(None))
    direct = (select(TaskMaterial.material_id, TaskMaterial.unit, root.area_id, root.id, TaskMaterial.quantity)
              .join(root, root.id == TaskMaterial.task_id)
              .where(published, TaskMaterial.reuse.is_(False)))
    via_combo = (select(TaskMaterial.material_id, TaskMaterial.unit, root.area_id, root.id, TaskMaterial.quantity)
                 .join(member, member.id == TaskMaterial.task_id)
                 .join(root, root.id == member.combo_id)
                 .where(published, TaskMaterial.reuse.is_(False)))
    if area_id:
        direct = direct.where(root.area_id == area_id)
        via_combo = via_combo.where(root.area_id == area_id)
    return db.execute(direct.union_all(via_combo)).all()


def compute(db: Session, material_ids: set[UUID] | None = None) -> dict[tuple[UUID, str], Coverage]:
    result: dict[tuple[UUID, str], Coverage] = {}

    def entry(mid, unit) -> Coverage:
        key = (mid, unit)
        if key not in result:
            result[key] = Coverage(mid, unit)
        return result[key]

    for mid, unit, area, task, qty in demand_rows(db):
        if material_ids is None or mid in material_ids:
            c = entry(mid, unit)
            c.by_area[area] = c.by_area.get(area, ZERO) + qty
            c.tasks.add(task)
    extra = select(PurchaseRequest.material_id, PurchaseRequest.unit, func.sum(PurchaseRequest.quantity)).where(
        PurchaseRequest.closed_at.is_(None)).group_by(PurchaseRequest.material_id, PurchaseRequest.unit)
    for mid, unit, qty in db.execute(extra):
        if material_ids is None or mid in material_ids:
            entry(mid, unit).extra += qty
    bought = select(Purchase.material_id, Purchase.unit, func.sum(Purchase.quantity)).where(
        Purchase.voided_at.is_(None)).group_by(Purchase.material_id, Purchase.unit)
    for mid, unit, qty in db.execute(bought):
        if material_ids is None or mid in material_ids:
            entry(mid, unit).bought += qty
    if result:
        flags = db.execute(select(Material.id, Material.reusable, Material.unsuitable).where(
            Material.id.in_({mid for mid, _ in result}))).all()
        by_id = {mid: (reusable, unsuitable) for mid, reusable, unsuitable in flags}
        for (mid, _), c in result.items():
            c.reusable, c.unsuitable = by_id.get(mid, (False, False))
    return result


def by_material(db: Session, material_ids: set[UUID] | None = None) -> dict[UUID, list[Coverage]]:
    grouped: dict[UUID, list[Coverage]] = defaultdict(list)
    for (mid, _), c in compute(db, material_ids).items():
        grouped[mid].append(c)
    return grouped


def material_status(entries: list[Coverage] | None) -> str:
    """Worst status across units; materials no published task needs are 'none'."""
    if not entries:
        return "none"
    order = ["unsuitable", "pending", "partial", "covered", "reuse"]
    return min((c.status for c in entries), key=order.index)
