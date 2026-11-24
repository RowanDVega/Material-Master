"""Rebuild the taskhub database from a legacy material-graph database.

Usage:
    python -m taskhub.legacy_import --legacy-url URL --target-url URL [--uploads DIR] [--files-dir DIR] [--yes]

The target schema is dropped and recreated every run, so the import can be repeated against a
fresh dump right before cutover. The legacy database is only read. Legacy UUIDs are kept, so
links, exported workbooks and the collection backend keep working.
A reconciliation report (legacy vs new counts) is printed at the end; any mismatch exits non-zero.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import unicodedata
from collections import defaultdict
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from sqlalchemy import create_engine, insert, text

from . import models as m

from .category_map import LEGACY_CODES, new_category
from .icons import guess as guess_icon

EXPECTED_LEGACY_REVISION = "material_manager_v1"
LEGACY_CATEGORY = {uuid5(NAMESPACE_URL, "material-graph:fixed-category:v1:" + c): c for c in LEGACY_CODES}
PROVENANCE_PREFIXES = ("旧系统导入", "本批原表建档", "任务设计CSV导入", "2026-11-12漏导入", "分类复核")
LEGACY_FOOD_NOTICE = "食品道具政策：统一使用塑料仿真道具。"
NOW = datetime.now(timezone.utc)


def username_key(name: str) -> str:
    return unicodedata.normalize("NFKC", name).strip().casefold()


def split_notes(notes: str) -> tuple[str, str]:
    """Separate import boilerplate (kept as read-only provenance) from human notes."""
    lines = [line for line in (notes or "").split("\n")]
    if lines and lines[0].startswith(LEGACY_FOOD_NOTICE):
        lines = lines[1:]  # the UI shows the food policy automatically for food props
    body = "\n".join(lines).strip()
    if body.startswith(PROVENANCE_PREFIXES):
        return "", body
    return body, ""


def count(conn, table_and_filter: str) -> int:
    return conn.execute(text("select count(*) from " + table_and_filter)).scalar()


def rows(conn, sql: str, **params):
    return [dict(r._mapping) for r in conn.execute(text(sql), params)]


class Importer:
    def __init__(self, legacy_url: str, target_url: str, uploads: Path | None, files_dir: Path | None):
        self.legacy = create_engine(legacy_url)
        self.target = create_engine(target_url)
        self.uploads = uploads
        self.files_dir = files_dir
        self.report: list[tuple[str, int, int]] = []
        self.notes: list[str] = []

    # ── helpers ──
    def check(self, label: str, legacy: int, new: int):
        self.report.append((label, legacy, new))

    def run(self):
        with self.legacy.connect() as src:
            revision = src.execute(text("select version_num from alembic_version")).scalar()
            if revision != EXPECTED_LEGACY_REVISION:
                sys.exit(f"Legacy schema revision is {revision!r}, expected {EXPECTED_LEGACY_REVISION!r}. "
                         "Review the importer before running it against a changed schema.")
            src.execute(text("set transaction read only"))
            self.reset_schema()
            with self.target.begin() as dst:
                self.accounts(src, dst)
                self.places(src, dst)
                self.materials(src, dst)
                self.tasks(src, dst)
                self.reviews(src, dst)
                self.purchasing(src, dst)
                self.files(src, dst)
                self.drafts(src, dst)
                self.audit(src, dst)
                self.sequences(dst)
        return self.print_report()

    def reset_schema(self):
        """Empty the target database and build the schema through Alembic (so upgrades keep working)."""
        from alembic import command
        from alembic.config import Config
        with self.target.begin() as conn:
            conn.execute(text("DROP SCHEMA public CASCADE"))
            conn.execute(text("CREATE SCHEMA public"))
        config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
        config.set_main_option("script_location", str(Path(__file__).resolve().parents[1] / "migrations"))
        config.attributes["url"] = self.target.url.render_as_string(hide_password=False)
        command.upgrade(config, "head")

    # ── sections ──
    def accounts(self, src, dst):
        legacy = rows(src, "select * from reviewers order by created_at")
        self.account_by_name = {}
        for r in legacy:
            dst.execute(insert(m.Account), dict(
                id=r["id"], username=r["username"], username_key=username_key(r["username"]),
                password_hash=r["password_hash"], created_at=r["created_at"]))
            self.account_by_name[r["username"]] = r["id"]
        self.check("审核员账号", len(legacy), count(dst, "accounts"))

    def places(self, src, dst):
        areas = rows(src, "select * from scenes where not archived order by name")
        for i, r in enumerate(areas):
            dst.execute(insert(m.Area), dict(id=r["id"], name=r["name"], description=r["description"] or "",
                                             position=i, created_at=r["created_at"],
                                             icon=guess_icon(r["name"], area=True)))
        self.area_ids = {r["id"] for r in areas}
        scenes = rows(src, "select * from subscenes order by created_at")
        for r in scenes:
            if r["scene_id"] not in self.area_ids:
                self.notes.append(f"子场景 {r['name']} 的上级场景已归档，跳过")
                continue
            dst.execute(insert(m.Scene), dict(
                id=r["id"], area_id=r["scene_id"], name=r["name"], description=r["description"] or "",
                icon=guess_icon(r["name"]), created_at=r["created_at"], archived_at=NOW if r["archived"] else None))
        self.check("场景区（主场景）", len(areas), count(dst, "areas"))
        self.check("场景（子场景）", len(scenes), count(dst, "scenes"))

    def materials(self, src, dst):
        legacy = rows(src, "select * from materials order by created_at, id")
        via_map = via_fallback = 0
        for code, r in enumerate(legacy, start=1):
            old = LEGACY_CATEGORY[r["category_id"]]
            category, review, from_map = new_category(r["id"], old)
            if not r["merged_into_id"]:
                via_map += from_map
                via_fallback += not from_map
            notes, provenance = split_notes(r["notes"])
            spec = "；".join(p for p in (r["specification"], r["model"] and f"型号 {r['model']}",
                                         r["composition"] and f"材质 {r['composition']}") if p)
            dst.execute(insert(m.Material), dict(
                id=r["id"], code=code, name=r["name"], category=category, legacy_category=old,
                category_review=review and not r["merged_into_id"],
                structure=r["structure_type"], brand=r["brand"] or "", spec=spec, notes=notes,
                memo=r["memo"] or "", manager=r["manager"] or "", provenance=provenance,
                requires_pose=r["requires_pose"], reusable=r["reusable"], unsuitable=r["unsuitable"],
                unsuitable_reason=r["unsuitable_reason"] or "", mesh_path=r["mesh_path"] or "",
                merged_into_id=None, created_at=r["created_at"], updated_at=r["created_at"],
                archived_at=NOW if r["archived"] else None, version=r["version"]))
        for r in legacy:  # second pass: self references
            if r["merged_into_id"]:
                dst.execute(text("update materials set merged_into_id=:t where id=:i"),
                            dict(t=r["merged_into_id"], i=r["id"]))
        for _ in range(5):  # merged materials follow the category of what they were merged into
            dst.execute(text("update materials m set category = t.category from materials t "
                             "where m.merged_into_id = t.id and m.category is distinct from t.category"))
        self.notes.append(f"分类：{via_map} 个物料按映射表归类，{via_fallback} 个按旧类别兜底（已标记待确认）")
        aliases = rows(src, "select * from material_aliases")
        seen = set()
        for r in aliases:
            key = (r["material_id"], r["normalized_name"])
            if key in seen:
                continue
            seen.add(key)
            dst.execute(insert(m.MaterialAlias), dict(material_id=r["material_id"], alias=r["name"],
                                                      alias_key=r["normalized_name"]))
        links = rows(src, "select * from purchase_sources order by created_at")
        for r in links:
            dst.execute(insert(m.MaterialLink), dict(
                id=r["id"], material_id=r["material_id"], kind=r["kind"], url=r["url"] or "",
                shop=r["shop"] or "", spec=r["specification"] or "", notes=r["notes"] or "",
                created_at=r["created_at"], archived_at=NOW if r["archived"] else None))
        ids = {r["id"] for r in legacy}
        pairs = set()
        for r in rows(src, "select left_id, right_id from material_pair_decisions where manual and decision='DIFFERENT'"):
            try:
                a, b = sorted((UUID(r["left_id"]), UUID(r["right_id"])), key=str)
            except ValueError:
                continue
            if a in ids and b in ids and a != b:
                pairs.add((a, b) if str(a) < str(b) else (b, a))
        for a, b in pairs:
            dst.execute(insert(m.MaterialDistinctPair), dict(a_id=a, b_id=b, actor="迁移"))
        self.check("物料（含已合并）", len(legacy), count(dst, "materials"))
        self.check("已合并物料", sum(1 for r in legacy if r["merged_into_id"]), count(dst, "materials where merged_into_id is not null"))
        self.check("活动物料", sum(1 for r in legacy if not r["archived"] and not r["merged_into_id"]), count(dst, "materials where archived_at is null and merged_into_id is null"))
        self.check("物料别名（去重后）", len(seen), count(dst, "material_aliases"))
        self.check("购买链接", len(links), count(dst, "material_links"))
        self.notes.append(f"人工“非同款”判定 {len(pairs)} 对")

    def tasks(self, src, dst):
        legacy = rows(src, "select * from tasks order by created_at, id")
        reviews = rows(src, "select * from task_reviews order by created_at, id")
        by_task = defaultdict(list)
        for r in reviews:
            by_task[r["task_id"]].append(r)
        claims = {}
        for r in rows(src, "select entity_id, data, created_at from audit_events "
                           "where action='collection_claimed' order by created_at"):
            claims[r["entity_id"]] = (r["data"].get("claimant", ""), r["created_at"])
        self.legacy_tasks = legacy
        status_counts = defaultdict(int)
        for code, r in enumerate(legacy, start=1):
            status = self.task_status(r)
            status_counts[status] += 1
            score, comment = self.task_verdict(r, by_task[r["id"]], status)
            claimed_by, claimed_at = ("", None)
            if r["collection_status"] in ("claimed", "completed"):
                claimed_by, claimed_at = claims.get(r["id"], ("未知领取人", r["created_at"]))
            dst.execute(insert(m.Task), dict(
                id=r["id"], code=code, kind="combo" if r["is_composite"] else "single",
                area_id=r["scene_id"], scene_id=r["subscene_id"], name_zh=r["name_zh"], name_en=r["name_en"],
                notes=r["notes"] or "", submitter=r["submitter"] or "", status=status, score=score,
                review_comment=comment, combo_id=None, combo_position=None, video_path=r["video_path"] or "",
                claimed_by=claimed_by, claimed_at=claimed_at,
                completed_at=claimed_at if r["collection_status"] == "completed" else None,
                request_id=r["request_id"], created_at=r["created_at"], updated_at=r["created_at"],
                archived_at=NOW if r["archived"] else None, version=r["version"],
                content_version=r["content_version"]))
        for r in legacy:
            if r["parent_task_id"]:
                dst.execute(text("update tasks set combo_id=:c, combo_position=:p where id=:i"),
                            dict(c=r["parent_task_id"], p=r["component_position"], i=r["id"]))
        steps = rows(src, "select * from subtasks order by task_id, position")
        position = defaultdict(int)
        for r in steps:
            dst.execute(insert(m.TaskStep), dict(task_id=r["task_id"], position=position[r["task_id"]],
                                                 text_zh=r["text_zh"] or "", text_en=r["text_en"] or ""))
            position[r["task_id"]] += 1
        materials = rows(src, "select tm.*, m.name from task_materials tm join materials m on m.id=tm.material_id "
                              "order by tm.task_id, m.name")
        order = defaultdict(int)
        for r in materials:
            dst.execute(insert(m.TaskMaterial), dict(
                task_id=r["task_id"], material_id=r["material_id"], position=order[r["task_id"]],
                quantity=r["quantity"], unit=r["unit"], note=r["reuse_note"] or "", reuse=r["reuse_unresolved"]))
            order[r["task_id"]] += 1
        self.check("任务", len(legacy), count(dst, "tasks"))
        self.check("已发布任务", sum(1 for r in legacy if r["review_state"] == "approved" and r["publication_state"] == "published"), count(dst, "tasks where status='published'"))
        self.check("审核通过（含已发布）", sum(1 for r in legacy if r["review_state"] == "approved"), count(dst, "tasks where status in ('approved','published')"))
        self.check("组合任务", sum(1 for r in legacy if r["is_composite"]), count(dst, "tasks where kind='combo'"))
        self.check("组合成员", sum(1 for r in legacy if r["parent_task_id"]), count(dst, "tasks where combo_id is not null"))
        self.check("已领取任务", sum(1 for r in legacy if r["collection_status"] in ("claimed", "completed")), count(dst, "tasks where claimed_at is not null"))
        self.check("已归档任务", sum(1 for r in legacy if r["archived"]), count(dst, "tasks where archived_at is not null"))
        self.check("任务步骤", len(steps), count(dst, "task_steps"))
        self.check("任务物料", len(materials), count(dst, "task_materials"))
        for status, n in sorted(status_counts.items()):
            self.notes.append(f"任务状态 {status}: {n}")

    @staticmethod
    def task_status(r) -> str:
        review = r["review_state"]
        if review == "approved":
            return "published" if r["publication_state"] == "published" else "approved"
        return {"pending": "in_review", "deferred": "on_hold", "rejected": "rejected"}.get(review, "draft")

    @staticmethod
    def task_verdict(task, reviews, status) -> tuple[int | None, str]:
        """Replicates the legacy score / visible review comment rules."""
        score = None
        if task["review_state"] == "approved":
            current = [r for r in reviews if r["content_version"] == task["content_version"] and r["state"] == "approved"]
            if current:
                score = current[-1]["score"]
        comment = ""
        ordered = sorted((r for r in reviews if r["content_version"] <= task["content_version"]),
                         key=lambda r: (r["content_version"], r["created_at"]), reverse=True)
        wanted = "approve" if status in ("approved", "published") else "reject" if status == "rejected" else None
        if wanted:
            for r in ordered:
                for decision in reversed(r["decision_history"] or []):
                    if decision.get("decision") == wanted and not decision.get("reason"):
                        return score, decision.get("comment", "") or ""
                if wanted == "reject" and r["state"] == "rejected":
                    return score, r["comment"] or ""
        return score, comment

    def reviews(self, src, dst):
        legacy = rows(src, "select * from task_reviews order by created_at, id")
        status_map = {"deferred": "on_hold"}
        for r in legacy:
            dst.execute(insert(m.Review), dict(
                id=r["id"], task_id=r["task_id"], content_version=r["content_version"], snapshot=r["snapshot"],
                status=status_map.get(r["state"], r["state"]), submitted_at=r["created_at"],
                decided_by=self.account_by_name.get(r["reviewer"]), decided_by_name=r["reviewer"] or "",
                decided_at=r["decided_at"], score=r["score"], comment=r["comment"] or "",
                history=r["decision_history"] or []))
        self.check("审核记录", len(legacy), count(dst, "reviews"))

    def purchasing(self, src, dst):
        manual = rows(src, "select * from purchase_needs where task_id is null and state='open'")
        for r in manual:
            dst.execute(insert(m.PurchaseRequest), dict(
                id=r["id"], material_id=r["material_id"], quantity=r["quantity"], unit=r["unit"],
                note=r["notes"] or "", created_at=r["created_at"]))
        records = rows(src, "select * from purchase_records order by created_at")
        self.purchase_first_id = {}
        written = 0
        for r in records:
            snapshot = r["snapshot"] or {}
            allocations = [a for a in snapshot.get("scene_allocations") or [] if UUID(a["scene_id"]) in self.area_ids]
            # Allocations record which area the purchase was for (and that area's need at the time);
            # the record quantity is what was actually bought. Any surplus goes to the first area.
            parts = [(UUID(a["scene_id"]), Decimal(a["quantity"])) for a in allocations] or [(None, r["quantity"])]
            surplus = r["quantity"] - sum(q for _, q in parts)
            parts[0] = (parts[0][0], parts[0][1] + surplus)
            parts = [(area, q) for area, q in parts if q > 0]
            source = "workbook" if snapshot.get("workbook_row_id") else "legacy"
            for index, (area_id, quantity) in enumerate(parts):
                pid = r["id"] if index == 0 else uuid4()
                dst.execute(insert(m.Purchase), dict(
                    id=pid, material_id=r["material_id"], area_id=area_id, quantity=quantity, unit=r["unit"],
                    purchased_on=r["purchase_date"], note=r["notes"] or "", snapshot=snapshot, source=source,
                    created_at=r["created_at"], voided_at=NOW if r["voided"] else None))
                written += 1
        legacy_total = sum(r["quantity"] for r in records if not r["voided"])
        with_allocation = sum(1 for r in records if (r["snapshot"] or {}).get("scene_allocations"))
        self.check("手工补购需求", len(manual), count(dst, "purchase_requests"))
        self.check("采购记录（旧）→ 新（按区拆分）", len(records), count(dst, "purchases"))
        self.check("有效采购总数量", int(legacy_total), int(dst.execute(text("select coalesce(sum(quantity),0) from purchases where voided_at is null")).scalar()))
        self.notes.append(f"有效采购总数量 {legacy_total}；带区分配的记录 {with_allocation}")

    def files(self, src, dst):
        legacy = rows(src, "select * from attachments where not archived order by created_at")
        copied = missing = 0
        for r in legacy:
            key = "legacy/" + r["file_key"]
            thumb_name = r["file_key"].rsplit(".", 1)[0] + ".thumb.png"
            has_thumb = True
            if self.uploads and self.files_dir:
                source = self.uploads / r["file_key"]
                target = self.files_dir / key
                target.parent.mkdir(parents=True, exist_ok=True)
                if source.is_file():
                    if not target.exists():
                        shutil.copy2(source, target)
                    copied += 1
                else:
                    missing += 1
                thumb = self.uploads / thumb_name
                has_thumb = thumb.is_file()
                if has_thumb and not (self.files_dir / ("legacy/" + thumb_name)).exists():
                    shutil.copy2(thumb, self.files_dir / ("legacy/" + thumb_name))
            dst.execute(insert(m.StoredFile), dict(
                id=r["id"], kind="photo", material_id=r["material_id"], purchase_id=r["record_id"],
                storage_key=key, mime=r["media_type"], size=r["size"], has_thumb=has_thumb,
                created_at=r["created_at"]))
        self.check("照片", len(legacy), count(dst, "files"))
        if self.uploads:
            self.notes.append(f"照片文件已复制 {copied} 个，缺失 {missing} 个")
            if missing:
                self.report.append(("照片文件缺失", 0, missing))

    def drafts(self, src, dst):
        legacy = rows(src, "select * from material_submissions where state='needs_confirmation' order by created_at")
        for r in legacy:
            result = r["result"] or {}
            dst.execute(insert(m.MaterialDraft), dict(
                id=r["id"], data=r["input"], created_at=r["created_at"],
                candidates=[x for x in result.get("matches", []) if isinstance(x, dict)],
                note=(result.get("resolution") or {}).get("reason", "")))
        self.check("待人工确认的新物料", len(legacy), count(dst, "material_drafts"))

    def audit(self, src, dst):
        legacy = rows(src, "select * from audit_events order by created_at")
        for r in legacy:
            dst.execute(insert(m.AuditLog), dict(entity="legacy", entity_id=r["entity_id"],
                                                 action="legacy." + r["action"], data=r["data"] or {},
                                                 created_at=r["created_at"]))
        self.check("历史审计事件", len(legacy), count(dst, "audit_log"))

    def sequences(self, dst):
        dst.execute(text("select setval('task_code_seq', (select coalesce(max(code),0)+1 from tasks), false)"))
        dst.execute(text("select setval('material_code_seq', (select coalesce(max(code),0)+1 from materials), false)"))

    def print_report(self) -> int:
        failed = False
        print("\n对账报告（旧系统 → 新系统）")
        print("-" * 52)
        for label, old, new in self.report:
            ok = old == new or label.startswith("采购记录（旧）")
            failed |= not ok
            print(f"{'✓' if ok else '✗'} {label:<28} {old:>7} → {new:<7}")
        for note in self.notes:
            print("  ·", note)
        return 1 if failed else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--legacy-url", required=True)
    parser.add_argument("--target-url", required=True)
    parser.add_argument("--uploads", type=Path, help="legacy uploads directory (to copy photos)")
    parser.add_argument("--files-dir", type=Path, help="taskhub files directory")
    parser.add_argument("--yes", action="store_true", help="confirm that the target database will be wiped")
    args = parser.parse_args()
    if not args.yes:
        sys.exit("This drops and recreates every taskhub table in the target database. Re-run with --yes.")
    sys.exit(Importer(args.legacy_url, args.target_url, args.uploads, args.files_dir).run())


if __name__ == "__main__":
    main()
