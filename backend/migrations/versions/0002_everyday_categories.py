"""everyday categories

Replace the abstract 12-class functional scheme with everyday product categories. The old code is
kept in materials.legacy_category; AI-assigned categories it was unsure about are flagged for review.

Revision ID: 0002
Revises: 0001
"""
from alembic import op
import sqlalchemy as sa

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

NEW = ("food", "kitchen", "cleaning", "personal_care", "clothing", "home", "decor", "stationery", "art", "books",
       "electronics", "tools", "packaging", "toys", "health", "pets", "garden", "lab", "other")
OLD = ("sets", "food_props", "materials", "parts", "wearables", "covers", "containers", "supports", "tools",
       "information", "toys", "objects")


def _in(values):
    return "category IN (" + ", ".join(f"'{v}'" for v in values) + ")"


def upgrade():
    from taskhub.category_map import new_category

    op.add_column("materials", sa.Column("category_review", sa.Boolean(), server_default="false", nullable=False))
    op.add_column("materials", sa.Column("legacy_category", sa.String(20), server_default="", nullable=False))
    op.drop_constraint("material_category_fixed", "materials", type_="check")
    conn = op.get_bind()
    conn.execute(sa.text("UPDATE materials SET legacy_category = category"))
    rows = conn.execute(sa.text("SELECT id, category FROM materials WHERE merged_into_id IS NULL")).all()
    update = sa.text("UPDATE materials SET category = :c, category_review = :r WHERE id = :i")
    for mid, old in rows:
        code, review, _ = new_category(mid, old)
        conn.execute(update, {"c": code, "r": review, "i": mid})
    # merged materials simply follow whatever they were merged into (chains resolve within a few passes)
    for _ in range(5):
        conn.execute(sa.text(
            "UPDATE materials m SET category = t.category, category_review = false FROM materials t "
            "WHERE m.merged_into_id = t.id AND m.category IS DISTINCT FROM t.category"))
    op.create_check_constraint("material_category_fixed", "materials", _in(NEW))


def downgrade():
    op.drop_constraint("material_category_fixed", "materials", type_="check")
    op.execute("UPDATE materials SET category = legacy_category WHERE legacy_category <> ''")
    op.execute("UPDATE materials SET category = 'objects' WHERE category NOT IN ("
               + ", ".join(f"'{v}'" for v in OLD) + ")")
    op.create_check_constraint("material_category_fixed", "materials", _in(OLD))
    op.drop_column("materials", "legacy_category")
    op.drop_column("materials", "category_review")
