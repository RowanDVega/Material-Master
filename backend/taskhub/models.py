"""Database tables.

Design rules:
- Every row has a stable UUID; tasks and materials also get a short sequential code (T0123 / M0456)
  that people can read aloud. Legacy UUIDs are preserved by the migration.
- One status column per task (draft → in_review ⇄ on_hold → approved → published, or rejected).
- Purchasing demand is *derived* from published tasks; only facts (purchases, manual extra requests)
  are stored.
- Soft delete is `archived_at`; history lives in `task_events` and `audit_log`.
"""
from datetime import date, datetime, timezone
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import (
    BigInteger, Boolean, CheckConstraint, Date, DateTime, ForeignKey, Identity, Index, Integer,
    Numeric, Sequence, SmallInteger, String, Text, UniqueConstraint, select, text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, column_property, mapped_column

from .db import Base
from .enums import CATEGORIES, REVIEW_STATUSES, STRUCTURES, TASK_STATUSES


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _in(column: str, values) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


Timestamp = DateTime(timezone=True)
Quantity = Numeric(12, 3)

task_code_seq = Sequence("task_code_seq", start=1)
material_code_seq = Sequence("material_code_seq", start=1)


# ── People ────────────────────────────────────────────────────────────────────

class Account(Base):
    """A reviewer login. Everything else on the LAN works without an account."""
    __tablename__ = "accounts"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    username: Mapped[str] = mapped_column(String(100))
    username_key: Mapped[str] = mapped_column(String(100), unique=True)
    password_hash: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    last_login_at: Mapped[datetime | None] = mapped_column(Timestamp)


class AccountSession(Base):
    __tablename__ = "account_sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    account_id: Mapped[UUID] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(Timestamp)


# ── Places ────────────────────────────────────────────────────────────────────

class Area(Base):
    """场景区, e.g. 餐厨与茶歇区. Top level grouping for tasks and purchasing."""
    __tablename__ = "areas"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(100), unique=True)
    description: Mapped[str] = mapped_column(Text, default="")
    position: Mapped[int] = mapped_column(Integer, default=0)
    icon: Mapped[str] = mapped_column(String(40), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    archived_at: Mapped[datetime | None] = mapped_column(Timestamp)


class Scene(Base):
    """场景 inside an area, e.g. 厨房 or 花店."""
    __tablename__ = "scenes"
    __table_args__ = (UniqueConstraint("area_id", "name"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    area_id: Mapped[UUID] = mapped_column(ForeignKey("areas.id"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    description: Mapped[str] = mapped_column(Text, default="")
    icon: Mapped[str] = mapped_column(String(40), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    archived_at: Mapped[datetime | None] = mapped_column(Timestamp)


# ── Materials ─────────────────────────────────────────────────────────────────

class Material(Base):
    __tablename__ = "materials"
    __table_args__ = (
        CheckConstraint(_in("category", [c.code for c in CATEGORIES]), name="material_category_fixed"),
        CheckConstraint(_in("structure", list(STRUCTURES)), name="material_structure_known"),
        CheckConstraint("merged_into_id IS NULL OR merged_into_id <> id", name="material_not_merged_into_self"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    code: Mapped[int] = mapped_column(Integer, material_code_seq, server_default=material_code_seq.next_value(), unique=True)
    name: Mapped[str] = mapped_column(String(300))
    category: Mapped[str] = mapped_column(String(20))
    # True when the category was assigned automatically and nobody has confirmed it yet.
    category_review: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # Category under the retired 12-class scheme, kept for traceability (empty for new materials).
    legacy_category: Mapped[str] = mapped_column(String(20), default="", server_default="")
    structure: Mapped[str] = mapped_column(String(20), default="rigid")
    brand: Mapped[str] = mapped_column(String(200), default="")
    spec: Mapped[str] = mapped_column(Text, default="")
    notes: Mapped[str] = mapped_column(Text, default="")
    memo: Mapped[str] = mapped_column(Text, default="")
    manager: Mapped[str] = mapped_column(String(100), default="")
    provenance: Mapped[str] = mapped_column(Text, default="")
    requires_pose: Mapped[bool | None] = mapped_column(Boolean)
    reusable: Mapped[bool] = mapped_column(Boolean, default=False)
    reusable_note: Mapped[str] = mapped_column(Text, default="")
    ordering: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    ordering_link: Mapped[dict | None] = mapped_column(JSONB)
    # The area this material is bought for (coverage.owners). Set once and kept, even when another
    # area later needs more; only reassigned when the owner area no longer uses it at all.
    purchase_area_id: Mapped[UUID | None] = mapped_column(ForeignKey("areas.id"))
    photo_area_id: Mapped[UUID | None] = mapped_column(ForeignKey("areas.id"), index=True)
    storage_box: Mapped[str | None] = mapped_column(Text)
    storage_week: Mapped[int | None] = mapped_column(Integer)
    parent_material_id: Mapped[UUID | None] = mapped_column(ForeignKey("materials.id"), index=True)
    unsuitable: Mapped[bool] = mapped_column(Boolean, default=False)
    unsuitable_reason: Mapped[str] = mapped_column(Text, default="")
    mesh_path: Mapped[str] = mapped_column(Text, default="")
    merged_into_id: Mapped[UUID | None] = mapped_column(ForeignKey("materials.id"), index=True)
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow, onupdate=utcnow)
    archived_at: Mapped[datetime | None] = mapped_column(Timestamp)
    version: Mapped[int] = mapped_column(Integer, default=1)


_material_child = Material.__table__.alias("storage_child")
Material.has_children = column_property(
    select(_material_child.c.id).where(_material_child.c.parent_material_id == Material.id)
    .correlate_except(_material_child).exists()
)


class MaterialAlias(Base):
    __tablename__ = "material_aliases"
    material_id: Mapped[UUID] = mapped_column(ForeignKey("materials.id", ondelete="CASCADE"), primary_key=True)
    alias_key: Mapped[str] = mapped_column(String(300), primary_key=True)
    alias: Mapped[str] = mapped_column(String(300))


class MaterialLink(Base):
    """Where to buy a material. One material may have several links (同款多渠道)."""
    __tablename__ = "material_links"
    __table_args__ = (CheckConstraint("kind IN ('online','offline')", name="material_link_kind"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    material_id: Mapped[UUID] = mapped_column(ForeignKey("materials.id"), index=True)
    kind: Mapped[str] = mapped_column(String(10), default="online")
    url: Mapped[str] = mapped_column(Text, default="")
    shop: Mapped[str] = mapped_column(String(300), default="")
    spec: Mapped[str] = mapped_column(Text, default="")
    notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    updated_at: Mapped[datetime | None] = mapped_column(Timestamp)
    archived_at: Mapped[datetime | None] = mapped_column(Timestamp)


class MaterialDistinctPair(Base):
    """A human decision that two materials are NOT the same item. Never re-asked."""
    __tablename__ = "material_distinct_pairs"
    __table_args__ = (CheckConstraint("a_id < b_id", name="distinct_pair_ordered"),)
    a_id: Mapped[UUID] = mapped_column(ForeignKey("materials.id"), primary_key=True)
    b_id: Mapped[UUID] = mapped_column(ForeignKey("materials.id"), primary_key=True)
    actor: Mapped[str] = mapped_column(String(100), default="")
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)


# ── Tasks ─────────────────────────────────────────────────────────────────────

class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        CheckConstraint(_in("status", list(TASK_STATUSES)), name="task_status_known"),
        CheckConstraint("kind IN ('single','combo')", name="task_kind_known"),
        CheckConstraint("score IS NULL OR score BETWEEN 1 AND 5", name="task_score_range"),
        CheckConstraint("combo_id IS NULL OR (combo_id <> id AND kind = 'single')", name="task_combo_member_single"),
        CheckConstraint("(combo_id IS NULL) = (combo_position IS NULL)", name="task_combo_position"),
        UniqueConstraint("combo_id", "combo_position", name="task_combo_order", deferrable=True, initially="DEFERRED"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    code: Mapped[int] = mapped_column(Integer, task_code_seq, server_default=task_code_seq.next_value(), unique=True)
    kind: Mapped[str] = mapped_column(String(10), default="single")
    area_id: Mapped[UUID] = mapped_column(ForeignKey("areas.id"), index=True)
    scene_id: Mapped[UUID | None] = mapped_column(ForeignKey("scenes.id"), index=True)
    name_zh: Mapped[str] = mapped_column(String(300), default="")
    name_en: Mapped[str] = mapped_column(String(300), default="")
    notes: Mapped[str] = mapped_column(Text, default="")
    submitter: Mapped[str] = mapped_column(String(100), default="", index=True)
    status: Mapped[str] = mapped_column(String(20), default="draft", index=True)
    score: Mapped[int | None] = mapped_column(SmallInteger)
    review_comment: Mapped[str] = mapped_column(Text, default="")
    combo_id: Mapped[UUID | None] = mapped_column(ForeignKey("tasks.id"), index=True)
    combo_position: Mapped[int | None] = mapped_column(Integer)
    video_path: Mapped[str] = mapped_column(Text, default="")
    claimed_by: Mapped[str] = mapped_column(String(100), default="")
    claimed_at: Mapped[datetime | None] = mapped_column(Timestamp)
    completed_at: Mapped[datetime | None] = mapped_column(Timestamp)
    request_id: Mapped[UUID | None] = mapped_column(unique=True)
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow, onupdate=utcnow)
    archived_at: Mapped[datetime | None] = mapped_column(Timestamp)
    version: Mapped[int] = mapped_column(Integer, default=1)
    content_version: Mapped[int] = mapped_column(Integer, default=1)
    # Advisory model pre-review ({score, decision, comment, duplicate_of, content_version, at}); never changes status.
    ai_review: Mapped[dict | None] = mapped_column(JSONB)


class TaskStep(Base):
    __tablename__ = "task_steps"
    task_id: Mapped[UUID] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"), primary_key=True)
    position: Mapped[int] = mapped_column(Integer, primary_key=True)
    text_zh: Mapped[str] = mapped_column(Text, default="")
    text_en: Mapped[str] = mapped_column(Text, default="")


class TaskMaterial(Base):
    __tablename__ = "task_materials"
    __table_args__ = (CheckConstraint("quantity > 0", name="task_material_quantity_positive"),)
    task_id: Mapped[UUID] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"), primary_key=True)
    material_id: Mapped[UUID] = mapped_column(ForeignKey("materials.id"), primary_key=True, index=True)
    position: Mapped[int] = mapped_column(Integer, default=0)
    quantity: Mapped[Decimal] = mapped_column(Quantity, default=Decimal(1))
    unit: Mapped[str] = mapped_column(String(20), default="件")
    note: Mapped[str] = mapped_column(Text, default="")
    # True when this task reuses something already on hand, so it adds no purchasing demand.
    reuse: Mapped[bool] = mapped_column(Boolean, default=False)


class MaterialDraft(Base):
    """A new-material proposal waiting for a human to decide: create it, or use an existing one."""
    __tablename__ = "material_drafts"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    data: Mapped[dict] = mapped_column(JSONB)
    candidates: Mapped[list] = mapped_column(JSONB, default=list)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    resolved_at: Mapped[datetime | None] = mapped_column(Timestamp)
    resolution: Mapped[dict] = mapped_column(JSONB, default=dict)


class Review(Base):
    """One review round: an immutable snapshot of the task content plus the decision."""
    __tablename__ = "reviews"
    __table_args__ = (
        CheckConstraint(_in("status", list(REVIEW_STATUSES)), name="review_status_known"),
        CheckConstraint("score IS NULL OR (status = 'approved' AND score BETWEEN 1 AND 5)", name="review_score_only_approved"),
        Index("one_open_review_per_task", "task_id", unique=True,
              postgresql_where=text("status IN ('pending','on_hold')")),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    task_id: Mapped[UUID] = mapped_column(ForeignKey("tasks.id"), index=True)
    content_version: Mapped[int] = mapped_column(Integer)
    snapshot: Mapped[dict] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)
    submitted_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    submitted_by: Mapped[str] = mapped_column(String(100), default="")
    claimed_by: Mapped[UUID | None] = mapped_column(ForeignKey("accounts.id"), index=True)
    claim_expires_at: Mapped[datetime | None] = mapped_column(Timestamp)
    decided_by: Mapped[UUID | None] = mapped_column(ForeignKey("accounts.id"))
    decided_by_name: Mapped[str] = mapped_column(String(100), default="")
    decided_at: Mapped[datetime | None] = mapped_column(Timestamp)
    score: Mapped[int | None] = mapped_column(SmallInteger)
    comment: Mapped[str] = mapped_column(Text, default="")
    pose_choices: Mapped[dict] = mapped_column(JSONB, default=dict)
    history: Mapped[list] = mapped_column(JSONB, default=list)


class TaskEvent(Base):
    """Human-readable history of a task (edits, decisions, publishing, claims)."""
    __tablename__ = "task_events"
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    task_id: Mapped[UUID] = mapped_column(ForeignKey("tasks.id"), index=True)
    kind: Mapped[str] = mapped_column(String(40))
    actor: Mapped[str] = mapped_column(String(100), default="")
    data: Mapped[dict] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow, index=True)


# ── Purchasing ────────────────────────────────────────────────────────────────

class PurchaseRequest(Base):
    """A manual extra need (补购) on top of what published tasks require."""
    __tablename__ = "purchase_requests"
    __table_args__ = (CheckConstraint("quantity > 0", name="purchase_request_quantity_positive"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    material_id: Mapped[UUID] = mapped_column(ForeignKey("materials.id"), index=True)
    area_id: Mapped[UUID | None] = mapped_column(ForeignKey("areas.id"))
    quantity: Mapped[Decimal] = mapped_column(Quantity)
    unit: Mapped[str] = mapped_column(String(20), default="件")
    note: Mapped[str] = mapped_column(Text, default="")
    actor: Mapped[str] = mapped_column(String(100), default="")
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    closed_at: Mapped[datetime | None] = mapped_column(Timestamp)


class Purchase(Base):
    """A fact: this many of a material were obtained on this date (optionally for an area)."""
    __tablename__ = "purchases"
    __table_args__ = (
        CheckConstraint("quantity > 0", name="purchase_quantity_positive"),
        CheckConstraint("source IN ('manual','workbook','legacy','photo')", name="purchase_source_known"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    material_id: Mapped[UUID] = mapped_column(ForeignKey("materials.id"), index=True)
    area_id: Mapped[UUID | None] = mapped_column(ForeignKey("areas.id"), index=True)
    quantity: Mapped[Decimal] = mapped_column(Quantity)
    unit: Mapped[str] = mapped_column(String(20), default="件")
    purchased_on: Mapped[date] = mapped_column(Date)
    note: Mapped[str] = mapped_column(Text, default="")
    snapshot: Mapped[dict] = mapped_column(JSONB, default=dict)
    source: Mapped[str] = mapped_column(String(20), default="manual")
    workbook_key: Mapped[str | None] = mapped_column(String(120), unique=True)
    actor: Mapped[str] = mapped_column(String(100), default="")
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    voided_at: Mapped[datetime | None] = mapped_column(Timestamp)
    void_reason: Mapped[str] = mapped_column(Text, default="")


# ── Files & history ───────────────────────────────────────────────────────────

class StoredFile(Base):
    __tablename__ = "files"
    __table_args__ = (CheckConstraint("kind IN ('photo','video')", name="file_kind_known"),
                      CheckConstraint("role IN ('demo','instance')", name="file_role_known"))
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    kind: Mapped[str] = mapped_column(String(10), default="photo")
    # Material photos: 'demo' 示范照片 (the product as sold, from its purchase link) or
    # 'instance' 实例照片 (the real object, photographed at registration or arrival).
    role: Mapped[str] = mapped_column(String(10), default="instance", server_default="instance")
    material_id: Mapped[UUID | None] = mapped_column(ForeignKey("materials.id"), index=True)
    link_id: Mapped[UUID | None] = mapped_column(ForeignKey("material_links.id"), index=True)
    purchase_id: Mapped[UUID | None] = mapped_column(ForeignKey("purchases.id"), index=True)
    task_id: Mapped[UUID | None] = mapped_column(ForeignKey("tasks.id"), index=True)
    storage_key: Mapped[str] = mapped_column(Text, unique=True)
    mime: Mapped[str] = mapped_column(String(100))
    size: Mapped[int] = mapped_column(BigInteger)
    original_name: Mapped[str] = mapped_column(Text, default="")
    has_thumb: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    deleted_at: Mapped[datetime | None] = mapped_column(Timestamp)


class PhotoArchiveMatch(Base):
    __tablename__ = "photo_archive_matches"
    __table_args__ = (
        CheckConstraint("status IN ('queued','matching','matched','review','failed','archived')", name="photo_archive_status_known"),
        Index("ix_photo_archive_queue", "status", "created_at"),
        Index("ix_photo_archive_area", "area_id", "created_at"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    area_id: Mapped[UUID] = mapped_column(ForeignKey("areas.id"))
    file_id: Mapped[UUID] = mapped_column(ForeignKey("files.id"), unique=True)
    status: Mapped[str] = mapped_column(String(12), default="queued", server_default="queued")
    candidates: Mapped[list] = mapped_column(JSONB, default=list)
    material_id: Mapped[UUID | None] = mapped_column(ForeignKey("materials.id"))
    demo_file_id: Mapped[UUID | None] = mapped_column(ForeignKey("files.id"))
    message: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow, onupdate=utcnow)


class AuditLog(Base):
    __tablename__ = "audit_log"
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    entity: Mapped[str] = mapped_column(String(40))
    entity_id: Mapped[UUID | None] = mapped_column(index=True)
    action: Mapped[str] = mapped_column(String(80))
    actor: Mapped[str] = mapped_column(String(100), default="")
    data: Mapped[dict] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow, index=True)


class IdempotencyKey(Base):
    """Remembers the response of a retried write (e.g. the collection backend's claim)."""
    __tablename__ = "idempotency_keys"
    key: Mapped[str] = mapped_column(String(120), primary_key=True)
    scope: Mapped[str] = mapped_column(String(40))
    fingerprint: Mapped[str] = mapped_column(String(64))
    response: Mapped[dict] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(Timestamp, default=utcnow)
