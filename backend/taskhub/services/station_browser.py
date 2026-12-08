"""Server-side persistent Chrome fetcher running on station0.

Uses the local Google Chrome binary with a dedicated persistent profile so that once the user
scans Taobao/1688 QR login once on station0, taskhub can fetch product main/SKU images directly
on station0 without needing any browser extension on the user's laptop.

Never bypasses login or anti-bot/CAPTCHA challenges: if a page redirects to login or shows a
verification gate, fetching stops immediately and reports the status to the user.
"""
from __future__ import annotations

import json
import logging
import os
import random
import shutil
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

from . import files as storage
from .common import audit

log = logging.getLogger(__name__)

PROFILE_DIR = Path(os.environ.get("TASKHUB_BROWSER_PROFILE", "/home/ubuntu/.local/share/taskhub/browser-profile"))
LOGIN_MARKER = PROFILE_DIR / ".station_login.json"
CHROME_CANDIDATES = ("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser")

_PROFILE_LOCK = threading.Lock()
_STATE_LOCK = threading.Lock()

_LOGIN_STATE: dict = {
    "status": "idle",   # idle | starting | waiting_scan | logged_in | expired | error
    "site": "taobao",
    "message": "",
    "updated_at": 0.0,
}
_LOGIN_QR_PNG: bytes | None = None
_LOGIN_STOP = threading.Event()

_SWEEP_STATE: dict = {
    "running": False,
    "scope": "ordering",
    "total": 0,
    "done": 0,
    "succeeded": 0,
    "failed": 0,
    "current": None,
    "needs_login": False,
    "blocked_reason": "",
    "logs": [],
}
_SWEEP_STOP = threading.Event()


class LoginRequiredError(Exception):
    """Shop redirected to login page; user must sign in via QR code."""


class VerificationBlockedError(Exception):
    """Shop showed a verification/CAPTCHA gate; stop immediately without bypassing."""


def chrome_executable() -> str | None:
    for path in CHROME_CANDIDATES:
        if os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    return shutil.which("google-chrome") or shutil.which("chromium")


def playwright_available() -> bool:
    if not chrome_executable():
        return False
    try:
        import playwright.sync_api  # noqa: F401
        return True
    except ImportError:
        return False


def has_saved_login() -> bool:
    return LOGIN_MARKER.is_file()


def saved_login_info() -> dict:
    if not LOGIN_MARKER.is_file():
        return {"logged_in": False, "sites": {}}
    try:
        data = json.loads(LOGIN_MARKER.read_text(encoding="utf-8"))
        return {"logged_in": bool(data.get("sites")), "sites": data.get("sites", {})}
    except Exception:
        return {"logged_in": False, "sites": {}}


def _record_login(site: str) -> None:
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    info = saved_login_info().get("sites", {})
    info[site] = datetime.now(timezone.utc).isoformat()
    LOGIN_MARKER.write_text(json.dumps({"sites": info}, ensure_ascii=False, indent=2), encoding="utf-8")


def _clear_login_marker(site: str | None = None) -> None:
    if not LOGIN_MARKER.is_file():
        return
    if site is None:
        LOGIN_MARKER.unlink(missing_ok=True)
        return
    info = saved_login_info().get("sites", {})
    info.pop(site, None)
    if not info:
        LOGIN_MARKER.unlink(missing_ok=True)
    else:
        LOGIN_MARKER.write_text(json.dumps({"sites": info}, ensure_ascii=False, indent=2), encoding="utf-8")


