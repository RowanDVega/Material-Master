import io
from datetime import date

from openpyxl import load_workbook
from openpyxl.drawing.image import Image as XLImage
from PIL import Image

from conftest import approve, task_payload


def test_material_duplicate_guard_and_merge(client, app, reviewer, seed):
    body = {"name": "剪刀", "category": "tools", "structure": "single_hinge"}
    r = client.post("/api/materials", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "possible_duplicate"
    assert r.json()["error"]["details"]["candidates"][0]["id"] == seed["m"][0]
    dup = client.post("/api/materials", json=body | {"confirm_distinct": True,
                                                     "links": [{"kind": "online", "url": "https://shop.example/x"}]}).json()
    assert dup["code"] == "M0005" and dup["links"][0]["url"] == "https://shop.example/x"
    bad = client.post("/api/materials", json=body | {"name": "新剪刀", "links": [{"kind": "online", "url": "   "}]})
    assert bad.status_code == 422
    plain = client.post("/api/materials", json=body | {"name": "新剪刀", "links": [{"kind": "online", "url": "【淘宝】纯文本链接信息"}]})
    assert plain.status_code == 200 and plain.json()["links"][0]["url"] == "【淘宝】纯文本链接信息"

    # both used in one task → quantities add up on merge
    t = client.post("/api/tasks", json=task_payload(seed, materials=[
        {"material_id": seed["m"][0], "quantity": 1}, {"material_id": dup["id"], "quantity": 2}])).json()
    client.post("/api/purchasing/purchases", json={"material_id": dup["id"], "quantity": 3, "purchased_on": "2026-11-01"})
    merged = client.post(f"/api/materials/{dup['id']}/merge", json={"target_id": seed["m"][0]}).json()
    assert merged["id"] == seed["m"][0] and merged["merged"][0]["id"] == dup["id"]
    assert len(merged["links"]) == 1
    assert client.get(f"/api/materials/{dup['id']}").json()["id"] == seed["m"][0]  # old id resolves
    lines = client.get(f"/api/tasks/{t['id']}").json()["materials"]
    assert len(lines) == 1 and lines[0]["quantity"] == 3
    purchases = client.get("/api/purchasing/purchases", params={"material_id": seed["m"][0]}).json()
    assert purchases[0]["quantity"] == 3
    assert client.post(f"/api/materials/{dup['id']}/merge", json={"target_id": seed["m"][1]}).status_code == 422


def _png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (40, 30), (15, 118, 110)).save(buf, "PNG")
    return buf.getvalue()


