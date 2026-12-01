"""material photo role: 示范照片 (demo) or 实例照片 (instance)

Revision ID: 0008
Revises: 0007
"""
from alembic import op
import sqlalchemy as sa

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("files", sa.Column("role", sa.String(10), nullable=False, server_default="instance"))
    op.create_check_constraint("file_role_known", "files", "role IN ('demo','instance')")


def downgrade():
    op.drop_constraint("file_role_known", "files", type_="check")
    op.drop_column("files", "role")