_EXTRACT_JS = r"""() => {
  const SKIP = [
    /avatar/i, /logo/i, /icon/i, /sprite/i, /qrcode/i, /qr_code/i,
    /tps-\d+-\d+/i, /tfs\/TB/i, /member/i, /loading/i, /placeholder/i,
    /blank\./i, /1x1/i, /badge/i, /play[-_]?btn/i, /video[-_]?icon/i, /coupon/i
  ];
  function norm(raw) {
    if (!raw || typeof raw !== "string") return "";
    let u = raw.trim();
    if (!u || u.startsWith("data:") || u.startsWith("blob:")) return "";
    if (u.startsWith("//")) u = "https:" + u;
    if (!/^https?:\/\//i.test(u)) return "";
    if (/alicdn\.com/i.test(u)) {
      u = u
        .replace(/_\d+x\d+(?:xz|q\d+)?\.(?:jpg|jpeg|png|webp)(?:_\.webp)?$/i, "")
        .replace(/_q\d+\.(?:jpg|jpeg|png|webp)(?:_\.webp)?$/i, "")
        .replace(/_sum\.jpg(?:_\.webp)?$/i, "")
        .replace(/\.(jpg|jpeg|png)_\.webp$/i, ".$1");
    }
    if (/360buyimg\.com/i.test(u)) {
      u = u
        .replace(/\/n\d+\//i, "/n1/")
        .replace(/\/s\d+x\d+_jfs\//i, "/s750x750_jfs/");
    }
    return u;
  }
  function getSrc(el) {
    return el?.currentSrc || el?.getAttribute("src") || el?.getAttribute("data-src") || el?.getAttribute("data-ks-lazyload") || "";
  }
  const host = (location.hostname || "").toLowerCase();
  const href = (location.href || "").toLowerCase();
  const title = (document.title || "").trim();
  const text = (document.body?.innerText || "").slice(0, 1200);

  if (
    host.includes("login.taobao.com") || host.includes("login.tmall.com") ||
    host.includes("login.1688.com") || host.includes("passport.jd.com")
  ) {
    return { ok: false, state: "login", reason: "需要登录账号", url: location.href, images: [] };
  }
  if (
    href.includes("_____tmd_____") || href.includes("/punish") ||
    href.includes("sec.taobao.com") || href.includes("deny_h5") ||
    (/验证码|滑块|安全验证|拖动滑块/.test(title + " " + text) && document.querySelectorAll("img").length < 8)
  ) {
    return { ok: false, state: "blocked", reason: "触发网站安全验证", url: location.href, images: [] };
  }

  const out = [];
  const seen = new Set();
  function push(raw, el) {
    const u = norm(raw);
    if (!u || seen.has(u) || SKIP.some(r => r.test(u))) return;
    if (el) {
      const w = el.naturalWidth || el.width || 0;
      const h = el.naturalHeight || el.height || 0;
      if (w > 0 && h > 0) {
        if (Math.min(w, h) < 40) return;
        if (Math.max(w, h) / Math.min(w, h) > 3.2) return;
      }
    }
    seen.add(u);
    out.push(u);
  }

  // 1. Selected SKU image first
  const skuSels = [
    '[class*="valueItem"][class*="isSelected"] img',
    '[class*="skuItem"][class*="selected"] img',
    '[class*="sku-item"][class*="selected"] img',
    '[class*="prop-item"][class*="active"] img',
    '.tb-selected img',
    '[aria-checked="true"] img',
    '#choose-attrs .selected img',
  ];
  for (const sel of skuSels) {
    for (const img of document.querySelectorAll(sel)) push(getSrc(img), img);
  }

  // 2. Main product gallery selectors
  let mainSels = [];
  if (host.includes("taobao.com") || host.includes("tmall.com")) {
    mainSels = [
      'img[class*="mainPic"]', '[class*="mainPicWrap"] img',
      '[class*="picGallery"] img', '[class*="PicGallery"] img',
      '[class*="MainPic"] img', '[class*="thumbnail"] img',
      '#J_ImgBooth', '#J_UlThumb img', '.tb-booth img',
    ];
  } else if (host.includes("1688.com")) {
    mainSels = [
      'img.detail-gallery-img', '[class*="detail-gallery"] img',
      '.od-gallery-turn-item img', '.img-list-wrapper img', '[class*="gallery"] img',
    ];
  } else if (host.includes("jd.com") || host.includes("jd.hk")) {
    mainSels = ['#spec-img', '#spec-list img', '.main-img img'];
  }
  for (const sel of mainSels) {
    for (const img of document.querySelectorAll(sel)) {
      const s = getSrc(img);
      if ((host.includes("taobao") || host.includes("tmall") || host.includes("1688")) && !/alicdn\.com/i.test(s)) continue;
      push(s, img);
      if (out.length >= 6) break;
    }
    if (out.length >= 6) break;
  }

  // 3. Prominent upper-viewport square-ish images
  if (out.length < 3) {
    const scored = [];
    for (const img of document.querySelectorAll("img")) {
      const s = getSrc(img);
      if (!s) continue;
      const rect = img.getBoundingClientRect();
      const nw = img.naturalWidth || 0, nh = img.naturalHeight || 0;
      const rw = rect.width || 0, rh = rect.height || 0;
      const mn = Math.min(nw || rw, nh || rh);
      const mx = Math.max(nw || rw, nh || rh);
      if (mn < 220 || mx / mn > 2.5 || rect.top > 1400 || rect.bottom < 0) continue;
      scored.push({ img, s, score: rw * rh + nw * nh * 0.2 - Math.max(0, rect.top) * 500 });
    }
    scored.sort((a, b) => b.score - a.score);
    for (const it of scored.slice(0, 5)) push(it.s, it.img);
  }

  // 4. OpenGraph fallback
  if (out.length === 0) {
    const og = document.querySelector('meta[property="og:image"], meta[name="twitter:image"]');
    if (og?.content) push(og.content, null);
  }

  if (out.length === 0 && /扫码登录|亲，请登录|请先登录/.test(title + " " + text)) {
    return { ok: false, state: "login", reason: "需要登录账号", url: location.href, images: [] };
  }
  return { ok: out.length > 0, state: out.length > 0 ? "ok" : "empty", reason: "", url: location.href, images: out.slice(0, 6) };
}"""


