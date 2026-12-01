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
