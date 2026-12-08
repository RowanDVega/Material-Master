"""Keep incoming archive photos and matching state separate from material photos.

Revision ID: 0014
Revises: 0013
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "photo_archive_matches",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("area_id", sa.Uuid(), sa.ForeignKey("areas.id"), nullable=False),
        sa.Column("file_id", sa.Uuid(), sa.ForeignKey("files.id"), nullable=False, unique=True),
        sa.Column("status", sa.String(12), server_default="queued", nullable=False),
        sa.Column("candidates", JSONB(), nullable=False),
        sa.Column("material_id", sa.Uuid(), sa.ForeignKey("materials.id")),
        sa.Column("demo_file_id", sa.Uuid(), sa.ForeignKey("files.id")),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("status IN ('queued','matching','matched','review','failed','archived')",
                           name="photo_archive_status_known"),
    )
    op.create_index("ix_photo_archive_queue", "photo_archive_matches", ["status", "created_at"])
    op.create_index("ix_photo_archive_area", "photo_archive_matches", ["area_id", "created_at"])


def downgrade():
    op.drop_table("photo_archive_matches")
