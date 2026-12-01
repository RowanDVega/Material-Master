from conftest import add_purchase, approve, task_payload


def test_lifecycle_submit_review_publish_edit(client, reviewer, seed):
    r = client.post("/api/tasks", json=task_payload(seed, action="save"))
    assert r.status_code == 200, r.text
    task = r.json()
    assert task["status"] == "draft" and task["name_en"] == ""

    r = client.put(f"/api/tasks/{task['id']}", json=task_payload(seed, expected_version=task["version"]))
    task = r.json()
    assert task["status"] == "in_review"
    assert task["name_en"] == "EN:切菜" and task["steps"][0]["text_en"] == "EN:拿起剪刀"

    rev = reviewer("甲")
    # approval needs a pose choice per material
    review = rev.post("/api/reviews/next", json={}).json()["review"]
    r = rev.post(f"/api/reviews/{review['id']}/decision", json={"decision": "approve", "poses": {}})
    assert r.status_code == 422
    # pose conflict with the catalogue needs explicit override
    client.patch(f"/api/materials/{seed['m'][0]}", json={"requires_pose": True})
    poses = {seed["m"][0]: False}
    r = rev.post(f"/api/reviews/{review['id']}/decision", json={"decision": "approve", "poses": poses, "score": 4})
    assert r.status_code == 409 and r.json()["error"]["code"] == "pose_conflict"
    r = rev.post(f"/api/reviews/{review['id']}/decision",
                 json={"decision": "approve", "poses": poses, "score": 4, "confirm_pose_override": True})
    assert r.status_code == 200, r.text
    task = client.get(f"/api/tasks/{task['id']}").json()
    assert task["status"] == "approved" and task["score"] == 4
    assert client.get(f"/api/materials/{seed['m'][0]}").json()["requires_pose"] is False

    r = client.post("/api/tasks/publication", json={"published": True, "tasks": [{"task_id": task["id"], "expected_version": task["version"]}]})
    assert r.json()["count"] == 1
    task = client.get(f"/api/tasks/{task['id']}").json()
    assert task["status"] == "published"

    # content edit keeps approval but unpublishes
    payload = task_payload(seed, name="切菜2", expected_version=task["version"])
    task = client.put(f"/api/tasks/{task['id']}", json=payload).json()
    assert task["status"] == "approved" and task["score"] == 4 and task["content_version"] == 3
    r = client.post("/api/tasks/publication", json={"published": True, "tasks": [{"task_id": task["id"], "expected_version": task["version"]}]})
    assert r.json()["count"] == 1

    # stale version is rejected
    r = client.put(f"/api/tasks/{task['id']}", json=task_payload(seed, expected_version=1))
    assert r.status_code == 409


def test_reject_requires_comment_and_hold(client, reviewer, seed):
    task = client.post("/api/tasks", json=task_payload(seed)).json()
    rev = reviewer()
    review = rev.post("/api/reviews/next", json={}).json()["review"]
    r = rev.post(f"/api/reviews/{review['id']}/decision", json={"decision": "reject"})
    assert r.status_code == 422
    r = rev.post(f"/api/reviews/{review['id']}/decision", json={"decision": "reject", "comment": "步骤不清楚"})
    assert r.status_code == 200
    task = client.get(f"/api/tasks/{task['id']}").json()
    assert task["status"] == "rejected" and task["review_comment"] == "步骤不清楚"
    # resubmitting starts a new round
    task = client.put(f"/api/tasks/{task['id']}", json=task_payload(seed, name="新版", expected_version=task["version"])).json()
    assert task["status"] == "in_review"


def test_review_claim_exclusive(client, reviewer, seed):
    client.post("/api/tasks", json=task_payload(seed))
    a, b = reviewer("甲"), reviewer("乙")
    ra = a.post("/api/reviews/next", json={}).json()["review"]
    assert ra is not None
    assert b.post("/api/reviews/next", json={}).json()["review"] is None
    r = b.post(f"/api/reviews/{ra['id']}/claim")
    assert r.status_code == 409
    r = b.post(f"/api/reviews/{ra['id']}/decision", json={"decision": "reject", "comment": "x"})
    assert r.status_code == 409
    # unauthenticated cannot decide
    assert client.post(f"/api/reviews/{ra['id']}/decision", json={"decision": "hold"}).status_code == 401
    a.post(f"/api/reviews/{ra['id']}/release")
    assert b.post("/api/reviews/next", json={}).json()["review"]["id"] == ra["id"]


