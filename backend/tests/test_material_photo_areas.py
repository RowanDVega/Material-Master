from uuid import uuid4

from conftest import task_payload
from test_demo_photos import _png

REGISTRATIONS = "/api/materials/photo-registrations"


def register(client, name, link="https://example.com/item", **fields):
    files = {"file": ("material.png", _png(300, 300), "image/png")}
    return client.post(REGISTRATIONS, files=files, data={"name": name, "link": link, **fields})


def listing(client, **params):
    response = client.get(REGISTRATIONS, params=params)
    assert response.status_code == 200, response.text
    return response.json()["items"]


def test_area_photo_registrations_include_task_materials_and_keep_other_separate(client, seed):
    response = client.post(f"/api/materials/{seed['m'][0]}/links", json={
        "kind": "online", "url": "购买详情 https://example.com/scissors",
    })
    assert response.status_code == 200, response.text
    response = client.post("/api/tasks", json=task_payload(
        seed, action="save", scene_id=seed["s1"],
        materials=[{"material_id": material, "quantity": 1} for material in seed["m"][:2]],
    ))
    assert response.status_code == 200, response.text
    response = register(client, "硅胶锅铲", area_id=seed["a1"], link="https://example.com/spatula")
    assert response.status_code == 200, response.text
    assigned = response.json()["id"]
    response = register(client, "编织收纳筐")
    assert response.status_code == 200, response.text
    unassigned = response.json()["id"]

    area_rows = {item["id"]: item for item in listing(client, area_id=seed["a1"])}
    assert set(area_rows) == {assigned, *seed["m"][:2]}
    assert area_rows[assigned]["has_instance_photo"]
    assert area_rows[assigned]["link"] == "https://example.com/spatula"
    assert listing(client, area_id=seed["a2"]) == []
    assert [item["id"] for item in listing(client)] == [unassigned]
    assert {item["id"] for item in listing(client, include_all=True, has_link=True)} == {assigned, unassigned, seed["m"][0]}

    response = register(client, "硅胶锅铲", area_id=seed["a2"])
    assert response.status_code == 409, response.text
    response = register(client, "硅胶锅铲", overwrite_material_id=assigned, mode="append")
    assert response.status_code == 200, response.text
    assert [item["id"] for item in listing(client, area_id=seed["a1"], q="硅胶")] == [assigned]
    assert listing(client, area_id=seed["a2"]) == []


def test_registration_rejects_missing_and_inactive_areas(client, seed):
    assert register(client, "测试物料", area_id=str(uuid4())).status_code == 422
    response = register(client, "测试物料", scene_id=seed["s1"])
    assert response.status_code == 422 and "刷新" in response.text
    assert client.patch(f"/api/areas/{seed['a2']}", json={"archived": True}).status_code == 200
    assert register(client, "测试物料", area_id=seed["a2"]).status_code == 422
    assert client.get("/api/materials", params={"q": "测试物料"}).json()["total"] == 0


def test_rename_keeps_photo_link_and_area(client, seed):
    response = register(client, "旧锅铲名称", area_id=seed["a1"], link="https://example.com/spatula")
    assert response.status_code == 200, response.text
    material = response.json()
    uri = f"/api/materials/{material['id']}"
    before = client.get(uri).json()
    response = client.patch(uri, json={"name": " 新锅铲名称 ", "expected_version": material["version"]})
    assert response.status_code == 200, response.text
    updated = response.json()
    assert (updated["id"], updated["code"], updated["name"]) == (material["id"], material["code"], "新锅铲名称")
    assert updated["photos"] == before["photos"]
    assert updated["links"] == before["links"]
    assert listing(client, area_id=seed["a1"], q="旧锅铲名称") == []
    assert [item["id"] for item in listing(client, area_id=seed["a1"], q="新锅铲名称")] == [material["id"]]
    assert client.patch(uri, json={"name": "覆盖新名称", "expected_version": material["version"]}).status_code == 409
    assert client.patch(uri, json={"name": "  "}).status_code == 422


