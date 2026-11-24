"""Mapping from the retired 12-class functional scheme to the everyday categories (2026-11).

`data/category_map_2026-11.tsv` holds one AI-assisted decision per material (id, new code, sure 0/1),
so both the live migration and a fresh legacy import produce the same result. Materials missing from
the file (created in the old system later) fall back to a coarse old→new table and are flagged for review.
"""
from functools import cache
from pathlib import Path
from uuid import UUID

MAP_FILE = Path(__file__).parent / "data" / "category_map_2026-11.tsv"

LEGACY_CODES = ("sets", "food_props", "materials", "parts", "wearables", "covers", "containers",
                "supports", "tools", "information", "toys", "objects")

FALLBACK = {
    "sets": "other", "food_props": "food", "materials": "art", "parts": "tools", "wearables": "clothing",
    "covers": "home", "containers": "kitchen", "supports": "home", "tools": "tools", "information": "books",
    "toys": "toys", "objects": "other",
}


@cache
def decisions() -> dict[UUID, tuple[str, bool]]:
    out = {}
    for line in MAP_FILE.read_text(encoding="utf-8").splitlines():
        if line.strip():
            mid, code, sure = line.split("\t")
            out[UUID(mid)] = (code, sure == "1")
    return out


def new_category(material_id: UUID, legacy_code: str) -> tuple[str, bool, bool]:
    """→ (category, needs_review, from_map)."""
    hit = decisions().get(material_id)
    if hit:
        return hit[0], not hit[1], True
    return FALLBACK.get(legacy_code, "other"), True, False
