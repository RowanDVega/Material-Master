"""Reconcile legacy ordering flags with recorded instance photos and purchase records."""
import argparse
import json
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from .config import Settings
from .db import Database
from .models import AuditLog, Material, MaterialLink, StoredFile
from .services import coverage, purchasing
from .services.common import audit


def _links_at(links, at):
    return [link for link in links if link.url and link.created_at <= at
            and (link.archived_at is None or at < link.archived_at)]


def _previous_link(links, edits, marked_at):
    candidates = _links_at(links, marked_at)
    if len(candidates) != 1:
        return None
    candidate = candidates[0]
    if candidate.updated_at is None or candidate.updated_at <= marked_at:
        return {"id": str(candidate.id), "url": candidate.url, "inferred": True}
    for event in reversed(edits):
        if not candidate.created_at <= event.created_at <= marked_at or not event.data.get("url"):
            continue
        if event.data.get("link_id") == str(candidate.id) or _links_at(links, event.created_at) == candidates:
            return {"id": str(candidate.id), "url": event.data["url"], "inferred": True}
    return None


def reconcile(db: Session, *, apply: bool = False, files_dir: Path | None = None,
              ordering_observed_at: dict[int, datetime] | None = None) -> dict:
    statement = select(Material).where(
        Material.ordering.is_(True), Material.archived_at.is_(None), Material.merged_into_id.is_(None),
        Material.reusable.is_(False), Material.unsuitable.is_(False),
    ).order_by(Material.id)
    materials = list(db.scalars(statement.with_for_update() if apply else statement))
    ids = {material.id for material in materials}
    ordering_observed_at = ordering_observed_at or {}
    counts = Counter({
        "checked": len(materials), "links_inferred": 0, "links_unconfirmed": 0,
        "receipt_from_photo": 0, "group_receipts": 0, "already_covered": 0, "still_ordering": 0, "no_order_timestamp": 0,
    })
    if not ids:
        return dict(counts)
    entries_by_material = coverage.by_material(db, ids)
    marks, edits = {}, defaultdict(list)
    for event in db.scalars(select(AuditLog).where(
        AuditLog.entity == "material", AuditLog.entity_id.in_(ids),
        AuditLog.action.in_(("updated", "link_saved")),
    ).order_by(AuditLog.created_at, AuditLog.id)):
        if event.action == "link_saved":
            edits[event.entity_id].append(event)
        elif event.data.get("changes", {}).get("ordering") == [False, True]:
            marks[event.entity_id] = event
    links, photos = defaultdict(list), defaultdict(list)
    for link in db.scalars(select(MaterialLink).where(MaterialLink.material_id.in_(ids))):
        links[link.material_id].append(link)
    groups = defaultdict(list)
    child_ids = set()
    for parent_id, child_id in db.execute(select(Material.parent_material_id, Material.id).where(
        Material.parent_material_id.in_(ids), Material.archived_at.is_(None), Material.merged_into_id.is_(None)
    )):
        groups[parent_id].append(child_id)
        child_ids.add(child_id)
    for photo in db.scalars(select(StoredFile).where(
        StoredFile.material_id.in_(ids | child_ids), StoredFile.kind == "photo", StoredFile.role == "instance",
        StoredFile.deleted_at.is_(None),
    ).order_by(StoredFile.created_at, StoredFile.id)):
        photos[photo.material_id].append(photo)

    def present(photo):
        return files_dir is None or (files_dir / photo.storage_key).is_file()

    for material in materials:
        mid = material.id
        mark = marks.get(mid)
        observed = mark.created_at if mark else ordering_observed_at.get(material.code)
        if observed is None:
            counts["no_order_timestamp"] += 1
        if material.ordering_link is None:
            selected = _previous_link(links[mid], edits[mid], mark.created_at) if mark else None
            counts["links_inferred" if selected else "links_unconfirmed"] += 1
            if selected and apply:
                material.ordering_link = selected
                material.version += 1
                audit(db, "material", mid, "legacy_ordering_link_inferred", "采购历史核对",
                      ordering_link=selected, ordering_event=mark.id)
        entries = entries_by_material.get(mid, [])
        if coverage.material_status(entries) == "covered":
            counts["already_covered"] += 1
            if apply:
                purchasing.close_order(db, material, "采购历史核对", historical=True, already_covered=True)
            continue
        photo = next((row for row in photos[mid]
                      if observed and row.created_at > observed and row.purchase_id is None and present(row)), None)
        if not photo and observed and groups[mid]:
            child_photos = [[row for row in photos[child] if present(row)] for child in groups[mid]]
            if all(child_photos):
                photo = min((row for rows in child_photos for row in rows if row.created_at > observed),
                            key=lambda row: row.created_at, default=None)
                if photo:
                    counts["group_receipts"] += 1
        if photo:
            counts["receipt_from_photo"] += 1
            if apply:
                purchasing.complete_order_from_photo(db, material, photo, "采购历史核对", entries=entries, historical=True)
                if mark is None:
                    audit(db, "material", mid, "legacy_ordering_observed", "采购历史核对",
                          observed_at=observed, evidence="数据库备份", photo_id=str(photo.id))
        else:
            counts["still_ordering"] += 1
    return dict(counts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Commit the audited updates")
    args = parser.parse_args()
    settings = Settings.from_env()
    db = Database(settings.database_url)
    try:
        with db.session() as session:
            if not args.apply:
                session.execute(text("SET TRANSACTION READ ONLY"))
            result = reconcile(session, apply=args.apply, files_dir=settings.files_dir)
    finally:
        db.engine.dispose()
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))


if __name__ == "__main__":
    main()