def test_change_photo_area_moves_material_and_preserves_task_and_media(client, seed):
    registered = register(client, "场景移动测试", area_id=seed["a1"], link="https://example.com/item")
    assert registered.status_code == 200, registered.text
    material = registered.json()
    uri = f"/api/materials/{material['id']}"
    task = client.post("/api/tasks", json=task_payload(
        seed, action="save", scene_id=seed["s1"], materials=[{"material_id": material["id"], "quantity": 1}],
    ))
    assert task.status_code == 200, task.text
    task_uri = f"/api/tasks/{task.json()['id']}"
    before = client.get(uri).json()

    response = client.patch(uri, json={"photo_area_id": seed["a2"], "expected_version": before["version"]})
    assert response.status_code == 200, response.text
    moved = response.json()
    assert moved["photo_area_id"] == seed["a2"]
    assert moved["name"] == before["name"]
    assert moved["photos"] == before["photos"]
    assert moved["links"] == before["links"]
    assert listing(client, area_id=seed["a1"]) == []
    assert [item["id"] for item in listing(client, area_id=seed["a2"])] == [material["id"]]
    assert client.get(task_uri).json()["materials"][0]["material_id"] == material["id"]

    assert client.patch(uri, json={"photo_area_id": seed["a1"], "expected_version": before["version"]}).status_code == 409
    response = client.patch(uri, json={"photo_area_id": None, "name": "恢复按任务展示"})
    assert response.status_code == 200, response.text
    assert response.json()["photo_area_id"] is None
    assert listing(client, area_id=seed["a2"]) == []
    assert [item["name"] for item in listing(client, area_id=seed["a1"])] == ["恢复按任务展示"]
    assert [item["id"] for item in listing(client)] == [material["id"]]


def test_set_area_on_existing_material_validates_area_and_keeps_name_on_failure(client, seed):
    uri = f"/api/materials/{seed['m'][0]}"
    before = client.get(uri).json()
    assert before["photo_area_id"] is None
    assert client.patch(f"/api/areas/{seed['a1']}", json={"archived": True}).status_code == 200
    for area_id in ("invalid", str(uuid4()), seed["a1"], seed["s2"]):
        response = client.patch(uri, json={"photo_area_id": area_id, "name": "不应保存"})
        assert response.status_code == 422, response.text
    response = client.patch(uri, json={"photo_scene_id": seed["s2"], "name": "不应保存"})
    assert response.status_code == 422 and "刷新" in response.text
    assert client.get(uri).json()["name"] == before["name"]
    response = client.patch(uri, json={"photo_area_id": seed["a2"]})
    assert response.status_code == 200, response.text
    assert response.json()["photo_area_id"] == seed["a2"]
    assert listing(client, area_id=seed["a2"]) == []
    response = client.post(f"{uri}/links", json={"kind": "online", "url": "https://example.com/item"})
    assert response.status_code == 200, response.text
    assert [item["id"] for item in listing(client, area_id=seed["a2"])] == [seed["m"][0]]


def test_registration_supports_an_area_without_smaller_scenes(client):
    response = client.post("/api/areas", json={"name": "园艺花艺"})
    assert response.status_code == 200, response.text
    area_id = response.json()["id"]
    response = register(client, "浇水壶", area_id=area_id)
    assert response.status_code == 200, response.text
    assert [item["photo_area_id"] for item in listing(client, area_id=area_id)] == [area_id]


def test_register_new_photo_material_without_purchase_link(client):
    result = register(client, "无链接入库量杯", link="")
    assert result.status_code == 200, result.text
    material_id = result.json()["id"]
    detail = client.get(f"/api/materials/{material_id}").json()
    assert detail["links"] == [] and len(detail["photos"]) == 1
    assert [item["id"] for item in listing(client, has_link=False)] == [material_id]


