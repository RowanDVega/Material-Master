"""示范照片: product pictures taken from a material's purchase links.

A material's photos are of two kinds (StoredFile.role):
  demo      示范照片 — what the product looks like, fetched automatically from its purchase link
            (or uploaded by hand when a shop does not let us read its page);
  instance  实例照片 — the real object, photographed when it is registered or arrives.

Fetching is a plain page read: we take the picture the page itself offers for link previews
(og:image, twitter:image, JSON-LD) and nothing else. Pages that answer with a login or
verification wall simply yield nothing. The background sweep tries every link once per URL (an
attempt, fetched or failed, is remembered in the audit log on the link) and does not request the
big Chinese shops at all: measured 2026-11-30, Taobao, Tmall, 1688 and JD never offer a picture
without a login. The material page's 「从链接抓取」 button still tries any link.
"""
import io
import ipaddress
import json
import logging
import re
import socket
import time
from html import unescape
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import httpx
from PIL import Image, UnidentifiedImageError
from sqlalchemy import exists, select
from sqlalchemy.orm import Session

from ..models import AuditLog, Material, MaterialLink, StoredFile
from . import files as storage
from .common import audit

log = logging.getLogger(__name__)
USER_AGENT = "Mozilla/5.0 (compatible; TaskhubLinkPreview/1.0)"
MAX_PAGE_BYTES = 3 * 1024 * 1024
MIN_SIDE = 200
TIMEOUT = httpx.Timeout(12, connect=5)
FAILED = "demo_photo_fetch_failed"
FETCHED = "demo_photo_fetched"
# Search result pages show many products, so their preview picture is not this material.
SEARCH_HOSTS = {"s.taobao.com", "search.jd.com", "s.1688.com", "list.tmall.com", "search.suning.com"}
# Shops whose product pages show nothing without a login (domain suffixes); not requested by the sweep.
LOGIN_WALLED = ("taobao.com", "tmall.com", "1688.com", "tb.cn", "jd.com", "3.cn", "yangkeduo.com", "pinduoduo.com")
WALLED_REASON = "该网站需要登录才能看到商品图，请手动上传示范照片"

_META = re.compile(r"<meta\b[^>]*>", re.I)
_ATTR = re.compile(r"""([a-zA-Z:_-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))""")
_LINK_IMAGE = re.compile(r"""<link\b[^>]*rel\s*=\s*["']?image_src["']?[^>]*>""", re.I)
_JSONLD = re.compile(r"""<script\b[^>]*type\s*=\s*["']application/ld\+json["'][^>]*>(.*?)</script>""", re.I | re.S)
PREVIEW_KEYS = ("og:image:secure_url", "og:image", "twitter:image", "twitter:image:src", "image")


class FetchError(Exception):
    """Why a link gave no picture, in words for the person reading the material page."""


def link_url(text: str) -> str | None:
    """The http(s) address in a link's text, or None when it is not a product page we can read."""
    m = re.search(r"https?://\S+", text or "")
    if not m:
        return None
    url = m.group(0)
    host = (urlsplit(url).hostname or "").lower()
    if not host or host in SEARCH_HOSTS:
        return None
    return url


def login_walled(url: str | None) -> bool:
    host = (urlsplit(url).hostname or "").lower() if url else ""
    return any(host == d or host.endswith("." + d) for d in LOGIN_WALLED)


def _check_host(url: str) -> None:
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise FetchError("不是网页链接")
    try:
        infos = socket.getaddrinfo(parts.hostname, parts.port or (443 if parts.scheme == "https" else 80))
    except OSError:
        raise FetchError("网址无法解析") from None
    for info in infos:
        if not ipaddress.ip_address(info[4][0]).is_global:
            raise FetchError("不读取内网地址")


def _get(client: httpx.Client, url: str, limit: int, accept: str, check: bool = True) -> tuple[str, bytes, str]:
    """GET with redirects followed by hand, so every hop is checked to be a public address."""
    for _ in range(5):
        if check:
            _check_host(url)
        with client.stream("GET", url, headers={"User-Agent": USER_AGENT, "Accept": accept}) as r:
            if r.is_redirect and r.headers.get("location"):
                url = urljoin(url, r.headers["location"])
                continue
            if r.status_code != 200:
                raise FetchError(f"网页返回 {r.status_code}")
            body = bytearray()
            for chunk in r.iter_bytes():
                body += chunk
                if len(body) > limit:
                    raise FetchError("内容过大")
            return url, bytes(body), r.headers.get("content-type", "")
    raise FetchError("跳转次数过多")


def preview_images(html: str, base: str) -> list[str]:
    """Picture addresses the page offers for previews, best first."""
    found: dict[str, int] = {}
    for tag in _META.findall(html):
        attrs = {m.group(1).lower(): unescape(m.group(3) or m.group(4) or m.group(5) or "") for m in _ATTR.finditer(tag)}
        key = (attrs.get("property") or attrs.get("name") or attrs.get("itemprop") or "").lower()
        if key in PREVIEW_KEYS and attrs.get("content"):
            found.setdefault(attrs["content"].strip(), PREVIEW_KEYS.index(key))
    for tag in _LINK_IMAGE.findall(html):
        href = re.search(r"""href\s*=\s*["']([^"']+)""", tag)
        if href:
            found.setdefault(unescape(href.group(1)).strip(), len(PREVIEW_KEYS))
    for block in _JSONLD.findall(html):
        try:
            data = json.loads(block.strip())
        except ValueError:
            continue
        for item in data if isinstance(data, list) else [data]:
            image = item.get("image") if isinstance(item, dict) else None
            if isinstance(image, dict):
                image = image.get("url")
            for src in image if isinstance(image, list) else [image]:
                if isinstance(src, str) and src.strip():
                    found.setdefault(src.strip(), len(PREVIEW_KEYS) + 1)
    out = []
    for src, _ in sorted(found.items(), key=lambda x: x[1]):
        src = ("https:" + src) if src.startswith("//") else urljoin(base, src)
        if src.startswith(("http://", "https://")) and src not in out:
            out.append(src)
    return out