def test_combo_lifecycle(client, reviewer, seed):
    rev = reviewer()
    ids = []
    for i, mid in enumerate(seed["m"][:2]):
        t = client.post("/api/tasks", json=task_payload(seed, name=f"子任务{i}", materials=[{"material_id": mid, "quantity": 2}])).json()
        approve(client, rev, t["id"])
        ids.append(t["id"])
    first = client.get(f"/api/tasks/{ids[0]}").json()
    client.post("/api/tasks/publication", json={"published": True, "tasks": [{"task_id": ids[0], "expected_version": first["version"]}]})

    r = client.post("/api/tasks/combos", json={"name_zh": "组合", "area_id": seed["a1"], "members": [{"task_id": ids[0]}]})
    assert r.status_code == 422  # at least two
    combo = client.post("/api/tasks/combos", json={"name_zh": "组合", "area_id": seed["a1"],
                                                   "members": [{"task_id": i} for i in ids]}).json()
    assert combo["kind"] == "combo" and combo["status"] == "approved" and combo["name_en"] == "EN:组合"
    assert len(combo["members"]) == 2 and len(combo["steps"]) == 4
    assert client.get(f"/api/tasks/{ids[0]}").json()["status"] == "approved"  # unpublished on joining
    # members hidden from top-level list
    listed = {t["id"] for t in client.get("/api/tasks").json()["items"]}
    assert combo["id"] in listed and ids[0] not in listed

    r = client.post("/api/tasks/publication", json={"published": True, "tasks": [{"task_id": ids[0]}]})
    assert r.status_code == 422  # members cannot be published alone
    r = client.post("/api/tasks/publication", json={"published": True, "tasks": [{"task_id": combo["id"], "expected_version": combo["version"]}]})
    assert r.json()["count"] == 1

    member = client.get(f"/api/tasks/{ids[1]}").json()
    r = rev.post(f"/api/tasks/{ids[1]}/verdict", json={"expected_version": member["version"], "reject_reason": "不安全"})
    assert r.status_code == 200, r.text
    combo = client.get(f"/api/tasks/{combo['id']}").json()
    assert combo["status"] == "rejected" and "不安全" in combo["review_comment"]
    # verdict changes need a reviewer login
    assert client.post(f"/api/tasks/{ids[0]}/verdict", json={"score": 3}).status_code == 401


def test_coverage_pool_rule(client, reviewer, app, seed):
    rev = reviewer()
    m_scissors, m_cup, m_stapler, m_rag = seed["m"]
    client.patch(f"/api/materials/{m_rag}", json={"reusable": True})
    specs = [("a1", [(m_scissors, 2), (m_rag, 1)]), ("a1", [(m_scissors, 1), (m_cup, 1)]),
             ("a2", [(m_scissors, 2)]), ("a2", [(m_stapler, 1, True)])]
    for area, lines in specs:
        mats = [{"material_id": l[0], "quantity": l[1], "reuse": len(l) > 2} for l in lines]
        t = client.post("/api/tasks", json=task_payload(seed, area=area, materials=mats)).json()
        t = approve(client, rev, t["id"])
        client.post("/api/tasks/publication", json={"published": True, "tasks": [{"task_id": t["id"], "expected_version": t["version"]}]})
    overview = {i["id"]: i for i in client.get("/api/purchasing/overview").json()["items"]}
    # scissors: tasks use 2, 1 and 2 (two areas); items are reused across tasks → required = 2
    assert overview[m_scissors]["purchase"]["required"] == 2
    assert overview[m_scissors]["purchase"]["outstanding"] == 2
    assert {a["required"] for a in overview[m_scissors]["areas"]} == {2}
    assert overview[m_rag]["purchase"]["status"] == "reuse"
    # units are labels only: 3 个 in one task and 1 件 in another are one material needing 3
    t = client.post("/api/tasks", json=task_payload(seed, area="a2", materials=[
        {"material_id": m_cup, "quantity": 3, "unit": "个"}])).json()
    t = approve(client, rev, t["id"])
    client.post("/api/tasks/publication", json={"published": True, "tasks": [{"task_id": t["id"], "expected_version": t["version"]}]})
    cup = {i["id"]: i for i in client.get("/api/purchasing/overview").json()["items"]}[m_cup]
    assert cup["purchase"]["required"] == 3 and cup["unit"] in ("个", "件")
    add_purchase(app, m_cup, 3)
    assert client.get(f"/api/materials/{m_cup}").json()["purchase"]["status"] == "covered"
    assert m_stapler not in overview  # reuse row adds no demand
    add_purchase(app, m_scissors, 1)
    s = client.get(f"/api/materials/{m_scissors}").json()["purchase"]
    assert s["bought"] == 1 and s["outstanding"] == 1 and s["status"] == "partial"
    add_purchase(app, m_scissors, 1)
    assert client.get(f"/api/materials/{m_scissors}").json()["purchase"]["status"] == "covered"