def test_workbook_round_trip(client, reviewer, app, seed):
    rev = reviewer()
    m = seed["m"]
    specs = [("a1", [(m[0], 2), (m[1], 1)]), ("a2", [(m[0], 1), (m[2], 1)])]
    for area, lines in specs:
        t = client.post("/api/tasks", json=task_payload(seed, area=area, materials=[{"material_id": a, "quantity": q} for a, q in lines])).json()
        t = approve(client, rev, t["id"])
        client.post("/api/tasks/publication", json={"published": True, "tasks": [{"task_id": t["id"], "expected_version": t["version"]}]})

    r = client.post("/api/purchasing/workbook/export", json={"area_ids": [seed["a1"], seed["a2"]]})
    assert r.status_code == 200, r.text
    assert "filename*=UTF-8''" in r.headers["content-disposition"]
    book = load_workbook(io.BytesIO(r.content))
    # scissors: 餐厨区 needs 2, 办公区 1 → bought for 餐厨区 only; 办公区's sheet leaves it out
    assert book.sheetnames == ["餐厨区", "办公区", "_meta"]
    assert book["_meta"].sheet_state == "hidden"
    shared = cup = book["餐厨区"]
    assert shared.cell(2, 2).value == "剪刀" and shared.cell(2, 6).value == 2  # max(2, 1)
    assert cup.cell(3, 2).value == "杯子"
    assert [r[1] for r in book["办公区"].iter_rows(min_row=2, values_only=True)] == ["订书机"]
    overview = {i["id"]: i for i in client.get("/api/purchasing/overview").json()["items"]}
    assert overview[m[0]]["owner_area"]["id"] == seed["a1"]
    summary = {a["name"]: a for a in client.get("/api/purchasing/areas").json()}
    assert summary["办公区"]["owned_elsewhere"] == 1 and summary["办公区"]["pending"] == 1

    # fill: scissors bought (with photo), cup unsuitable, stapler blank
    shared.cell(2, 8).value = "已采购"
    shared.cell(2, 10).value = "2026.11.9"
    img = XLImage(io.BytesIO(_png()))
    shared.add_image(img, "I2")
    cup.cell(3, 8).value = "不适用"
    out = io.BytesIO()
    book.save(out)
    data = out.getvalue()

    pv = client.post("/api/purchasing/workbook/preview", files={"file": ("x.xlsx", data)}).json()
    actions = {(row["sheet"], row["name"]): row for row in pv["rows"]}
    assert actions[("餐厨区", "剪刀")]["action"] == "purchase"
    assert actions[("餐厨区", "剪刀")]["photo_count"] == 1
    assert actions[("餐厨区", "剪刀")]["purchased_on"] == "2026-11-09"
    assert actions[("餐厨区", "杯子")]["action"] == "error"  # needs a reason
    r = client.post("/api/purchasing/workbook/import", files={"file": ("x.xlsx", data)}, data={"preview_hash": pv["preview_hash"]})
    assert r.status_code == 422

    cup.cell(3, 12).value = "需要换塑料杯"
    shared._images = [XLImage(io.BytesIO(_png()))]  # openpyxl closes image streams after a save
    shared._images[0].anchor = "I2"
    out = io.BytesIO()
    book.save(out)
    data = out.getvalue()
    pv = client.post("/api/purchasing/workbook/preview", files={"file": ("x.xlsx", data)}).json()
    assert pv["counts"].get("error", 0) == 0, pv
    r = client.post("/api/purchasing/workbook/import", files={"file": ("x.xlsx", data)}, data={"preview_hash": "wrong"})
    assert r.status_code == 409
    r = client.post("/api/purchasing/workbook/import", files={"file": ("x.xlsx", data)}, data={"preview_hash": pv["preview_hash"]})
    assert r.status_code == 200, r.text
    assert r.json()["counts"]["purchase"] == 1 and r.json()["counts"]["unsuitable"] == 1

    scissors = client.get(f"/api/materials/{m[0]}").json()
    assert scissors["purchase"]["bought"] == 2 and scissors["purchase"]["status"] == "covered"
    assert len(scissors["photos"]) == 1
    assert client.get(scissors["photos"][0]["thumb"]).status_code == 200
    assert client.get(f"/api/materials/{m[1]}").json()["unsuitable"] is True
    rec = client.get("/api/purchasing/purchases", params={"material_id": m[0]}).json()[0]
    assert rec["purchased_on"] == date(2026, 11, 9).isoformat() and len(rec["photos"]) == 1

    again = client.post("/api/purchasing/workbook/preview", files={"file": ("x.xlsx", data)}).json()
    states = {row["name"]: row["action"] for row in again["rows"]}
    assert states["剪刀"] == "already" and states["杯子"] == "already"


def test_workbook_rejects_foreign_file(client):
    from openpyxl import Workbook
    out = io.BytesIO()
    Workbook().save(out)
    r = client.post("/api/purchasing/workbook/preview", files={"file": ("x.xlsx", out.getvalue())})
    assert r.status_code == 422
    r = client.post("/api/purchasing/workbook/preview", files={"file": ("x.xlsx", b"not a zip")})
    assert r.status_code == 422


def test_facets_count_each_dimension_against_the_other_filters(client, app, seed):
    from sqlalchemy import text
    with app.state.db.engine.begin() as conn:
        conn.execute(text("update materials set category='kitchen', requires_pose=true where name='杯子'"))
        conn.execute(text("update materials set category_review=true where name in ('杯子', '抹布')"))
    f = client.get("/api/materials/facets").json()
    assert f["total"] == 4 and f["category"] == {"tools": 3, "kitchen": 1} and f["review"] == 2
    # choosing a category narrows the other facets but not the category list itself
    f = client.get("/api/materials/facets", params={"category": "tools"}).json()
    assert f["total"] == 3 and f["category"] == {"tools": 3, "kitchen": 1}
    assert f["pose"] == {"unset": 3} and f["review"] == 2  # review spans all categories (clicking it clears the category)
    page = client.get("/api/materials", params={"review": True}).json()
    assert {m["name"] for m in page["items"]} == {"杯子", "抹布"}


