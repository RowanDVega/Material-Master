"""How much of each material is needed, bought and still outstanding.

Demand is derived on every read from published tasks (a combo counts its members' materials),
plus open manual extra requests. Nothing is materialised, so publishing, editing or withdrawing a
task can never leave stale purchase needs behind.

RULE selects how task quantities turn into a purchase quantity:
  "pool": items form one shared pool that every task reuses, in any area. Tasks run one at a
          time, so the need is the largest quantity any single task (a combo counts as one task,
          its members' lines added up) uses at once. Outstanding = required − bought.
Units are labels only: 件/条/块… of one material count as the same thing, so every material has a
single entry, shown in the unit its task lines use most.
  "any":  the legacy behaviour: any valid purchase covers the material completely.
"""
import hashlib
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from decimal import Decimal
from uuid import UUID

from sqlalchemy import and_, func, select, update
from sqlalchemy.orm import Session, aliased

from ..models import AuditLog, Material, Purchase, PurchaseRequest, Task, TaskMaterial

RULE = "pool"
ZERO = Decimal(0)


@dataclass
class Coverage:
    material_id: UUID
    unit: str = "件"
    by_task: dict[UUID, Decimal] = field(default_factory=dict)   # quantity each published task uses
    task_area: dict[UUID, UUID] = field(default_factory=dict)
    extra: Decimal = ZERO                                          # open manual requests
    bought: Decimal = ZERO
    reusable: bool = False
    unsuitable: bool = False
    ordering: bool = False

    @property
    def tasks(self) -> set[UUID]:
        return set(self.by_task)

    @property
    def by_area(self) -> dict[UUID, Decimal]:
        """Per area, the largest single-task quantity there (what that area alone would need)."""
        result: dict[UUID, Decimal] = {}
        for task, qty in self.by_task.items():
            area = self.task_area[task]
            result[area] = max(result.get(area, ZERO), qty)
        return result

    @property
    def required(self) -> Decimal:
        task_need = max(self.by_task.values(), default=ZERO) if RULE == "pool" else sum(self.by_task.values(), ZERO)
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
        if self.ordering:
            return "ordering"
        return "partial" if self.bought > 0 else "pending"


STATUS_LABELS = {"covered": "已备齐", "ordering": "采购中", "partial": "部分到货", "pending": "待采购", "reuse": "复用已有", "unsuitable": "不适用"}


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
    """One Coverage per material, keyed (material_id, display unit)."""
    by_mid: dict[UUID, Coverage] = {}
    units: dict[UUID, Counter] = defaultdict(Counter)

    def entry(mid, unit) -> Coverage:
        if mid not in by_mid:
            by_mid[mid] = Coverage(mid, unit or "件")
        return by_mid[mid]

    for mid, unit, area, task, qty in demand_rows(db):
        if material_ids is None or mid in material_ids:
            c = entry(mid, unit)
            c.by_task[task] = c.by_task.get(task, ZERO) + qty
            c.task_area[task] = area
            if unit:
                units[mid][unit] += 1
    for mid, counts in units.items():
        by_mid[mid].unit = counts.most_common(1)[0][0]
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
    result = {(mid, c.unit): c for mid, c in by_mid.items()}
    if result:
        flags = db.execute(select(Material.id, Material.reusable, Material.unsuitable, Material.ordering).where(
            Material.id.in_({mid for mid, _ in result}))).all()
        by_id = {mid: (reusable, unsuitable, ordering) for mid, reusable, unsuitable, ordering in flags}
        for (mid, _), c in result.items():
            c.reusable, c.unsuitable, c.ordering = by_id.get(mid, (False, False, False))
    return result


def owner_of(material_id: UUID, by_area: dict[UUID, Decimal]) -> UUID | None:
    """The area a material is bought for (its purchase owner). A material shared by several areas is
    bought once, for the area whose single task needs the most at once (when first assigned, see
    `owners`); other areas reuse it and leave it out of their purchase lists. Ties are broken at random, but a stable random (a hash of
    material and area), so the owner does not move between page loads."""
    if not by_area:
        return None
    return min(by_area, key=lambda a: (-by_area[a], hashlib.md5(f"{material_id}:{a}".encode()).hexdigest()))


def owners(db: Session, cov: dict[UUID, list[Coverage]]) -> dict[UUID, UUID | None]:
    """Purchase owner area of each material. Once assigned it is stored on the material and kept:
    if another area later needs more, the owner area simply has more to buy. It is only reassigned
    when the owner area no longer uses the material at all. New assignments are saved in their own
    transaction, so this is safe to call from read-only handlers."""
    stored = dict(db.execute(select(Material.id, Material.purchase_area_id).where(Material.id.in_(list(cov)))).all()) if cov else {}
    result: dict[UUID, UUID | None] = {}
    changed: dict[UUID, tuple] = {}
    for mid, entries in cov.items():
        merged: dict[UUID, Decimal] = {}
        for c in entries:
            for a, q in c.by_area.items():
                merged[a] = max(merged.get(a, ZERO), q)
        keep = stored.get(mid)
        if keep is not None and keep in merged:
            result[mid] = keep
            continue
        result[mid] = owner_of(mid, merged)
        if result[mid] is not None and result[mid] != keep:
            changed[mid] = (keep, result[mid])
    if changed:
        with Session(bind=db.get_bind()) as s:
            for mid, (old, new) in changed.items():
                s.execute(update(Material).where(Material.id == mid).values(purchase_area_id=new))
                s.add(AuditLog(entity="material", entity_id=mid, action="purchase_area_assigned", actor="system",
                               data={"from": str(old) if old else None, "to": str(new)}))
            s.commit()
    return result


def by_material(db: Session, material_ids: set[UUID] | None = None) -> dict[UUID, list[Coverage]]:
    grouped: dict[UUID, list[Coverage]] = defaultdict(list)
    for (mid, _), c in compute(db, material_ids).items():
        grouped[mid].append(c)
    return grouped


def material_status(entries: list[Coverage] | None) -> str:
    """Status of the material's entry; materials no published task needs are 'none'."""
    if not entries:
        return "none"
    order = ["unsuitable", "pending", "partial", "ordering", "covered", "reuse"]
    return min((c.status for c in entries), key=order.index)