def test_v1_compat_and_claims(client, reviewer, app, seed):
    rev = reviewer()
    t = client.post("/api/tasks", json=task_payload(seed, materials=[{"material_id": seed["m"][0], "quantity": 1}])).json()
    t = approve(client, rev, t["id"])
    client.post("/api/tasks/publication", json={"published": True, "tasks": [{"task_id": t["id"], "expected_version": t["version"]}]})
    listing = client.get("/api/v1/tasks", params={"collection_claimable": "true", "page": 1, "page_size": 100}).json()
    assert listing["total"] == 0 and listing["items"] == []
    detail = client.get(f"/api/v1/tasks/{t['id']}").json()
    assert detail["collection_claimable"] is False
    body = {"claimant": "8765采集后端", "request_key": "k1", "tasks": [{"task_id": t["id"], "expected_version": detail["version"]}]}
    assert client.post("/api/v1/collection/claims/batch", json=body).status_code == 409

    add_purchase(app, seed["m"][0], 1)
    listing = client.get("/api/v1/tasks", params={"collection_claimable": "true", "page": 1, "page_size": 100}).json()
    assert listing["total"] == 1 and listing["items"][0]["id"] == t["id"]
    detail = client.get(f"/api/v1/tasks/{t['id']}").json()
    assert detail["collection_claimable"] is True
    for key in ("name_zh", "name_en", "version", "content_version", "video_path", "notes", "submitter",
                "scene_name", "subscene_name", "scene_id", "subscene_id", "archived"):
        assert key in detail
    assert detail["subtasks"][0] == {"position": 0, "text_zh": "拿起剪刀", "text_en": "EN:拿起剪刀"}
    mat = detail["materials"][0]
    assert mat["material_id"] == seed["m"][0] and mat["name"] == "剪刀" and float(mat["quantity"]) == 1
    assert "thumbnail_url" in mat
    m = client.get(f"/api/v1/materials/{seed['m'][0]}").json()
    assert {"requires_pose", "mesh_path", "sources", "name"} <= set(m)

    receipt = client.post("/api/v1/collection/claims/batch", json=body)
    assert receipt.status_code == 200, receipt.text
    assert receipt.json()["task_ids"] == [t["id"]] and receipt.json()["claimed_count"] == 1
    assert client.post("/api/v1/collection/claims/batch", json=body).json() == receipt.json()  # replay
    other = dict(body, claimant="别人")
    assert client.post("/api/v1/collection/claims/batch", json=other).status_code == 409
    assert client.get(f"/api/tasks/{t['id']}").json()["collection"] == "claimed"
    # a new key for an already-claimed task conflicts
    assert client.post("/api/v1/collection/claims/batch", json=dict(body, request_key="k2")).status_code == 409


def test_cross_origin_write_rejected(client, seed):
    r = client.post("/api/tasks", json=task_payload(seed), headers={"Origin": "http://evil.example"})
    assert r.status_code == 403


def test_ai_prereview_is_advisory(client, seed):
    t = client.post("/api/tasks", json=task_payload(seed)).json()
    detail = client.get(f"/api/tasks/{t['id']}").json()
    # submitted → pre-reviewed in the background, status untouched
    assert detail["status"] == "in_review"
    assert detail["ai_review"]["score"] == 4 and detail["ai_review"]["stale"] is False
    # the review queue shows it on every row, without opening the task
    row = next(i for i in client.get("/api/reviews").json()["items"] if i["task_id"] == t["id"])
    assert row["ai_review"]["score"] == 4 and row["ai_review"]["reset_difficulty"] == "medium"
    # editing the content marks the stored pre-review stale until it is re-run
    client.put(f"/api/tasks/{t['id']}", json=task_payload(seed, action="save", name="切菜改", expected_version=detail["version"]))
    assert client.get(f"/api/tasks/{t['id']}").json()["ai_review"]["stale"] is True
    r = client.post(f"/api/tasks/{t['id']}/ai-review")
    assert r.status_code == 200 and r.json()["stale"] is False
    assert client.get(f"/api/tasks/{t['id']}").json()["status"] == "draft"


def test_batch_submit_drafts(client, seed):
    a = client.post("/api/tasks", json=task_payload(seed, action="save")).json()
    b = client.post("/api/tasks", json=task_payload(seed, name="洗碗", action="save")).json()
    c = client.post("/api/tasks", json=task_payload(seed, name="擦桌")).json()  # already in review
    items = [{"task_id": t["id"], "expected_version": t["version"]} for t in (a, b, c)]
    stale = [{"task_id": a["id"], "expected_version": a["version"] + 5}]
    assert client.post("/api/tasks/submit", json={"tasks": stale}).status_code == 409
    assert client.get(f"/api/tasks/{a['id']}").json()["status"] == "draft"
    r = client.post("/api/tasks/submit", json={"tasks": items})
    assert r.status_code == 200, r.text
    assert r.json()["count"] == 2
    a2 = client.get(f"/api/tasks/{a['id']}").json()
    assert a2["status"] == "in_review" and a2["name_en"] == "EN:切菜"
    assert a2["steps"][0]["text_en"] == "EN:拿起剪刀" and a2["materials"]
    assert client.get(f"/api/tasks/{b['id']}").json()["status"] == "in_review"
    assert client.get(f"/api/tasks/{c['id']}").json()["version"] == c["version"]
    assert client.post("/api/tasks/submit", json={"tasks": []}).status_code == 422