def test_photo_archive_excludes_missing_text_and_archived_links(client, app, seed):
    from uuid import UUID

    from taskhub.models import AuditLog

    material = seed["m"][0]
    uri = f"/api/materials/{material}"
    with app.state.db.session() as db:
        db.add(AuditLog(entity="material", entity_id=UUID(material), action="photo_registered", actor="test"))

    text_link = client.post(f"{uri}/links", json={"kind": "online", "url": "线下购买说明"})
    assert text_link.status_code == 200, text_link.text
    assert listing(client, has_link=True) == []
    assert listing(client, include_all=True, has_link=True) == []
    for link in ("线下购买说明", "https://"):
        result = register(client, "无网址的新物料", link=link)
        assert result.status_code == 422, result.text
    result = register(client, "补图", link="", overwrite_material_id=material, mode="supplement",
                      require_purchase_link=True)
    assert result.status_code == 422, result.text

    result = client.post(f"{uri}/links", json={"kind": "online", "url": "分享 https://example.com/item"})
    assert result.status_code == 200, result.text
    assert [item["link"] for item in listing(client)] == ["分享 https://example.com/item"]
    assert [item["link"] for item in listing(client, include_all=True)] == ["分享 https://example.com/item"]
    link_id = next(link["id"] for link in result.json()["links"] if "https://" in link["url"])
    result = client.put(f"{uri}/links/{link_id}", json={"kind": "online",
                        "url": "https://example.com/item", "archived": True})
    assert result.status_code == 200, result.text
    assert listing(client, has_link=True) == []
    assert listing(client, include_all=True, has_link=True) == []



def test_ordering_filter_combines_with_search_area_and_links_before_pagination(client, app, seed):
    from uuid import UUID

    from conftest import add_purchase
    from taskhub.models import Material, PurchaseRequest

    pending, ordering, no_link, covered = seed["m"]
    with app.state.db.session() as db:
        for material_id in seed["m"]:
            material = db.get(Material, UUID(material_id))
            material.photo_area_id = UUID(seed["a1"])
            material.ordering = material_id != pending
            material.spec = "同规格"
            db.add(PurchaseRequest(material_id=material.id, quantity=1))
    add_purchase(app, covered, 1)
    response = client.post(f"/api/materials/{ordering}/links", json={"kind": "online", "url": "https://example.com/cup"})
    assert response.status_code == 200, response.text

    filters = {"area_id": seed["a1"], "q": "同规格", "purchase": "ordering", "page_size": 1}
    result = client.get(REGISTRATIONS, params=filters).json()
    assert result["total"] == 2
    second_page = listing(client, **filters, page=2)
    assert len(result["items"]) == len(second_page) == 1
    assert {item["id"] for item in result["items"] + second_page} == {ordering, no_link}
    assert all(item["purchase"]["status"] == "ordering" for item in result["items"] + second_page)
    assert [item["id"] for item in listing(client, **filters, has_link=True)] == [ordering]
    assert [item["id"] for item in listing(client, **filters, has_link=False)] == [no_link]
    assert listing(client, purchase="ordering", include_all=True, q="剪刀") == []


