"""Excel purchase workbook: export what to buy, then import what was bought (with photos).

Round trip:
  export  → one sheet per selected area. A material several areas use is bought once and listed only
            under its owner area (coverage.owners: the area whose single task needs the most when first assigned, ties picked
            at random; kept afterwards even if another area later needs more), so
            the other areas' sheets leave it out. “单独加入” holds materials put on the list by hand
            with no task needing them. Fill-in columns: 状态 / 实物照片 / 采购日期 / 实际数量 / 备注.
            A hidden “_meta” sheet maps row keys to material, unit, quantity and area.
  preview → parse and validate every row; nothing is written. Returns a hash of the parsed result.
  import  → re-parse, require the same hash and no errors, then write in one transaction.
Rows already imported (same export id + row key) show as “already”, so a file can be re-uploaded
after filling in more rows.

Images are read straight from the xlsx zip (floating pictures anchored in the photo cell and
Excel “place in cell” pictures), keeping original bytes so HEIC stays HEIC.
"""
from __future__ import annotations

import hashlib
import io
import json
import re
import warnings
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from posixpath import dirname, normpath
from uuid import UUID, uuid4
from zipfile import BadZipFile, ZipFile

from defusedxml.ElementTree import fromstring
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation
from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..enums import CATEGORY_BY_CODE
from ..errors import AppError
from ..models import Area, Material, MaterialLink, Purchase
from . import coverage
from .common import num

FORMAT = "taskhub-purchase-v1"
META = "_meta"
SHARED = "共享物料"
MANUAL = "单独加入"  # materials put on the list by hand, with no published task needing them
HEADERS = ["编号", "物料", "分类", "规格", "购买链接", "待购数量", "单位", "状态", "实物照片", "采购日期", "实际数量", "备注", "_key"]
COL_STATUS, COL_PHOTO, COL_DATE, COL_QTY, COL_NOTE, COL_KEY = 8, 9, 10, 11, 12, 13  # 1-based
STATUSES = {"已采购": "purchase", "不适用": "unsuitable", "复用已有": "reuse"}
MAX_FILE = 40 * 1024 * 1024
MAX_ROWS = 5000
MAX_IMAGE = 10 * 1024 * 1024
MAX_PIXELS = 40_000_000

NS_S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS_P = "http://schemas.openxmlformats.org/package/2006/relationships"
NS_XDR = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
NS_RD = "http://schemas.microsoft.com/office/spreadsheetml/2017/richdata"
NS_RVR = "http://schemas.microsoft.com/office/spreadsheetml/2022/richvaluerel"


def bad(message: str) -> AppError:
    return AppError("invalid_workbook", message, 422)


# ── export ────────────────────────────────────────────────────────────────────

