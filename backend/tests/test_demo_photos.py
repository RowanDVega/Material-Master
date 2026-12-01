import io

import httpx
from PIL import Image

from taskhub.services import demo_photos


def _png(w, h):
    buf = io.BytesIO()
    Image.new("RGB", (w, h), (200, 80, 40)).save(buf, "PNG")
    return buf.getvalue()


def _shop(request: httpx.Request) -> httpx.Response:
    path = request.url.path
    if request.url.host == "shop.example" and path == "/item":
        return httpx.Response(200, headers={"content-type": "text/html"}, text=(
            '<html><head><meta property="og:image" content="//img.example/p.png">'
            '<link rel="icon" href="/favicon.png"></head></html>'))
    if request.url.host == "shop.example" and path == "/moved":
        return httpx.Response(302, headers={"location": "/item"})
    if request.url.host == "shop.example" and path == "/wall":
        return httpx.Response(200, headers={"content-type": "text/html"}, text="<html>请登录</html>")
    if request.url.host == "shop.example" and path == "/logo":
        return httpx.Response(200, headers={"content-type": "text/html"},
                              text='<script type="application/ld+json">{"image": "https://img.example/logo.png"}</script>')
    if path == "/p.png":
        return httpx.Response(200, headers={"content-type": "image/png"}, content=_png(400, 400))
    if path == "/logo.png":
        return httpx.Response(200, headers={"content-type": "image/png"}, content=_png(64, 64))
    return httpx.Response(404)


def test_preview_images_order_and_urls():
    html = ('<meta name="twitter:image" content="/t.jpg"><meta content="https://a.example/o.jpg" property="og:image">'
            '<script type="application/ld+json">[{"image": ["//c.example/j.jpg"]}]</script>')
    assert demo_photos.preview_images(html, "https://shop.example/x/item") == [
        "https://a.example/o.jpg", "https://shop.example/t.jpg", "https://c.example/j.jpg"]
    assert demo_photos.link_url("【淘宝】好物 https://s.taobao.com/search?q=1") is None
    assert demo_photos.link_url("看这个 https://shop.example/item 吧") == "https://shop.example/item"


def test_demo_photos_fetched_and_kept_apart_from_instance(client, app, seed):
    app.state.demo_photo_transport = httpx.MockTransport(_shop)
    m = seed["m"][0]
    for url in ("https://shop.example/moved", "https://shop.example/wall", "https://shop.example/logo", "纯文本"):
        kind = "online"
        assert client.post(f"/api/materials/{m}/links", json={"kind": kind, "url": url}).status_code == 200
    r = client.post(f"/api/materials/{m}/demo-photos/fetch").json()
    assert r["fetched"] == 1 and len(r["failed"]) == 3
    reasons = {f["url"]: f["reason"] for f in r["failed"]}
    assert "登录" in reasons["https://shop.example/wall"] and "不是商品图" in reasons["https://shop.example/logo"]

    # a registration photo is an instance photo; overwriting replaces instance photos only
    files = {"file": ("x.png", _png(300, 300), "image/png")}
    assert client.post("/api/materials/photo-registrations", files=files,
                       data={"overwrite_material_id": m, "mode": "append"}).status_code == 200
    assert client.post("/api/materials/photo-registrations", files=files,
                       data={"overwrite_material_id": m, "mode": "overwrite"}).status_code == 200
    photos = client.get(f"/api/materials/{m}").json()["photos"]
    assert sorted(p["role"] for p in photos) == ["demo", "instance"]
    demo = next(p for p in photos if p["role"] == "demo")
    assert demo["link_id"] and client.get(demo["url"]).status_code == 200

    # a demo photo can be uploaded by hand, and a photo's role corrected
    up = client.post(f"/api/materials/{m}/photos?role=demo", files={"files": ("d.png", _png(300, 300), "image/png")}).json()
    assert client.post(f"/api/files/{up['ids'][0]}/role", json={"role": "instance"}).status_code == 200
    assert client.post(f"/api/files/{up['ids'][0]}/role", json={"role": "x"}).status_code == 422
    roles = sorted(p["role"] for p in client.get(f"/api/materials/{m}").json()["photos"])
    assert roles == ["demo", "instance", "instance"]

    # the background sweep tries each link once per URL (deleting the fetched photo does not refetch it)
    assert client.delete(demo["url"]).status_code == 200
    with app.state.db.sessions() as db:
        assert demo_photos.pending_links(db) == []
    assert demo_photos.sweep(app.state.db, app.state.settings.files_dir, pause=0,
                             transport=httpx.MockTransport(_shop))["tried"] == 0
    # it does not request login-walled shops; it records them for a manual upload
    seen = []
    def spy(request):
        seen.append(request.url.host)
        return _shop(request)
    client.post(f"/api/materials/{m}/links", json={"kind": "online", "url": "https://detail.tmall.com/item.htm?id=1"})
    client.post(f"/api/materials/{m}/links", json={"kind": "online", "url": "https://shop.example/item?v=2"})
    done = demo_photos.sweep(app.state.db, app.state.settings.files_dir, pause=0, transport=httpx.MockTransport(spy))
    assert done == {"fetched": 1, "failed": 1, "tried": 2} and "detail.tmall.com" not in seen
    with app.state.db.sessions() as db:
        assert demo_photos.pending_links(db) == []