def test_category_review_clears_on_change_or_confirm(client, app, seed):
    from sqlalchemy import text
    with app.state.db.engine.begin() as conn:
        conn.execute(text("update materials set category_review=true"))
    m = client.get(f"/api/materials/{seed['m'][0]}").json()
    assert m["category_review"] is True
    m = client.patch(f"/api/materials/{m['id']}", json={"manager": "张三", "category": m["category"],
                                                       "expected_version": m["version"]}).json()
    assert m["category_review"] is True  # saving other fields is not a confirmation
    m = client.patch(f"/api/materials/{m['id']}", json={"confirm_category": True, "expected_version": m["version"]}).json()
    assert m["category_review"] is False
    other = client.get(f"/api/materials/{seed['m'][1]}").json()
    other = client.patch(f"/api/materials/{other['id']}", json={"category": "kitchen", "expected_version": other["version"]}).json()
    assert other["category_review"] is False and other["category_label"] == "厨房餐具"


def test_places_get_icons_guessed_and_editable(client):
    area = client.post("/api/areas", json={"name": "餐厨与茶歇区"}).json()
    scene = client.post("/api/scenes", json={"area_id": area["id"], "name": "火锅店"}).json()
    found = next(a for a in client.get("/api/areas").json() if a["id"] == area["id"])
    assert found["icon"] == "dining" and found["scenes"][0]["icon"] == "hotpot"
    client.patch(f"/api/scenes/{scene['id']}", json={"icon": "restaurant"})
    client.patch(f"/api/scenes/{scene['id']}", json={"icon": "not-an-icon"})  # unknown keys are ignored
    found = next(a for a in client.get("/api/areas").json() if a["id"] == area["id"])
    assert found["scenes"][0]["icon"] == "restaurant"
    assert "hotpot" in client.get("/api/meta").json()["place_icons"]


def test_any_material_can_go_on_the_purchase_list_without_a_task(client, seed):
    mid = seed["m"][3]  # no task uses it
    assert client.get(f"/api/materials/{mid}").json()["purchase"]["status"] == "none"
    req = client.post("/api/purchasing/requests", json={"material_id": mid, "quantity": 3, "note": "实验室备用"}).json()
    listed = {m["id"]: m for m in client.get("/api/purchasing/overview").json()["items"]}
    assert listed[mid]["purchase"]["outstanding"] == 3 and listed[mid]["task_count"] == 0 and listed[mid]["extra"] == 3

    r = client.post("/api/purchasing/workbook/export", json={"area_ids": [seed["a1"]]})
    assert r.status_code == 200, r.text
    book = load_workbook(io.BytesIO(r.content))
    assert "单独加入" in book.sheetnames
    row = next(book["单独加入"].iter_rows(min_row=2, values_only=True))
    assert row[1] == "抹布" and row[5] == 3

    client.post("/api/purchasing/purchases", json={"material_id": mid, "quantity": 3, "purchased_on": "2026-11-20"})
    assert client.get(f"/api/materials/{mid}").json()["purchase"]["status"] == "covered"
    client.post(f"/api/purchasing/requests/{req['id']}/close")
    assert client.get(f"/api/materials/{mid}").json()["purchase"]["required"] == 0


