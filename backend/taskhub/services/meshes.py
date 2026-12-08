"""3D Mesh asset & refinement workbench service (merged from port 8752 review_server.py).

Unifies:
- Main assets (<assets>/<obj>/<obj>_asset) and timestamped backups (<obj>_asset_backup_<YYYYmmdd-HHMMSS>)
- Unpromoted candidate meshes across ALL refinement runs (<run>/<obj>/deliver), rework history snapshots
  (<run>/<obj>/history/<snap>), and raw turntable reconstructions (<raw_models>/<obj>/visual.obj)
- Movable joint annotations & demo video keyframe extraction (<assets>/<obj>/<obj>_joints/)
- Agent rework orchestration (Codex / Antigravity)
- Real-time PostgreSQL bidirectional linkage with Materials (via Material.mesh_path)
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import BinaryIO

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..config import Settings
from ..enums import CATEGORY_BY_CODE, STRUCTURES
from ..errors import AppError, conflict, invalid, not_found
from ..events import bus
from ..models import Material, StoredFile
from .common import audit
from .materials import code as material_code

log = logging.getLogger("taskhub.meshes")

TS = "%Y%m%d-%H%M%S"
OBJ_RE = re.compile(r"^[A-Za-z0-9_\-]+$")
RUN_SKIP = {"refine_scores", "refine_viewer", "refine_tooltest", "refine"}

AGENTS = {
    "codex-gpt-6.2-astra-max": {"engine": "codex", "model": "gpt-6.2-astra", "effort": "max"},
    "gemini-4-neon-medium": {"engine": "agy", "model": "gemini-4-neon-medium"},
}
JOINT_TYPES = {"revolute": "转动", "prismatic": "滑动", "continuous": "连续旋转", "other": "其他"}
VIDEO_TYPES = {
    ".mp4": "video/mp4",
    ".mov": "video/mp4",
    ".m4v": "video/mp4",
    ".webm": "video/webm",
    ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo",
}
VIDEO_MAX = 2 << 30
GENERIC_HEADING = re.compile(r"交付说明|交付包|外观\s*Mesh|Mesh\s*交付|^README$|重建说明", re.I)

LOCK = threading.RLock()
REWORK_PROCS: dict[str, subprocess.Popen] = {}
FRAMING: set[str] = set()
FRAME_SEM = threading.Semaphore(2)
_EXTRA_ROOTS: dict[str, Path] = {}


# ── Helpers & identifiers ─────────────────────────────────────────────────────

def valid_obj_id(obj: str | None) -> bool:
    return bool(obj and OBJ_RE.fullmatch(obj))


def require_obj_id(obj: str | None) -> str:
    if not valid_obj_id(obj):
        raise invalid("无效的采集物体编号。")
    return obj  # type: ignore[return-value]


def _fmt_ts(raw: str | None) -> str:
    if not raw:
        return ""
    m = re.match(r"^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})", raw)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)} {m.group(4)}:{m.group(5)}:{m.group(6)}"
    return raw


def capture_id_from_mesh_path(settings: Settings, mesh_path: str | None) -> str | None:
    mp = (mesh_path or "").strip().rstrip("/")
    if not mp or mp.startswith(("http://", "https://")):
        return None
    p = Path(mp)
    try:
        rel = p.resolve(strict=False).relative_to(settings.mesh_assets_dir.resolve(strict=False))
        if rel.parts and valid_obj_id(rel.parts[0]):
            return rel.parts[0]
    except ValueError:
        pass
    if p.name.endswith("_asset") and valid_obj_id(p.parent.name):
        return p.parent.name
    if valid_obj_id(p.name):
        return p.name
    return None


def asset_base(settings: Settings, obj: str) -> Path:
    return settings.mesh_assets_dir / obj


def main_asset_dir(settings: Settings, obj: str) -> Path:
    return asset_base(settings, obj) / f"{obj}_asset"


def backup_dirs(settings: Settings, obj: str) -> list[Path]:
    b = asset_base(settings, obj)
    if not b.is_dir():
        return []
    try:
        return sorted(
            (p for p in b.iterdir() if p.is_dir() and p.name.startswith(f"{obj}_asset_backup_")),
            key=lambda p: p.name,
            reverse=True,
        )
    except OSError:
        return []


def entry_obj_in(folder: Path, obj: str) -> str | None:
    if not folder.is_dir():
        return None
    if (folder / f"{obj}.obj").is_file():
        return f"{obj}.obj"
    if (folder / "visual.obj").is_file():
        return "visual.obj"
    return None


def find_urdf(folder: Path, obj: str) -> str | None:
    if not folder.is_dir():
        return None
    if (folder / f"{obj}.urdf").is_file():
        return f"{obj}.urdf"
    for pattern in ("*.urdf", "*/*.urdf"):
        hits = sorted(p for p in folder.glob(pattern) if p.is_file())
        if hits:
            return hits[0].relative_to(folder).as_posix()
    return None


def readme_title(folder: Path, obj: str) -> str:
    r = folder / "README.md"
    if not r.is_file():
        return obj
    try:
        text = r.read_text(errors="replace")
    except OSError:
        return obj
    first = next((line for line in text.splitlines() if line.startswith("#")), "")
    name = re.sub(r"^#+\s*", "", first).replace(obj, "").replace("`", "")
    name = re.sub(r"\s*[—–-]+\s*$", "", name).strip(" \u3000：:-—|｜·•/、，,.。")
    if not name or GENERIC_HEADING.search(name):
        m = (
            re.search(r"(?:产品名称|物品名称|物品|名称)\**\s*[：:]\s*\**\s*([^（(/／，。；;\n]{2,40})", text)
            or re.search(r"(?:判断为|识别为|确认为|判定为)[“\"「]?([^，。；;,\n”\"」（(]{2,30})", text)
        )
        if m:
            return m.group(1).strip(" \u3000*`")
    return name or obj


def read_asset_meta(folder: Path) -> dict:
    p = folder / "ASSET.json"
    if not p.is_file():
        return {}
    try:
        return json.loads(p.read_text(errors="replace"))
    except (OSError, ValueError):
        return {}


# ── Run discovery & state ─────────────────────────────────────────────────────

def _extra_roots_file(settings: Settings) -> Path:
    return settings.files_dir / ".mesh_extra_runs.json"


def _load_extra_roots(settings: Settings) -> list[Path]:
    out = list(_EXTRA_ROOTS.values())
    f = _extra_roots_file(settings)
    if f.is_file():
        try:
            for s in json.loads(f.read_text()):
                p = Path(s)
                if p not in out:
                    out.append(p)
        except Exception:
            pass
    return out


def _save_extra_root(settings: Settings, path: Path) -> None:
    with LOCK:
        _EXTRA_ROOTS[str(path)] = path
        invalidate_fs_cache()
        try:
            settings.files_dir.mkdir(parents=True, exist_ok=True)
            _extra_roots_file(settings).write_text(
                json.dumps(sorted({str(p) for p in _load_extra_roots(settings)}), ensure_ascii=False, indent=2)
            )
        except OSError:
            pass


def count_run_objects(d: Path) -> int:
    try:
        return sum(
            1
            for p in d.iterdir()
            if p.is_dir() and not p.name.startswith(".") and (p / "deliver" / f"{p.name}.obj").is_file()
        )
    except OSError:
        return 0


def review_dir(run_root: Path) -> Path:
    d = run_root / ".review"
    d.mkdir(exist_ok=True)
    return d


def load_run_state(run_root: Path) -> dict:
    p = run_root / ".review" / "state.json"
    if not p.is_file():
        return {"objects": {}}
    try:
        return json.loads(p.read_text(errors="replace"))
    except (OSError, ValueError):
        return {"objects": {}}


def save_run_state(run_root: Path, state: dict) -> None:
    d = review_dir(run_root)
    p = d / "state.json"
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=1, ensure_ascii=False))
    try:
        os.replace(tmp, p)
    except OSError:
        p.write_text(json.dumps(state, indent=1, ensure_ascii=False))
        tmp.unlink(missing_ok=True)


def log_mesh_action(settings: Settings, run_root: Path | None, obj: str, action: str, **kw) -> None:
    try:
        if run_root is not None and run_root.is_dir():
            target = review_dir(run_root) / "actions.log"
        else:
            settings.files_dir.mkdir(parents=True, exist_ok=True)
            target = settings.files_dir / "mesh_actions.log"
        with open(target, "a", encoding="utf-8") as f:
            f.write(
                json.dumps(
                    {"time": time.strftime("%Y-%m-%d %H:%M:%S"), "obj": obj, "action": action, **kw},
                    ensure_ascii=False,
                )
                + "\n"
            )
    except OSError:
        pass


def _discover_run_paths(settings: Settings) -> list[Path]:
    found: list[Path] = []
    seen: set[str] = set()
    for idx, base in enumerate(settings.mesh_scan_dirs):
        if not base.is_dir():
            continue
        try:
            children = sorted(base.iterdir())
        except OSError:
            continue
        for d in children:
            if not d.is_dir() or d.name in RUN_SKIP:
                continue
            if idx == 0 and not d.name.startswith("refine_"):
                continue
            rp = d.resolve()
            if str(rp) not in seen and count_run_objects(rp) > 0:
                seen.add(str(rp))
                found.append(rp)
    for extra in _load_extra_roots(settings):
        if extra.is_dir():
            rp = extra.resolve()
            if str(rp) not in seen and count_run_objects(rp) > 0:
                seen.add(str(rp))
                found.append(rp)
    # Sort newest run names / modification time first so latest runs appear at the top.
    found.sort(key=lambda p: (p.name, p.stat().st_mtime if p.exists() else 0), reverse=True)
    return found


def candidate_runs(settings: Settings) -> list[dict]:
    paths = _discover_run_paths(settings)
    name_counts: dict[str, int] = {}
    for p in paths:
        name_counts[p.name] = name_counts.get(p.name, 0) + 1
    out: list[dict] = []
    for p in paths:
        if name_counts[p.name] == 1 and valid_obj_id(p.name):
            rid = p.name
        else:
            h = hashlib.md5(str(p).encode()).hexdigest()[:6]
            safe = re.sub(r"[^A-Za-z0-9_\-]+", "_", p.name).strip("_") or "run"
            rid = f"{safe}_{h}"
        st = load_run_state(p).get("objects", {})
        try:
            objs = [
                d.name
                for d in p.iterdir()
                if d.is_dir() and not d.name.startswith(".") and (d / "deliver" / f"{d.name}.obj").is_file()
            ]
            mtime = time.strftime("%Y-%m-%d %H:%M", time.localtime(p.stat().st_mtime))
        except OSError:
            objs, mtime = [], ""
        approved = sum(1 for o in objs if st.get(o, {}).get("approved_at"))
        reworking = sum(1 for o in objs if str(p / o) in REWORK_PROCS)
        out.append(
            {
                "id": rid,
                "name": p.name,
                "path": str(p),
                "objects": len(objs),
                "approved": approved,
                "reworking": reworking,
                "modified": mtime,
            }
        )
    return out


def resolve_run(settings: Settings, run_ref: str) -> tuple[str, Path]:
    ref = (run_ref or "").strip()
    if not ref:
        raise invalid("请指定精修轮次。")
    runs = candidate_runs(settings)
    for r in runs:
        if ref in (r["id"], r["path"], r["name"]):
            return r["id"], Path(r["path"])
    # Allow opening a valid filesystem path directly.
    p = Path(ref).expanduser().resolve()
    if p.is_dir() and count_run_objects(p) > 0:
        _save_extra_root(settings, p)
        for r in candidate_runs(settings):
            if r["path"] == str(p):
                return r["id"], p
    raise not_found(f"精修轮次 {ref}")


def open_custom_run(settings: Settings, raw_path: str) -> dict:
    text = (raw_path or "").strip()
    if not text:
        raise invalid("请输入精修轮次根目录路径。")
    p = Path(text).expanduser().resolve()
    if not p.is_dir():
        raise invalid(f"目录不存在：{p}")
    n = count_run_objects(p)
    if n == 0:
        raise invalid(f"这个目录下没有交付的 mesh（需要 <物体>/deliver/<物体>.obj）：{p}")
    _save_extra_root(settings, p)
    rid, _ = resolve_run(settings, str(p))
    return next(r for r in candidate_runs(settings) if r["id"] == rid)


def run_detail(settings: Settings, run_ref: str) -> dict:
    rid, run_root = resolve_run(settings, run_ref)
    st = load_run_state(run_root).get("objects", {})
    objs = sorted(
        d.name
        for d in run_root.iterdir()
        if d.is_dir() and not d.name.startswith(".") and (d / "deliver" / f"{d.name}.obj").is_file()
    )
    items = []
    for o in objs:
        rw = rework_info(run_root, o)
        has_main = entry_obj_in(main_asset_dir(settings, o), o) is not None
        items.append(
            {
                "id": o,
                "approved": bool(st.get(o, {}).get("approved_at")),
                "has_main": has_main,
                "rework": rw.get("status") if rw else None,
            }
        )
    return {
        "id": rid,
        "name": run_root.name,
        "root": str(run_root),
        "assets": str(settings.mesh_assets_dir),
        "objects": items,
    }


def raw_batches(settings: Settings) -> list[tuple[str, Path]]:
    out: list[tuple[str, Path]] = []
    seen: set[str] = set()
    for d in settings.mesh_raw_dirs:
        if not d.is_dir():
            continue
        bname = d.parent.name if d.name == "models" and d.parent.name else d.name
        rp = d.resolve()
        bname = re.sub(r"[^A-Za-z0-9_\-]+", "_", bname).strip("_") or "raw"
        if bname in seen:
            bname = f"{bname}_{hashlib.md5(str(rp).encode()).hexdigest()[:6]}"
        seen.add(bname)
        out.append((bname, rp))
    return out


# ── Rework status helper ──────────────────────────────────────────────────────

def urdf_delivered(work: Path, obj: str, since: float) -> bool:
    u = work / "deliver" / f"{obj}.urdf"
    return u.is_file() and u.stat().st_mtime > since


def rework_info(run_root: Path, obj: str) -> dict | None:
    p = run_root / obj / "review_rework.json"
    if not p.is_file():
        return None
    try:
        r = json.loads(p.read_text(errors="replace"))
    except (OSError, ValueError):
        return None
    if r.get("status") == "running" and str(run_root / obj) not in REWORK_PROCS:
        pid = r.get("pid")
        alive = False
        if pid:
            try:
                os.kill(int(pid), 0)
                alive = True
            except OSError:
                alive = False
        if not alive:
            obj_file = run_root / obj / "deliver" / f"{obj}.obj"
            ok = obj_file.is_file() and obj_file.stat().st_mtime > r.get("started_ts", 0)
            r["status"] = "done" if ok else "failed"
            r["finished"] = r.get("finished") or time.strftime("%Y-%m-%d %H:%M:%S")
            if r.get("joints") and "urdf" not in r:
                r["urdf"] = urdf_delivered(run_root / obj, obj, r.get("started_ts", 0))
            try:
                p.write_text(json.dumps(r, indent=1, ensure_ascii=False))
            except OSError:
                pass
    return r


# ── Universal version listing & resolution ────────────────────────────────────

def list_versions(settings: Settings, obj: str) -> list[dict]:
    """Return every mesh version for `obj`:
    - main:       <assets>/<obj>/<obj>_asset
    - backup:*:   <assets>/<obj>/<obj>_asset_backup_<ts>
    - run:*:      <run_root>/<obj>/deliver
    - history:*:  <run_root>/<obj>/history/<snap>
    - raw:*:      <raw_models>/<obj>/ (visual.obj or <obj>.obj)
    """
    obj = require_obj_id(obj)
    cap_exists = asset_base(settings, obj).is_dir()
    items: list[dict] = []

    # 1. Main asset
    mdir = main_asset_dir(settings, obj)
    m_entry = entry_obj_in(mdir, obj)
    main_meta: dict = {}
    main_mtime_ns = 0
    has_main = m_entry is not None
    if has_main and m_entry:
        main_meta = read_asset_meta(mdir)
        st = (mdir / m_entry).stat()
        main_mtime_ns = st.st_mtime_ns
        src_run = Path(main_meta["run_root"]).name if main_meta.get("run_root") else (main_meta.get("raw_batch") or None)
        ts = _fmt_ts(main_meta.get("promoted_at") or main_meta.get("approved_at")) or time.strftime(
            "%Y-%m-%d %H:%M", time.localtime(st.st_mtime)
        )
        items.append(
            {
                "key": "main",
                "kind": "main",
                "group": "main",
                "label": "主资产",
                "short_label": "主资产",
                "name": readme_title(mdir, obj),
                "path": str(mdir),
                "entry_obj": m_entry,
                "urdf": find_urdf(mdir, obj),
                "time": ts,
                "mtime_ns": main_mtime_ns,
                "source_run": src_run,
                "source_path": main_meta.get("run_root") or main_meta.get("raw_dir"),
                "source_kind": main_meta.get("source") or ("run" if main_meta.get("run_root") else None),
                "run_id": None,
                "is_main_source": False,
                "approved_at": _fmt_ts(main_meta.get("approved_at")),
                "rework_status": None,
                "can_promote": False,
            }
        )

    # 2. Backups
    for bdir in backup_dirs(settings, obj):
        b_entry = entry_obj_in(bdir, obj)
        if not b_entry:
            continue
        bmeta = read_asset_meta(bdir)
        st = (bdir / b_entry).stat()
        raw_ts = bdir.name.removeprefix(f"{obj}_asset_backup_")
        src_run = Path(bmeta["run_root"]).name if bmeta.get("run_root") else (bmeta.get("raw_batch") or None)
        items.append(
            {
                "key": f"backup:{bdir.name}",
                "kind": "backup",
                "group": "backup",
                "label": f"备份 · {_fmt_ts(raw_ts)}",
                "short_label": _fmt_ts(raw_ts),
                "name": readme_title(bdir, obj),
                "path": str(bdir),
                "entry_obj": b_entry,
                "urdf": find_urdf(bdir, obj),
                "time": _fmt_ts(raw_ts),
                "mtime_ns": st.st_mtime_ns,
                "source_run": src_run,
                "source_path": bmeta.get("run_root") or bmeta.get("raw_dir"),
                "source_kind": bmeta.get("source"),
                "run_id": None,
                "is_main_source": False,
                "approved_at": _fmt_ts(bmeta.get("approved_at")),
                "rework_status": None,
                "can_promote": cap_exists,
            }
        )

    # 3. Refinement runs & their rework history snapshots
    for r in candidate_runs(settings):
        rid, rpath = r["id"], Path(r["path"])
        ddir = rpath / obj / "deliver"
        d_entry = entry_obj_in(ddir, obj)
        if d_entry:
            st = (ddir / d_entry).stat()
            rstate = load_run_state(rpath).get("objects", {}).get(obj, {})
            rw = rework_info(rpath, obj)
            is_src = bool(
                has_main
                and main_meta.get("source", "run") == "run"
                and main_meta.get("run_root") == str(rpath)
                and not main_meta.get("history")
                and st.st_mtime_ns <= main_mtime_ns + 2_000_000_000
            )
            items.append(
                {
                    "key": f"run:{rid}",
                    "kind": "run",
                    "group": "main_source" if is_src else "unpromoted",
                    "label": f"精修交付 · {r['name']}",
                    "short_label": r["name"],
                    "name": readme_title(ddir, obj),
                    "path": str(ddir),
                    "entry_obj": d_entry,
                    "urdf": find_urdf(ddir, obj),
                    "time": time.strftime("%Y-%m-%d %H:%M", time.localtime(st.st_mtime)),
                    "mtime_ns": st.st_mtime_ns,
                    "source_run": r["name"],
                    "source_path": str(rpath),
                    "source_kind": "run",
                    "run_id": rid,
                    "is_main_source": is_src,
                    "approved_at": rstate.get("approved_at"),
                    "rework_status": rw.get("status") if rw else None,
                    "can_promote": cap_exists,
                }
            )
        hroot = rpath / obj / "history"
        if hroot.is_dir():
            try:
                hdirs = sorted((p for p in hroot.iterdir() if p.is_dir()), key=lambda p: p.name, reverse=True)
            except OSError:
                hdirs = []
            for hdir in hdirs:
                h_entry = entry_obj_in(hdir, obj)
                if not h_entry:
                    continue
                st = (hdir / h_entry).stat()
                snap_ts = _fmt_ts(hdir.name.split("_", 1)[0])
                is_src = bool(
                    has_main
                    and main_meta.get("source") == "history"
                    and main_meta.get("run_root") == str(rpath)
                    and main_meta.get("history") == hdir.name
                )
                items.append(
                    {
                        "key": f"history:{rid}:{hdir.name}",
                        "kind": "history",
                        "group": "main_source" if is_src else "unpromoted",
                        "label": f"返工前快照 · {r['name']} ({snap_ts})",
                        "short_label": f"{r['name']} · {snap_ts}",
                        "name": readme_title(hdir, obj),
                        "path": str(hdir),
                        "entry_obj": h_entry,
                        "urdf": find_urdf(hdir, obj),
                        "time": snap_ts or time.strftime("%Y-%m-%d %H:%M", time.localtime(st.st_mtime)),
                        "mtime_ns": st.st_mtime_ns,
                        "source_run": r["name"],
                        "source_path": str(rpath),
                        "source_kind": "history",
                        "run_id": rid,
                        "is_main_source": is_src,
                        "approved_at": None,
                        "rework_status": None,
                        "can_promote": cap_exists,
                    }
                )

    # 4. Raw scan reconstructions (final_20261201_block / bare)
    for bname, raw_root in raw_batches(settings):
        rdir = raw_root / obj
        r_entry = entry_obj_in(rdir, obj)
        if not r_entry:
            continue
        st = (rdir / r_entry).stat()
        is_src = bool(has_main and main_meta.get("source") == "raw" and main_meta.get("raw_batch") == bname)
        items.append(
            {
                "key": f"raw:{bname}",
                "kind": "raw",
                "group": "main_source" if is_src else "unpromoted",
                "label": f"原始扫描重建 · {bname}",
                "short_label": bname,
                "name": obj,
                "path": str(rdir),
                "entry_obj": r_entry,
                "urdf": find_urdf(rdir, obj),
                "time": time.strftime("%Y-%m-%d %H:%M", time.localtime(st.st_mtime)),
                "mtime_ns": st.st_mtime_ns,
                "source_run": bname,
                "source_path": str(rdir),
                "source_kind": "raw",
                "run_id": None,
                "is_main_source": is_src,
                "approved_at": None,
                "rework_status": None,
                "can_promote": cap_exists,
            }
        )

    return items


def resolve_version(settings: Settings, obj: str, ver: str) -> dict:
    versions = list_versions(settings, obj)
    for v in versions:
        if v["key"] == ver:
            return v
    # Legacy alias compatibility: "run" when only 1 run or matched by run name
    if ver.startswith("run:"):
        _, ref = ver.split(":", 1)
        rid, _ = resolve_run(settings, ref)
        for v in versions:
            if v["key"] == f"run:{rid}":
                return v
    raise not_found(f"Mesh 版本 {ver}")


# ── Material linkage (PostgreSQL direct) ──────────────────────────────────────

def materials_for_capture(db: Session, settings: Settings, obj: str) -> list[dict]:
    obj = require_obj_id(obj)
    candidates = list(
        db.scalars(
            select(Material)
            .where(
                Material.merged_into_id.is_(None),
                Material.mesh_path != "",
                or_(Material.mesh_path.ilike(f"%/{obj}"), Material.mesh_path.ilike(f"%/{obj}/%"), Material.mesh_path == obj),
            )
            .order_by(Material.archived_at.nulls_first(), Material.code.asc())
        )
    )
    matched = [m for m in candidates if capture_id_from_mesh_path(settings, m.mesh_path) == obj]
    if not matched:
        return []
    mids = [m.id for m in matched]
    files = list(
        db.scalars(
            select(StoredFile)
            .where(StoredFile.material_id.in_(mids), StoredFile.kind == "photo", StoredFile.deleted_at.is_(None))
            .order_by(StoredFile.created_at.asc())
        )
    )
    photos_by_mat: dict = {m.id: [] for m in matched}
    for f in files:
        created = f.created_at.strftime("%Y-%m-%d %H:%M") if f.created_at else ""
        photos_by_mat[f.material_id].append(
            {
                "id": str(f.id),
                "role": f.role or "instance",
                "name": f.original_name or "",
                "created_at": created,
                "url": f"/api/files/{f.id}",
                "thumb": f"/api/files/{f.id}?thumb=1",
            }
        )
    for plist in photos_by_mat.values():
        plist.sort(key=lambda p: (p["role"] != "instance", p["created_at"]))

    out = []
    for m in matched:
        cat = CATEGORY_BY_CODE.get(m.category)
        out.append(
            {
                "id": str(m.id),
                "code": material_code(m),
                "name": m.name,
                "category": m.category,
                "category_label": cat.name if cat else m.category,
                "structure": m.structure,
                "structure_label": STRUCTURES.get(m.structure, m.structure),
                "brand": m.brand,
                "spec": m.spec,
                "storage_box": m.storage_box,
                "storage_week": m.storage_week,
                "requires_pose": m.requires_pose,
                "manager": m.manager,
                "notes": m.notes or m.memo or "",
                "archived": m.archived_at is not None,
                "mesh_path": m.mesh_path,
                "photos": photos_by_mat.get(m.id, []),
            }
        )
    return out


def bind_material_capture(db: Session, settings: Settings, obj: str, material_id: str, actor: str) -> dict:
    obj = require_obj_id(obj)
    cap_dir = asset_base(settings, obj)
    if not cap_dir.is_dir() and not list_versions(settings, obj):
        raise not_found(f"采集物体 {obj}")
    from . import materials as mat_svc

    m = mat_svc.resolve(db, material_id)
    if m.archived_at:
        raise invalid("该物料已归档，无法绑定采集。")
    prev = m.mesh_path
    new_path = str(cap_dir)
    m.mesh_path = new_path
    m.version += 1
    audit(db, "material", m.id, "updated", actor, changes={"mesh_path": [prev, new_path]})
    db.commit()
    bus.publish("materials", "meshes")
    return {"ok": True, "material_id": str(m.id), "code": material_code(m), "mesh_path": new_path}


def material_mesh_summary(settings: Settings, mesh_path: str | None) -> dict | None:
    """Fast per-material Mesh inventory embedded into GET /api/materials/{id}."""
    obj = capture_id_from_mesh_path(settings, mesh_path)
    if not obj:
        return None
    versions = list_versions(settings, obj)
    cap_dir = asset_base(settings, obj)
    has_main = any(v["kind"] == "main" for v in versions)
    return {
        "capture_id": obj,
        "capture_dir": str(cap_dir),
        "capture_exists": cap_dir.is_dir(),
        "has_main": has_main,
        "backups_count": sum(1 for v in versions if v["group"] == "backup"),
        "unpromoted_count": sum(1 for v in versions if v["group"] == "unpromoted"),
        "joints": joints_summary(settings, obj),
        "versions": versions,
    }


# ── Catalogue & Object detail views ──────────────────────────────────────────

_FS_CACHE: dict[str, tuple[float, dict]] = {}
_FS_TTL = 20.0


def invalidate_fs_cache() -> None:
    _FS_CACHE.clear()


def _scan_fs_inventory(settings: Settings) -> dict:
    import concurrent.futures as cf

    cache_key = f"{settings.mesh_assets_dir}|{settings.mesh_scan_dirs}|{settings.mesh_raw_dirs}"
    now = time.monotonic()
    cached = _FS_CACHE.get(cache_key)
    if cached and now - cached[0] < _FS_TTL:
        return cached[1]

    runs = candidate_runs(settings)
    raws = raw_batches(settings)

    nas_objs: set[str] = set()
    if settings.mesh_assets_dir.is_dir():
        try:
            with os.scandir(settings.mesh_assets_dir) as it:
                nas_objs = {e.name for e in it if e.is_dir() and not e.name.startswith(".") and valid_obj_id(e.name)}
        except OSError:
            nas_objs = set()

    def scan_nas_one(o: str) -> tuple[str, bool, int, bool]:
        cdir = settings.mesh_assets_dir / o
        try:
            with os.scandir(cdir) as it:
                subnames = {e.name for e in it if e.is_dir()}
        except OSError:
            return o, False, 0, False
        has_m = f"{o}_asset" in subnames and entry_obj_in(cdir / f"{o}_asset", o) is not None
        b_n = sum(1 for n in subnames if n.startswith(f"{o}_asset_backup_"))
        has_j = f"{o}_joints" in subnames and (cdir / f"{o}_joints" / "joints.json").is_file()
        return o, has_m, b_n, has_j

    nas_meta: dict[str, tuple[bool, int, bool]] = {}
    if nas_objs:
        with cf.ThreadPoolExecutor(min(16, len(nas_objs))) as pool:
            for o, hm, bn, hj in pool.map(scan_nas_one, sorted(nas_objs)):
                nas_meta[o] = (hm, bn, hj)

    run_obj_sets: list[tuple[dict, set[str]]] = []
    for r in runs:
        rp = Path(r["path"])
        try:
            s = {
                p.name
                for p in rp.iterdir()
                if p.is_dir() and valid_obj_id(p.name) and (p / "deliver" / f"{p.name}.obj").is_file()
            }
        except OSError:
            s = set()
        run_obj_sets.append((r, s))

    raw_obj_sets: list[tuple[str, set[str]]] = []
    for bname, rroot in raws:
        try:
            s = {
                p.name
                for p in rroot.iterdir()
                if p.is_dir() and valid_obj_id(p.name) and ((p / "visual.obj").is_file() or (p / f"{p.name}.obj").is_file())
            }
        except OSError:
            s = set()
        raw_obj_sets.append((bname, s))

    inv = {
        "runs": runs,
        "nas_objs": nas_objs,
        "nas_meta": nas_meta,
        "run_obj_sets": run_obj_sets,
        "raw_obj_sets": raw_obj_sets,
    }
    _FS_CACHE[cache_key] = (time.monotonic(), inv)
    return inv


def catalog(db: Session, settings: Settings, q: str = "", status: str = "all") -> dict:
    inv = _scan_fs_inventory(settings)
    runs = inv["runs"]
    nas_objs = inv["nas_objs"]
    nas_meta = inv["nas_meta"]
    run_obj_sets = inv["run_obj_sets"]
    raw_obj_sets = inv["raw_obj_sets"]

    # Query all materials with mesh_path != '' in one shot
    mats = list(
        db.scalars(
            select(Material)
            .where(Material.merged_into_id.is_(None), Material.mesh_path != "")
            .order_by(Material.archived_at.nulls_first(), Material.code.asc())
        )
    )
    mids = [m.id for m in mats]
    thumbs: dict = {}
    if mids:
        for fid, mid, _role in db.execute(
            select(StoredFile.id, StoredFile.material_id, StoredFile.role)
            .where(StoredFile.material_id.in_(mids), StoredFile.kind == "photo", StoredFile.deleted_at.is_(None))
            .order_by(StoredFile.created_at.asc())
        ):
            # Prefer instance photo; keep first seen otherwise
            if mid not in thumbs or _role == "instance":
                if mid not in thumbs:
                    thumbs[mid] = f"/api/files/{fid}?thumb=1"

    mats_by_obj: dict[str, list[dict]] = {}
    for m in mats:
        cid = capture_id_from_mesh_path(settings, m.mesh_path)
        if not cid:
            continue
        cat = CATEGORY_BY_CODE.get(m.category)
        mats_by_obj.setdefault(cid, []).append(
            {
                "id": str(m.id),
                "code": material_code(m),
                "name": m.name,
                "category_label": cat.name if cat else m.category,
                "brand": m.brand,
                "spec": m.spec,
                "storage_box": m.storage_box,
                "requires_pose": m.requires_pose,
                "archived": m.archived_at is not None,
                "thumb": thumbs.get(m.id),
            }
        )

    all_objs = sorted(
        nas_objs
        | set(mats_by_obj.keys())
        | {o for _, s in run_obj_sets for o in s}
        | {o for _, s in raw_obj_sets for o in s}
    )

    counts = {
        "total": len(all_objs),
        "has_main": 0,
        "pending_main": 0,
        "has_backup": 0,
        "linked": 0,
        "unlinked": 0,
    }
    query = q.strip().lower()
    items: list[dict] = []

    for o in all_objs:
        has_cap = o in nas_objs
        has_main, backups_n, has_joints = nas_meta.get(o, (False, 0, False))

        in_runs = [r["id"] for r, s in run_obj_sets if o in s]
        in_raws = [b for b, s in raw_obj_sets if o in s]
        candidates_n = len(in_runs) + len(in_raws)
        linked_mats = mats_by_obj.get(o, [])

        if has_main:
            counts["has_main"] += 1
        elif candidates_n > 0:
            counts["pending_main"] += 1
        if backups_n > 0:
            counts["has_backup"] += 1
        if linked_mats:
            counts["linked"] += 1
        else:
            counts["unlinked"] += 1

        if status == "has_main" and not has_main:
            continue
        if status == "pending_main" and (has_main or candidates_n == 0):
            continue
        if status == "has_backup" and backups_n == 0:
            continue
        if status == "unlinked" and linked_mats:
            continue
        if status == "no_mesh" and (has_main or candidates_n > 0 or backups_n > 0):
            continue

        if query:
            hay = " ".join(
                [o]
                + [
                    f"{m['code']} {m['name']} {m['brand']} {m['spec']} {m['category_label']} {m['storage_box'] or ''}"
                    for m in linked_mats
                ]
            ).lower()
            if query not in hay:
                continue

        items.append(
            {
                "id": o,
                "has_capture": has_cap,
                "has_main": has_main,
                "backups_count": backups_n,
                "runs_count": len(in_runs),
                "raw_count": len(in_raws),
                "runs": in_runs,
                "has_joints": has_joints,
                "materials": linked_mats,
            }
        )

    return {"counts": counts, "runs": runs, "items": items}


def object_detail(db: Session, settings: Settings, obj: str, ver: str | None = None, run: str | None = None) -> dict:
    obj = require_obj_id(obj)
    versions = list_versions(settings, obj)
    cap_dir = asset_base(settings, obj)
    cap_exists = cap_dir.is_dir()
    mats = materials_for_capture(db, settings, obj)

    if not versions and not cap_exists and not mats:
        raise not_found(f"采集物体 {obj}")

    run_ctx = None
    resolved_run_id = None
    if run:
        try:
            rid, rpath = resolve_run(settings, run)
            resolved_run_id = rid
            if (rpath / obj).is_dir():
                rstate = load_run_state(rpath).get("objects", {}).get(obj, {})
                run_ctx = {
                    "run_id": rid,
                    "run_name": rpath.name,
                    "run_root": str(rpath),
                    "has_delivery": (rpath / obj / "deliver" / f"{obj}.obj").is_file(),
                    "approved_at": rstate.get("approved_at"),
                    "rework": rework_info(rpath, obj),
                }
        except AppError:
            pass

    selected: dict | None = None
    if ver:
        selected = next((v for v in versions if v["key"] == ver), None)
        if selected is None and ver == "run" and resolved_run_id:
            selected = next((v for v in versions if v["key"] == f"run:{resolved_run_id}"), None)
    if selected is None and resolved_run_id:
        selected = next((v for v in versions if v["key"] == f"run:{resolved_run_id}"), None)
    if selected is None:
        selected = (
            next((v for v in versions if v["kind"] == "main"), None)
            or next((v for v in versions if v["kind"] == "run"), None)
            or next((v for v in versions if v["kind"] == "backup"), None)
            or (versions[0] if versions else None)
        )

    # If viewing a run:* version even without explicit ?run=..., attach its run_context so approve/rework work seamlessly!
    if run_ctx is None and selected and selected["kind"] == "run" and selected.get("run_id"):
        rid, rpath = resolve_run(settings, selected["run_id"])
        rstate = load_run_state(rpath).get("objects", {}).get(obj, {})
        run_ctx = {
            "run_id": rid,
            "run_name": rpath.name,
            "run_root": str(rpath),
            "has_delivery": True,
            "approved_at": rstate.get("approved_at"),
            "rework": rework_info(rpath, obj),
        }

    readme = ""
    scores = ""
    files: list[str] = []
    display_name = mats[0]["name"] if mats else obj
    if selected:
        folder = Path(selected["path"])
        if (folder / "README.md").is_file():
            readme = (folder / "README.md").read_text(errors="replace")
        if (folder / "SCORES.md").is_file():
            scores = (folder / "SCORES.md").read_text(errors="replace")
        if folder.is_dir():
            files = sorted(p.name for p in folder.iterdir())
        title = selected["name"]
        if title and title != obj:
            display_name = title

    return {
        "id": obj,
        "name": display_name,
        "selected_ver": selected["key"] if selected else None,
        "selected": selected,
        "readme": readme,
        "scores": scores,
        "files": files,
        "has_main": any(v["kind"] == "main" for v in versions),
        "backups_count": sum(1 for v in versions if v["group"] == "backup"),
        "unpromoted_count": sum(1 for v in versions if v["group"] == "unpromoted"),
        "capture_dir": str(cap_dir),
        "capture_exists": cap_exists,
        "joints": joints_summary(settings, obj),
        "run_context": run_ctx,
        "versions": versions,
        "materials": mats,
        "agents": list(AGENTS.keys()),
    }


def resolve_version_file(settings: Settings, obj: str, ver: str, name: str) -> Path:
    obj = require_obj_id(obj)
    v = resolve_version(settings, obj, ver)
    folder = Path(v["path"]).resolve()
    clean_rel = (name or "").replace("\\", "/").lstrip("/")
    if not clean_rel:
        raise invalid("未指定文件名。")
    target = (folder / clean_rel).resolve()
    if not target.is_relative_to(folder) or not target.is_file():
        raise not_found(f"文件 {name}")
    return target


# ── Asset promotion / approval / discard ──────────────────────────────────────

def _copy_asset_folder(src: Path, dst: Path, obj: str, meta: dict, is_raw: bool = False) -> None:
    tmp = dst.with_name(dst.name + ".incoming")
    if tmp.exists():
        shutil.rmtree(tmp)
    if is_raw:
        # Copy raw mesh deliverables while skipping multi-MB intermediate point-cloud debug subdirectories.
        tmp.mkdir(parents=True, exist_ok=True)
        skip_names = {"whole", "whole_cloud.ply", "whole_mesh.ply"}
        for item in src.iterdir():
            if item.name in skip_names or item.name.startswith("."):
                continue
            if item.is_dir():
                shutil.copytree(item, tmp / item.name, symlinks=False)
            elif item.is_file():
                shutil.copy2(item, tmp / item.name)
        if not (tmp / f"{obj}.obj").exists() and (tmp / "visual.obj").is_file():
            shutil.copy2(tmp / "visual.obj", tmp / f"{obj}.obj")
    else:
        shutil.copytree(src, tmp, symlinks=False)
    (tmp / "ASSET.json").write_text(json.dumps(meta, indent=1, ensure_ascii=False))
    os.replace(tmp, dst)


def _demote_main(settings: Settings, obj: str, now: str) -> str | None:
    m = main_asset_dir(settings, obj)
    if m.exists():
        b = asset_base(settings, obj) / f"{obj}_asset_backup_{now}"
        k = 1
        while b.exists():
            k += 1
            b = asset_base(settings, obj) / f"{obj}_asset_backup_{now}_{k}"
        m.rename(b)
        return b.name
    return None


def set_main_version(db: Session, settings: Settings, obj: str, ver: str, actor: str = "") -> dict:
    obj = require_obj_id(obj)
    with LOCK:
        if not asset_base(settings, obj).is_dir():
            raise invalid(f"找不到采集目录 {asset_base(settings, obj)}，无法写入主资产。")
        if ver == "main":
            return {"ok": True, "unchanged": True, "asset": str(main_asset_dir(settings, obj))}
        v = resolve_version(settings, obj, ver)
        src = Path(v["path"])
        if not src.is_dir():
            raise not_found(f"源目录 {src}")

        now = time.strftime(TS)
        demoted = _demote_main(settings, obj, now)
        dst = main_asset_dir(settings, obj)
        run_root_for_log: Path | None = None

        if v["kind"] == "backup":
            src.rename(dst)
            meta = read_asset_meta(dst)
            meta["promoted_at"] = now
            if actor:
                meta["promoted_by"] = actor
            (dst / "ASSET.json").write_text(json.dumps(meta, indent=1, ensure_ascii=False))
        elif v["kind"] == "run":
            _, rpath = resolve_run(settings, v["run_id"])
            run_root_for_log = rpath
            meta = {
                "source": "run",
                "run_root": str(rpath),
                "run_name": rpath.name,
                "object": obj,
                "approved_at": now,
            }
            if actor:
                meta["approved_by"] = actor
            _copy_asset_folder(src, dst, obj, meta)
            st = load_run_state(rpath)
            st.setdefault("objects", {}).setdefault(obj, {}).update(
                approved_at=time.strftime("%Y-%m-%d %H:%M:%S"),
                asset=str(dst),
            )
            save_run_state(rpath, st)
        elif v["kind"] == "history":
            _, rpath = resolve_run(settings, v["run_id"])
            run_root_for_log = rpath
            snap_name = ver.split(":", 2)[2]
            meta = {
                "source": "history",
                "run_root": str(rpath),
                "run_name": rpath.name,
                "history": snap_name,
                "object": obj,
                "approved_at": now,
            }
            if actor:
                meta["approved_by"] = actor
            _copy_asset_folder(src, dst, obj, meta)
        elif v["kind"] == "raw":
            batch_name = ver.split(":", 1)[1]
            meta = {
                "source": "raw",
                "raw_batch": batch_name,
                "raw_dir": str(src),
                "object": obj,
                "approved_at": now,
            }
            if actor:
                meta["approved_by"] = actor
            _copy_asset_folder(src, dst, obj, meta, is_raw=True)
        else:
            raise invalid(f"不支持将该版本设为主资产：{ver}")

        log_mesh_action(settings, run_root_for_log, obj, "set_main", source=ver, demoted=demoted, actor=actor, asset=str(dst))

    # Record audit log against linked materials (if any) and notify SSE subscribers.
    linked = materials_for_capture(db, settings, obj)
    for m in linked:
        from uuid import UUID

        audit(db, "material", UUID(m["id"]), "mesh_set_main", actor, capture=obj, version=ver, demoted=demoted)
    if linked:
        db.commit()
    invalidate_fs_cache()
    bus.publish("meshes", "materials")
    return {"ok": True, "asset": str(dst), "demoted": demoted, "ver": "main"}


def discard_run_object(db: Session, settings: Settings, obj: str, run_ref: str, confirm_text: str, actor: str = "") -> dict:
    obj = require_obj_id(obj)
    if (confirm_text or "").strip() != obj:
        raise invalid("确认编号与物体编号不一致，未执行删除。")
    _, rpath = resolve_run(settings, run_ref)
    target = rpath / obj
    if not target.is_dir():
        raise not_found(f"轮次 {rpath.name} 下的物体 {obj}")
    with LOCK:
        if str(target) in REWORK_PROCS:
            raise conflict("该物体正在返工中，无法删除。")
        shutil.rmtree(target)
        st = load_run_state(rpath)
        st.setdefault("objects", {}).setdefault(obj, {})["discarded_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
        save_run_state(rpath, st)
        log_mesh_action(settings, rpath, obj, "discard", path=str(target), actor=actor)
    invalidate_fs_cache()
    bus.publish("meshes", "materials")
    return {"ok": True}


# ── Movable joints & demo videos ──────────────────────────────────────────────

def joints_dir(settings: Settings, obj: str) -> Path:
    return asset_base(settings, obj) / f"{obj}_joints"


def load_joints(settings: Settings, obj: str) -> dict:
    d: dict = {}
    p = joints_dir(settings, obj) / "joints.json"
    if p.is_file():
        try:
            d = json.loads(p.read_text(errors="replace"))
        except (OSError, ValueError):
            d = {}
    return {
        "object": obj,
        "rev": int(d.get("rev") or 0),
        "updated_at": d.get("updated_at"),
        "joints": list(d.get("joints") or []),
        "notes": str(d.get("notes") or ""),
        "videos": list(d.get("videos") or []),
    }


def _save_joints(settings: Settings, obj: str, d: dict) -> None:
    if not asset_base(settings, obj).is_dir():
        raise invalid(f"找不到采集目录 {asset_base(settings, obj)}，无法保存活动关节补充。")
    jd = joints_dir(settings, obj)
    jd.mkdir(exist_ok=True)
    p = jd / "joints.json"
    text = json.dumps(d, indent=1, ensure_ascii=False)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(text)
    try:
        os.replace(tmp, p)
    except OSError:
        p.write_text(text)
        tmp.unlink(missing_ok=True)


def joint_filled(j: dict) -> bool:
    return bool(j.get("part") or j.get("desc") or j.get("lower") is not None or j.get("upper") is not None)


def live_videos(settings: Settings, obj: str, d: dict) -> list[dict]:
    jd = joints_dir(settings, obj)
    return [v for v in d["videos"] if (jd / v.get("file", "")).is_file()]


def joints_summary(settings: Settings, obj: str, d: dict | None = None) -> dict | None:
    if d is None:
        if not (joints_dir(settings, obj) / "joints.json").is_file():
            return None
        d = load_joints(settings, obj)
    vids = live_videos(settings, obj, d)
    return {
        "joints": sum(1 for j in d["joints"] if joint_filled(j)),
        "videos": len(vids),
        "notes": bool(d["notes"].strip()),
        "pending": any(v.get("frames_status") == "pending" for v in vids),
        "updated_at": d["updated_at"],
    }


def joints_view(settings: Settings, obj: str) -> dict:
    obj = require_obj_id(obj)
    d = load_joints(settings, obj)
    d["videos"] = live_videos(settings, obj, d)
    for v in d["videos"]:
        if v.get("frames_status") == "pending" and f"{obj}/{v['file']}" not in FRAMING:
            start_frames(settings, obj, v["file"])
    return {
        **d,
        "dir": str(joints_dir(settings, obj)),
        "capture_exists": asset_base(settings, obj).is_dir(),
        "summary": joints_summary(settings, obj, d),
    }


def _clean_joints(raw) -> list[dict]:
    def num(v):
        if v is None or (isinstance(v, str) and not v.strip()):
            return None
        try:
            x = float(v)
        except (TypeError, ValueError):
            raise invalid(f"范围必须填写数字：{v}")
        if not math.isfinite(x):
            raise invalid(f"范围必须填写有效数字：{v}")
        return x

    out = []
    for j in (raw or [])[:40]:
        if not isinstance(j, dict):
            continue
        t = j.get("type") if j.get("type") in JOINT_TYPES else "other"
        ranged = t in ("revolute", "prismatic")
        out.append(
            {
                "part": str(j.get("part") or "").strip()[:80],
                "parent": str(j.get("parent") or "").strip()[:80],
                "type": t,
                "lower": num(j.get("lower")) if ranged else None,
                "upper": num(j.get("upper")) if ranged else None,
                "desc": str(j.get("desc") or "").strip()[:4000],
            }
        )
    return out


def save_joints_text(settings: Settings, obj: str, body: dict) -> dict:
    obj = require_obj_id(obj)
    joints = _clean_joints(body.get("joints"))
    notes = str(body.get("notes") or "").strip()[:8000]
    captions = body.get("captions") if isinstance(body.get("captions"), dict) else {}
    with LOCK:
        d = load_joints(settings, obj)
        if not body.get("force") and str(body.get("rev")) != str(d["rev"]):
            raise conflict("该物体的活动关节说明刚被另一个页面修改。", current=joints_view(settings, obj))
        d.update(joints=joints, notes=notes, rev=d["rev"] + 1, updated_at=time.strftime("%Y-%m-%d %H:%M:%S"))
        for v in d["videos"]:
            if v["file"] in captions:
                v["caption"] = str(captions[v["file"]] or "").strip()[:500]
        _save_joints(settings, obj, d)
    invalidate_fs_cache()
    bus.publish("meshes", "materials")
    return joints_view(settings, obj)


def probe_video(path: Path) -> dict | None:
    try:
        r = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=codec_name,width,height:stream_tags=rotate:stream_side_data_list:format=duration",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=120,
        )
        d = json.loads(r.stdout or "{}")
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None
    s = (d.get("streams") or [None])[0]
    try:
        dur = float((d.get("format") or {}).get("duration") or 0)
    except ValueError:
        dur = 0
    if s and s.get("width") and dur <= 0:
        try:
            r = subprocess.run(
                ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", str(path)],
                capture_output=True,
                text=True,
                timeout=300,
            )
            dur = max((float(x) for x in r.stdout.split() if re.fullmatch(r"\d+(\.\d+)?", x)), default=0)
        except (OSError, subprocess.TimeoutExpired):
            dur = 0
    if not s or not s.get("width") or dur <= 0:
        return None
    rot = (s.get("tags") or {}).get("rotate") or next((x["rotation"] for x in s.get("side_data_list") or [] if "rotation" in x), 0)
    try:
        rot = int(float(rot))
    except (TypeError, ValueError):
        rot = 0
    w, h = (s["height"], s["width"]) if rot % 180 else (s["width"], s["height"])
    return {"duration": round(dur, 2), "width": w, "height": h, "codec": s.get("codec_name", "")}


def finalize_joint_video(settings: Settings, obj: str, original_name: str, part_path: Path, size: int, actor: str = "") -> dict:
    try:
        if size <= 0:
            raise invalid("上传的视频文件为空。")
        meta = probe_video(part_path)
        if not meta:
            raise invalid("无法解析该视频（ffprobe 未检测到有效视频流）。")
        dst = part_path.with_name(part_path.name.removesuffix(".part"))
        os.replace(part_path, dst)
    except BaseException:
        part_path.unlink(missing_ok=True)
        raise
    rel = f"videos/{dst.name}"
    v = {
        "file": rel,
        "name": Path(original_name).name[:200],
        "size": size,
        "uploaded_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "caption": "",
        "frames_status": "pending",
        "frames": [],
        "sheet": None,
        **meta,
    }
    with LOCK:
        d = load_joints(settings, obj)
        d["videos"].append(v)
        _save_joints(settings, obj, d)
    log_mesh_action(settings, None, obj, "joint_video_upload", file=rel, name=v["name"], size=size, actor=actor)
    start_frames(settings, obj, rel)
    invalidate_fs_cache()
    bus.publish("meshes", "materials")
    return joints_view(settings, obj)


def prepare_joint_video_part(settings: Settings, obj: str, name: str, content_length: int) -> Path:
    obj = require_obj_id(obj)
    ext = Path(name).suffix.lower()
    if ext not in VIDEO_TYPES:
        raise invalid(f"不支持的视频格式：{name}（支持 {' '.join(VIDEO_TYPES)}）")
    if content_length > VIDEO_MAX:
        raise invalid("视频大小不能超过 2 GB。")
    if not asset_base(settings, obj).is_dir():
        raise invalid(f"找不到采集目录 {asset_base(settings, obj)}，无法保存视频。")
    vd = joints_dir(settings, obj) / "videos"
    vd.mkdir(parents=True, exist_ok=True)
    stem = re.sub(r"[^A-Za-z0-9]+", "_", Path(name).stem).strip("_")[:40]
    base = time.strftime(TS) + (f"_{stem}" if stem else "")
    with LOCK:
        dst, k = vd / f"{base}{ext}", 1
        while dst.exists() or dst.with_name(dst.name + ".part").exists():
            k += 1
            dst = vd / f"{base}_{k}{ext}"
        part = dst.with_name(dst.name + ".part")
        part.touch()
    return part


def delete_joint_video(settings: Settings, obj: str, rel: str, actor: str = "") -> dict:
    obj = require_obj_id(obj)
    with LOCK:
        d = load_joints(settings, obj)
        v = next((x for x in d["videos"] if x["file"] == rel), None)
        if v is None:
            raise not_found("该演示视频")
        d["videos"].remove(v)
        _save_joints(settings, obj, d)
    jd = joints_dir(settings, obj)
    (jd / rel).unlink(missing_ok=True)
    shutil.rmtree(jd / "frames" / Path(rel).stem, ignore_errors=True)
    log_mesh_action(settings, None, obj, "joint_video_delete", file=rel, name=v.get("name"), actor=actor)
    invalidate_fs_cache()
    bus.publish("meshes", "materials")
    return joints_view(settings, obj)


def resolve_joint_media(settings: Settings, obj: str, rel_file: str) -> tuple[Path, str]:
    obj = require_obj_id(obj)
    jd = joints_dir(settings, obj).resolve()
    clean_rel = (rel_file or "").replace("\\", "/").lstrip("/")
    if not clean_rel:
        raise invalid("未指定媒体文件。")
    path = (jd / clean_rel).resolve()
    if not path.is_relative_to(jd) or not path.is_file() or path.name.endswith((".part", ".tmp")):
        raise not_found("媒体文件")
    ext = path.suffix.lower()
    ctype = VIDEO_TYPES.get(ext) or {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".json": "application/json"}.get(
        ext, "application/octet-stream"
    )
    return path, ctype


def start_frames(settings: Settings, obj: str, rel: str) -> None:
    key = f"{obj}/{rel}"
    with LOCK:
        if key in FRAMING:
            return
        FRAMING.add(key)
    threading.Thread(target=_build_frames, args=(settings, obj, rel, key), daemon=True).start()


def _frame_time(p: Path) -> float:
    m = re.search(r"_(\d+(?:\.\d+)?)s\.jpg$", p.name)
    return float(m.group(1)) if m else 0.0


def _make_sheet(paths: list[Path], out: Path) -> None:
    from PIL import Image, ImageDraw, ImageFont

    ims = [Image.open(p).convert("RGB") for p in paths]
    w0, h0 = ims[0].size
    landscape = w0 >= h0
    tw = 320 if landscape else 200
    th = max(1, round(tw * h0 / w0))
    cols = min(4 if landscape else 6, len(ims))
    rows, pad = math.ceil(len(ims) / cols), 4
    sheet = Image.new("RGB", (cols * (tw + pad) + pad, rows * (th + pad) + pad), (24, 24, 24))
    try:
        font = ImageFont.load_default(size=15)
    except TypeError:
        font = ImageFont.load_default()
    dr = ImageDraw.Draw(sheet)
    for i, (im, p) in enumerate(zip(ims, paths)):
        x, y = pad + (i % cols) * (tw + pad), pad + (i // cols) * (th + pad)
        sheet.paste(im.resize((tw, th), Image.LANCZOS), (x, y))
        label = f"#{i + 1}  {_frame_time(p):g}s"
        bb = dr.textbbox((0, 0), label, font=font)
        dr.rectangle((x, y, x + bb[2] + 10, y + bb[3] + 8), fill=(0, 0, 0))
        dr.text((x + 5, y + 3), label, fill=(255, 255, 255), font=font)
    sheet.save(out, quality=85)


def _build_frames(settings: Settings, obj: str, rel: str, key: str) -> None:
    jd = joints_dir(settings, obj)
    stem = Path(rel).stem
    fdir, tmp = jd / "frames" / stem, jd / "frames" / f".{stem}.building"
    status, frames, sheet, err = "failed", [], None, ""
    try:
        with FRAME_SEM:
            v = next((x for x in load_joints(settings, obj)["videos"] if x["file"] == rel), None)
            if v is None:
                return
            dur = float(v.get("duration") or 0)
            n = max(6, min(24, round(dur * 2)))
            shutil.rmtree(tmp, ignore_errors=True)
            tmp.mkdir(parents=True)
            for i in range(n):
                t = (i + 0.5) * dur / n
                out = tmp / f"f{i + 1:02d}_{t:.2f}s.jpg"
                grab = [
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease",
                    "-q:v",
                    "3",
                    "-y",
                    str(out),
                ]
                ff = ["ffmpeg", "-nostdin", "-v", "error", "-threads", "2"]
                subprocess.run(ff + ["-ss", f"{t:.3f}", "-i", str(jd / rel)] + grab, capture_output=True, timeout=300)
                if not out.exists():
                    subprocess.run(ff + ["-i", str(jd / rel), "-ss", f"{t:.3f}"] + grab, capture_output=True, timeout=600)
            got = sorted(tmp.glob("f*.jpg"))
            if not got:
                raise RuntimeError("ffmpeg 没取到画面")
            _make_sheet(got, tmp / "sheet.jpg")
            shutil.rmtree(fdir, ignore_errors=True)
            os.replace(tmp, fdir)
            frames = [f"frames/{stem}/{p.name}" for p in got]
            sheet, status = f"frames/{stem}/sheet.jpg", "done"
    except Exception as e:
        err = str(e)[:300]
        shutil.rmtree(tmp, ignore_errors=True)
        log.warning("keyframes failed for %s: %s", key, err)
    finally:
        with LOCK:
            FRAMING.discard(key)
            try:
                d = load_joints(settings, obj)
                v = next((x for x in d["videos"] if x["file"] == rel), None)
                if v is not None:
                    v.update(frames_status=status, frames=frames, sheet=sheet, frames_error=err)
                    _save_joints(settings, obj, d)
            except Exception as e:
                log.warning("keyframes: could not record result: %s", e)
        invalidate_fs_cache()
        bus.publish("meshes")


# ── Agent Rework ──────────────────────────────────────────────────────────────

def _joint_range_text(j: dict) -> str:
    t, lo, hi = j["type"], j.get("lower"), j.get("upper")
    if t == "continuous":
        return "不限位"
    if t not in ("revolute", "prismatic") or (lo is None and hi is None):
        return ""
    unit, k, si = ("°", math.pi / 180, "rad") if t == "revolute" else (" mm", 0.001, "m")
    a, b = ("?" if x is None else f"{x:g}" for x in (lo, hi))
    a2, b2 = ("?" if x is None else f"{x * k:.4g}" for x in (lo, hi))
    return f"范围 {a} ~ {b}{unit}（{a2} ~ {b2} {si}）"


def _joints_prompt(settings: Settings, obj: str, model: Path, work: Path, doc: dict) -> str:
    jd = joints_dir(settings, obj)
    joints = [j for j in doc["joints"] if joint_filled(j)]
    vids = live_videos(settings, obj, doc)
    urdf = next(iter(sorted(model.glob("*.urdf"))), None)
    out = [
        "\n\n---\n## 活动关节补充（审核人提供：补全 mesh、修正 URDF）\n\n",
        f"原始扫描只记录了物体的一个静止姿态；原 URDF{f'（`{urdf}`）' if urdf else ''}只有一个 `base_link`，没有表达活动关节。"
        f"审核人补充了这个物体的活动关节说明{'和演示视频' if vids else ''}，请在本轮一并完成：\n\n"
        "1. **补全 mesh**：按活动关节把模型分成刚体部件，每个活动部件一个，其余合成基座。分件边界放在实物真实的分缝、铰链或滑轨处；"
        "补出运动后才露出、静止扫描看不到的表面（例如盖子内侧、抽屉侧板和内腔、铰链轴、滑轨），形状和颜色以视频为准，"
        "视频也看不清的按形状先验做简洁合理的补全，并在 README 里记下。各部件在运动范围内不能互相穿插，也不能和基座脱开。\n"
        f"2. **修正 URDF**：写出 `{work}/deliver/{obj}.urdf`。每个刚体部件一个 link（visual 引用该部件的 OBJ，collision 可以引用同一个 OBJ），"
        "每个活动关节一个 joint，写明 `type`（revolute / prismatic / continuous 等）、`parent` / `child`、`origin`、`axis`（单位向量）和 `limit`"
        f"（转角用弧度、行程用米；revolute 和 prismatic 必须写 lower / upper / effort / velocity）。单位米，坐标系与 `{obj}.obj` 相同（z 轴向上）。"
        f"所有关节取 0 时，各部件合起来必须和 `{obj}.obj` 一致（即扫描时的姿态）；扫描时活动部件不在限位上的，让 0 落在 lower 和 upper 之间。"
        "部件 OBJ 可以按物体坐标导出、再用 link 的 visual origin 抵消 joint origin，也可以导出到各自的 link 坐标系，任选一种，但零位必须对得上。\n"
        f"3. **交付**：`deliver/{obj}.obj` 仍是零位姿态下的完整模型，文件名不变（审核页面显示它）；各部件的 OBJ 放在 `deliver/parts/`"
        "（可以共用 `deliver/` 里的 MTL 和贴图，用相对路径引用），URDF 也用相对路径引用它们。\n"
        f"4. **验证**：写脚本解析 URDF、按正向运动学摆放各部件：零位时和 `{obj}.obj` 对比（包围盒和顶点位置一致）；把每个关节分别转到 lower 和 upper，"
        "检查运动方向和幅度与说明、视频一致，没有明显穿插。在 README 的\"本次返工\"一节列出关节表（名称、类型、parent → child、origin、axis、limit）和验证结果。\n",
    ]
    if joints:
        out.append("\n### 关节说明（审核人填写）\n\n")
        for i, j in enumerate(joints, 1):
            kind = JOINT_TYPES[j["type"]] + ("" if j["type"] == "other" else f"（{j['type']}）")
            rng = _joint_range_text(j)
            out.append(f"{i}. 「{j['part'] or '未命名部件'}」相对「{j['parent'] or '基座'}」：{kind}" + (f"，{rng}" if rng else "") + "\n")
            out += [f"   > {line}\n" for line in j["desc"].splitlines() if line.strip()]
    if doc["notes"].strip():
        out.append("\n### 其他补充（审核人填写）\n\n")
        out += [f"> {line}\n" for line in doc["notes"].splitlines() if line.strip()]
    if vids:
        out.append(f"\n### 演示视频（在 `{jd}/videos/`）\n\n")
        for i, v in enumerate(vids, 1):
            meta = "，".join(
                x
                for x in (
                    v.get("duration") and f"{v['duration']:g} 秒",
                    v.get("width") and f"{v['width']}×{v['height']}",
                )
                if x
            )
            out.append(f"{i}. `{jd / v['file']}`" + (f"（{meta}）" if meta else "") + (f"：{v['caption']}" if v.get("caption") else "") + "\n")
            if v.get("frames_status") == "done" and v.get("frames"):
                out.append(
                    f"   - 关键帧 {len(v['frames'])} 张：`{jd / Path(v['frames'][0]).parent}/f*.jpg`（文件名里是秒数，按时间顺序）；"
                    f"总览拼图：`{jd / v['sheet']}`\n"
                )
        out.append(
            "\n先看拼图和关键帧，弄清每个部件怎样运动、转轴或滑轨在哪、运动范围多大，以及运动后露出的结构；"
            "需要时用 `/usr/bin/ffmpeg` 或 opencv 从视频里再取帧、放大细节。视频是手持拍摄的，尺寸和位置仍以扫描为准，"
            "视频只用来判断运动方式、范围和被遮挡部位的形状与颜色。\n"
        )
    return "".join(out)


def _load_run_refine(settings: Settings):
    refine_str = str(settings.mesh_refine_dir)
    if refine_str not in sys.path:
        sys.path.insert(0, refine_str)
    import run_refine as rr  # type: ignore[import-not-found]

    return rr


def _rework_prompt(settings: Settings, obj: str, work: Path, comment: str, snap: Path, jdoc: dict | None = None) -> str:
    if settings.mesh_dry_run_rework:
        base = f"# Dry-run rework prompt for {obj}\n"
        model = work
    else:
        rr = _load_run_refine(settings)
        model = next((m for o, m in rr.objects() if o == obj), None)
        if model is None:
            raise invalid("未找到该物体的原始三维重建模型，无法发起返工。")
        base = rr.prompt_for(obj, model, work)
    text = base + (
        "\n\n---\n## 人工审核后的返工（只做这一轮）\n\n"
        f"上一轮的交付在 `{work}/deliver/`（已备份到 `{snap}`）。审核人的意见：\n\n"
        f"> {comment or '（没有另写意见，本轮按下面的活动关节补充返工）'}\n\n"
        "请针对这些意见修改模型：沿用上一轮能用的部分，重点解决意见里提到的问题，并继续遵守上面的建模要求。"
        f"修改完成后重新导出交付到 `{work}/deliver/`（文件名不变），从交付包重新导入验证，"
        "并在 README 里新增一节\"本次返工\"，写明审核意见和你改了什么。只做这一轮，不要运行打分循环。"
    )
    if jdoc:
        text += _joints_prompt(settings, obj, model, work, jdoc) + "\n完成后用一句话总结（包括 URDF 和各部件）。\n"
    else:
        text += "完成后用一句话总结。\n"
    return text


def start_rework(
    settings: Settings,
    obj: str,
    run_ref: str,
    comment: str | None,
    agent: str | None,
    use_joints: bool = False,
    actor: str = "",
) -> dict:
    obj = require_obj_id(obj)
    if agent not in AGENTS:
        raise invalid("未知的返工 Agent。")
    _, run_root = resolve_run(settings, run_ref)
    work = run_root / obj
    if not (work / "deliver" / f"{obj}.obj").is_file():
        raise not_found(f"轮次 {run_root.name} 下的交付 {obj}")
    clean_comment = (comment or "").strip()
    jdoc = None
    if use_joints:
        jdoc = load_joints(settings, obj)
        jdoc["videos"] = live_videos(settings, obj, jdoc)
        if not (any(joint_filled(j) for j in jdoc["joints"]) or jdoc["notes"].strip() or jdoc["videos"]):
            jdoc = None
        elif any(v.get("frames_status") == "pending" for v in jdoc["videos"]):
            raise invalid("演示视频的关键帧仍在提取中，请等待几十秒后再开始返工。")
    if not clean_comment and not jdoc:
        raise invalid("请填写返工意见，或勾选已填写的活动关节补充。")

    with LOCK:
        cur = rework_info(run_root, obj)
        if cur and cur.get("status") == "running":
            raise conflict("该物体已有一轮返工正在运行。")
        now = time.strftime(TS)
        snap = work / "history" / f"{now}_before_rework"
        snap.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(work / "deliver", snap)
        text = _rework_prompt(settings, obj, work, clean_comment, snap, jdoc)
        (work / f"PROMPT_rework_{now}.md").write_text(text)
        if jdoc:
            (work / f"joints_rework_{now}.json").write_text(
                json.dumps({**jdoc, "dir": str(joints_dir(settings, obj))}, indent=1, ensure_ascii=False)
            )
        a = AGENTS[agent]
        if settings.mesh_dry_run_rework:
            cmd = ["bash", "-c", f"sleep {settings.mesh_dry_run_rework}; touch '{work}/deliver/{obj}.obj'"]
        else:
            rr = _load_run_refine(settings)
            if a["engine"] == "codex":
                cmd = [
                    str(rr.CODEX),
                    "exec",
                    "-m",
                    a["model"],
                    "-c",
                    f'model_reasoning_effort="{a["effort"]}"',
                    "-c",
                    'approval_policy="never"',
                    "-s",
                    "workspace-write",
                    "--skip-git-repo-check",
                    "--ephemeral",
                    "--json",
                    "-C",
                    str(work),
                    "-o",
                    str(work / f"last_message_rework_{now}.md"),
                    text,
                ]
            else:
                extra = [] if str(settings.mesh_assets_dir).startswith("/mnt/nas/mesh") else ["--add-dir", str(settings.mesh_assets_dir)]
                cmd = [
                    str(rr.AGY),
                    "-p",
                    text,
                    "--model",
                    a["model"],
                    "--dangerously-skip-permissions",
                    "--add-dir",
                    "/mnt/nas/mesh",
                    "--add-dir",
                    str(Path.home() / "dyh/3D_mesh_migrate"),
                    *extra,
                    "--output-format",
                    "json",
                ]
        logf = open(work / f"rework_{now}.log", "w")
        env = dict(os.environ, OMP_NUM_THREADS="2", OPENBLAS_NUM_THREADS="2", MKL_NUM_THREADS="2")
        p = subprocess.Popen(cmd, cwd=work, stdout=logf, stderr=subprocess.STDOUT, env=env, start_new_session=True)
        info: dict = {
            "status": "running",
            "comment": clean_comment,
            "agent": agent,
            "actor": actor,
            "started": time.strftime("%Y-%m-%d %H:%M:%S"),
            "started_ts": time.time(),
            "pid": p.pid,
            "snapshot": str(snap),
            "log": str(work / f"rework_{now}.log"),
        }
        if jdoc:
            info["joints"] = {
                "joints": sum(1 for j in jdoc["joints"] if joint_filled(j)),
                "videos": len(jdoc["videos"]),
                "rev": jdoc["rev"],
                "file": str(work / f"joints_rework_{now}.json"),
            }
        (work / "review_rework.json").write_text(json.dumps(info, indent=1, ensure_ascii=False))
        REWORK_PROCS[str(work)] = p
        log_mesh_action(settings, run_root, obj, "rework_start", agent=agent, comment=clean_comment, joints=info.get("joints"), actor=actor)

        def wait():
            code = p.wait()
            logf.close()
            obj_file = work / "deliver" / f"{obj}.obj"
            ok = code == 0 and obj_file.is_file() and obj_file.stat().st_mtime > info["started_ts"]
            if a["engine"] == "agy" and not settings.mesh_dry_run_rework:
                try:
                    out = (work / f"rework_{now}.log").read_text(errors="replace")
                    ok = ok and '"status":"SUCCESS"' in out.replace(" ", "")
                except OSError:
                    pass
            if jdoc:
                info["urdf"] = urdf_delivered(work, obj, info["started_ts"])
            info.update(status="done" if ok else "failed", exit=code, finished=time.strftime("%Y-%m-%d %H:%M:%S"))
            (work / "review_rework.json").write_text(json.dumps(info, indent=1, ensure_ascii=False))
            with LOCK:
                REWORK_PROCS.pop(str(work), None)
            log_mesh_action(settings, run_root, obj, "rework_end", status=info["status"], exit=code)
            invalidate_fs_cache()
            bus.publish("meshes", "materials")

        threading.Thread(target=wait, daemon=True).start()

    invalidate_fs_cache()
    bus.publish("meshes", "materials")
    return {"ok": True, "rework": info}
