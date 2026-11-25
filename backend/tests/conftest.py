"""Test fixtures: a throwaway Postgres database `taskhub_test`, a TestClient and a fake AI.

Set TASKHUB_TEST_ADMIN_URL to point at another server (must allow CREATE DATABASE).
"""
import os
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from taskhub.app import create_app
from taskhub.config import Settings
from taskhub.db import Base
from taskhub.models import Area, Material, Purchase, Scene

ADMIN_URL = os.environ.get("TASKHUB_TEST_ADMIN_URL", "postgresql+psycopg://postgres@127.0.0.1:55440/postgres")
TEST_DB = "taskhub_test"
TEST_URL = ADMIN_URL.rsplit("/", 1)[0] + "/" + TEST_DB


class FakeAI:
    enabled = True

    def translate(self, fields):
        return {k: "EN:" + v for k, v in fields.items()}

    def classify_material(self, *a, **k):
        return {"category": "tools", "reason": "fake"}

    def suggest_area(self, name, description, areas):
        return {"area_id": areas[0]["id"], "reason": "fake"}

    def review_task(self, payload):
        return {"score": 4, "decision": "approve", "reset_difficulty": "medium", "comment": "fake 预审", "duplicate_of": ""}

    def compare_materials(self, material, candidates):
        return []


@pytest.fixture(scope="session")
def engine():
    admin = create_engine(ADMIN_URL, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.execute(text(f"DROP DATABASE IF EXISTS {TEST_DB} WITH (FORCE)"))
        conn.execute(text(f"CREATE DATABASE {TEST_DB}"))
    eng = create_engine(TEST_URL)
    Base.metadata.create_all(eng)
    yield eng
    eng.dispose()
    with admin.connect() as conn:
        conn.execute(text(f"DROP DATABASE IF EXISTS {TEST_DB} WITH (FORCE)"))
    admin.dispose()


@pytest.fixture
def app(engine, tmp_path):
    with engine.begin() as conn:
        tables = ", ".join(t.name for t in Base.metadata.sorted_tables)
        conn.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))
        conn.execute(text("ALTER SEQUENCE task_code_seq RESTART WITH 1"))
        conn.execute(text("ALTER SEQUENCE material_code_seq RESTART WITH 1"))
    application = create_app(Settings(database_url=TEST_URL, files_dir=tmp_path / "files",
                                      frontend_dir=tmp_path / "dist"))
    application.state.ai = FakeAI()
    yield application
    application.state.db.engine.dispose()


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        yield c


@pytest.fixture
def reviewer(app):
    """Returns a function creating a logged-in TestClient for a new reviewer."""
    clients = []

    def make(name="审核员甲"):
        c = TestClient(app)
        c.__enter__()
        r = c.post("/api/auth/register", json={"username": name, "password": "pw"})
        assert r.status_code == 200, r.text
        clients.append(c)
        return c
    yield make
    for c in clients:
        c.__exit__(None, None, None)


@pytest.fixture
def db(app):
    with app.state.db.session() as s:
        yield s


@pytest.fixture
def seed(app):
    """Two areas with a scene each and four materials."""
    with app.state.db.session() as s:
        a1, a2 = Area(name="餐厨区", position=1), Area(name="办公区", position=2)
        s.add_all([a1, a2])
        s.flush()
        sc1, sc2 = Scene(area_id=a1.id, name="厨房"), Scene(area_id=a2.id, name="书房")
        mats = [Material(name=n, category="tools", structure="rigid") for n in ("剪刀", "杯子", "订书机", "抹布")]
        s.add_all([sc1, sc2, *mats])
        s.flush()
        return {"a1": str(a1.id), "a2": str(a2.id), "s1": str(sc1.id), "s2": str(sc2.id),
                "m": [str(m.id) for m in mats]}


def add_purchase(app, material_id, quantity, area_id=None):
    from datetime import date
    with app.state.db.session() as s:
        s.add(Purchase(material_id=material_id, area_id=area_id, quantity=Decimal(quantity), purchased_on=date.today()))


def task_payload(seed, *, area="a1", materials=None, action="submit", name="切菜", steps=None, **extra):
    return {"area_id": seed[area], "name_zh": name, "action": action,
            "steps": steps or [{"text_zh": "拿起剪刀"}, {"text_zh": "放下剪刀"}],
            "materials": materials if materials is not None else [{"material_id": seed["m"][0], "quantity": 1}],
            **extra}


def approve(client, reviewer_client, task_id, score=None):
    """Claim the open review of task_id and approve it, choosing pose=False for all materials."""
    r = reviewer_client.post("/api/reviews/next", json={})
    review = r.json()["review"]
    assert review and review["task_id"] == task_id, r.text
    poses = {m["material_id"]: False for m in review["snapshot"]["materials"]}
    r = reviewer_client.post(f"/api/reviews/{review['id']}/decision",
                             json={"decision": "approve", "poses": poses, "score": score, "confirm_pose_override": True})
    assert r.status_code == 200, r.text
    return client.get(f"/api/tasks/{task_id}").json()