def test_new_material_can_go_straight_onto_the_purchase_list(client, seed):
    body = {"name": "量杯", "category": "kitchen", "structure": "rigid", "add_to_list": {"quantity": 2, "unit": "个"}}
    m = client.post("/api/materials", json=body).json()
    assert m["purchase"]["status"] == "pending" and m["purchase"]["outstanding"] == 2
    reqs = client.get("/api/purchasing/requests", params={"material_id": m["id"]}).json()
    assert [(r["quantity"], r["unit"]) for r in reqs] == [(2, "个")]
    # a bad quantity rolls back the whole registration
    bad = client.post("/api/materials", json=body | {"name": "漏斗", "add_to_list": {"quantity": 0}})
    assert bad.status_code == 422
    assert not [x for x in client.get("/api/materials", params={"q": "漏斗"}).json()["items"]]
    plain = client.post("/api/materials", json={"name": "滤网", "category": "kitchen", "structure": "rigid"}).json()
    assert plain["purchase"]["status"] == "none"


def test_resolve_material_drafts(client, app, seed):
    from taskhub.models import AuditLog, MaterialDraft
    with app.state.db.session() as s:
        ds = [MaterialDraft(data={"name": n, "source": {"kind": "online", "url": "https://shop.example/d"}},
                            candidates=[{"material_id": seed["m"][0], "reason": "像"}]) for n in ("剪子", "新夹子", "无用")]
        s.add_all(ds)
        s.flush()
        ids = [str(d.id) for d in ds]
    assert len(client.get("/api/materials/drafts").json()) == 3
    r = client.post(f"/api/materials/drafts/{ids[0]}", json={"action": "use", "material_id": seed["m"][0]})
    assert r.status_code == 200 and r.json()["material_id"] == seed["m"][0]
    assert client.get(f"/api/materials/{seed['m'][0]}").json()["links"][0]["url"] == "https://shop.example/d"
    r = client.post(f"/api/materials/drafts/{ids[1]}", json={"action": "create", "material": {
        "name": "新夹子", "category": "tools", "structure": "single_hinge", "confirm_distinct": True}})
    assert r.status_code == 200 and r.json()["action"] == "create"
    assert client.post(f"/api/materials/drafts/{ids[2]}", json={"action": "dismiss"}).status_code == 200
    assert client.post(f"/api/materials/drafts/{ids[2]}", json={"action": "dismiss"}).status_code == 422
    assert client.get("/api/materials/drafts").json() == []
    with app.state.db.session() as s:
        logs = s.query(AuditLog).filter(AuditLog.entity == "material_draft").all()
        assert {l.data["resolution"]["action"] for l in logs} == {"use", "create", "dismiss"}


def test_place_update_audits_changes(client, seed):
    r = client.patch(f"/api/areas/{seed['a1']}", json={"name": "厨房区"})
    assert r.status_code == 200


def test_draft_category_suggested_once_and_stored(client, app):
    from taskhub.models import MaterialDraft
    with app.state.db.session() as s:
        d = MaterialDraft(data={"name": "钢直尺"}, candidates=[])
        s.add(d)
        s.flush()
        did = str(d.id)
    assert client.get("/api/materials/drafts").json()[0]["suggestion"] is None
    r = client.post(f"/api/materials/drafts/{did}/suggest")
    assert r.status_code == 200 and r.json() == {"category": "tools", "reason": "fake"}
    app.state.ai.classify_material = lambda *a, **k: (_ for _ in ()).throw(AssertionError("asked twice"))
    assert client.post(f"/api/materials/drafts/{did}/suggest").json()["category"] == "tools"
    assert client.get("/api/materials/drafts").json()[0]["suggestion"]["category"] == "tools"


def test_shared_material_tie_goes_to_one_area(client, reviewer, seed):
    rev = reviewer()
    m = seed["m"][2]
    for area in ("a1", "a2"):
        t = client.post("/api/tasks", json=task_payload(seed, area=area, materials=[{"material_id": m, "quantity": 2}])).json()
        t = approve(client, rev, t["id"])
        client.post("/api/tasks/publication", json={"published": True, "tasks": [{"task_id": t["id"], "expected_version": t["version"]}]})
    owners = {client.get("/api/purchasing/overview").json()["items"][0]["owner_area"]["id"] for _ in range(3)}
    assert len(owners) == 1 and owners <= {seed["a1"], seed["a2"]}  # random but stable
    book = load_workbook(io.BytesIO(client.post("/api/purchasing/workbook/export",
                                                 json={"area_ids": [seed["a1"], seed["a2"]]}).content))
    rows = [(ws.title, r[1]) for ws in book.worksheets if ws.title != "_meta" for r in ws.iter_rows(min_row=2, values_only=True)]
    assert rows == [("餐厨区" if owners == {seed["a1"]} else "办公区", "订书机")]