def export(db: Session, area_ids: list[UUID]) -> tuple[bytes, str]:
    if not area_ids:
        raise bad("请至少选择一个场景区。")
    areas = {a.id: a for a in db.scalars(select(Area).where(Area.id.in_(area_ids)))}
    if len(areas) != len(set(area_ids)):
        raise bad("所选场景区不存在。")
    selected = [a for a in sorted(areas.values(), key=lambda a: (a.position, a.name))]
    cov = coverage.compute(db)
    per_sheet: dict[UUID | str | None, list[tuple[coverage.Coverage, Decimal]]] = {a.id: [] for a in selected}
    per_sheet[None] = []
    per_sheet[MANUAL] = []
    owner_by_mid = coverage.owners(db, {c.material_id: [c] for c in cov.values()})
    for c in cov.values():
        if c.outstanding <= 0 or c.unsuitable:
            continue
        owner = owner_by_mid.get(c.material_id)
        if owner in areas:  # shared materials go to their owner area only; other areas leave them out
            per_sheet[owner].append((c, c.outstanding))
        elif not c.by_area:  # no task needs it anywhere: it is on the list only because someone added it
            per_sheet[MANUAL].append((c, c.outstanding))
    mids = {c.material_id for rows in per_sheet.values() for c, _ in rows}
    materials = {m.id: m for m in db.scalars(select(Material).where(Material.id.in_(mids)))} if mids else {}
    links: dict[UUID, MaterialLink] = {}
    if mids:
        for link in db.scalars(select(MaterialLink).where(MaterialLink.material_id.in_(mids), MaterialLink.archived_at.is_(None),
                                                          MaterialLink.url != "").order_by(MaterialLink.created_at)):
            links.setdefault(link.material_id, link)

    export_id = uuid4().hex[:12]
    book = Workbook()
    book.remove(book.active)
    meta_rows: dict[str, dict] = {}
    header_fill = PatternFill("solid", fgColor="C96442")
    fill_in = PatternFill("solid", fgColor="F3FAF8")
    thin = Side(style="thin", color="E6E3DC")
    sheets = ([(a.name, a.id) for a in selected] + ([(SHARED, None)] if per_sheet[None] else [])
              + ([(MANUAL, MANUAL)] if per_sheet[MANUAL] else []))
    n = 0
    for title, area_id in sheets:
        ws = book.create_sheet(_sheet_title(title))
        ws.append(HEADERS)
        for col, width in zip("ABCDEFGHIJKLM", (9, 28, 14, 24, 30, 9, 6, 11, 18, 13, 9, 26, 6)):
            ws.column_dimensions[col].width = width
        ws.column_dimensions["M"].hidden = True
        for cell in ws[1]:
            cell.fill, cell.font = header_fill, Font(bold=True, color="FFFFFF")
            cell.alignment = Alignment(vertical="center", horizontal="center")
        ws.row_dimensions[1].height = 24
        ws.freeze_panes = "C2"
        dv = DataValidation(type="list", formula1='"已采购,不适用,复用已有"', allow_blank=True)
        ws.add_data_validation(dv)
        rows = sorted(per_sheet[area_id], key=lambda x: materials[x[0].material_id].name)
        for c, quantity in rows:
            m = materials[c.material_id]
            n += 1
            key = f"r{n}"
            link = links.get(m.id)
            ws.append([f"M{m.code:04d}", m.name, CATEGORY_BY_CODE[m.category].name, m.spec,
                       link.url if link else "", num(quantity), c.unit, None, None, None, None, None, key])
            r = ws.max_row
            if link:
                ws.cell(r, 5).hyperlink = link.url
                ws.cell(r, 5).font = Font(color="C96442", underline="single")
            ws.row_dimensions[r].height = 60
            for col in range(1, 13):
                cell = ws.cell(r, col)
                cell.alignment = Alignment(vertical="center", wrap_text=True)
                cell.border = Border(bottom=thin)
                if col >= COL_STATUS:
                    cell.fill = fill_in
            dv.add(ws.cell(r, COL_STATUS))
            meta_rows[key] = {"material_id": str(m.id), "unit": c.unit, "outstanding": str(quantity),
                              "area_id": str(area_id) if area_id and area_id != MANUAL else None,
                              "sheet": ws.title, "row": r}
    if not n:
        raise bad("所选场景区没有待采购物料。")
    meta = book.create_sheet(META)
    meta["A1"] = FORMAT
    meta["A2"] = json.dumps({"version": 1, "export_id": export_id, "exported_at": datetime.now(timezone.utc).isoformat(),
                             "rule": coverage.RULE, "rows": meta_rows}, ensure_ascii=False)
    meta.sheet_state = "hidden"
    out = io.BytesIO()
    book.save(out)
    return out.getvalue(), f"采购清单_{date.today():%Y%m%d}.xlsx"


def _sheet_title(name: str) -> str:
    return re.sub(r"[\[\]:*?/\\]", "_", name)[:31]


# ── reading the file ──────────────────────────────────────────────────────────

@dataclass
class Row:
    row_key: str
    sheet: str
    row: int
    material_id: str
    code: str = ""
    name: str = ""
    action: str = "skip"
    quantity: Decimal | None = None
    unit: str = "件"
    area_id: str | None = None
    purchased_on: date | None = None
    note: str = ""
    photos: list[bytes] = field(default_factory=list)
    message: str = ""

    def public(self) -> dict:
        return {"row_key": self.row_key, "sheet": self.sheet, "row": self.row, "material_id": self.material_id,
                "code": self.code, "name": self.name, "action": self.action,
                "quantity": num(self.quantity) if self.quantity is not None else None, "unit": self.unit,
                "purchased_on": self.purchased_on.isoformat() if self.purchased_on else None, "note": self.note,
                "photo_count": len(self.photos), "message": self.message}


