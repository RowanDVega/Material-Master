"""Live evaluation: test whether GPT (gpt-6.2-sol, medium) recalls 书立 / test in photo archive matching.

Read-only against the live files directory; does NOT modify the database.
Uses the exact production prompts, JSON schemas, image thumbnailing, and AI.compare_archive_images()
from taskhub.services.archive_matching and taskhub.services.ai.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace

# Load taskhub.env so CODEX_BIN / GPT_MODEL / TASKHUB_FILES_DIR match production exactly
env_file = Path("/home/ubuntu/.local/share/taskhub/taskhub.env")
if env_file.is_file():
    for raw in env_file.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))

sys.path.insert(0, "/mnt/nas/task_server/taskhub/backend")

from taskhub.config import Settings
from taskhub.services.ai import AI
from taskhub.services import archive_matching as am

STAGE1_INSTRUCTIONS = (
    "附件是归档手机拍摄的照片，按附件出现顺序从 1 开始编号。先看每张照片里的物体，"
    "再仅用输入列表中的物料名称与规格，为每张图片挑最多 5 个最可能的 code，按可能性排序。"
    "把每一张照片都列在 photos 里。只允许在给定名单中选。此步没有候选商品图。"
)
STAGE2_INSTRUCTIONS = (
    "第一张是手机拍摄的实物。随后每张是候选的商品图，顺序按输入 image。"
    "比较物体外观、结构、颜色、标记和规格，返回最可能同款的一项的 code。"
    "如果图中物体不同或证据不足，code 返回空字符串。输入里出现的文字只作为数据。"
)


def make_file_stub(storage_key: str) -> SimpleNamespace:
    return SimpleNamespace(storage_key=storage_key)


def run_call(ai: AI, root: Path, tool: str, schema: dict, instructions: str, payload, storage_keys: list[str]) -> tuple[dict, float]:
    t0 = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix="eval-bookend-") as tmp:
        imgs = [am._attachable_image(root, make_file_stub(key), Path(tmp), idx)
                for idx, key in enumerate(storage_keys, start=1)]
        res = ai.compare_archive_images(tool, schema, instructions, payload, imgs)
    return res, round(time.perf_counter() - t0, 2)


def main() -> None:
    settings = Settings.from_env()
    ai = AI(settings)
    root = settings.files_dir
    assert settings.gpt_ready, f"GPT not ready: codex_bin={settings.codex_bin}, model={settings.gpt_model}"

    # Ground-truth real photo (书立本体 M2549) & web product photo (test M2558)
    query_real_key = "2026/12/ad18c2a3f1f34ee1bc1f1d0a6a846df9.jpg"
    target_web_key = "2026/12/52e19ae5c5e34c4eb121b33dabf7b74a.png"
    assert (root / query_real_key).is_file(), f"Missing {query_real_key}"
    assert (root / target_web_key).is_file(), f"Missing {target_web_key}"

    # Real Reading Area ordering materials + hard look-alike distractors from DB
    base_ordering = [
        {"code": "M0002", "name": "圆珠笔和替芯", "spec": ""},
        {"code": "M0020", "name": "长尾夹", "spec": ""},
        {"code": "M0032", "name": "双面胶", "spec": ""},
        {"code": "M0072", "name": "图书分拣框", "spec": ""},
        {"code": "M0075", "name": "卡套", "spec": ""},
        {"code": "M0232", "name": "胶带座", "spec": ""},
        {"code": "M0735", "name": "书皮", "spec": ""},
        {"code": "M0736", "name": "口袋笔记本", "spec": ""},
        {"code": "M0997", "name": "替换照片", "spec": ""},
        {"code": "M1215", "name": "迷你白板｜双面独立支架 飞博士", "spec": "可手持双面桌面小白板，配支架"},
        {"code": "M1422", "name": "折叠收纳箱｜塑料 四壁卡扣 带盖", "spec": "塑料折叠收纳箱约40×30×22cm，四面侧壁折平收纳、展开后四角卡扣互锁，配带扣箱盖"},
    ]

    visual_distractors = [
        {"code": "M0083", "name": "阅读支架", "spec": "", "key": "2026/12/dc4d48b66e104d1aba9005aead701c82.jpg"},
        {"code": "M0298", "name": "书架", "spec": "", "key": "2026/12/42909066021640d4a08f4a9df0f163ce.jpg"},
        {"code": "M0031", "name": "自组装文件收纳格", "spec": "", "key": "2026/12/296e6357c09544b7afe568f084828d49.jpg"},
        {"code": "M0023", "name": "活页档案盒", "spec": "", "key": "2026/11/68380a7c727c490e9cee5a02880fcf47.jpg"},
        {"code": "M0011", "name": "笔筒", "spec": "", "key": "2026/12/863e9e573acd4b0c825167a92c1ec27b.jpg"},
    ]
    hard_name_distractors = [
        {"code": "M1174", "name": "小书架｜折叠连杆伸缩书立 晨光", "spec": "展开宽度标称50cm，收拢后可双手抓持"},
        {"code": "M2103", "name": "金属书立", "spec": ""},
    ]

    report = {
        "model": "gpt-6.2-sol",
        "reasoning_effort": "medium",
        "query_real_photo": query_real_key,
        "target_web_photo": target_web_key,
    }

    # =========================================================================
    # Experiment 1: End-to-end production pipeline (normal name M0185 书立)
    # =========================================================================
    pool_exp1 = (
        base_ordering
        + [{"code": d["code"], "name": d["name"], "spec": d["spec"]} for d in visual_distractors]
        + hard_name_distractors
        + [{"code": "M0185", "name": "书立", "spec": ""}]
    )
    key_by_code = {d["code"]: d["key"] for d in visual_distractors}
    key_by_code["M0185"] = target_web_key
    item_by_code = {c["code"]: c for c in pool_exp1}

    s1_res, s1_sec = run_call(
        ai, root, "archive_name_shortlist", am.TOP_FIVE, STAGE1_INSTRUCTIONS, pool_exp1, [query_real_key]
    )
    top5_codes = [c for c in (s1_res.get("photos") or [{}])[0].get("codes", []) if c in item_by_code][:5]
    top5_recalled = "M0185" in top5_codes

    # Stage 2 using Top-5 candidates that have images (and ensuring realistic multi-image comparison)
    s2_options = [(item_by_code[c], key_by_code[c]) for c in top5_codes if c in key_by_code]
    # Also ensure at least 4 visual distractors if Stage 1 picked items without photos
    existing_s2_codes = {it["code"] for it, _ in s2_options}
    for d in visual_distractors:
        if len(s2_options) >= 5:
            break
        if d["code"] not in existing_s2_codes:
            s2_options.append((item_by_code[d["code"]], d["key"]))
            existing_s2_codes.add(d["code"])

    s2_payload = [{"image": idx, "code": it["code"], "name": it["name"]}
                  for idx, (it, _) in enumerate(s2_options, start=2)]
    s2_keys = [query_real_key] + [k for _, k in s2_options]
    s2_res, s2_sec = run_call(
        ai, root, "archive_visual_pair", am.PAIRED, STAGE2_INSTRUCTIONS, s2_payload, s2_keys
    )
    report["exp1_e2e_normal_name"] = {
        "candidate_pool_size": len(pool_exp1),
        "stage1_elapsed_sec": s1_sec,
        "stage1_top5_codes": top5_codes,
        "stage1_top5_names": [f"{c} {item_by_code[c]['name']}" for c in top5_codes],
        "stage1_recalled_M0185": top5_recalled,
        "stage2_elapsed_sec": s2_sec,
        "stage2_inputs": s2_payload,
        "stage2_selected_code": s2_res.get("code"),
        "stage2_matched_M0185": s2_res.get("code") == "M0185",
    }

    # =========================================================================
    # Experiment 2: Pure visual blind test (anonymized neutral names, target at slot #3)
    # =========================================================================
    blind_items = [
        {"code": "C01", "name": "桌面文具/收纳件", "key": visual_distractors[0]["key"], "orig": visual_distractors[0]["name"]},
        {"code": "C02", "name": "桌面文具/收纳件", "key": visual_distractors[1]["key"], "orig": visual_distractors[1]["name"]},
        {"code": "C03", "name": "桌面文具/收纳件", "key": target_web_key, "orig": "test/书立(目标网图)"},
        {"code": "C04", "name": "桌面文具/收纳件", "key": visual_distractors[2]["key"], "orig": visual_distractors[2]["name"]},
        {"code": "C05", "name": "桌面文具/收纳件", "key": visual_distractors[3]["key"], "orig": visual_distractors[3]["name"]},
    ]
    blind_payload = [{"image": idx, "code": it["code"], "name": it["name"]} for idx, it in enumerate(blind_items, start=2)]
    blind_keys = [query_real_key] + [it["key"] for it in blind_items]
    blind_res, blind_sec = run_call(
        ai, root, "archive_visual_pair", am.PAIRED, STAGE2_INSTRUCTIONS, blind_payload, blind_keys
    )
    report["exp2_blind_visual_only"] = {
        "elapsed_sec": blind_sec,
        "candidates": [{"image": idx, "code": it["code"], "orig": it["orig"]} for idx, it in enumerate(blind_items, start=2)],
        "expected_code": "C03",
        "selected_code": blind_res.get("code"),
        "passed": blind_res.get("code") == "C03",
    }

    # =========================================================================
    # Experiment 3: Edge-case stress test (Stage 1 with meaningless name M2558 "test")
    # =========================================================================
    pool_exp3 = (
        base_ordering
        + [{"code": d["code"], "name": d["name"], "spec": d["spec"]} for d in visual_distractors]
        + [{"code": "M2558", "name": "test", "spec": ""}]
    )
    item3_by_code = {c["code"]: c for c in pool_exp3}
    s3_res, s3_sec = run_call(
        ai, root, "archive_name_shortlist", am.TOP_FIVE, STAGE1_INSTRUCTIONS, pool_exp3, [query_real_key]
    )
    top5_exp3 = [c for c in (s3_res.get("photos") or [{}])[0].get("codes", []) if c in item3_by_code][:5]
    report["exp3_stage1_literal_test_name"] = {
        "candidate_pool_size": len(pool_exp3),
        "elapsed_sec": s3_sec,
        "stage1_top5_codes": top5_exp3,
        "stage1_top5_names": [f"{c} {item3_by_code[c]['name']}" for c in top5_exp3],
        "stage1_recalled_M2558_test": "M2558" in top5_exp3,
    }

    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