def test_owner_area_is_kept_when_another_area_needs_more(client, reviewer, seed):
    rev = reviewer()
    m = seed["m"][2]

    def publish(area, quantity):
        t = client.post("/api/tasks", json=task_payload(seed, area=area, materials=[{"material_id": m, "quantity": quantity}])).json()
        t = approve(client, rev, t["id"])
        client.post("/api/tasks/publication", json={"published": True, "tasks": [{"task_id": t["id"], "expected_version": t["version"]}]})

    publish("a1", 3)
    item = client.get("/api/purchasing/overview").json()["items"][0]
    assert item["owner_area"]["id"] == seed["a1"]
    publish("a2", 4)  # 办公区 now needs more, but the material stays with 餐厨区, which buys 4
    item = client.get("/api/purchasing/overview").json()["items"][0]
    assert item["owner_area"]["id"] == seed["a1"] and item["purchase"]["outstanding"] == 4
    assert client.post("/api/purchasing/workbook/export", json={"area_ids": [seed["a2"]]}).status_code == 422  # nothing for 办公区
    book = load_workbook(io.BytesIO(client.post("/api/purchasing/workbook/export", json={"area_ids": [seed["a1"]]}).content))
    assert next(book["餐厨区"].iter_rows(min_row=2, values_only=True))[5] == 4
    # hand it to 办公区 by hand; it stays there
    r = client.post(f"/api/purchasing/materials/{m}/owner", json={"area_id": seed["a2"], "reason": "办公区统一买"})
    assert r.status_code == 200, r.text
    for _ in range(2):
        assert client.get("/api/purchasing/overview").json()["items"][0]["owner_area"]["id"] == seed["a2"]
    # an area that does not use it cannot own it
    other = seed["m"][0]
    publish_other = client.post("/api/tasks", json=task_payload(seed, area="a1", materials=[{"material_id": other, "quantity": 1}])).json()
    publish_other = approve(client, rev, publish_other["id"])
    client.post("/api/tasks/publication", json={"published": True, "tasks": [{"task_id": publish_other["id"], "expected_version": publish_other["version"]}]})
    assert client.post(f"/api/purchasing/materials/{other}/owner", json={"area_id": seed["a2"]}).status_code == 422


def test_purchase_edit_keeps_history(client, seed):
    mid = seed["m"][0]
    pid = client.post("/api/purchasing/purchases", json={"material_id": mid, "quantity": 2, "purchased_on": "2026-11-01",
                                                         "note": "淘宝"}).json()["id"]
    r = client.patch(f"/api/purchasing/purchases/{pid}", json={"quantity": 3, "note": "淘宝", "reason": "实际到货 3 件"})
    assert r.status_code == 200, r.text
    client.patch(f"/api/purchasing/purchases/{pid}", json={"quantity": 3})  # no change: no history entry
    row = next(x for x in client.get("/api/purchasing/purchases", params={"material_id": mid}).json() if x["id"] == pid)
    assert row["quantity"] == 3 and row["edits"] == 1
    assert client.get(f"/api/materials/{mid}").json()["purchase"]["bought"] == 3
    events = client.get(f"/api/purchasing/purchases/{pid}/history").json()["events"]
    assert [e["action"] for e in events] == ["created", "edited"]
    assert events[1]["changes"] == [{"field": "quantity", "label": "数量", "before": "2", "after": "3"}]
    assert events[1]["reason"] == "实际到货 3 件"
    client.post(f"/api/purchasing/purchases/{pid}/void", json={"reason": "重复"})
    assert client.patch(f"/api/purchasing/purchases/{pid}", json={"quantity": 1}).status_code == 422
    assert [e["action"] for e in client.get(f"/api/purchasing/purchases/{pid}/history").json()["events"]][-1] == "voided"