def _zip_images(archive: ZipFile) -> dict[str, dict[int, list[bytes]]]:
    """sheet name → excel row → image bytes found in the photo column."""
    names = {i.filename.lstrip("/"): i for i in archive.infolist()}

    def xml(path):
        info = names.get(path)
        if info is None or info.file_size > 20 * 1024 * 1024:
            raise bad("工作簿结构无效。")
        return fromstring(archive.read(info), forbid_dtd=True)

    def rels(part):
        path = dirname(part) + "/_rels/" + part.rsplit("/", 1)[-1] + ".rels"
        if path not in names:
            return {}
        return {r.get("Id"): r for r in xml(path).findall("{%s}Relationship" % NS_P)}

    def resolve(part, target):
        if not target or any(ch in target for ch in "\\:?#%"):
            raise bad("工作簿内部链接无效。")
        path = normpath(target.lstrip("/") if target.startswith("/") else dirname(part) + "/" + target)
        if not path.startswith("xl/") or path not in names:
            raise bad("工作簿内部链接无效。")
        return path

    result: dict[str, dict[int, list[bytes]]] = {}
    book_rels = rels("xl/workbook.xml")
    sheets = []
    for sheet in xml("xl/workbook.xml").findall("{%s}sheets/{%s}sheet" % (NS_S, NS_S)):
        rel = book_rels.get(sheet.get("{%s}id" % NS_R))
        if rel is not None:
            sheets.append((sheet.get("name"), resolve("xl/workbook.xml", rel.get("Target"))))
    for name, part in sheets:
        found: dict[int, list[bytes]] = {}
        for rel in rels(part).values():
            if not rel.get("Type", "").endswith("/drawing"):
                continue
            drawing = resolve(part, rel.get("Target"))
            drawing_rels = rels(drawing)
            root = xml(drawing)
            for anchor in list(root):
                start = anchor.find("{%s}from" % NS_XDR)
                blip = anchor.find(".//{%s}blip" % NS_A)
                if start is None or blip is None:
                    continue
                col = int(start.findtext("{%s}col" % NS_XDR, "-1")) + 1
                row = int(start.findtext("{%s}row" % NS_XDR, "-1")) + 1
                target = drawing_rels.get(blip.get("{%s}embed" % NS_R))
                if col != COL_PHOTO or row < 2 or target is None:
                    continue
                found.setdefault(row, []).append(archive.read(names[resolve(drawing, target.get("Target"))]))
        result[name] = found
    _rich_images(archive, xml, rels, resolve, sheets, result)
    return result


def _rich_images(archive, xml, rels, resolve, sheets, result):
    """Excel “place in cell” pictures (richData). Simplified from the legacy parser."""
    names = {i.filename.lstrip("/") for i in archive.infolist()}
    if not any(n.lower().startswith("xl/richdata/") for n in names):
        return
    try:
        metadata = xml("xl/metadata.xml")
        types = metadata.findall("{%s}metadataTypes/{%s}metadataType" % (NS_S, NS_S))
        values = metadata.findall("{%s}valueMetadata/{%s}bk" % (NS_S, NS_S))
        future = metadata.find("{%s}futureMetadata[@name='XLRICHVALUE']" % NS_S).findall("{%s}bk" % NS_S)
        data = xml("xl/richData/rdrichvalue.xml").findall("{%s}rv" % NS_RD)
        structures = xml("xl/richData/rdrichvaluestructure.xml").findall("{%s}s" % NS_RD)
        references = xml("xl/richData/richValueRel.xml").findall("{%s}rel" % NS_RVR)
        image_rels = rels("xl/richData/richValueRel.xml")
        for sheet_name, part in sheets:
            for cell in xml(part).iter("{%s}c" % NS_S):
                vm = cell.get("vm")
                if vm is None:
                    continue
                m = re.fullmatch(r"([A-Z]+)([1-9][0-9]*)", cell.get("r", ""))
                if not m or m[1] != "I" or int(m[2]) < 2:
                    continue
                rc = values[int(vm) - 1].find("{%s}rc" % NS_S)
                if types[int(rc.get("t")) - 1].get("name") != "XLRICHVALUE":
                    continue
                rv = data[int(future[int(rc.get("v"))].find(".//{%s}rvb" % NS_RD).get("i"))]
                structure = structures[int(rv.get("s"))]
                if structure.get("t") != "_localImage":
                    continue
                keys = [k.get("n") for k in structure.findall("{%s}k" % NS_RD)]
                fields = rv.findall("{%s}v" % NS_RD)
                ref = references[int(fields[keys.index("_rvRel:LocalImageIdentifier")].text)]
                target = image_rels[ref.get("{%s}id" % NS_R)]
                path = resolve("xl/richData/richValueRel.xml", target.get("Target"))
                result.setdefault(sheet_name, {}).setdefault(int(m[2]), []).append(archive.read(path))
    except AppError:
        raise
    except Exception:
        raise bad("单元格内图片信息无效，请用 Excel“插入→图片→置于单元格”或直接插入图片到照片栏。") from None


