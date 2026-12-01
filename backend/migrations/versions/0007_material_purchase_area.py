"""material purchase owner area (归属区, kept once assigned)

Revision ID: 0007
Revises: 0006
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("materials", sa.Column("purchase_area_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.create_foreign_key("materials_purchase_area_id_fkey", "materials", "areas", ["purchase_area_id"], ["id"])


def downgrade():
    op.drop_constraint("materials_purchase_area_id_fkey", "materials", type_="foreignkey")
    op.drop_column("materials", "purchase_area_id")