def _has_desktop_display() -> bool:
    if os.environ.get("DISPLAY"):
        return True
    return Path("/tmp/.X11-unix/X1").exists() and Path("/run/user/1000/gdm/Xauthority").exists()


def _launch_context(playwright, *, headless: bool | None = None):
    exe = chrome_executable()
    if not exe:
        raise RuntimeError("station0 未找到 Google Chrome")
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    use_headed = _has_desktop_display() if headless is None else (not headless)
    if use_headed and not env.get("DISPLAY"):
        env["DISPLAY"] = ":1"
        env["XAUTHORITY"] = "/run/user/1000/gdm/Xauthority"
    return playwright.chromium.launch_persistent_context(
        str(PROFILE_DIR),
        executable_path=exe,
        headless=not use_headed,
        env=env,
        viewport={"width": 1280, "height": 860},
        locale="zh-CN",
        args=["--disable-dev-shm-usage"],
    )


def _fetch_on_page(ctx, page, url: str) -> bytes:
    from .demo_photos import FetchError, _usable

    page.goto(url, wait_until="domcontentloaded", timeout=18000)
    extracted = None
    for attempt in range(7):
        page.wait_for_timeout(1200 if attempt == 0 else 750)
        try:
            extracted = page.evaluate(_EXTRACT_JS)
        except Exception:
            continue
        state = extracted.get("state")
        if state == "ok" and extracted.get("images"):
            break
        if state == "login" and attempt >= 1:
            host = (urlsplit(url).hostname or "").lower()
            _clear_login_marker("1688" if "1688" in host else "taobao")
            raise LoginRequiredError("station0 尚未登录淘宝/1688（或登录已过期），请点击「在 station0 扫码登录」")
        if state == "blocked" and attempt >= 1:
            raise VerificationBlockedError("触发网站安全验证，已自动停止抓取（不会绕过验证），请稍后再试或手动贴商品图")

    if not extracted or not extracted.get("images"):
        if extracted and extracted.get("state") == "login":
            raise LoginRequiredError("station0 尚未登录淘宝/1688，请先扫码登录")
        if extracted and extracted.get("state") == "blocked":
            raise VerificationBlockedError("触发网站安全验证，已自动停止抓取")
        raise FetchError("station0 浏览器未在页面中检测到商品主图")

    referer = extracted.get("url") or url
    for img_url in extracted["images"][:4]:
        try:
            resp = ctx.request.get(img_url, headers={"Referer": referer}, timeout=12000)
            if not resp.ok:
                continue
            data = resp.body()
            if data and len(data) <= storage.MAX_PHOTO_BYTES and _usable(data):
                return data
        except Exception:
            continue
    raise FetchError("商品主图下载失败或尺寸不合要求")