def _check_image(data: bytes) -> str | None:
    if len(data) > MAX_IMAGE:
        return "图片超过 10 MB"
    try:
        with Image.open(io.BytesIO(data)) as image:
            if image.width * image.height > MAX_PIXELS:
                return "图片像素超过 4000 万"
            image.verify()
    except Exception:
        return "图片无法识别（支持 JPEG/PNG/WebP/HEIC）"
    return None


def _parse_date(value) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value).strip()
    m = re.fullmatch(r"(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?", text)
    if not m:
        raise ValueError
    return date(int(m[1]), int(m[2]), int(m[3]))


def parse(db: Session, payload: bytes) -> tuple[list[Row], str, dict]:
    if len(payload) > MAX_FILE:
        raise bad("文件不能超过 40 MB。")
    try:
        with ZipFile(io.BytesIO(payload)) as archive:
            entries = archive.infolist()
            if len(entries) > 10000 or sum(e.file_size for e in entries) > 300 * 1024 * 1024:
                raise bad("工作簿解压后过大。")
            lowered = [e.filename.lower() for e in entries]
            if any("vbaproject" in n for n in lowered):
                raise bad("不支持含宏的工作簿。")
            if any("cellimages" in n for n in lowered):
                raise bad("不支持 WPS 单元格图片，请用 Excel 插入图片。")
            images = _zip_images(archive)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            book = load_workbook(io.BytesIO(payload), data_only=False, keep_links=False)
    except AppError:
        raise
    except (BadZipFile, KeyError, ValueError, OSError):
        raise bad("无法读取文件，请上传系统导出的 xlsx。") from None
    if META not in book.sheetnames or book[META]["A1"].value != FORMAT:
        raise bad("不是本系统导出的采购清单，或模板版本不匹配。")
    try:
        meta = json.loads(book[META]["A2"].value)
    except (TypeError, ValueError):
        raise bad("采购清单元数据损坏。") from None
    export_id, meta_rows = meta["export_id"], meta["rows"]

    rows: list[Row] = []
    seen = set()
    for ws in book.worksheets:
        if ws.title == META:
            continue
        if ws.max_row > MAX_ROWS + 1:
            raise bad("单个工作表最多 5000 行。")
        for r in range(2, ws.max_row + 1):
            cells = [ws.cell(r, c) for c in range(1, COL_KEY + 1)]
            key = cells[COL_KEY - 1].value
            filled = [cells[i].value for i in range(COL_STATUS - 1, COL_NOTE)]
            if key is None:
                if any(v not in (None, "") for v in filled):
                    rows.append(Row("", ws.title, r, "", action="error", message="这一行不是导出的物料行"))
                continue
            info = meta_rows.get(str(key))
            if info is None or key in seen:
                rows.append(Row(str(key), ws.title, r, "", action="error", message="行标识无效或重复"))
                continue
            seen.add(key)
            row = Row(str(key), ws.title, r, info["material_id"], unit=info["unit"], area_id=info.get("area_id"),
                      code=str(cells[0].value or ""), name=str(cells[1].value or ""),
                      photos=images.get(ws.title, {}).get(r, []))
            rows.append(row)
            if any(c.data_type == "f" for c in cells):
                row.action, row.message = "error", "不支持公式，请直接填写值"
                continue
            status = str(cells[COL_STATUS - 1].value or "").strip()
            row.note = str(cells[COL_NOTE - 1].value or "").strip()[:2000]
            if not status:
                continue
            action = STATUSES.get(status)
            if action is None:
                row.action, row.message = "error", f"状态只能是：{'、'.join(STATUSES)}"
                continue
            row.action = action
            if action == "purchase":
                try:
                    raw = cells[COL_QTY - 1].value
                    row.quantity = Decimal(str(raw)) if raw not in (None, "") else Decimal(info["outstanding"])
                    if row.quantity <= 0:
                        raise InvalidOperation
                except (InvalidOperation, ValueError):
                    row.action, row.message = "error", "实际数量必须是正数"
                    continue
                if cells[COL_DATE - 1].value in (None, ""):
                    row.action, row.message = "error", "已采购需要填写采购日期"
                    continue
                try:
                    row.purchased_on = _parse_date(cells[COL_DATE - 1].value)
                except (ValueError, TypeError):
                    row.action, row.message = "error", "采购日期格式应为 2026-11-09"
                    continue
                if not row.photos:
                    row.action, row.message = "error", "已采购需要在“实物照片”格插入照片"
                    continue
                problems = [p for p in (_check_image(img) for img in row.photos) if p]
                if problems:
                    row.action, row.message = "error", problems[0]
                    continue
                if db.scalar(select(Purchase.id).where(Purchase.workbook_key == f"{export_id}:{key}")):
                    row.action, row.message = "already", "已入账"
            elif not row.note:
                row.action, row.message = "error", f"“{status}”需要在备注中说明原因"
            else:
                m = db.get(Material, UUID(row.material_id))
                if m is None:
                    row.action, row.message = "error", "物料不存在"
                elif (action == "unsuitable" and m.unsuitable) or (action == "reuse" and m.reusable):
                    row.action, row.message = "already", "已处理"
    digest = hashlib.sha256()
    for row in rows:
        digest.update(json.dumps(row.public(), sort_keys=True, ensure_ascii=False).encode())
        for img in row.photos:
            digest.update(hashlib.sha256(img).digest())
    return rows, digest.hexdigest(), meta


