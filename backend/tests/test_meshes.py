"""Tests for 3D Mesh asset workbench & bidirectional Material linkage."""
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from taskhub.app import create_app
from taskhub.config import Settings
from taskhub.models import Area, Material
from tests.conftest import FakeAI, TEST_URL


@pytest.fixture
def mesh_env(engine, tmp_path):
    from sqlalchemy import text
    from taskhub.db import Base

    with engine.begin() as conn:
        tables = ", ".join(t.name for t in Base.metadata.sorted_tables)
        conn.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))
        conn.execute(text("ALTER SEQUENCE task_code_seq RESTART WITH 1"))
        conn.execute(text("ALTER SEQUENCE material_code_seq RESTART WITH 1"))

    nas = tmp_path / "nas_mesh"
    dyh = tmp_path / "dyh"
    raw_block = tmp_path / "results/final_20261201_block/models"
    nas.mkdir(parents=True)
    dyh.mkdir(parents=True)
    raw_block.mkdir(parents=True)

    obj = "duck01"
    (nas / obj / f"{obj}-1").mkdir(parents=True)
    (nas / "unlinked99").mkdir(parents=True)

    # Raw reconstruction
    rdir = raw_block / obj
    rdir.mkdir()
    (rdir / "visual.obj").write_text("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n")
    (rdir / f"{obj}.urdf").write_text(
        "<robot name='duck01'><link name='base_link'><visual><geometry><mesh filename='visual.obj'/></geometry></visual></link></robot>"
    )

    # Two refinement runs, one with a rework history snapshot
    run_a = dyh / "refine_20261202_xhigh" / obj / "deliver"
    run_a.mkdir(parents=True)
    (run_a / f"{obj}.obj").write_text("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n")
    (run_a / "README.md").write_text("# 经典小黄鸭 A\n")

    run_b = dyh / "refine_20261203_neon" / obj / "deliver"
    run_b.mkdir(parents=True)
    (run_b / f"{obj}.obj").write_text("v 0 0 0\nv 2 0 0\nv 0 2 0\nf 1 2 3\n")
    (run_b / "README.md").write_text("# 精修小黄鸭 B\n")
    hist_b = dyh / "refine_20261203_neon" / obj / "history" / "20261203-120000_before_rework"
    hist_b.mkdir(parents=True)
    (hist_b / f"{obj}.obj").write_text("v 0 0 0\nv 1.5 0 0\nv 0 1.5 0\nf 1 2 3\n")

    settings = Settings(
        database_url=TEST_URL,
        files_dir=tmp_path / "files",
        frontend_dir=tmp_path / "dist",
        mesh_assets_dir=nas,
        mesh_scan_dirs=(dyh,),
        mesh_raw_dirs=(raw_block,),
        mesh_dry_run_rework=1,
    )
    app = create_app(settings)
    app.state.ai = FakeAI()

    with app.state.db.session() as s:
        area = Area(name="测试区", position=1)
        m1 = Material(name="小黄鸭", category="other", structure="rigid", mesh_path=str(nas / obj))
        m2 = Material(name="未绑定杯子", category="other", structure="rigid")
        s.add_all([area, m1, m2])
        s.flush()
        ids = {"m1": str(m1.id), "m2": str(m2.id), "obj": obj}

    with TestClient(app) as c:
        yield c, ids, nas, dyh
    app.state.db.engine.dispose()


def test_bidirectional_linkage_and_version_promotion(mesh_env):
    c, ids, nas, _dyh = mesh_env
    obj = ids["obj"]

    # 1. Material detail includes all unpromoted versions (runs + history + raw) and no main yet
    mat = c.get(f"/api/materials/{ids['m1']}").json()
    ma = mat["mesh_assets"]
    assert ma is not None
    assert ma["capture_id"] == obj
    assert ma["has_main"] is False
    keys = [v["key"] for v in ma["versions"]]
    assert "run:refine_20261203_neon" in keys
    assert "run:refine_20261202_xhigh" in keys
    assert "history:refine_20261203_neon:20261203-120000_before_rework" in keys
    assert "raw:final_20261201_block" in keys

    # 2. Mesh object detail links back to Material M0001
    od = c.get(f"/api/meshes/objects/{obj}").json()
    assert len(od["materials"]) == 1
    assert od["materials"][0]["id"] == ids["m1"]
    assert od["materials"][0]["code"] == "M0001"

    # 3. Serve OBJ file & block path traversal
    f_ok = c.get(f"/api/meshes/objects/{obj}/file", params={"ver": "raw:final_20261201_block", "name": "visual.obj"})
    assert f_ok.status_code == 200 and "v 0 0 0" in f_ok.text
    f_bad = c.get(f"/api/meshes/objects/{obj}/file", params={"ver": "raw:final_20261201_block", "name": "../../secret"})
    assert f_bad.status_code == 404

    # 4. Promote run:refine_20261203_neon -> main asset
    r1 = c.post(f"/api/meshes/objects/{obj}/set-main", json={"ver": "run:refine_20261203_neon"})
    assert r1.status_code == 200 and r1.json()["demoted"] is None
    assert (nas / obj / f"{obj}_asset" / f"{obj}.obj").is_file()

    # 5. Promote history snapshot -> previous main becomes backup!
    r2 = c.post(
        f"/api/meshes/objects/{obj}/set-main",
        json={"ver": "history:refine_20261203_neon:20261203-120000_before_rework"},
    )
    assert r2.status_code == 200
    backup_name = r2.json()["demoted"]
    assert backup_name and backup_name.startswith(f"{obj}_asset_backup_")

    # 6. Material detail now reflects main + 1 backup + unpromoted candidates
    mat2 = c.get(f"/api/materials/{ids['m1']}").json()["mesh_assets"]
    assert mat2["has_main"] is True
    assert mat2["backups_count"] == 1
    assert any(v["key"] == f"backup:{backup_name}" for v in mat2["versions"])

    # 7. Promote raw reconstruction -> ensures <obj>.obj is created alongside visual.obj
    r3 = c.post(f"/api/meshes/objects/{obj}/set-main", json={"ver": "raw:final_20261201_block"})
    assert r3.status_code == 200
    assert (nas / obj / f"{obj}_asset" / f"{obj}.obj").is_file()
    assert (nas / obj / f"{obj}_asset" / "visual.obj").is_file()


def test_joints_bind_and_search(mesh_env):
    c, ids, _nas, _dyh = mesh_env
    obj = ids["obj"]

    # Save joints & verify optimistic rev conflict
    j0 = c.get(f"/api/meshes/objects/{obj}/joints").json()
    assert j0["rev"] == 0
    j1 = c.post(
        f"/api/meshes/objects/{obj}/joints",
        json={"rev": 0, "joints": [{"part": "盖子", "parent": "杯身", "type": "revolute", "lower": 0, "upper": 110, "desc": "后翻"}], "notes": "测试"},
    )
    assert j1.status_code == 200 and j1.json()["rev"] == 1
    j_conflict = c.post(f"/api/meshes/objects/{obj}/joints", json={"rev": 0, "joints": [], "notes": ""})
    assert j_conflict.status_code == 409

    # Bind unlinked capture to m2 & search by capture ID
    b = c.post("/api/meshes/objects/unlinked99/bind-material", json={"material_id": ids["m2"]})
    assert b.status_code == 200
    srch = c.get("/api/search", params={"q": "unlinked99"}).json()
    assert any(m["id"] == ids["m2"] and m["capture_id"] == "unlinked99" for m in srch["materials"])
