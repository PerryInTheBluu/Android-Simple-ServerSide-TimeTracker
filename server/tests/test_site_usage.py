"""Tests for per-site usage tracking (YouTube total & Shorts) and backdated timer switching."""
import os
import tempfile
from datetime import datetime, timedelta, timezone

os.environ.setdefault("DATABASE_URL", "sqlite://")
os.environ.setdefault("SECRET_KEY_FILE", os.path.join(tempfile.mkdtemp(), "secret.key"))

from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, User, engine, new_id  # noqa: E402
from app.main import app  # noqa: E402
from app.security import hash_password  # noqa: E402


def _ensure_user_and_token(client: TestClient) -> str:
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    if db.query(User).filter(User.username == "site_test").first() is None:
        db.add(User(id=new_id(), username="site_test", password_hash=hash_password("password123")))
        db.commit()
    db.close()

    resp = client.post("/api/auth/login", json={"username": "site_test", "password": "password123"})
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"]


def _headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def test_site_usage_youtube_and_shorts_multi_device():
    client = TestClient(app)
    token = _ensure_user_and_token(client)
    hdrs = _headers(token)

    # PC reports 120s normal YouTube video + 45s Shorts on day 1.
    r1 = client.post(
        "/api/site-usage/heartbeat",
        json={
            "items": [
                {"site": "youtube_video", "usage_date": "2026-12-12", "device_id": "pc-firefox", "delta_seconds": 120},
                {"site": "youtube_shorts", "usage_date": "2026-12-12", "device_id": "pc-firefox", "delta_seconds": 45},
            ]
        },
        headers=hdrs,
    )
    assert r1.status_code == 200, r1.text
    assert r1.json()["accepted"] == 2
    assert r1.json()["today"]["total_seconds"] == 165

    # Laptop reports 90s normal YouTube video + 30s Shorts on same day.
    r2 = client.post(
        "/api/site-usage/heartbeat",
        json={"site": "youtube_video", "usage_date": "2026-12-12", "device_id": "laptop-firefox", "delta_seconds": 90},
        headers=hdrs,
    )
    assert r2.status_code == 200, r2.text

    r3 = client.post(
        "/api/site-usage/heartbeat",
        json={"site": "youtube_shorts", "usage_date": "2026-12-12", "device_id": "laptop-firefox", "delta_seconds": 30},
        headers=hdrs,
    )
    assert r3.status_code == 200, r3.text

    # Query combined YouTube total.
    today = client.get("/api/site-usage/today?site=youtube&date=2026-12-12", headers=hdrs)
    assert today.status_code == 200, today.text
    body = today.json()
    assert body["site"] == "youtube"
    assert body["date"] == "2026-12-12"
    assert body["total_seconds"] == 285
    assert body["total_minutes"] == 4
    assert body["breakdown"]["youtube_video"] == 210
    assert body["breakdown"]["youtube_shorts"] == 75
    assert body["by_device"]["pc-firefox"] == 165
    assert body["by_device"]["laptop-firefox"] == 120

    # Query Shorts separately.
    shorts = client.get("/api/site-usage/today?site=youtube_shorts&date=2026-12-12", headers=hdrs)
    assert shorts.status_code == 200, shorts.text
    sbody = shorts.json()
    assert sbody["total_seconds"] == 75
    assert sbody["by_device"]["pc-firefox"] == 45
    assert sbody["by_device"]["laptop-firefox"] == 30

    # Second day + summary endpoint.
    r4 = client.post(
        "/api/site-usage/heartbeat",
        json={"site": "youtube_video", "usage_date": "2026-12-13", "device_id": "laptop-firefox", "delta_seconds": 60},
        headers=hdrs,
    )
    assert r4.status_code == 200, r4.text

    summary = client.get("/api/site-usage/summary?site=youtube&from=2026-12-12&to=2026-12-13", headers=hdrs)
    assert summary.status_code == 200, summary.text
    sum_body = summary.json()
    assert sum_body["total_seconds"] == 345
    assert sum_body["breakdown"]["youtube_video"] == 270
    assert sum_body["breakdown"]["youtube_shorts"] == 75
    assert len(sum_body["days"]) == 2

    # Validation checks.
    bad_delta = client.post(
        "/api/site-usage/heartbeat",
        json={"site": "youtube_video", "usage_date": "2026-12-12", "delta_seconds": 9999},
        headers=hdrs,
    )
    assert bad_delta.status_code == 422

    bad_site = client.post(
        "/api/site-usage/heartbeat",
        json={"site": "*", "usage_date": "2026-12-12", "delta_seconds": 10},
        headers=hdrs,
    )
    assert bad_site.status_code == 400


