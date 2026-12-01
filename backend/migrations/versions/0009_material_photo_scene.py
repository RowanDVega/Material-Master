"""Associate photo registrations with a scene.

Revision ID: 0009
Revises: 0008
"""
import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("materials", sa.Column("photo_scene_id", sa.Uuid(), nullable=True))
    op.create_foreign_key("fk_materials_photo_scene", "materials", "scenes", ["photo_scene_id"], ["id"])
    op.create_index("ix_materials_photo_scene_id", "materials", ["photo_scene_id"])


def downgrade():
    op.drop_index("ix_materials_photo_scene_id", table_name="materials")
    op.drop_constraint("fk_materials_photo_scene", "materials", type_="foreignkey")
    op.drop_column("materials", "photo_scene_id")