def test_append_single_child_preserves_existing_children_and_box(client, seed):
    parent = register(client, "组合入库", area_id=seed["a1"]).json()
    uri = f"/api/materials/{parent['id']}"
    photo = _png(300, 300)

    def split(uri, names, version):
        return client.post(f"{uri}/split", data={"expected_version": version, "names": names},
                           files=[("files", ("part.png", photo, "image/png")) for _ in names])

    assert split(uri, ["第一项"], parent["version"]).status_code == 422
    initial = split(uri, ["第一项", "第二项"], parent["version"])
    assert initial.status_code == 200, initial.text
    first = initial.json()["children"][0]
    box_schedule = client.get("/api/materials/storage-boxes", params={"with_materials": True}).json()
    box = box_schedule["boxes"][0]["code"]
    boxed = client.patch(f"{uri}/child-boxes", json={
        "storage_week": box_schedule["week"],
        "boxes": [{"id": first["id"], "storage_box": box, "expected_version": first["version"]}],
    })
    assert boxed.status_code == 200, boxed.text

    before = client.get(uri).json()
    assert split(uri, ["第三项"], parent["version"]).status_code == 409
    added = split(uri, ["第三项"], before["version"])
    assert added.status_code == 200, added.text
    child = added.json()["children"][0]
    assert child["parent_material_id"] == parent["id"]
    assert child["photo_area_id"] == seed["a1"]
    assert child["storage_box"] is None
    updated = client.get(uri).json()
    after = updated["children"]
    assert after[:-1] == before["children"]
    assert after[-1]["id"] == child["id"]
    photos = [client.get(f"/api/materials/{part['id']}").json()["photos"][0] for part in after]
    expected_tiles = [
        {"id": part["id"], "name": part["name"], "thumb": photo["thumb"], "url": photo["url"], "role": "instance"}
        for part, photo in zip(after, photos, strict=True)
    ]
    assert updated["child_photos"] == expected_tiles
    assert listing(client, area_id=seed["a1"], q=parent["code"])[0]["child_photos"] == expected_tiles
    assert [item["id"] for item in listing(client, area_id=seed["a1"], q="第三项")] == [child["id"]]
    assert split(f"/api/materials/{child['id']}", ["第四项", "第五项"], child["version"]).status_code == 422



def test_material_home_reuses_photo_area_and_filters_by_task_scene(client, seed):
    second_scene = client.post("/api/scenes", json={"area_id": seed["a1"], "name": "餐桌"}).json()["id"]
    kitchen, dining, reassigned = seed["m"][:3]
    for scene, materials in ((seed["s1"], [kitchen, reassigned]), (second_scene, [dining])):
        result = client.post("/api/tasks", json=task_payload(
            seed, action="save", scene_id=scene,
            materials=[{"material_id": material, "quantity": 1} for material in materials],
        ))
        assert result.status_code == 200, result.text
    response = client.patch(f"/api/materials/{reassigned}", json={"photo_area_id": seed["a2"]})
    assert response.status_code == 200, response.text
    registered = register(client, "新登记的厨房托盘", area_id=seed["a1"]).json()["id"]

    def home(**filters):
        response = client.get("/api/materials", params=filters)
        assert response.status_code == 200, response.text
        return {item["id"] for item in response.json()["items"]}

    area = {"area_id": seed["a1"]}
    assert home(**area) == {kitchen, dining, registered}
    assert home(**area) == {item["id"] for item in listing(client, **area)}
    assert home(**area, scene_id=seed["s1"], category="tools") == {kitchen}
    assert home(scene_id=second_scene) == {dining}
    assert home(area_id=seed["a2"], scene_id=seed["s1"]) == set()
    response = client.get("/api/materials/facets", params=area | {"scene_id": seed["s1"]})
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 1
    assert response.json()["category"] == {"tools": 1}



def test_ordering_photo_receipt_uses_saved_link_snapshot(client, app, seed):
    from uuid import UUID

    from taskhub.models import PurchaseRequest

    ident = seed["m"][0]
    uri = f"/api/materials/{ident}"
    older_url, newer_url, edited_url = (f"https://example.com/{part}" for part in ("older", "newer", "replacement"))
    for url in (older_url, newer_url):
        response = client.post(f"{uri}/links", json={"url": url, "kind": "online"})
        assert response.status_code == 200, response.text
    detail = response.json()
    assert [link["url"] for link in detail["links"]] == [newer_url, older_url]
    with app.state.db.session() as db:
        db.add(PurchaseRequest(material_id=UUID(ident), quantity=3))
    response = client.patch(uri, json={"ordering": True, "expected_version": detail["version"]})
    assert response.status_code == 200, response.text
    selected = response.json()["ordering_link"]
    assert selected["url"] == newer_url

    response = client.put(f"{uri}/links/{selected['id']}", json={"url": edited_url, "kind": "online"})
    assert response.status_code == 200, response.text
    assert response.json()["ordering_link"] == selected
    upcoming = client.get("/api/purchasing/overview", params={"status": "ordering"}).json()["items"][0]
    assert upcoming["link"] == edited_url
    assert upcoming["ordering_link"] == selected

    photo = [("files", ("example.png", _png(300, 300), "image/png"))]
    response = client.post(f"{uri}/photos?role=demo", files=photo)
    assert response.status_code == 200 and not response.json()["order_completed"]
    assert client.get(uri).json()["ordering"]
    response = register(client, "补照片", link="", overwrite_material_id=ident, mode="supplement")
    assert response.status_code == 200 and response.json()["order_completed"]
    current = client.get(uri).json()
    assert not current["ordering"] and current["purchase"]["status"] == "covered"
    receipts = client.get("/api/purchasing/purchases", params={"material_id": ident}).json()
    assert len(receipts) == 1
    assert receipts[0]["source"] == "photo" and receipts[0]["quantity"] == 3
    assert receipts[0]["purchase_url"] == newer_url and len(receipts[0]["photos"]) == 1
    second = client.post(f"{uri}/photos", files=photo)
    assert second.status_code == 200 and not second.json()["order_completed"]
    assert len(client.get("/api/purchasing/purchases", params={"material_id": ident}).json()) == 1