def test_backdated_youtube_switch_splits_previous_activity():
    client = TestClient(app)
    token = _ensure_user_and_token(client)
    hdrs = _headers(token)

    a_learn = client.post("/api/activities", json={"name": "Lernen"}, headers=hdrs).json()
    a_yt = client.post("/api/activities", json={"name": "YouTube"}, headers=hdrs).json()

    t_1300 = datetime(2026, 12, 12, 12, 0, 0, tzinfo=timezone.utc)
    t_1355 = t_1300 + timedelta(minutes=55)

    r_start_learn = client.post(
        "/api/timer/start",
        json={"activity_id": a_learn["id"], "started_at": t_1300.isoformat()},
        headers=hdrs,
    )
    assert r_start_learn.status_code == 200, r_start_learn.text
    learn_entry_id = r_start_learn.json()["entry"]["id"]

    # At 14:00, user accepts YouTube prompt backdated to 13:55.
    r_start_yt = client.post(
        "/api/timer/start",
        json={"activity_name": "YouTube", "started_at": t_1355.isoformat()},
        headers=hdrs,
    )
    assert r_start_yt.status_code == 200, r_start_yt.text
    yt_entry = r_start_yt.json()["entry"]
    assert yt_entry["activity_id"] == a_yt["id"]

    entries = client.get("/api/time-entries", headers=hdrs).json()
    learn_entry = next(e for e in entries if e["id"] == learn_entry_id)
    assert learn_entry["duration_seconds"] == 55 * 60
    assert learn_entry["ended_at"] is not None
    ended_dt = datetime.fromisoformat(learn_entry["ended_at"].replace("Z", "+00:00"))
    if ended_dt.tzinfo is None:
        ended_dt = ended_dt.replace(tzinfo=timezone.utc)
    assert ended_dt == t_1355

    # Edge case: backdating earlier than a newly started timer soft-deletes the superseded timer.
    t_1350 = t_1300 + timedelta(minutes=50)
    r_back = client.post(
        "/api/timer/start",
        json={"activity_name": "Lernen", "started_at": t_1350.isoformat()},
        headers=hdrs,
    )
    assert r_back.status_code == 200, r_back.text
    entries_after = client.get("/api/time-entries", headers=hdrs).json()
    assert all(e["id"] != yt_entry["id"] for e in entries_after)


def test_tags_endpoint_and_timer_start_with_tag_ids():
    client = TestClient(app)
    token = _ensure_user_and_token(client)
    hdrs = _headers(token)

    a_learn = client.post("/api/activities", json={"name": "Lernen"}, headers=hdrs).json()
    tag_id = "tag-thermo-1"
    now_iso = datetime.now(timezone.utc).isoformat()
    push_res = client.post(
        "/api/sync/push",
        json={
            "items": [
                {
                    "entity_type": "record_tag",
                    "data": {
                        "id": tag_id,
                        "name": "Thermodynamik",
                        "color": "#4CAF50",
                        "color_id": 10,
                        "archived": False,
                        "sort_order": 0,
                        "activity_ids": [a_learn["id"]],
                        "updated_at": now_iso,
                    },
                }
            ]
        },
        headers=hdrs,
    )
    assert push_res.status_code == 200, push_res.text

    start_res = client.post(
        "/api/timer/start",
        json={"activity_id": a_learn["id"], "tag_ids": [tag_id], "comment": "Kapitel 3"},
        headers=hdrs,
    )
    assert start_res.status_code == 200, start_res.text
    entry = start_res.json()["entry"]
    assert '"id": "tag-thermo-1"' in entry["tags"] or '"id":"tag-thermo-1"' in entry["tags"]

    tags_res = client.get("/api/tags", headers=hdrs)
    assert tags_res.status_code == 200, tags_res.text
    tags = tags_res.json()
    thermo = next(t for t in tags if t["id"] == tag_id)
    assert thermo["name"] == "Thermodynamik"
    assert a_learn["id"] in thermo["activity_ids"]
    assert a_learn["id"] in thermo["used_activity_ids"]


def test_security_hardening_site_usage_and_tags():
    client = TestClient(app)
    token = _ensure_user_and_token(client)
    hdrs = _headers(token)

    # Unauthenticated calls must be rejected.
    assert client.get("/api/site-usage/today").status_code == 401
    assert client.post("/api/site-usage/heartbeat", json={"site": "youtube_video", "delta_seconds": 10}).status_code == 401
    assert client.get("/api/tags").status_code == 401

    # Duplicate keys in a single batch must pre-aggregate cleanly without PK collision.
    dup = client.post(
        "/api/site-usage/heartbeat",
        json={
            "items": [
                {"site": "youtube_video", "usage_date": "2026-12-20", "device_id": "dup-dev", "delta_seconds": 25},
                {"site": "youtube_video", "usage_date": "2026-12-20", "device_id": "dup-dev", "delta_seconds": 35},
            ]
        },
        headers=hdrs,
    )
    assert dup.status_code == 200, dup.text
    assert dup.json()["today"]["total_seconds"] == 60

    # Oversized batch total delta rejected.
    huge_batch = client.post(
        "/api/site-usage/heartbeat",
        json={
            "items": [
                {"site": "youtube_video", "usage_date": "2026-12-20", "device_id": "dup-dev", "delta_seconds": 3600},
                {"site": "youtube_shorts", "usage_date": "2026-12-20", "device_id": "dup-dev", "delta_seconds": 3600},
                {"site": "youtube_video", "usage_date": "2026-12-20", "device_id": "dup-dev", "delta_seconds": 1},
            ]
        },
        headers=hdrs,
    )
    assert huge_batch.status_code == 400

    # Summary date range bounds enforced.
    assert client.get("/api/site-usage/summary?site=youtube&from=2026-12-20&to=2026-12-10", headers=hdrs).status_code == 400
    assert client.get("/api/site-usage/summary?site=youtube&from=2024-01-01&to=2026-12-20", headers=hdrs).status_code == 400

    # Oversized tag_ids / tags payload rejected on timer start.
    a_learn = client.post("/api/activities", json={"name": "LernenSec"}, headers=hdrs).json()
    assert client.post(
        "/api/timer/start",
        json={"activity_id": a_learn["id"], "tag_ids": [f"t{i}" for i in range(51)]},
        headers=hdrs,
    ).status_code == 400
    assert client.post(
        "/api/timer/start",
        json={"activity_id": a_learn["id"], "tags": "x" * 5000},
        headers=hdrs,
    ).status_code == 400
