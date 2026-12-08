from datetime import datetime, timedelta, timezone

from sqlalchemy import select, update

from taskhub.models import PhotoArchiveMatch, StoredFile
from taskhub.services.archive_matching import match_next, requeue_interrupted
from test_demo_photos import _png


def _ordering(client, name, area, path):
    material = client.post("/api/materials", json={"name": name, "category": "tools", "structure": "rigid"}).json()
    uri = f"/api/materials/{material['id']}"
    response = client.post(f"{uri}/links", json={"kind": "online", "url": f"https://example.com/{path}"})
    assert response.status_code == 200, response.text
    response = client.post("/api/purchasing/requests", json={"material_id": material["id"], "quantity": 1})
    assert response.status_code == 200, response.text
    response = client.patch(uri, json={"ordering": True, "photo_area_id": area})
    assert response.status_code == 200, response.text
    return response.json()


def _queue(client, app, area, count):
    response = client.post("/api/photo-archive", data={"area_id": area},
                           files=[("files", ("capture.png", _png(300, 300), "image/png"))] * count)
    assert response.status_code == 202, response.text
    with app.state.db.session() as db:
        db.execute(update(PhotoArchiveMatch).values(created_at=datetime.now(timezone.utc) - timedelta(seconds=5)))
    return response.json()["ids"]


def test_photo_archive_batches_names_and_confirms_one_photo_at_a_time(client, app, seed):
    app.state.settings.codex_bin = __import__("sys").executable
    area = seed["a1"]
    a = _ordering(client, "匹配候选甲", area, "a")
    b = _ordering(client, "匹配候选乙", area, "b")
    outside = _ordering(client, "不属于本区", seed["a2"], "outside")
    for row in (a, b):
        response = client.post(f"/api/materials/{row['id']}/photos?role=demo",
                               files=[("files", ("listing.png", _png(300, 300), "image/png"))])
        assert response.status_code == 200, response.text
    jobs = _queue(client, app, area, 2)
    seen = []

    def compare(tool, _schema, _system, payload, images):
        assert all(image.is_file() for image in images)
        seen.append((tool, len(images)))
        if tool == "archive_name_shortlist":
            assert {item["code"] for item in payload} == {a["code"], b["code"]}
            return {"photos": [{"photo": index, "codes": [outside["code"], a["code"], a["code"], b["code"]]}
                               for index in (1, 2)]}
        assert [item["image"] for item in payload] == [2, 3]
        return {"code": b["code"]}

    app.state.ai.compare_archive_images = compare
    assert match_next(app.state.db, app.state.settings.files_dir, app.state.ai)
    assert seen == [("archive_name_shortlist", 2), ("archive_visual_pair", 3), ("archive_visual_pair", 3)]
    by_id = {result["id"]: result for result in client.get("/api/photo-archive", params={"area_id": area}).json()["items"]}
    match = by_id[jobs[0]]
    assert match["status"] == "matched" and match["material"]["id"] == b["id"]
    assert [item["code"] for item in match["candidates"]] == [a["code"], b["code"]]
    assert client.get(match["captured"]["thumb"]).status_code == 200
    assert client.get(match["product"]["thumb"]).status_code == 200
    with app.state.db.session() as db:
        file = db.scalar(select(StoredFile).join(PhotoArchiveMatch, PhotoArchiveMatch.file_id == StoredFile.id)
                         .where(PhotoArchiveMatch.material_id == b["id"]))
        assert file.material_id is None

    uri = f"/api/photo-archive/{jobs[0]}/confirm"
    assert client.post(uri, json={"material_id": a["id"]}).status_code == 409
    result = client.post(uri, json={"material_id": b["id"]})
    assert result.status_code == 200 and result.json()["order_completed"]
    assert client.post(uri, json={"material_id": b["id"]}).status_code == 200
    records = client.get("/api/purchasing/purchases", params={"material_id": b["id"]}).json()
    assert len(records) == 1 and records[0]["photos"][0]["id"] == result.json()["file_id"]


def test_photo_archive_missing_reference_and_requeue(client, app, seed):
    app.state.settings.codex_bin = __import__("sys").executable
    area = seed["a1"]
    material = _ordering(client, "缺示范图物料", area, "missing")
    ident = _queue(client, app, area, 1)[0]
    with app.state.db.session() as db:
        db.execute(update(PhotoArchiveMatch).values(status="matching"))
    requeue_interrupted(app.state.db)

    def compare(tool, _schema, _system, _payload, _images):
        assert tool == "archive_name_shortlist"
        return {"photos": [{"photo": 1, "codes": [material["code"]]}]}

    app.state.ai.compare_archive_images = compare
    assert match_next(app.state.db, app.state.settings.files_dir, app.state.ai)
    job = client.get("/api/photo-archive", params={"area_id": area}).json()["items"][0]
    assert job["status"] == "review" and job["product"] is None
    assert job["candidates"][0]["id"] == material["id"]
    assert client.post(f"/api/photo-archive/{ident}/confirm", json={"material_id": material["id"]}).status_code == 409
    assert client.post(f"/api/photo-archive/{ident}/retry").status_code == 202
