"""place icons

Give every area and scene a small icon, guessed from its name (editable later).

Revision ID: 0003
Revises: 0002
"""
from alembic import op
import sqlalchemy as sa

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade():
    from taskhub.icons import guess

    op.add_column("areas", sa.Column("icon", sa.String(40), server_default="", nullable=False))
    op.add_column("scenes", sa.Column("icon", sa.String(40), server_default="", nullable=False))
    conn = op.get_bind()
    for table, is_area in (("areas", True), ("scenes", False)):
        for pid, name in conn.execute(sa.text(f"SELECT id, name FROM {table}")).all():
            conn.execute(sa.text(f"UPDATE {table} SET icon = :i WHERE id = :p"), {"i": guess(name, area=is_area), "p": pid})


def downgrade():
    op.drop_column("scenes", "icon")
    op.drop_column("areas", "icon")