def fetch_product_image(url: str) -> bytes:
    """Fetch one product main/SKU image using station0's persistent Chrome profile."""
    from .demo_photos import FetchError

    if not playwright_available():
        raise FetchError("station0 浏览器抓取组件未就绪")
    if not _PROFILE_LOCK.acquire(timeout=30):
        raise FetchError("station0 浏览器正忙，请稍后重试")
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            ctx = _launch_context(p)
            try:
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
                return _fetch_on_page(ctx, page, url)
            finally:
                ctx.close()
    finally:
        _PROFILE_LOCK.release()


def _set_login_state(**kwargs) -> None:
    with _STATE_LOCK:
        _LOGIN_STATE.update(kwargs)
        _LOGIN_STATE["updated_at"] = time.time()


def login_status() -> dict:
    with _STATE_LOCK:
        st = dict(_LOGIN_STATE)
        st["has_qr"] = _LOGIN_QR_PNG is not None
    st["saved"] = saved_login_info()
    st["available"] = playwright_available()
    return st


def login_qr_png() -> bytes | None:
    with _STATE_LOCK:
        return _LOGIN_QR_PNG


def stop_login() -> dict:
    _LOGIN_STOP.set()
    return login_status()


def _capture_qr_screenshot(page) -> bytes | None:
    # Capture the login card so both QR code and Taobao live status ("请在手机确认") are visible
    for sel in (
        ".login-box-warp",
        "#login",
        ".login-content",
        ".qrcode-login",
        "[class*='qrcode']",
        "canvas",
    ):
        try:
            loc = page.locator(sel).first
            if loc.count() > 0 and loc.is_visible():
                box = loc.bounding_box()
                if box and box["width"] >= 140 and box["height"] >= 140:
                    pad = 24
                    clip = {
                        "x": max(0, box["x"] - pad),
                        "y": max(0, box["y"] - pad),
                        "width": min(1280 - max(0, box["x"] - pad), box["width"] + pad * 2),
                        "height": min(860 - max(0, box["y"] - pad), box["height"] + pad * 2),
                    }
                    return page.screenshot(type="png", clip=clip)
        except Exception:
            continue
    try:
        return page.screenshot(type="png")
    except Exception:
        return None


def _is_logged_in(page, ctx, site: str) -> bool:
    url = (page.url or "").lower()
    auth_in_progress = (
        "login.taobao.com", "login.tmall.com", "login.1688.com",
        "passport.taobao.com", "passport.1688.com", "havanaone",
        "aq.taobao.com", "sec.taobao.com", "_____tmd_____", "/punish",
    )
    if not url or url == "about:blank" or any(k in url for k in auth_in_progress):
        return False
    cookies = {
        c["name"]: c["value"]
        for c in ctx.cookies()
        if c.get("value") and ("taobao.com" in c.get("domain", "") or "tmall.com" in c.get("domain", "") or "1688.com" in c.get("domain", ""))
    }
    if site == "1688":
        return bool(cookies.get("cookie2") and (cookies.get("__cn_logon__") or cookies.get("unb") or cookies.get("lid")))
    return bool(cookies.get("cookie2") and (cookies.get("unb") or cookies.get("lgc") or cookies.get("tracknick")))


