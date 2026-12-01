"""Group photo materials directly by area.

Revision ID: 0010
Revises: 0009
"""
import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("materials", sa.Column("photo_area_id", sa.Uuid(), nullable=True))
    op.create_foreign_key("fk_materials_photo_area", "materials", "areas", ["photo_area_id"], ["id"])
    op.create_index("ix_materials_photo_area_id", "materials", ["photo_area_id"])
    op.execute("""
        UPDATE materials AS material
        SET photo_area_id = scene.area_id
        FROM scenes AS scene
        WHERE material.photo_scene_id = scene.id
    """)


def downgrade():
    op.drop_index("ix_materials_photo_area_id", table_name="materials")
    op.drop_constraint("fk_materials_photo_area", "materials", type_="foreignkey")
    op.drop_column("materials", "photo_area_id")
