"""Remember the selected order link and support photo-confirmed purchase records.

Revision ID: 0013
Revises: 0012
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("materials", sa.Column("ordering_link", JSONB(), nullable=True))
    op.add_column("material_links", sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True))
    op.execute("""
        UPDATE material_links AS link SET updated_at = history.latest
        FROM (
            SELECT entity_id, data->>'url' AS url, max(created_at) AS latest
            FROM audit_log
            WHERE entity = 'material' AND action = 'link_saved' AND data->>'url' <> ''
            GROUP BY entity_id, data->>'url'
        ) AS history
        WHERE history.entity_id = link.material_id AND history.url = link.url
          AND history.latest >= link.created_at
    """)
    op.drop_constraint("purchase_source_known", "purchases", type_="check")
    op.create_check_constraint("purchase_source_known", "purchases",
                               "source IN ('manual','workbook','legacy','photo')")


def downgrade():
    op.execute("UPDATE purchases SET source = 'manual' WHERE source = 'photo'")
    op.drop_constraint("purchase_source_known", "purchases", type_="check")
    op.create_check_constraint("purchase_source_known", "purchases",
                               "source IN ('manual','workbook','legacy')")
    op.drop_column("material_links", "updated_at")
    op.drop_column("materials", "ordering_link")
