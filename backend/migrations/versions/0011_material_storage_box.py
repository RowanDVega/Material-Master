"""Record the current storage box of a material.

Revision ID: 0011
Revises: 0010
"""
import sqlalchemy as sa
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("materials", sa.Column("storage_box", sa.Text(), nullable=True))
    op.execute("""
        UPDATE materials SET requires_pose = false, version = version + 1, updated_at = CURRENT_TIMESTAMP
        WHERE requires_pose IS DISTINCT FROM false
    """)


def downgrade():
    op.drop_column("materials", "storage_box")