def test_direct_web_upload_confirms_order_with_explicit_link(client, app, seed):
    from uuid import UUID

    from taskhub.models import PurchaseRequest

    ident = seed["m"][0]
    uri = f"/api/materials/{ident}"
    for value in ("first", "second"):
        response = client.post(f"{uri}/links", json={"url": f"https://example.com/{value}", "kind": "online"})
        assert response.status_code == 200, response.text
    older = response.json()["links"][-1]
    with app.state.db.session() as db:
        db.add(PurchaseRequest(material_id=UUID(ident), quantity=1))
    response = client.patch(uri, json={"ordering": True, "ordering_link_id": older["id"]})
    assert response.status_code == 200 and response.json()["ordering_link"]["id"] == older["id"]
    response = client.post(f"{uri}/photos", files=[("files", ("item.png", _png(300, 300), "image/png"))])
    assert response.status_code == 200 and response.json()["order_completed"]
    assert client.get(uri).json()["purchase"]["status"] == "covered"
    receipts = client.get("/api/purchasing/purchases", params={"material_id": ident}).json()
    assert receipts[0]["purchase_url"] == older["url"]


def test_legacy_order_reconciliation_uses_only_newer_instance_photo(client, app, seed):
    from datetime import timedelta
    from uuid import UUID

    from taskhub.models import AuditLog, Material, PurchaseRequest, StoredFile
    from taskhub.reconcile_ordering import reconcile
    from taskhub.services.materials import now

    older, arrived = seed["m"][:2]
    mark = now() - timedelta(days=2)
    for ident in (older, arrived):
        response = client.post(f"/api/materials/{ident}/photos",
                               files=[("files", ("part.png", _png(300, 300), "image/png"))])
        assert response.status_code == 200, response.text
        with app.state.db.session() as db:
            material = db.get(Material, UUID(ident))
            material.ordering = True
            photo = db.get(StoredFile, UUID(response.json()["ids"][0]))
            photo.created_at = mark + timedelta(days=1 if ident == arrived else -1)
            db.add(PurchaseRequest(material_id=material.id, quantity=2))
            db.add(AuditLog(entity="material", entity_id=material.id, action="updated", created_at=mark,
                            data={"changes": {"ordering": [False, True]}}))
    with app.state.db.session() as db:
        preview = reconcile(db)
        assert preview["receipt_from_photo"] == preview["still_ordering"] == 1
    assert client.get(f"/api/materials/{arrived}").json()["ordering"]
    with app.state.db.session() as db:
        assert reconcile(db, apply=True) == preview
    assert client.get(f"/api/materials/{arrived}").json()["purchase"]["status"] == "covered"
    assert client.get(f"/api/materials/{older}").json()["ordering"]
    with app.state.db.session() as db:
        assert reconcile(db)["receipt_from_photo"] == 0