def summarize(rows: list[Row]) -> dict:
    counts: dict[str, int] = {}
    for row in rows:
        counts[row.action] = counts.get(row.action, 0) + 1
    return counts


def preview(db: Session, payload: bytes) -> dict:
    rows, digest, _ = parse(db, payload)
    return {"rows": [r.public() for r in rows], "counts": summarize(rows), "preview_hash": digest}


def apply(db: Session, payload: bytes, preview_hash: str, files_root, actor: str) -> dict:
    """Writes every actionable row. The caller commits; on failure call cleanup(result['_written'])."""
    from . import files as storage
    from .common import audit
    from .purchasing import record
    from ..models import StoredFile

    rows, digest, meta = parse(db, payload)
    if digest != preview_hash:
        raise AppError("preview_changed", "文件内容或系统状态在预览后发生变化，请重新预览。", 409)
    errors = [r for r in rows if r.action == "error"]
    if errors:
        raise bad(f"有 {len(errors)} 行存在错误，请修正后重新上传。")
    written: list[str] = []
    try:
        for row in rows:
            if row.action == "purchase":
                p = record(db, {"material_id": row.material_id, "quantity": str(row.quantity), "unit": row.unit,
                                "purchased_on": row.purchased_on.isoformat(), "area_id": row.area_id,
                                "note": row.note}, actor, source="workbook",
                           workbook_key=f"{meta['export_id']}:{row.row_key}")
                for img in row.photos:
                    info = storage.save_photo(files_root, img)
                    written.append(info["storage_key"])
                    db.add(StoredFile(kind="photo", material_id=p.material_id, purchase_id=p.id,
                                      original_name=f"{row.code}-{row.row_key}", **info))
            elif row.action in ("unsuitable", "reuse"):
                m = db.get(Material, UUID(row.material_id), with_for_update=True)
                if row.action == "unsuitable":
                    m.unsuitable, m.unsuitable_reason = True, row.note
                else:
                    m.reusable, m.reusable_note = True, row.note
                m.version += 1
                audit(db, "material", m.id, f"workbook_{row.action}", actor, note=row.note)
        db.flush()
    except Exception:
        cleanup(files_root, written)
        raise
    return {"counts": summarize(rows), "_written": written}


def cleanup(files_root, keys: list[str]):
    for key in keys:
        base = key.rsplit(".", 1)[0]
        for path in (files_root / key, files_root / (base + ".thumb.jpg")):
            try:
                path.unlink()
            except OSError:
                pass