def _usable(data: bytes) -> bool:
    """A product picture, not a logo, icon or banner."""
    try:
        with Image.open(io.BytesIO(data)) as image:
            w, h = image.size
    except (UnidentifiedImageError, OSError):
        return False
    return min(w, h) >= MIN_SIDE and max(w, h) <= 4 * min(w, h)


def fetch_image(url: str, transport: httpx.BaseTransport | None = None) -> bytes:
    """The product picture of a purchase link, as image bytes."""
    check = transport is None  # a test transport never reaches the network
    candidates: list[str] = []
    with httpx.Client(timeout=TIMEOUT, transport=transport, follow_redirects=False) as client:
        try:
            final, body, ctype = _get(client, url, MAX_PAGE_BYTES, "text/html,application/xhtml+xml", check)
            if ctype.startswith("image/"):
                if _usable(body):
                    return body
            else:
                candidates = preview_images(body.decode("utf-8", errors="replace"), final)
            for src in candidates[:4]:
                try:
                    _, data, _ = _get(client, src, storage.MAX_PHOTO_BYTES, "image/*", check)
                except FetchError:
                    continue
                if _usable(data):
                    return data
        except httpx.HTTPError as exc:
            raise FetchError(f"网页打不开（{type(exc).__name__}）") from None
    if candidates:
        raise FetchError("网页里的图片不是商品图")
    raise FetchError("网页没有提供商品图（可能需要登录或验证）")


def _has_demo(db: Session, link_id) -> bool:
    return bool(db.scalar(select(exists().where(StoredFile.link_id == link_id, StoredFile.role == "demo",
                                                StoredFile.kind == "photo", StoredFile.deleted_at.is_(None)))))


def fetch_link(db: Session, root: Path, link: MaterialLink, actor: str = "system",
               transport: httpx.BaseTransport | None = None, skip_walled: bool = False) -> StoredFile:
    """Fetch and store the 示范照片 of one link. Raises FetchError (and remembers it) when there is none."""
    url = link_url(link.url)
    try:
        if url is None:
            raise FetchError("不是商品网页链接")
        if skip_walled and login_walled(url):
            raise FetchError(WALLED_REASON)
        data = fetch_image(url, transport)
        meta = storage.save_photo(root, data)
    except Exception as exc:
        reason = str(exc) if isinstance(exc, FetchError) else "图片无法保存"
        audit(db, "material_link", link.id, FAILED, actor, url=link.url, reason=reason, material_id=str(link.material_id))
        raise FetchError(reason) from None
    row = StoredFile(kind="photo", role="demo", material_id=link.material_id, link_id=link.id,
                     original_name=f"示范_{urlsplit(url).hostname}"[:300], **meta)
    db.add(row)
    db.flush()
    audit(db, "material_link", link.id, FETCHED, actor, url=link.url, material_id=str(link.material_id), file_id=str(row.id))
    return row


def fetch_material(db: Session, root: Path, material_id, actor: str,
                   transport: httpx.BaseTransport | None = None) -> dict:
    """Try every live link of a material that has no 示范照片 yet (by hand, so earlier failures are retried)."""
    links = list(db.scalars(select(MaterialLink).where(MaterialLink.material_id == material_id,
                                                       MaterialLink.archived_at.is_(None)).order_by(MaterialLink.created_at)))
    fetched, failed = 0, []
    for link in links:
        if _has_demo(db, link.id):
            continue
        try:
            fetch_link(db, root, link, actor, transport)
            fetched += 1
        except FetchError as exc:
            failed.append({"link_id": str(link.id), "url": link.url, "reason": str(exc)})
    return {"fetched": fetched, "failed": failed, "links": len(links)}


def pending_links(db: Session, limit: int | None = None) -> list[MaterialLink]:
    """Live links of live materials never tried at their current URL. Deleting an auto-fetched photo,
    or marking it 实例照片, does not make the sweep fetch it again; editing the link's URL does."""
    tried = select(AuditLog.id).where(AuditLog.entity == "material_link", AuditLog.entity_id == MaterialLink.id,
                                      AuditLog.action.in_((FAILED, FETCHED)), AuditLog.data["url"].astext == MaterialLink.url)
    stmt = (select(MaterialLink).join(Material, Material.id == MaterialLink.material_id)
            .where(MaterialLink.archived_at.is_(None), MaterialLink.url.ilike("%http%"), Material.archived_at.is_(None),
                   ~exists(tried))
            .order_by(MaterialLink.created_at.desc()))
    return [ln for ln in db.scalars(stmt.limit(limit) if limit else stmt)]


def sweep(database, root: Path, limit: int = 40, pause: float = 2.0,
          transport: httpx.BaseTransport | None = None) -> dict:
    """Fetch 示范照片 for links that have none yet; each link is committed on its own."""
    with database.sessions() as db:
        ids = [ln.id for ln in pending_links(db, limit)]
    done = {"fetched": 0, "failed": 0, "tried": len(ids)}
    requested = False
    for link_id in ids:
        with database.sessions() as db:
            link = db.get(MaterialLink, link_id)
            url = link_url(link.url)
            if url and not login_walled(url):
                if requested and pause:
                    time.sleep(pause)
                requested = True
            try:
                fetch_link(db, root, link, "system", transport, skip_walled=True)
                done["fetched"] += 1
            except FetchError:
                done["failed"] += 1
            db.commit()
    return done