def test_historical_purchase_links_keep_saved_urls_and_workbook_variants(client, app, seed):
    from datetime import date
    from uuid import UUID

    from taskhub.models import Purchase

    ident = seed["m"][0]
    with app.state.db.session() as db:
        for source, snapshot in (
            ("manual", {"url": "https://example.com/original"}),
            ("workbook", {"source": {"url": "https://example.com/selected", "specification": "小号"}}),
            ("workbook", {"purchase_sources": [{"url": "https://example.com/a", "specification": "A"}],
                          "purchase_variants": [{"specification": "A", "urls": ["https://example.com/a"]},
                                                {"specification": "B", "urls": ["https://example.com/b"]}]}),
            ("legacy", {"source": None}),
        ):
            db.add(Purchase(material_id=UUID(ident), quantity=1, purchased_on=date.today(), source=source, snapshot=snapshot))
    response = client.post(f"/api/materials/{ident}/links", json={"url": "https://example.com/current", "kind": "online"})
    assert response.status_code == 200, response.text
    rows = client.get("/api/purchasing/purchases", params={"material_id": ident}).json()
    assert [row["purchase_links"] for row in rows] == [
        [],
        [{"url": "https://example.com/a", "specification": "A", "basis": "workbook"},
         {"url": "https://example.com/b", "specification": "B", "basis": "workbook"}],
        [{"url": "https://example.com/selected", "specification": "小号", "basis": "selected"}],
        [{"url": "https://example.com/original", "specification": "", "basis": "recorded"}],
    ]



def test_purchase_fields_save_together_and_preserve_order_link(client, seed):
    uri = f"/api/materials/{seed['m'][0]}"
    first, latest, replacement = (f"https://example.com/{value}" for value in ("first", "latest", "replacement"))
    for url in (first, latest):
        response = client.post(f"{uri}/links", json={"kind": "online", "url": url})
        assert response.status_code == 200, response.text
    order = client.patch(uri, json={"ordering": True}).json()
    response = client.patch(uri, json={"expected_version": order["version"],
                                       "purchase_link_url": replacement, "notes": "采购备注同步保存"})
    assert response.status_code == 200, response.text
    saved = response.json()
    assert saved["version"] == order["version"] + 1
    assert saved["notes"] == "采购备注同步保存"
    assert [link["url"] for link in saved["links"]] == [replacement, first]
    assert saved["links"][0]["id"] == order["ordering_link"]["id"]
    assert saved["ordering_link"]["url"] == latest
    response = client.patch(uri, json={"expected_version": order["version"], "purchase_link_url": "", "notes": ""})
    assert response.status_code == 409
    current = client.get(uri).json()
    assert all(current[key] == saved[key] for key in ("version", "notes", "links", "ordering_link"))



def test_split_photos_confirm_group_purchase_and_show_photo_badge(client, seed):
    parent_id = seed["m"][0]
    uri = f"/api/materials/{parent_id}"
    request = client.post("/api/purchasing/requests", json={"material_id": parent_id, "quantity": 1})
    assert request.status_code == 200, request.text
    parent = client.patch(uri, json={"ordering": True}).json()
    photo = _png(300, 300)
    response = client.post(f"{uri}/split", data={"expected_version": parent["version"], "names": ["订书机", "钉子"]},
                           files=[("files", ("part.png", photo, "image/png"))] * 2)
    assert response.status_code == 200, response.text
    assert response.json()["order_completed"]
    detail = client.get(uri).json()
    assert not detail["ordering"] and detail["purchase"]["status"] == "covered"
    assert len(detail["photos"]) == 0 and len(detail["child_photos"]) == 2
    parent_row = listing(client, include_all=True, q=parent["code"])[0]
    assert parent_row["has_instance_photo"]
    overview = client.get("/api/purchasing/overview", params={"status": "covered"}).json()["items"]
    assert overview[0]["photo"] in {photo["thumb"] for photo in detail["child_photos"]}
    assert overview[0]["has_instance_photo"]
    receipts = client.get("/api/purchasing/purchases", params={"material_id": parent_id}).json()
    assert len(receipts) == 1 and len(receipts[0]["photos"]) == 2