def start_login(site: str = "taobao", on_logged_in=None) -> dict:
    global _LOGIN_QR_PNG
    if not playwright_available():
        _set_login_state(status="error", site=site, message="station0 未安装 Google Chrome 或 Playwright")
        return login_status()
    site = "1688" if site == "1688" else "taobao"

    with _STATE_LOCK:
        if _LOGIN_STATE["status"] in ("starting", "waiting_scan"):
            return login_status()
        _LOGIN_QR_PNG = None
        _LOGIN_STATE.update(status="starting", site=site, message="正在 station0 上启动浏览器打开扫码登录页…", updated_at=time.time())
    _LOGIN_STOP.clear()

    def worker():
        global _LOGIN_QR_PNG
        if not _PROFILE_LOCK.acquire(timeout=15):
            _set_login_state(status="error", message="station0 正在执行抓取任务，请先停止抓取再扫码登录。")
            return
        try:
            from playwright.sync_api import sync_playwright
            login_url = (
                "https://login.1688.com/member/signin.htm"
                if site == "1688"
                else "https://login.taobao.com/member/login.jhtml"
            )
            with sync_playwright() as p:
                ctx = _launch_context(p)
                try:
                    page = ctx.pages[0] if ctx.pages else ctx.new_page()
                    page.goto(login_url, wait_until="domcontentloaded", timeout=20000)
                    page.wait_for_timeout(2500)

                    # Already logged in?
                    if _is_logged_in(page, ctx, site):
                        _record_login(site)
                        _set_login_state(status="logged_in", message=f"station0 已处于 {site} 登录状态！")
                        if on_logged_in:
                            threading.Thread(target=on_logged_in, daemon=True).start()
                        return

                    # On 1688, if QR toggle exists inside iframe or main page, capture screen cleanly
                    deadline = time.time() + 180
                    while time.time() < deadline and not _LOGIN_STOP.is_set():
                        if _is_logged_in(page, ctx, site):
                            page.wait_for_timeout(3500)
                            _record_login(site)
                            with _STATE_LOCK:
                                _LOGIN_QR_PNG = None
                            _set_login_state(status="logged_in", message=f"{site} 扫码登录成功！正在自动开始抓取商品图…")
                            if on_logged_in:
                                threading.Thread(target=on_logged_in, daemon=True).start()
                            return
                        shot = _capture_qr_screenshot(page)
                        if shot:
                            with _STATE_LOCK:
                                _LOGIN_QR_PNG = shot
                            _set_login_state(status="waiting_scan", message="请用手机 App 扫描下方二维码并在手机上确认登录（二维码自动刷新）")
                        page.wait_for_timeout(1500)

                    with _STATE_LOCK:
                        _LOGIN_QR_PNG = None
                    if _LOGIN_STOP.is_set():
                        _set_login_state(status="idle", message="已取消登录")
                    else:
                        _set_login_state(status="expired", message="二维码等待超时，请重新点击发起扫码登录")
                finally:
                    ctx.close()
        except Exception as exc:
            log.exception("station0 login session failed")
            with _STATE_LOCK:
                _LOGIN_QR_PNG = None
            _set_login_state(status="error", message=f"启动登录页失败：{exc}")
        finally:
            _PROFILE_LOCK.release()

    threading.Thread(target=worker, daemon=True).start()
    return login_status()


def sweep_status() -> dict:
    with _STATE_LOCK:
        st = dict(_SWEEP_STATE)
        st["logs"] = list(_SWEEP_STATE["logs"])
    st["saved_login"] = saved_login_info()
    return st


def stop_sweep() -> dict:
    _SWEEP_STOP.set()
    return sweep_status()


def _set_sweep_state(**kwargs) -> None:
    with _STATE_LOCK:
        _SWEEP_STATE.update(kwargs)
        if len(_SWEEP_STATE["logs"]) > 50:
            _SWEEP_STATE["logs"] = _SWEEP_STATE["logs"][:50]


def _push_sweep_log(line: str) -> None:
    with _STATE_LOCK:
        _SWEEP_STATE["logs"] = [line, *_SWEEP_STATE["logs"]][:50]


