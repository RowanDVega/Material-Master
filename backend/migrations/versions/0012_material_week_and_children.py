"""Keep storage assignments by week and associate split material items.

Revision ID: 0012
Revises: 0011
"""
import sqlalchemy as sa
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("materials", sa.Column("storage_week", sa.Integer(), nullable=True))
    op.execute("UPDATE materials SET storage_week = 0 WHERE storage_box IS NOT NULL")
    op.create_check_constraint("material_storage_week_and_box", "materials",
                               "(storage_box IS NULL) = (storage_week IS NULL)")
    op.add_column("materials", sa.Column("parent_material_id", sa.Uuid(), nullable=True))
    op.create_foreign_key("fk_material_parent", "materials", "materials", ["parent_material_id"], ["id"])
    op.create_index("ix_materials_parent_material_id", "materials", ["parent_material_id"])


def downgrade():
    op.drop_index("ix_materials_parent_material_id", table_name="materials")
    op.drop_constraint("fk_material_parent", "materials", type_="foreignkey")
    op.drop_column("materials", "parent_material_id")
    op.drop_constraint("material_storage_week_and_box", "materials", type_="check")
    op.drop_column("materials", "storage_week")
