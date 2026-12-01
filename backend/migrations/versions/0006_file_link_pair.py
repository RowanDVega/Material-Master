"""pair material photos with material links

Revision ID: 0006
Revises: 0005
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("files", sa.Column("link_id", UUID(as_uuid=True), sa.ForeignKey("material_links.id"), nullable=True))
    op.create_index("ix_files_link_id", "files", ["link_id"])


def downgrade():
    op.drop_index("ix_files_link_id", table_name="files")
    op.drop_column("files", "link_id")