def start_sweep(database, files_dir: Path, scope: str = "ordering", area_id: UUID | None = None, limit: int = 120) -> dict:
    from ..events import bus
    from ..models import Material, MaterialLink, StoredFile
    from . import demo_photos

    with _STATE_LOCK:
        if _SWEEP_STATE["running"]:
            return sweep_status()

    with database.sessions() as db:
        items = demo_photos.pending_for_browser(db, scope=scope, area_id=area_id, limit=limit)

    if not items:
        _set_sweep_state(
            running=False, scope=scope, total=0, done=0, succeeded=0, failed=0,
            current=None, needs_login=False, blocked_reason="",
            logs=["当前没有缺商品图的链接！"],
        )
        return sweep_status()

    _SWEEP_STOP.clear()
    _set_sweep_state(
        running=True, scope=scope, total=len(items), done=0, succeeded=0, failed=0,
        current=None, needs_login=False, blocked_reason="",
        logs=[f"station0 开始抓取 {len(items)} 条缺图链接…"],
    )

    def worker():
        if not _PROFILE_LOCK.acquire(timeout=20):
            _set_sweep_state(running=False, blocked_reason="station0 浏览器正被扫码登录占用，请稍后重试")
            return
        try:
            from playwright.sync_api import sync_playwright
            with sync_playwright() as p:
                ctx = _launch_context(p)
                try:
                    page = ctx.pages[0] if ctx.pages else ctx.new_page()
                    done = succeeded = failed = 0
                    for idx, item in enumerate(items):
                        if _SWEEP_STOP.is_set():
                            _push_sweep_log("⏹ 已手动停止抓取")
                            break
                        _set_sweep_state(current={"code": item["code"], "name": item["name"], "url": item["url"]})
                        try:
                            # Fast HTTP path for JD / non-walled sites
                            if not demo_photos.login_walled(item["url"]):
                                try:
                                    data = demo_photos.fetch_image(item["url"])
                                except Exception:
                                    data = _fetch_on_page(ctx, page, item["url"])
                            else:
                                data = _fetch_on_page(ctx, page, item["url"])

                            meta = storage.save_photo(files_dir, data)
                            try:
                                with database.sessions() as db:
                                    mat = db.get(Material, UUID(item["material_id"]))
                                    lid = UUID(item["link_id"]) if item.get("link_id") else None
                                    link = db.get(MaterialLink, lid) if lid else None
                                    if mat is None or mat.archived_at is not None:
                                        storage.remove_photo(files_dir, meta["storage_key"])
                                    else:
                                        row = StoredFile(
                                            kind="photo", role="demo", material_id=mat.id,
                                            link_id=link.id if link else None,
                                            original_name=f"商品图_{urlsplit(item['url']).hostname}"[:300],
                                            **meta,
                                        )
                                        db.add(row)
                                        db.flush()
                                        if link:
                                            audit(db, "material_link", link.id, demo_photos.FETCHED, "station0",
                                                  url=link.url, material_id=str(mat.id), file_id=str(row.id))
                                        audit(db, "material", mat.id, "photos_added", "station0",
                                              count=1, role="demo", link_id=str(link.id) if link else None)
                                        mat.version += 1
                                        mat.updated_at = datetime.now(timezone.utc)
                                        db.commit()
                                bus.publish("materials", "purchasing")
                            except Exception:
                                storage.remove_photo(files_dir, meta["storage_key"])
                                raise

                            succeeded += 1
                            done += 1
                            _set_sweep_state(done=done, succeeded=succeeded, failed=failed)
                            _push_sweep_log(f"✓ {item['code']} {item['name']}")
                        except LoginRequiredError as exc:
                            _set_sweep_state(needs_login=True, blocked_reason=str(exc))
                            _push_sweep_log(f"⏸ {item['code']} {item['name']}：{exc}")
                            break
                        except VerificationBlockedError as exc:
                            _set_sweep_state(blocked_reason=str(exc))
                            _push_sweep_log(f"⏸ {item['code']} {item['name']}：{exc}")
                            break
                        except Exception as exc:
                            failed += 1
                            done += 1
                            _set_sweep_state(done=done, succeeded=succeeded, failed=failed)
                            _push_sweep_log(f"✗ {item['code']} {item['name']}（{exc}）")

                        if idx + 1 < len(items) and not _SWEEP_STOP.is_set():
                            time.sleep(random.uniform(3.5, 6.5))
                finally:
                    ctx.close()
        except Exception as exc:
            log.exception("station0 batch sweep failed")
            _set_sweep_state(blocked_reason=f"抓取任务异常：{exc}")
        finally:
            _set_sweep_state(running=False, current=None)
            _PROFILE_LOCK.release()

    threading.Thread(target=worker, daemon=True).start()
    return sweep_status()
