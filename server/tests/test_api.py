"""Smoke tests for the time tracker server API.

Uses an in-memory SQLite database so the tests run anywhere
(the production deployment uses PostgreSQL via docker-compose).
"""
import os
import tempfile

os.environ["DATABASE_URL"] = "sqlite://"
os.environ["SECRET_KEY_FILE"] = os.path.join(tempfile.mkdtemp(), "secret.key")

from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, engine, SessionLocal, User, new_id  # noqa: E402
from app.main import app  # noqa: E402
from app.security import hash_password  # noqa: E402


def seed_user() -> None:
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    db.add(User(id=new_id(), username="test", password_hash=hash_password("password123")))
    db.commit()
    db.close()


_cached_token = None

def login(client: TestClient) -> str:
    global _cached_token
    if _cached_token is not None:
        return _cached_token
    response = client.post("/api/auth/login", json={"username": "test", "password": "password123"})
    assert response.status_code == 200, response.text
    _cached_token = response.json()["access_token"]
    return _cached_token



def auth_headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def test_full_flow():
    seed_user()
    client = TestClient(app)

    token = login(client)

    # Activity lifecycle.
    response = client.post(
        "/api/activities",
        json={"name": "Thermodynamik", "color": "3", "icon": "ic_school_24px"},
        headers=auth_headers(token),
    )
    assert response.status_code == 200, response.text
    activity = response.json()

    response = client.get("/api/activities", headers=auth_headers(token))
    assert response.status_code == 200
    assert len(response.json()) == 1

    # Archive hides activity from the default list.
    response = client.post(f"/api/activities/{activity['id']}/archive", headers=auth_headers(token))
    assert response.status_code == 200
    response = client.get("/api/activities", headers=auth_headers(token))
    assert len(response.json()) == 0
    response = client.get("/api/activities?include_archived=true", headers=auth_headers(token))
    assert len(response.json()) == 1

    # Restore.
    response = client.post(f"/api/activities/{activity['id']}/restore", headers=auth_headers(token))
    assert response.status_code == 200

    # Time entry.
    entry_payload = {
        "activity_id": activity["id"],
        "started_at": "2026-01-01T08:00:00+00:00",
        "ended_at": "2026-01-01T09:00:00+00:00",
        "duration_seconds": 3600,
    }
    response = client.post("/api/time-entries", json=entry_payload, headers=auth_headers(token))
    assert response.status_code == 200, response.text
    entry = response.json()

    response = client.get("/api/time-entries", headers=auth_headers(token))
    assert len(response.json()) == 1

    # Dashboard day summary.
    response = client.get("/api/dashboard/day?date=2026-01-01", headers=auth_headers(token))
    assert response.status_code == 200
    assert response.json()["total_seconds"] == 3600

    # Sync push with a newer version updates, older version conflicts.
    newer = dict(entry_payload)
    newer["id"] = entry["id"]
    newer["comment"] = "updated"
    newer["updated_at"] = "2099-01-02T00:00:00+00:00"
    response = client.post(
        "/api/sync/push",
        json={"items": [{"entity_type": "time_entry", "data": newer}]},
        headers=auth_headers(token),
    )
    assert response.status_code == 200
    assert response.json()["applied"] == 1

    older = dict(newer)
    older["comment"] = "stale"
    older["updated_at"] = "2000-01-01T00:00:00+00:00"
    response = client.post(
        "/api/sync/push",
        json={"items": [{"entity_type": "time_entry", "data": older}]},
        headers=auth_headers(token),
    )
    assert response.status_code == 200
    conflicts = response.json()["conflicts"]
    assert len(conflicts) == 1
    assert conflicts[0]["resolution"] == "server_kept_newer"

    # Conflict log is visible.
    response = client.get("/api/sync/conflicts", headers=auth_headers(token))
    assert response.status_code == 200
    assert len(response.json()) == 1

    # Sync pull returns everything.
    response = client.get("/api/sync/pull", headers=auth_headers(token))
    assert response.status_code == 200
    assert len(response.json()["time_entries"]) == 1

    # Soft delete keeps the row retrievable via pull.
    response = client.delete(f"/api/time-entries/{entry['id']}", headers=auth_headers(token))
    assert response.status_code == 200
    response = client.get("/api/time-entries", headers=auth_headers(token))
    assert len(response.json()) == 0
    response = client.get("/api/sync/pull", headers=auth_headers(token))
    pulled = response.json()["time_entries"]
    assert len(pulled) == 1
    assert pulled[0]["deleted_at"] is not None

    # Export json.
    response = client.get("/api/export?format=json", headers=auth_headers(token))
    assert response.status_code == 200
    assert "activities" in response.json()

    # Export csv.
    response = client.get("/api/export?format=csv", headers=auth_headers(token))
    assert response.status_code == 200
    assert "activity_id" in response.text

    # Import Simple Time Tracker CSV rows.
    response = client.post(
        "/api/import/simple-time-tracker",
        json={
            "rows": [
                {
                    "activity": "Lernen",
                    "started_at": "2026-01-01T10:00:00+00:00",
                    "ended_at": "2026-01-01T11:00:00+00:00",
                },
            ],
        },
        headers=auth_headers(token),
    )
    assert response.status_code == 200, response.text
    assert response.json()["created"] == 1


def test_auth_requires_token():
    client = TestClient(app)
    response = client.get("/api/activities")
    assert response.status_code == 401


def test_login_rate_limit():
    seed = os.environ.get("RATE_LIMIT_TEST", "0")
    if seed != "1":
        return
    client = TestClient(app)
    for _ in range(12):
        client.post("/api/auth/login", json={"username": "x", "password": "y"})
    response = client.post("/api/auth/login", json={"username": "x", "password": "y"})
    assert response.status_code == 429


def ensure_seed_user() -> None:
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    if db.query(User).filter(User.username == "test").first() is None:
        db.add(User(id=new_id(), username="test", password_hash=hash_password("password123")))
        db.commit()
    db.close()


def push_item(client: TestClient, token: str, entity_type: str, data: dict) -> dict:
    response = client.post(
        "/api/sync/push",
        json={"items": [{"entity_type": entity_type, "data": data}]},
        headers=auth_headers(token),
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_sync_push_tombstone_deletes_known_entry():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    push_item(
        client,
        token,
        "activity",
        {"id": "a1", "name": "Lernen", "updated_at": "2026-01-01T00:00:00+00:00"},
    )
    push_item(
        client,
        token,
        "time_entry",
        {
            "id": "e1",
            "activity_id": "a1",
            "started_at": "2026-01-01T08:00:00+00:00",
            "ended_at": "2026-01-01T09:00:00+00:00",
            "duration_seconds": 3600,
            "updated_at": "2026-01-01T00:00:00+00:00",
        },
    )

    result = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "e1",
            "updated_at": "2026-01-02T00:00:00+00:00",
            "deleted_at": "2026-01-02T00:00:00+00:00",
        },
    )
    assert result["applied"] == 1
    assert result["conflicts"] == []

    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    entry = next(e for e in pulled["time_entries"] if e["id"] == "e1")
    assert entry["deleted_at"] is not None


def test_sync_push_tombstone_unknown_entities_is_noop():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    result = client.post(
        "/api/sync/push",
        json={
            "items": [
                {
                    "entity_type": "time_entry",
                    "data": {
                        "id": "e-unknown",
                        "updated_at": "2026-01-02T00:00:00+00:00",
                        "deleted_at": "2026-01-02T00:00:00+00:00",
                    },
                },
                {
                    "entity_type": "activity",
                    "data": {
                        "id": "a-unknown",
                        "updated_at": "2026-01-02T00:00:00+00:00",
                        "deleted_at": "2026-01-02T00:00:00+00:00",
                    },
                },
            ]
        },
        headers=auth_headers(token),
    )
    assert result.status_code == 200, result.text
    assert result.json()["applied"] == 2
    assert result.json()["conflicts"] == []


def test_sync_push_tombstone_deletes_known_activity():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    push_item(
        client,
        token,
        "activity",
        {"id": "a2", "name": "Vorlesung", "updated_at": "2026-01-01T00:00:00+00:00"},
    )

    result = push_item(
        client,
        token,
        "activity",
        {
            "id": "a2",
            "updated_at": "2026-01-02T00:00:00+00:00",
            "deleted_at": "2026-01-02T00:00:00+00:00",
        },
    )
    assert result["applied"] == 1

    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    activity = next(a for a in pulled["activities"] if a["id"] == "a2")
    assert activity["deleted_at"] is not None


def test_sync_push_tombstone_stale_entry_keeps_server_state():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    push_item(
        client,
        token,
        "activity",
        {"id": "a3", "name": "Tutorium", "updated_at": "2026-01-01T00:00:00+00:00"},
    )
    push_item(
        client,
        token,
        "time_entry",
        {
            "id": "e3",
            "activity_id": "a3",
            "started_at": "2026-01-01T08:00:00+00:00",
            "ended_at": "2026-01-01T09:00:00+00:00",
            "updated_at": "2026-01-05T00:00:00+00:00",
        },
    )

    # A stale tombstone loses against the newer server version.
    result = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "e3",
            "updated_at": "2026-01-02T00:00:00+00:00",
            "deleted_at": "2026-01-02T00:00:00+00:00",
        },
    )
    assert result["applied"] == 0
    assert result["conflicts"][0]["resolution"] == "server_kept_newer"

    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    entry = next(e for e in pulled["time_entries"] if e["id"] == "e3")
    assert entry["deleted_at"] is None


def test_sync_push_entry_without_activity_id_is_invalid():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    result = push_item(
        client,
        token,
        "time_entry",
        {"id": "e4", "started_at": "2026-01-01T08:00:00+00:00"},
    )
    assert result["applied"] == 0
    assert result["conflicts"][0]["resolution"] == "invalid"


def test_sync_category_push_and_pull():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    # Push a category.
    result = push_item(
        client,
        token,
        "category",
        {"id": "cat-devb-0001", "name": "Uni", "color": "-16776961", "note": "",
         "updated_at": "2026-01-01T00:00:00+00:00"},
    )
    assert result["applied"] == 1
    assert result["conflicts"] == []

    # Pull returns it with the payload preserved.
    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    cat = next(c for c in pulled["categories"] if c["id"] == "cat-devb-0001")
    assert cat["name"] == "Uni"
    assert cat["deleted_at"] is None

    # Tombstone for the known category marks it deleted.
    result = push_item(
        client,
        token,
        "category",
        {"id": "cat-devb-0001",
         "updated_at": "2026-01-02T00:00:00+00:00",
         "deleted_at": "2026-01-02T00:00:00+00:00"},
    )
    assert result["applied"] == 1
    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    cat = next(c for c in pulled["categories"] if c["id"] == "cat-devb-0001")
    assert cat["deleted_at"] is not None


def test_sync_tag_push_and_unknown_tombstone():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    result = push_item(
        client,
        token,
        "record_tag",
        {"id": "tag-devb-0001", "name": "Fokus", "icon": "", "color": "-16776961",
         "icon_color_source": 0, "note": "", "archived": False,
         "value_type": "NUMERIC", "value_suffix": "min",
         "updated_at": "2026-01-01T00:00:00+00:00"},
    )
    assert result["applied"] == 1
    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    tag = next(t for t in pulled["tags"] if t["id"] == "tag-devb-0001")
    assert tag["value_type"] == "NUMERIC"
    assert tag["deleted_at"] is None

    # Unknown tombstone is a no-op, not an error.
    result = push_item(
        client,
        token,
        "record_tag",
        {"id": "tag-unknown", "updated_at": "2026-01-02T00:00:00+00:00",
         "deleted_at": "2026-01-02T00:00:00+00:00"},
    )
    assert result["applied"] == 1
    assert result["conflicts"] == []


def test_timetable_push_and_pull():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    result = push_item(
        client,
        token,
        "timetable_event",
        {"id": "evt-0001", "name": "Thermo", "day_of_week": 1, "start_time": 495,
         "end_time": 570, "room": "H11", "type": 0, "comment": "",
         "updated_at": "2026-01-01T00:00:00+00:00"},
    )
    assert result["applied"] == 1
    result = push_item(
        client,
        token,
        "subject_goal",
        {"id": "goal-0001", "activity_sync_id": "act-1", "target_seconds": 540000,
         "ects": 5.0, "updated_at": "2026-01-01T00:00:00+00:00"},
    )
    assert result["applied"] == 1

    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    event = next(e for e in pulled["timetable_events"] if e["id"] == "evt-0001")
    assert event["name"] == "Thermo"
    goal = next(g for g in pulled["subject_goals"] if g["id"] == "goal-0001")
    assert goal["target_seconds"] == 540000
    assert goal["deleted_at"] is None


def test_tombstone_not_resurrected_by_stale_push():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    # Create, then delete a category.
    push_item(
        client,
        token,
        "category",
        {"id": "cat-res-0001", "name": "Old", "updated_at": "2026-01-01T00:00:00+00:00"},
    )
    push_item(
        client,
        token,
        "category",
        {"id": "cat-res-0001", "updated_at": "2026-01-02T00:00:00+00:00",
         "deleted_at": "2026-01-02T00:00:00+00:00"},
    )

    # A stale non tombstone push with a newer timestamp must not resurrect it.
    result = push_item(
        client,
        token,
        "category",
        {"id": "cat-res-0001", "name": "Old", "updated_at": "2026-01-03T00:00:00+00:00"},
    )
    assert result["conflicts"][0]["resolution"] == "tombstone_kept"
    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    cat = next(c for c in pulled["categories"] if c["id"] == "cat-res-0001")
    assert cat["deleted_at"] is not None

    # The same guard applies to timetable entities.
    push_item(
        client,
        token,
        "timetable_todo",
        {"id": "todo-res-0001", "event_sync_id": "evt-1", "date": "2026-01-06",
         "text": "Vorbereitung", "done": 0, "type": 0,
         "updated_at": "2026-01-01T00:00:00+00:00"},
    )
    push_item(
        client,
        token,
        "timetable_todo",
        {"id": "todo-res-0001", "updated_at": "2026-01-02T00:00:00+00:00",
         "deleted_at": "2026-01-02T00:00:00+00:00"},
    )
    result = push_item(
        client,
        token,
        "timetable_todo",
        {"id": "todo-res-0001", "event_sync_id": "evt-1", "date": "2026-01-06",
         "text": "Vorbereitung", "done": 0, "type": 0,
         "updated_at": "2026-01-03T00:00:00+00:00"},
    )
    assert result["conflicts"][0]["resolution"] == "tombstone_kept"
    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    todo = next(t for t in pulled["timetable_todos"] if t["id"] == "todo-res-0001")
    assert todo["deleted_at"] is not None


def test_timer_flow_start_stop_current():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    # Create an activity
    push_item(
        client,
        token,
        "activity",
        {"id": "act-timer-1", "name": "Lernen", "color": "#4CAF50", "updated_at": "2026-01-01T00:00:00+00:00"},
    )

    # 1. Initially no timer running
    current = client.get("/api/timer/current", headers=auth_headers(token)).json()
    assert current["running"] is False
    assert current["entry"] is None

    # 2. Start timer
    start_resp = client.post(
        "/api/timer/start",
        json={"activity_id": "act-timer-1", "comment": "Mathe Kapitel 3"},
        headers=auth_headers(token),
    )
    assert start_resp.status_code == 200
    started_data = start_resp.json()
    assert started_data["running"] is True
    assert started_data["entry"]["activity_id"] == "act-timer-1"
    assert started_data["entry"]["comment"] == "Mathe Kapitel 3"
    assert started_data["entry"]["ended_at"] is None
    entry_id = started_data["entry"]["id"]

    # 3. GET current should report it running
    current2 = client.get("/api/timer/current", headers=auth_headers(token)).json()
    assert current2["running"] is True
    assert current2["entry"]["id"] == entry_id
    assert current2["entry"]["activity"]["name"] == "Lernen"

    # 4. Stop timer
    stop_resp = client.post(
        "/api/timer/stop",
        headers=auth_headers(token),
    )
    assert stop_resp.status_code == 200
    stop_data = stop_resp.json()
    assert stop_data["running"] is False
    assert stop_data["stopped"]["id"] == entry_id
    assert stop_data["stopped"]["ended_at"] is not None

    # 5. Current timer is now None
    current3 = client.get("/api/timer/current", headers=auth_headers(token)).json()
    assert current3["running"] is False
    assert current3["entry"] is None


def test_timer_start_switches_active_timer():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    push_item(
        client,
        token,
        "activity",
        {"id": "act-timer-a", "name": "Vorlesung", "updated_at": "2026-01-01T00:00:00+00:00"},
    )
    push_item(
        client,
        token,
        "activity",
        {"id": "act-timer-b", "name": "Pause", "updated_at": "2026-01-01T00:00:00+00:00"},
    )

    # Start A
    resp_a = client.post(
        "/api/timer/start",
        json={"activity_id": "act-timer-a"},
        headers=auth_headers(token),
    ).json()
    id_a = resp_a["entry"]["id"]

    # Start B (should auto-stop A)
    resp_b = client.post(
        "/api/timer/start",
        json={"activity_id": "act-timer-b"},
        headers=auth_headers(token),
    ).json()
    id_b = resp_b["entry"]["id"]
    assert id_a != id_b

    # Current should be B
    curr = client.get("/api/timer/current", headers=auth_headers(token)).json()
    assert curr["entry"]["id"] == id_b
    assert curr["entry"]["activity"]["name"] == "Pause"

    # A should now be finished in time entries
    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    entry_a = next(e for e in pulled["time_entries"] if e["id"] == id_a)
    assert entry_a["ended_at"] is not None

    # Clean up by stopping B
    client.post("/api/timer/stop", headers=auth_headers(token))


def test_timer_stop_when_no_timer_running():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    # Make sure no timers running
    client.post("/api/timer/stop", headers=auth_headers(token))

    resp = client.post("/api/timer/stop", headers=auth_headers(token))
    assert resp.status_code == 200
    data = resp.json()
    assert data["running"] is False
    assert data["stopped"] is None


def test_restore_deleted_time_entry_undo():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    # 1. Create a time entry
    create_res = client.post(
        "/api/time-entries",
        json={"activity_id": "test_act", "started_at": "2026-10-05T14:00:00Z", "comment": "Original"},
        headers=auth_headers(token),
    )
    assert create_res.status_code == 200
    entry_id = create_res.json()["id"]

    # 2. Delete it (soft delete / tombstone)
    del_res = client.delete(f"/api/time-entries/{entry_id}", headers=auth_headers(token))
    assert del_res.status_code == 200

    # 3. Restore it via POST /api/time-entries with the same ID (Undo behavior)
    restore_res = client.post(
        "/api/time-entries",
        json={"id": entry_id, "activity_id": "test_act", "started_at": "2026-10-05T14:00:00Z", "comment": "Restored"},
        headers=auth_headers(token),
    )
    assert restore_res.status_code == 200, restore_res.text
    restored_data = restore_res.json()
    assert restored_data["id"] == entry_id
    assert restored_data["comment"] == "Restored"
    assert restored_data["deleted_at"] is None

    # Verify active list includes it again
    list_res = client.get("/api/time-entries", headers=auth_headers(token))
    active_ids = [e["id"] for e in list_res.json()]
    assert entry_id in active_ids


def test_bulk_sync_push_and_pull():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    # Push 30 items in a single request (mixed activities, entries, categories, tags, timetable)
    items = []
    # 5 activities
    for i in range(5):
        items.append({
            "entity_type": "activity",
            "data": {
                "id": f"bulk_act_{i}",
                "name": f"Bulk Activity {i}",
                "color_id": i,
                "created_at": "2026-10-06T10:00:00Z",
                "updated_at": "2026-10-06T10:00:00Z",
            },
        })
    # 10 time entries
    for i in range(10):
        items.append({
            "entity_type": "time_entry",
            "data": {
                "id": f"bulk_entry_{i}",
                "activity_id": f"bulk_act_{i % 5}",
                "started_at": f"2026-10-06T{10+i:02d}:00:00Z",
                "ended_at": f"2026-10-06T{10+i:02d}:30:00Z",
                "duration_seconds": 1800,
                "comment": f"Bulk Entry {i}",
                "created_at": "2026-10-06T10:00:00Z",
                "updated_at": "2026-10-06T10:00:00Z",
            },
        })
    # 5 categories
    for i in range(5):
        items.append({
            "entity_type": "category",
            "data": {
                "id": f"bulk_cat_{i}",
                "name": f"Bulk Cat {i}",
                "color": {"colorId": i, "colorInt": ""},
                "created_at": "2026-10-06T10:00:00Z",
                "updated_at": "2026-10-06T10:00:00Z",
            },
        })
    # 5 tags
    for i in range(5):
        items.append({
            "entity_type": "record_tag",
            "data": {
                "id": f"bulk_tag_{i}",
                "name": f"Bulk Tag {i}",
                "color": {"colorId": i, "colorInt": ""},
                "created_at": "2026-10-06T10:00:00Z",
                "updated_at": "2026-10-06T10:00:00Z",
            },
        })
    # 5 timetable events
    for i in range(5):
        items.append({
            "entity_type": "timetable_event",
            "data": {
                "id": f"bulk_evt_{i}",
                "name": f"Bulk Event {i}",
                "day_of_week": (i % 7) + 1,
                "start_time": 480 + i * 60,
                "end_time": 540 + i * 60,
                "created_at": "2026-10-06T10:00:00Z",
                "updated_at": "2026-10-06T10:00:00Z",
            },
        })

    push_res = client.post("/api/sync/push", json={"items": items}, headers=auth_headers(token))
    assert push_res.status_code == 200, push_res.text
    push_data = push_res.json()
    assert push_data["applied"] == 30
    assert len(push_data["conflicts"]) == 0

    # Test incremental delta pull with since
    pull_res = client.get("/api/sync/pull?since=2026-10-06T09:00:00Z", headers=auth_headers(token))
    assert pull_res.status_code == 200
    pull_data = pull_res.json()
    assert len(pull_data["activities"]) >= 5
    assert len(pull_data["time_entries"]) >= 10
    assert len(pull_data["categories"]) >= 5
    assert len(pull_data["tags"]) >= 5
    assert len(pull_data["timetable_events"]) >= 5


def test_patch_preserves_tags_and_recomputes_duration():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    act = client.post(
        "/api/activities",
        json={"name": "Vorlesung PatchTest", "color": "", "color_id": 4, "icon": "diploma"},
        headers=auth_headers(token),
    ).json()

    created = client.post(
        "/api/time-entries",
        json={
            "activity_id": act["id"],
            "started_at": "2026-12-14T10:00:00+00:00",
            "ended_at": "2026-12-14T11:30:00+00:00",
            "duration_seconds": 0,
            "tags": '[{"id":"tag-1","value":null}]',
            "comment": "Teil 1",
        },
        headers=auth_headers(token),
    ).json()
    assert created["duration_seconds"] == 5400

    patched = client.patch(
        f"/api/time-entries/{created['id']}",
        json={
            "activity_id": act["id"],
            "started_at": "2026-12-14T10:00:00+00:00",
            "ended_at": "2026-12-14T12:00:00+00:00",
            "comment": "Teil 1 aktualisiert",
        },
        headers=auth_headers(token),
    )
    assert patched.status_code == 200, patched.text
    p_data = patched.json()
    assert p_data["duration_seconds"] == 7200
    assert p_data["tags"] == '[{"id":"tag-1","value":null}]'
    assert p_data["comment"] == "Teil 1 aktualisiert"


def test_sync_push_tombstones_exact_duplicate_and_deduplicate_endpoint():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    act = client.post(
        "/api/activities",
        json={"name": "Vorlesung DedupTest", "color": "", "color_id": 5, "icon": "diploma"},
        headers=auth_headers(token),
    ).json()

    # Push first canonical entry
    first = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "dedup-entry-1",
            "activity_id": act["id"],
            "started_at": "2026-12-14T08:00:00+00:00",
            "ended_at": "2026-12-14T09:30:00+00:00",
            "duration_seconds": 5400,
            "comment": "Original",
            "updated_at": "2026-12-14T09:31:00+00:00",
        },
    )
    assert first["applied"] == 1
    assert first["conflicts"] == []

    # Second push with a different UUID within 2s must be rejected with tombstone_kept
    dup_push = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "dedup-entry-2",
            "activity_id": act["id"],
            "started_at": "2026-12-14T08:00:02+00:00",
            "ended_at": "2026-12-14T09:30:01+00:00",
            "duration_seconds": 5400,
            "comment": "Kopie",
            "updated_at": "2026-12-14T09:32:00+00:00",
        },
    )
    assert dup_push["conflicts"] == [
        {"entity_type": "time_entry", "id": "dedup-entry-2", "resolution": "tombstone_kept"}
    ]

    active_entries = [
        e for e in client.get("/api/time-entries", headers=auth_headers(token)).json()
        if e["activity_id"] == act["id"]
    ]
    assert len(active_entries) == 1
    assert active_entries[0]["id"] == "dedup-entry-1"

    # Insert legacy duplicate and stale duration_seconds=0 directly in DB, then run /api/sync/deduplicate
    from app.db import TimeEntry
    from app.api import parse_dt, utcnow
    db = SessionLocal()
    try:
        uid = active_entries[0]["id"] and db.query(TimeEntry).filter(TimeEntry.id == "dedup-entry-1").first().user_id
        legacy_orig = db.query(TimeEntry).filter(TimeEntry.id == "dedup-entry-1").first()
        legacy_orig.duration_seconds = 0
        db.add(
            TimeEntry(
                id="dedup-entry-legacy-dup",
                user_id=uid,
                activity_id=act["id"],
                started_at=parse_dt("2026-12-14T08:00:00+00:00"),
                ended_at=parse_dt("2026-12-14T09:30:00+00:00"),
                duration_seconds=5400,
                comment="Original + Zusatz",
                tags='[{"id":"tag-rich","value":null}]',
                created_at=utcnow(),
                updated_at=utcnow(),
                sync_status="synced",
            )
        )
        db.commit()
    finally:
        db.close()

    dedup_res = client.post("/api/sync/deduplicate", headers=auth_headers(token))
    assert dedup_res.status_code == 200, dedup_res.text
    dedup_data = dedup_res.json()
    assert dedup_data["deduplicated"] >= 1
    assert dedup_data["repaired_durations"] >= 1

    remaining = [
        e for e in client.get("/api/time-entries", headers=auth_headers(token)).json()
        if e["activity_id"] == act["id"]
    ]
    assert len(remaining) == 1
    assert remaining[0]["id"] == "dedup-entry-legacy-dup"
    assert remaining[0]["duration_seconds"] == 5400


def test_general_and_extended_todo_sync_fields():
    ensure_seed_user()
    client = TestClient(app)
    token = login(client)

    res = push_item(
        client,
        token,
        "timetable_todo",
        {
            "id": "todo-gen-1",
            "event_sync_id": None,
            "activity_sync_id": "act-learn",
            "date": "2026-12-20",
            "text": "Formelsammlung drucken",
            "notes": "Kapitel 1 bis 4 pruefen",
            "priority": 2,
            "done": False,
            "type": 2,
            "updated_at": "2026-12-14T10:00:00+00:00",
        },
    )
    assert res["applied"] == 1

    # Update notes, priority, and done state
    upd = push_item(
        client,
        token,
        "timetable_todo",
        {
            "id": "todo-gen-1",
            "event_sync_id": None,
            "activity_sync_id": "act-learn",
            "date": "2026-12-21",
            "text": "Formelsammlung drucken (Aktualisiert)",
            "notes": "Erledigt im Copyshop",
            "priority": 1,
            "done": True,
            "type": 2,
            "updated_at": "2026-12-14T11:00:00+00:00",
        },
    )
    assert upd["applied"] == 1

    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    todo = next(t for t in pulled["timetable_todos"] if t["id"] == "todo-gen-1")
    assert todo["event_sync_id"] is None
    assert todo["activity_sync_id"] == "act-learn"
    assert todo["priority"] == 1
    assert todo["notes"] == "Erledigt im Copyshop"
    assert todo["done"] is True
    assert todo["deleted_at"] is None


def create_isolated_user(username: str) -> str:
    from app.security import create_api_token

    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    user = db.query(User).filter(User.username == username).first()
    if user is None:
        user = User(id=new_id(), username=username, password_hash=hash_password("password123"))
        db.add(user)
        db.commit()
    token = create_api_token(db, user.id, name=username)
    db.close()
    return token


def test_sync_push_ignores_stale_running_timer_and_stops_older_running_timer():
    from datetime import datetime, timedelta, timezone

    client = TestClient(app)
    token = create_isolated_user("test_sync_overlap_user")

    base = datetime.now(timezone.utc) + timedelta(days=30)
    t_stale = base - timedelta(hours=3)
    t_fin_start = base - timedelta(hours=2)
    t_newer = base - timedelta(hours=1)
    t_newest = base - timedelta(minutes=33)

    push_item(
        client,
        token,
        "activity",
        {"id": "act-sync-overlap-a", "name": "Lernen", "updated_at": t_stale.isoformat()},
    )
    push_item(
        client,
        token,
        "activity",
        {"id": "act-sync-overlap-b", "name": "Pause", "updated_at": t_stale.isoformat()},
    )

    # Device A finished an entry and started a newer timer at t_newer.
    push_item(
        client,
        token,
        "time_entry",
        {
            "id": "entry-finished-newer",
            "activity_id": "act-sync-overlap-b",
            "started_at": t_fin_start.isoformat(),
            "ended_at": t_newer.isoformat(),
            "duration_seconds": 3600,
            "updated_at": t_newer.isoformat(),
        },
    )
    newer_running = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "entry-running-newer",
            "activity_id": "act-sync-overlap-a",
            "started_at": t_newer.isoformat(),
            "ended_at": None,
            "duration_seconds": 0,
            "updated_at": t_newer.isoformat(),
        },
    )
    assert newer_running["applied"] == 1
    assert newer_running["conflicts"] == []

    # Offline Device B pushes a stale running timer from t_stale -> must be ignored.
    stale_res = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "entry-running-stale",
            "activity_id": "act-sync-overlap-a",
            "started_at": t_stale.isoformat(),
            "ended_at": None,
            "duration_seconds": 0,
            "updated_at": base.isoformat(),
        },
    )
    assert stale_res["applied"] == 0
    assert stale_res["conflicts"] == [
        {"entity_type": "time_entry", "id": "entry-running-stale", "resolution": "stale_running_ignored"}
    ]

    # Current running timer must still be entry-running-newer.
    curr = client.get("/api/timer/current", headers=auth_headers(token)).json()
    assert curr["running"] is True
    assert curr["entry"]["id"] == "entry-running-newer"

    # Pushing an even newer running timer at t_newest stops entry-running-newer at t_newest.
    newest_res = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "entry-running-newest",
            "activity_id": "act-sync-overlap-b",
            "started_at": t_newest.isoformat(),
            "ended_at": None,
            "duration_seconds": 0,
            "updated_at": t_newest.isoformat(),
        },
    )
    assert newest_res["applied"] == 1
    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    prev_running = next(e for e in pulled["time_entries"] if e["id"] == "entry-running-newer")
    assert prev_running["ended_at"] is not None
    assert prev_running["duration_seconds"] == 27 * 60
    assert all(e["id"] != "entry-running-stale" for e in pulled["time_entries"])

    client.post("/api/timer/stop", headers=auth_headers(token))


def test_timer_start_backdated_trims_and_clamps_overlapping_finished_entries():
    client = TestClient(app)
    token = create_isolated_user("test_backdate_overlap_user")

    push_item(
        client,
        token,
        "activity",
        {"id": "act-backdate-a", "name": "Lernen", "updated_at": "2026-12-12T00:00:00+00:00"},
    )
    push_item(
        client,
        token,
        "activity",
        {"id": "act-backdate-b", "name": "YouTube", "updated_at": "2026-12-12T00:00:00+00:00"},
    )

    from datetime import datetime, timedelta, timezone

    now = datetime.now(timezone.utc)
    t_30m_ago = now - timedelta(minutes=30)
    t_15m_ago = now - timedelta(minutes=15)
    t_10m_ago = now - timedelta(minutes=10)
    t_5m_ago = now - timedelta(minutes=5)

    # Finished entry 1: 30m ago .. 15m ago
    push_item(
        client,
        token,
        "time_entry",
        {
            "id": "entry-fin-1",
            "activity_id": "act-backdate-a",
            "started_at": t_30m_ago.isoformat(),
            "ended_at": t_15m_ago.isoformat(),
            "duration_seconds": 15 * 60,
            "updated_at": t_15m_ago.isoformat(),
        },
    )
    # Finished entry 2: 10m ago .. 5m ago (completely inside [20m ago, now])
    push_item(
        client,
        token,
        "time_entry",
        {
            "id": "entry-fin-2",
            "activity_id": "act-backdate-a",
            "started_at": t_10m_ago.isoformat(),
            "ended_at": t_5m_ago.isoformat(),
            "duration_seconds": 5 * 60,
            "updated_at": t_5m_ago.isoformat(),
        },
    )

    # Backdate timer start to 20m ago: entry-fin-2 is inside [20m ago, now] so start_dt clamps
    # to t_5m_ago, and entry-fin-1 (ending at t_15m_ago) keeps its full 15 * 60 duration.
    start_res = client.post(
        "/api/timer/start",
        json={"activity_id": "act-backdate-b", "started_at": (now - timedelta(minutes=20)).isoformat()},
        headers=auth_headers(token),
    )
    assert start_res.status_code == 200, start_res.text
    started_entry = start_res.json()["entry"]
    started_dt = datetime.fromisoformat(started_entry["started_at"].replace("Z", "+00:00"))
    if started_dt.tzinfo is None:
        started_dt = started_dt.replace(tzinfo=timezone.utc)
    assert abs((started_dt - t_5m_ago).total_seconds()) < 2

    pulled_after_clamp = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    fin_1 = next(e for e in pulled_after_clamp["time_entries"] if e["id"] == "entry-fin-1")
    assert fin_1["duration_seconds"] == 15 * 60

    # Clean up and test trimming when only a single overlapping finished entry straddles start_dt
    client.post("/api/timer/stop", headers=auth_headers(token))
    t_3m_ago = now - timedelta(minutes=3)
    t_1m_ago = now - timedelta(minutes=1)
    push_item(
        client,
        token,
        "time_entry",
        {
            "id": "entry-fin-3",
            "activity_id": "act-backdate-a",
            "started_at": t_3m_ago.isoformat(),
            "ended_at": t_1m_ago.isoformat(),
            "duration_seconds": 120,
            "updated_at": t_1m_ago.isoformat(),
        },
    )
    t_2m_ago = now - timedelta(minutes=2)
    trim_res = client.post(
        "/api/timer/start",
        json={"activity_id": "act-backdate-b", "started_at": t_2m_ago.isoformat()},
        headers=auth_headers(token),
    )
    assert trim_res.status_code == 200, trim_res.text
    pulled = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    fin_3 = next(e for e in pulled["time_entries"] if e["id"] == "entry-fin-3")
    assert 58 <= fin_3["duration_seconds"] <= 62

    client.post("/api/timer/stop", headers=auth_headers(token))


def test_categories_endpoint_and_uni_mode_migration_round_trip():
    import json
    from datetime import datetime, timedelta, timezone

    client = TestClient(app)
    token = create_isolated_user("test_uni_migration_user")
    now = datetime.now(timezone.utc)

    # Seed two categories, one deleted category
    push_item(
        client,
        token,
        "category",
        {
            "id": "cat-z",
            "name": "Zweitkat",
            "color": "",
            "color_id": 2,
            "note": "",
            "sort_order": 5,
            "updated_at": now.isoformat(),
        },
    )
    push_item(
        client,
        token,
        "category",
        {
            "id": "cat-a",
            "name": "Alltag",
            "color": "",
            "color_id": 1,
            "note": "",
            "sort_order": 1,
            "updated_at": now.isoformat(),
        },
    )
    push_item(
        client,
        token,
        "category",
        {
            "id": "cat-del",
            "name": "Gelöscht",
            "color": "",
            "color_id": 0,
            "note": "",
            "sort_order": 0,
            "updated_at": now.isoformat(),
            "deleted_at": now.isoformat(),
        },
    )

    cats_res = client.get("/api/categories", headers=auth_headers(token))
    assert cats_res.status_code == 200, cats_res.text
    cats = cats_res.json()
    assert [c["id"] for c in cats] == ["cat-a", "cat-z"]

    # Seed Lernen, Vorlesung, Essen activities
    push_item(
        client,
        token,
        "activity",
        {"id": "act-lernen", "name": "Lernen", "color_id": 10, "sort_order": 0, "updated_at": now.isoformat()},
    )
    push_item(
        client,
        token,
        "activity",
        {"id": "act-vorlesung", "name": "Vorlesung", "color_id": 5, "sort_order": 1, "updated_at": now.isoformat()},
    )
    push_item(
        client,
        token,
        "activity",
        {"id": "act-essen", "name": "Essen", "color_id": 14, "sort_order": 2, "updated_at": now.isoformat()},
    )

    # Seed lecture tags linked to Lernen/Vorlesung, non-lecture tag linked to Essen, and an extra shared tag
    push_item(
        client,
        token,
        "record_tag",
        {
            "id": "tag-thermo",
            "name": "Thermo",
            "color": "#ef5350",
            "color_id": 0,
            "icon": "ic_thermo",
            "sort_order": 1,
            "archived": False,
            "activity_ids": ["act-lernen", "act-vorlesung"],
            "updated_at": now.isoformat(),
        },
    )
    push_item(
        client,
        token,
        "record_tag",
        {
            "id": "tag-get2",
            "name": "GET2",
            "color": "#42a5f5",
            "color_id": 5,
            "icon": "ic_bolt",
            "sort_order": 0,
            "archived": False,
            "activity_ids": ["act-lernen", "act-vorlesung"],
            "updated_at": now.isoformat(),
        },
    )
    push_item(
        client,
        token,
        "record_tag",
        {
            "id": "tag-eat-yt",
            "name": "Eat&Yt",
            "color_id": 15,
            "sort_order": 2,
            "archived": False,
            "activity_ids": ["act-essen"],
            "updated_at": now.isoformat(),
        },
    )
    push_item(
        client,
        token,
        "record_tag",
        {
            "id": "tag-extra",
            "name": "Fokus",
            "color_id": 3,
            "sort_order": 3,
            "archived": False,
            "activity_ids": ["act-essen"],
            "updated_at": now.isoformat(),
        },
    )

    t1 = now - timedelta(hours=5)
    t2 = now - timedelta(hours=4)
    t3 = now - timedelta(hours=3)
    t4 = now - timedelta(hours=2)

    # (a) Lernen + Thermo
    push_item(
        client,
        token,
        "time_entry",
        {
            "id": "ent-a",
            "activity_id": "act-lernen",
            "started_at": t1.isoformat(),
            "ended_at": t2.isoformat(),
            "duration_seconds": 3600,
            "tags": json.dumps([{"id": "tag-thermo", "value": None}]),
            "updated_at": t2.isoformat(),
        },
    )
    # (b) Vorlesung + GET2 + Extra tag (non-lecture tag linked to Essen)
    push_item(
        client,
        token,
        "time_entry",
        {
            "id": "ent-b",
            "activity_id": "act-vorlesung",
            "started_at": t2.isoformat(),
            "ended_at": t3.isoformat(),
            "duration_seconds": 3600,
            "tags": json.dumps([{"id": "tag-get2", "value": None}, {"id": "tag-extra", "value": None}]),
            "updated_at": t3.isoformat(),
        },
    )
    # (c) Untagged Lernen entry (must stay untouched)
    push_item(
        client,
        token,
        "time_entry",
        {
            "id": "ent-c",
            "activity_id": "act-lernen",
            "started_at": t3.isoformat(),
            "ended_at": t4.isoformat(),
            "duration_seconds": 3600,
            "tags": "",
            "updated_at": t4.isoformat(),
        },
    )
    # (d) Essen + Eat&Yt (must remain completely untouched)
    push_item(
        client,
        token,
        "time_entry",
        {
            "id": "ent-d",
            "activity_id": "act-essen",
            "started_at": (t4 + timedelta(minutes=10)).isoformat(),
            "ended_at": (t4 + timedelta(minutes=40)).isoformat(),
            "duration_seconds": 1800,
            "tags": json.dumps([{"id": "tag-eat-yt", "value": None}]),
            "updated_at": now.isoformat(),
        },
    )

    # 1) Dry run must preview accurately without mutating DB
    dry_res = client.post(
        "/api/migrate/uni-mode",
        json={"direction": "to_uni", "dry_run": True},
        headers=auth_headers(token),
    )
    assert dry_res.status_code == 200, dry_res.text
    dry_data = dry_res.json()
    assert dry_data["dry_run"] is True
    assert dry_data["entries_migrated"] == 2
    assert dry_data["entries_skipped_untagged"] == 1
    assert dry_data["lecture_names"] == ["GET2", "Thermo"]

    pull_before = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    assert not any(c["name"] == "Uni" for c in pull_before["categories"])
    assert any(a["id"] == "act-lernen" and not a["archived"] for a in pull_before["activities"])

    # 2) Execute to_uni migration
    mig_res = client.post(
        "/api/migrate/uni-mode",
        json={"direction": "to_uni", "dry_run": False},
        headers=auth_headers(token),
    )
    assert mig_res.status_code == 200, mig_res.text
    mig_data = mig_res.json()
    assert mig_data["dry_run"] is False
    assert mig_data["activities_created"] == 2
    assert mig_data["tags_created"] == 2
    assert mig_data["entries_migrated"] == 2
    assert mig_data["entries_skipped_untagged"] == 1
    assert mig_data["lecture_names"] == ["GET2", "Thermo"]

    pull_uni = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    cats_by_name = {c["name"]: c for c in pull_uni["categories"] if not c.get("deleted_at")}
    assert "Uni" in cats_by_name
    uni_cat_id = cats_by_name["Uni"]["id"]

    acts_by_name = {a["name"]: a for a in pull_uni["activities"]}
    assert acts_by_name["Lernen"]["archived"] is True
    assert acts_by_name["Vorlesung"]["archived"] is True
    assert acts_by_name["Essen"]["archived"] is False
    for lec in ("GET2", "Thermo"):
        assert lec in acts_by_name
        assert acts_by_name[lec]["archived"] is False
        assert uni_cat_id in json.loads(acts_by_name[lec]["category"])
    assert acts_by_name["Thermo"]["color"] == "#ef5350"
    assert acts_by_name["Thermo"]["icon"] == "ic_thermo"

    tags_by_name = {t["name"]: t for t in pull_uni["tags"]}
    assert tags_by_name["Thermo"]["archived"] is True
    assert tags_by_name["GET2"]["archived"] is True
    assert tags_by_name["Eat&Yt"]["archived"] is False
    assert set(tags_by_name["Lernen"]["activity_ids"]) == {
        acts_by_name["GET2"]["id"],
        acts_by_name["Thermo"]["id"],
    }
    assert tags_by_name["Lernen"]["archived"] is False
    assert tags_by_name["Vorlesung"]["archived"] is False

    entries_by_id = {e["id"]: e for e in pull_uni["time_entries"]}
    assert entries_by_id["ent-a"]["activity_id"] == acts_by_name["Thermo"]["id"]
    assert json.loads(entries_by_id["ent-a"]["tags"]) == [{"id": tags_by_name["Lernen"]["id"], "value": None}]
    assert entries_by_id["ent-b"]["activity_id"] == acts_by_name["GET2"]["id"]
    ent_b_tag_ids = [item["id"] for item in json.loads(entries_by_id["ent-b"]["tags"])]
    assert set(ent_b_tag_ids) == {tags_by_name["Vorlesung"]["id"], "tag-extra"}
    assert entries_by_id["ent-c"]["activity_id"] == "act-lernen"
    assert entries_by_id["ent-c"]["tags"] == ""
    assert entries_by_id["ent-d"]["activity_id"] == "act-essen"

    # 3) Idempotent second run must not create duplicates or re-migrate
    mig_again = client.post(
        "/api/migrate/uni-mode",
        json={"direction": "to_uni", "dry_run": False},
        headers=auth_headers(token),
    ).json()
    assert mig_again["activities_created"] == 0
    assert mig_again["activities_updated"] == 0
    assert mig_again["tags_created"] == 0
    assert mig_again["tags_updated"] == 0
    assert mig_again["entries_migrated"] == 0

    # 4) Add a new untagged entry tracked directly in Uni tab, then roll back to_tags
    push_item(
        client,
        token,
        "time_entry",
        {
            "id": "ent-uni-untagged",
            "activity_id": acts_by_name["Thermo"]["id"],
            "started_at": (now + timedelta(minutes=1)).isoformat(),
            "ended_at": (now + timedelta(minutes=31)).isoformat(),
            "duration_seconds": 1800,
            "tags": "",
            "updated_at": (now + timedelta(minutes=31)).isoformat(),
        },
    )

    rev_res = client.post(
        "/api/migrate/uni-mode",
        json={"direction": "to_tags", "dry_run": False},
        headers=auth_headers(token),
    )
    assert rev_res.status_code == 200, rev_res.text
    rev_data = rev_res.json()
    assert rev_data["direction"] == "to_tags"
    assert rev_data["entries_migrated"] == 3

    pull_rev = client.get("/api/sync/pull", headers=auth_headers(token)).json()
    acts_rev = {a["name"]: a for a in pull_rev["activities"]}
    tags_rev = {t["name"]: t for t in pull_rev["tags"]}
    entries_rev = {e["id"]: e for e in pull_rev["time_entries"]}

    assert acts_rev["Lernen"]["archived"] is False
    assert acts_rev["Vorlesung"]["archived"] is False
    assert acts_rev["Thermo"]["archived"] is True
    assert acts_rev["GET2"]["archived"] is True
    assert tags_rev["Thermo"]["archived"] is False
    assert tags_rev["GET2"]["archived"] is False
    assert tags_rev["Lernen"]["archived"] is True
    assert tags_rev["Vorlesung"]["archived"] is True
    assert set(tags_rev["Thermo"]["activity_ids"]) == {"act-lernen", "act-vorlesung"}

    assert entries_rev["ent-a"]["activity_id"] == "act-lernen"
    assert json.loads(entries_rev["ent-a"]["tags"]) == [{"id": "tag-thermo", "value": None}]
    assert entries_rev["ent-b"]["activity_id"] == "act-vorlesung"
    assert set(i["id"] for i in json.loads(entries_rev["ent-b"]["tags"])) == {"tag-extra", "tag-get2"}
    assert entries_rev["ent-uni-untagged"]["activity_id"] == "act-lernen"
    assert json.loads(entries_rev["ent-uni-untagged"]["tags"]) == [{"id": "tag-thermo", "value": None}]
    assert entries_rev["ent-d"]["activity_id"] == "act-essen"


def test_sync_app_config_push_pull_and_multiuser_isolation():
    from datetime import datetime, timedelta, timezone

    client = TestClient(app)
    token_a = create_isolated_user("test_app_config_user_a")
    token_b = create_isolated_user("test_app_config_user_b")

    now = datetime.now(timezone.utc)
    t_old = (now - timedelta(minutes=10)).isoformat()
    t_mid = (now - timedelta(minutes=5)).isoformat()
    t_new = now.isoformat()

    # User A pushes singleton app_settings + app_config_extras
    res_a = client.post(
        "/api/sync/push",
        json={
            "items": [
                {
                    "entity_type": "app_settings",
                    "data": {
                        "id": "default",
                        "prefs": {"vacation_mode": True, "dark_mode": 2},
                        "updated_at": t_mid,
                    },
                },
                {
                    "entity_type": "app_config_extras",
                    "data": {
                        "id": "default",
                        "favourite_colors": ["#ff0000"],
                        "updated_at": t_mid,
                    },
                },
            ]
        },
        headers=auth_headers(token_a),
    )
    assert res_a.status_code == 200, res_a.text
    assert res_a.json()["applied"] == 2
    assert res_a.json()["conflicts"] == []

    # User B pushes the same singleton id="default" with different data — must not collide
    res_b = client.post(
        "/api/sync/push",
        json={
            "items": [
                {
                    "entity_type": "app_settings",
                    "data": {
                        "id": "default",
                        "prefs": {"vacation_mode": False, "dark_mode": 1},
                        "updated_at": t_new,
                    },
                },
            ]
        },
        headers=auth_headers(token_b),
    )
    assert res_b.status_code == 200, res_b.text
    assert res_b.json()["applied"] == 1

    # Each user pulls only their own config
    pull_a = client.get("/api/sync/pull", headers=auth_headers(token_a)).json()
    assert len(pull_a["app_settings"]) == 1
    assert pull_a["app_settings"][0]["prefs"]["vacation_mode"] is True
    assert len(pull_a["app_config_extras"]) == 1
    assert pull_a["app_config_extras"][0]["favourite_colors"] == ["#ff0000"]

    pull_b = client.get("/api/sync/pull", headers=auth_headers(token_b)).json()
    assert len(pull_b["app_settings"]) == 1
    assert pull_b["app_settings"][0]["prefs"]["vacation_mode"] is False
    assert pull_b["app_config_extras"] == []

    # Older push on User A does not overwrite newer server state; newer push does
    res_stale = client.post(
        "/api/sync/push",
        json={
            "items": [
                {
                    "entity_type": "app_settings",
                    "data": {
                        "id": "default",
                        "prefs": {"vacation_mode": False},
                        "updated_at": t_old,
                    },
                }
            ]
        },
        headers=auth_headers(token_a),
    )
    assert res_stale.status_code == 200
    assert len(res_stale.json()["conflicts"]) == 1
    assert res_stale.json()["conflicts"][0]["resolution"] == "server_kept_newer"

    res_newer = client.post(
        "/api/sync/push",
        json={
            "items": [
                {
                    "entity_type": "app_settings",
                    "data": {
                        "id": "default",
                        "prefs": {"vacation_mode": False, "dark_mode": 0},
                        "updated_at": t_new,
                    },
                }
            ]
        },
        headers=auth_headers(token_a),
    )
    assert res_newer.status_code == 200
    assert res_newer.json()["applied"] == 1

    pull_a2 = client.get("/api/sync/pull", headers=auth_headers(token_a)).json()
    assert pull_a2["app_settings"][0]["prefs"]["vacation_mode"] is False
    assert pull_a2["app_settings"][0]["prefs"]["dark_mode"] == 0


def test_current_timer_reports_active_fixed_duration_entry():
    from datetime import timedelta
    from app.api import utcnow

    client = TestClient(app)
    token = create_isolated_user("fixed-duration-user")

    act = client.post(
        "/api/activities",
        json={"name": "Vorlesung Fest", "color": "", "color_id": 4, "icon": "diploma"},
        headers=auth_headers(token),
    ).json()

    now = utcnow()
    # Past entry only -> has_active_fixed_entry must be False
    past_res = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "fixed-past-1",
            "activity_id": act["id"],
            "started_at": (now - timedelta(hours=3)).isoformat(),
            "ended_at": (now - timedelta(hours=1, minutes=30)).isoformat(),
            "duration_seconds": 5400,
            "comment": "Vorlesung vorbei",
            "updated_at": now.isoformat(),
        },
    )
    assert past_res["applied"] == 1
    curr_past = client.get("/api/timer/current", headers=auth_headers(token)).json()
    assert curr_past["running"] is False
    assert curr_past["has_active_fixed_entry"] is False

    # Fixed-duration entry covering now (e.g. triggered Vorlesung for next 45m) -> True
    active_end = now + timedelta(minutes=45)
    act_res = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "fixed-active-1",
            "activity_id": act["id"],
            "started_at": (now - timedelta(minutes=45)).isoformat(),
            "ended_at": active_end.isoformat(),
            "duration_seconds": 5400,
            "comment": "Vorlesung aktiv",
            "updated_at": now.isoformat(),
        },
    )
    assert act_res["applied"] == 1
    curr_active = client.get("/api/timer/current", headers=auth_headers(token)).json()
    assert curr_active["running"] is False
    assert curr_active["has_active_fixed_entry"] is True
    assert curr_active["active_fixed_entry_ends_at"] is not None
    assert curr_active["fixed_entry"]["id"] == "fixed-active-1"


def test_patch_running_entry_to_future_end_and_update_tags():
    from datetime import timedelta
    from app.api import utcnow

    client = TestClient(app)
    token = create_isolated_user("dashboard-future-edit-user")

    act = client.post(
        "/api/activities",
        json={"name": "Vorlesung Dashboard", "color": "", "color_id": 4, "icon": "diploma"},
        headers=auth_headers(token),
    ).json()

    now = utcnow()
    # Push a running entry whose updated_at is 10s ahead of server utcnow() (simulating device clock skew)
    push_res = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "dash-run-1",
            "activity_id": act["id"],
            "started_at": (now - timedelta(minutes=20)).isoformat(),
            "ended_at": None,
            "duration_seconds": 0,
            "comment": "Thermo",
            "tags": "",
            "updated_at": (now + timedelta(seconds=10)).isoformat(),
        },
    )
    assert push_res["applied"] == 1

    # Dashboard edits running entry without updated_at -> sets future end + retroactive tag
    future_end = now + timedelta(minutes=70)
    patch_res = client.patch(
        "/api/time-entries/dash-run-1",
        json={
            "activity_id": act["id"],
            "started_at": (now - timedelta(minutes=20)).isoformat(),
            "ended_at": future_end.isoformat(),
            "duration_seconds": 5400,
            "comment": "Thermo Vorlesung",
            "tags": '[{"id":"tag-thermo","value":null}]',
        },
        headers=auth_headers(token),
    )
    assert patch_res.status_code == 200, patch_res.text
    patched = patch_res.json()
    assert patched["ended_at"] is not None
    assert patched["duration_seconds"] >= 5398
    assert patched["tags"] == '[{"id":"tag-thermo","value":null}]'

    curr = client.get("/api/timer/current", headers=auth_headers(token)).json()
    assert curr["running"] is False
    assert curr["has_active_fixed_entry"] is True
    assert curr["fixed_entry"]["id"] == "dash-run-1"
    assert curr["fixed_entry"]["tags"] == '[{"id":"tag-thermo","value":null}]'


def test_youtube_popup_backdate_switch_from_lernen_and_site_usage():
    from datetime import timedelta
    from app.api import utcnow

    client = TestClient(app)
    token = create_isolated_user("yt-popup-e2e-user")

    lernen = client.post(
        "/api/activities",
        json={"name": "Lernen", "color": "", "color_id": 1, "icon": "book"},
        headers=auth_headers(token),
    ).json()
    # Archived duplicate "YouTube" must NOT beat the active "YouTube" activity
    client.post(
        "/api/activities",
        json={"name": "YouTube", "color": "", "color_id": 0, "icon": "tv", "archived": True},
        headers=auth_headers(token),
    )
    yt_active = client.post(
        "/api/activities",
        json={"name": "YouTube", "color": "", "color_id": 14, "icon": "tv", "archived": False},
        headers=auth_headers(token),
    ).json()

    now = utcnow()
    t_learn_start = (now - timedelta(minutes=60)).isoformat()
    t_yt_switch = (now - timedelta(minutes=5)).isoformat()

    start_lernen = client.post(
        "/api/timer/start",
        json={"activity_id": lernen["id"], "started_at": t_learn_start},
        headers=auth_headers(token),
    )
    assert start_lernen.status_code == 200, start_lernen.text

    # Log YouTube Video + YouTube Shorts usage heartbeats
    today_str = now.date().isoformat()
    hb = client.post(
        "/api/site-usage/heartbeat",
        json={
            "items": [
                {"site": "youtube_video", "usage_date": today_str, "device_id": "laptop-ff", "delta_seconds": 210},
                {"site": "youtube_shorts", "usage_date": today_str, "device_id": "laptop-ff", "delta_seconds": 90},
            ]
        },
        headers=auth_headers(token),
    )
    assert hb.status_code == 200, hb.text
    usage = client.get(f"/api/site-usage/today?site=youtube&date={today_str}", headers=auth_headers(token)).json()
    assert usage["total_seconds"] == 300
    assert usage["breakdown"]["youtube_video"] == 210
    assert usage["breakdown"]["youtube_shorts"] == 90

    # Accept YT popup at -5m -> Lernen stops at -5m (55m) & active YouTube starts at -5m
    sw = client.post(
        "/api/timer/start",
        json={"activity_name": "YouTube", "started_at": t_yt_switch},
        headers=auth_headers(token),
    )
    assert sw.status_code == 200, sw.text
    sw_data = sw.json()
    assert sw_data["running"] is True
    assert sw_data["entry"]["activity_id"] == yt_active["id"]

    entries = client.get("/api/time-entries", headers=auth_headers(token)).json()
    stopped_lernen = next(e for e in entries if e["activity_id"] == lernen["id"])
    assert stopped_lernen["ended_at"] is not None
    assert 3295 <= stopped_lernen["duration_seconds"] <= 3305


def test_sync_push_ignores_stale_running_update_and_closes_superseded_running():
    from datetime import timedelta
    from app.api import utcnow

    client = TestClient(app)
    token = create_isolated_user("stale-running-update-user")

    act_a = client.post(
        "/api/activities",
        json={"name": "Lernen", "color": "", "color_id": 1, "icon": "book"},
        headers=auth_headers(token),
    ).json()
    act_b = client.post(
        "/api/activities",
        json={"name": "Pause", "color": "", "color_id": 2, "icon": "coffee"},
        headers=auth_headers(token),
    ).json()

    now = utcnow()
    t_start_old = (now - timedelta(minutes=50)).isoformat()
    t_mid_start = (now - timedelta(minutes=20)).isoformat()
    t_mid_end = (now - timedelta(minutes=10)).isoformat()

    # 1. Device A pushes an open running timer
    r1 = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "run-old-1",
            "activity_id": act_a["id"],
            "started_at": t_start_old,
            "ended_at": None,
            "duration_seconds": 0,
            "updated_at": (now - timedelta(minutes=49)).isoformat(),
        },
    )
    assert r1["applied"] == 1

    # 2. Device B pushes a newer finished entry (multitasking off by default)
    r2 = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "fin-newer-1",
            "activity_id": act_b["id"],
            "started_at": t_mid_start,
            "ended_at": t_mid_end,
            "duration_seconds": 600,
            "updated_at": (now - timedelta(minutes=9)).isoformat(),
        },
    )
    assert r2["applied"] == 1

    entries_after_fin = {
        e["id"]: e for e in client.get("/api/time-entries", headers=auth_headers(token)).json()
    }
    assert entries_after_fin["run-old-1"]["ended_at"] is not None

    # 3. Stale/offline Device A re-pushes run-old-1 as still running with a newer updated_at
    r3 = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "run-old-1",
            "activity_id": act_a["id"],
            "started_at": t_start_old,
            "ended_at": None,
            "duration_seconds": 0,
            "updated_at": now.isoformat(),
        },
    )
    assert any(
        c["id"] == "run-old-1" and c["resolution"] == "stale_running_ignored"
        for c in r3["conflicts"]
    )
    entries_after_stale = {
        e["id"]: e for e in client.get("/api/time-entries", headers=auth_headers(token)).json()
    }
    assert entries_after_stale["run-old-1"]["ended_at"] is not None
    assert client.get("/api/timer/current", headers=auth_headers(token)).json()["running"] is False


def test_sync_pull_includes_active_running_entries_snapshot():
    from datetime import timedelta
    from app.api import utcnow

    client = TestClient(app)
    token = create_isolated_user("pull-active-snapshot-user")

    act = client.post(
        "/api/activities",
        json={"name": "Tinkering", "color": "", "color_id": 3, "icon": "wrench"},
        headers=auth_headers(token),
    ).json()

    now = utcnow()
    r1 = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "run-snap-1",
            "activity_id": act["id"],
            "started_at": (now - timedelta(minutes=15)).isoformat(),
            "ended_at": None,
            "duration_seconds": 0,
            "updated_at": (now - timedelta(minutes=14)).isoformat(),
        },
    )
    assert r1["applied"] == 1

    # Incremental pull after updated_at still includes active_running_entries snapshot
    pull_inc = client.get(
        "/api/sync/pull",
        params={"since": (now - timedelta(minutes=1)).isoformat()},
        headers=auth_headers(token),
    ).json()
    assert [e["id"] for e in pull_inc["active_running_entries"]] == ["run-snap-1"]

    # After stopping on server, active_running_entries becomes empty
    stop_res = client.post(
        "/api/timer/stop",
        json={"activity_id": act["id"]},
        headers=auth_headers(token),
    )
    assert stop_res.status_code == 200
    pull_after_stop = client.get(
        "/api/sync/pull",
        params={"since": now.isoformat()},
        headers=auth_headers(token),
    ).json()
    assert pull_after_stop["active_running_entries"] == []


def test_sync_pull_reports_client_outdated_from_android_latest_meta(tmp_path):
    import json
    from app.config import Config

    meta_file = tmp_path / "android_latest.json"
    meta_file.write_text(
        json.dumps(
            {
                "versionName": "1.62.9",
                "versionCode": 165,
                "apkUrl": "https://updates.ts.piusdischinger.com/android/timetracker/timetracker-1.62.9-release.apk",
            }
        ),
        encoding="utf-8",
    )

    client = TestClient(app)
    token = create_isolated_user("compat-meta-user")
    orig_meta_file = Config.ANDROID_LATEST_META_FILE
    Config.ANDROID_LATEST_META_FILE = str(meta_file)
    try:
        old_headers = {
            **auth_headers(token),
            "X-Client-Platform": "android",
            "X-Client-Version-Code": "161",
            "X-Sync-Protocol-Version": "2",
        }
        res_old = client.get("/api/sync/pull", headers=old_headers)
        assert res_old.status_code == 200, res_old.text
        assert res_old.headers["X-Client-Outdated"] == "true"
        assert res_old.headers["X-Update-Required"] == "false"
        compat_old = res_old.json()["client_compatibility"]
        assert compat_old["client_outdated"] is True
        assert compat_old["update_required"] is False
        assert compat_old["latest_android_version_code"] == 165
        assert compat_old["latest_android_version_name"] == "1.62.9"

        cur_headers = {
            **auth_headers(token),
            "X-Client-Platform": "android",
            "X-Client-Version-Code": "165",
            "X-Sync-Protocol-Version": "2",
        }
        res_cur = client.get("/api/sync/pull", headers=cur_headers)
        assert res_cur.status_code == 200, res_cur.text
        assert res_cur.headers["X-Client-Outdated"] == "false"
        assert res_cur.headers["X-Update-Required"] == "false"
        compat_cur = res_cur.json()["client_compatibility"]
        assert compat_cur["client_outdated"] is False
        assert compat_cur["update_required"] is False

        version_res = client.get("/api/version", headers=old_headers)
        assert version_res.status_code == 200
        assert version_res.json()["client_outdated"] is True
    finally:
        Config.ANDROID_LATEST_META_FILE = orig_meta_file


def test_sync_push_blocks_writes_when_update_required():
    from app.api import utcnow
    from app.config import Config

    client = TestClient(app)
    token = create_isolated_user("compat-block-user")
    orig_min_proto = Config.MIN_SYNC_PROTOCOL_VERSION
    Config.MIN_SYNC_PROTOCOL_VERSION = 3
    try:
        headers = {
            **auth_headers(token),
            "X-Client-Platform": "android",
            "X-Client-Version-Code": "161",
            "X-Sync-Protocol-Version": "2",
        }
        push_res = client.post(
            "/api/sync/push",
            json={
                "items": [
                    {
                        "entity_type": "activity",
                        "data": {
                            "id": "blocked-act-1",
                            "name": "ShouldNotBeApplied",
                            "color": "",
                            "color_id": 1,
                            "icon": "book",
                            "updated_at": utcnow().isoformat(),
                        },
                    }
                ]
            },
            headers=headers,
        )
        assert push_res.status_code == 200, push_res.text
        assert push_res.headers["X-Client-Outdated"] == "true"
        assert push_res.headers["X-Update-Required"] == "true"
        body = push_res.json()
        assert body["applied"] == 0
        assert body["client_compatibility"]["update_required"] is True

        acts = client.get("/api/activities", headers=auth_headers(token)).json()
        assert not any(a["id"] == "blocked-act-1" for a in acts)
    finally:
        Config.MIN_SYNC_PROTOCOL_VERSION = orig_min_proto


def test_show_comment_input_preference_sync_and_timer_current():
    client = TestClient(app)
    token = create_isolated_user("comment-pref-user")
    headers = auth_headers(token)

    cur_default = client.get("/api/timer/current", headers=headers)
    assert cur_default.status_code == 200
    assert cur_default.json()["show_comment_input"] is False

    patch_on = client.patch(
        "/api/app-settings/prefs",
        json={"prefs": {"showCommentInput": True}},
        headers=headers,
    )
    assert patch_on.status_code == 200, patch_on.text
    assert patch_on.json()["prefs"]["showCommentInput"] is True

    cur_on = client.get("/api/timer/current", headers=headers)
    assert cur_on.status_code == 200
    assert cur_on.json()["show_comment_input"] is True

    pull_on = client.get("/api/sync/pull", headers=headers)
    assert pull_on.status_code == 200
    app_settings = pull_on.json()["app_settings"]
    assert any(s.get("id") == "default" and s.get("prefs", {}).get("showCommentInput") is True for s in app_settings)

    patch_off = client.patch(
        "/api/app-settings/prefs",
        json={"prefs": {"showCommentInput": False}},
        headers=headers,
    )
    assert patch_off.status_code == 200
    assert client.get("/api/timer/current", headers=headers).json()["show_comment_input"] is False


def test_sync_push_accepts_running_timer_with_future_fixed_entry_and_clock_skew():
    from datetime import timedelta
    from app.api import utcnow

    client = TestClient(app)
    token = create_isolated_user("future-fixed-and-skew-user")
    headers = auth_headers(token)

    act = client.post(
        "/api/activities",
        json={"name": "Messt", "color": "", "color_id": 2, "icon": "school"},
        headers=headers,
    ).json()
    act_social = client.post(
        "/api/activities",
        json={"name": "Social", "color": "", "color_id": 3, "icon": "chat"},
        headers=headers,
    ).json()

    now = utcnow()
    # 1. Existing future-ending fixed lecture (now - 15m .. now + 75m) must NOT block a running timer at now
    r_fixed = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "fixed-lec-1",
            "activity_id": act["id"],
            "started_at": (now - timedelta(minutes=15)).isoformat(),
            "ended_at": (now + timedelta(minutes=75)).isoformat(),
            "duration_seconds": 5400,
            "updated_at": now.isoformat(),
        },
    )
    assert r_fixed["applied"] == 1

    # 2. Previous finished entry ending 2 seconds ahead of server clock (clock skew <= 5s)
    r_skew_fin = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "skew-fin-1",
            "activity_id": act_social["id"],
            "started_at": (now - timedelta(minutes=10)).isoformat(),
            "ended_at": (now + timedelta(seconds=2)).isoformat(),
            "duration_seconds": 602,
            "updated_at": now.isoformat(),
        },
    )
    assert r_skew_fin["applied"] == 1

    # 3. Pushing a newly started running timer at now must succeed (NOT stale_running_ignored)
    r_run = push_item(
        client,
        token,
        "time_entry",
        {
            "id": "run-new-after-skew",
            "activity_id": act_social["id"],
            "started_at": now.isoformat(),
            "ended_at": None,
            "duration_seconds": 0,
            "updated_at": now.isoformat(),
        },
    )
    assert r_run["applied"] == 1
    assert not any(c.get("resolution") == "stale_running_ignored" for c in r_run["conflicts"])
    curr = client.get("/api/timer/current", headers=headers).json()
    assert curr["running"] is True
    assert curr["entry"]["id"] == "run-new-after-skew"


def test_timer_start_literal_colon_activity_name():
    client = TestClient(app)
    token = create_isolated_user("timer-start-literal-colon")
    headers = auth_headers(token)

    literal = client.post(
        "/api/activities",
        json={"name": "sport:lifting", "color": "#4CAF50", "color_id": 1, "icon": "dumbbell"},
        headers=headers,
    ).json()
    client.post(
        "/api/activities",
        json={"name": "Sport", "color": "#2196F3", "color_id": 2, "icon": "run"},
        headers=headers,
    )

    resp = client.post(
        "/api/timer/start",
        json={"activity_name": "sport:lifting"},
        headers=headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["running"] is True
    assert body["entry"]["activity"]["id"] == literal["id"]
    assert body["entry"]["activity"]["name"] == "sport:lifting"


def test_timer_start_colon_shorthand_resolves_activity_and_tag():
    import json
    from app.api import utcnow

    client = TestClient(app)
    token = create_isolated_user("timer-start-colon-tag")
    headers = auth_headers(token)

    sport = client.post(
        "/api/activities",
        json={"name": "Sport", "color": "#4CAF50", "color_id": 1, "icon": "dumbbell"},
        headers=headers,
    ).json()
    r_tag = push_item(
        client,
        token,
        "record_tag",
        {
            "id": "tag-lifting-1",
            "name": "lifting",
            "color": "#FF9800",
            "archived": False,
            "updated_at": utcnow().isoformat(),
        },
    )
    assert r_tag["applied"] == 1

    resp = client.post(
        "/api/timer/start",
        json={"activity_name": "sport:lifting"},
        headers=headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["running"] is True
    assert body["entry"]["activity"]["id"] == sport["id"]
    assert json.loads(body["entry"]["tags"]) == [{"id": "tag-lifting-1", "value": None}]


def test_timer_start_if_not_running_and_conditional_stop_edge_cases():
    import json
    from app.api import utcnow

    client = TestClient(app)
    token = create_isolated_user("timer-haos-edge-cases")
    headers = auth_headers(token)

    sport = client.post(
        "/api/activities",
        json={"name": "Sport", "color": "#4CAF50", "color_id": 1, "icon": "dumbbell"},
        headers=headers,
    ).json()
    shower = client.post(
        "/api/activities",
        json={"name": "Duschen", "color": "#2196F3", "color_id": 2, "icon": "shower"},
        headers=headers,
    ).json()
    r_tag = push_item(
        client,
        token,
        "record_tag",
        {
            "id": "tag-lifting-edge",
            "name": "lifting",
            "color": "#FF9800",
            "archived": False,
            "updated_at": utcnow().isoformat(),
        },
    )
    assert r_tag["applied"] == 1

    # 1. Start sport:lifting
    first = client.post(
        "/api/timer/start",
        json={"activity_name": "sport:lifting", "if_not_running": True},
        headers=headers,
    ).json()
    assert first["running"] is True
    assert first.get("already_running") is None
    first_id = first["entry"]["id"]
    first_started_at = first["entry"]["started_at"]

    # 2. Starting sport:lifting again with if_not_running=True keeps exact same entry
    second = client.post(
        "/api/timer/start",
        json={"activity_name": "sport:lifting", "if_not_running": True},
        headers=headers,
    ).json()
    assert second["running"] is True
    assert second["already_running"] is True
    assert second["entry"]["id"] == first_id
    assert second["entry"]["started_at"] == first_started_at

    # 3. Running "Sport" WITHOUT tag lifting switches cleanly when if_not_running=True
    sport_no_tag = client.post(
        "/api/timer/start",
        json={"activity_id": sport["id"]},
        headers=headers,
    ).json()
    switched = client.post(
        "/api/timer/start",
        json={"activity_name": "sport:lifting", "if_not_running": True},
        headers=headers,
    ).json()
    assert switched["running"] is True
    assert switched.get("already_running") is None
    assert switched["entry"]["id"] != sport_no_tag["entry"]["id"]
    assert json.loads(switched["entry"]["tags"]) == [{"id": "tag-lifting-edge", "value": None}]

    # 4. Conditional stop stops sport:lifting when it is the active entry
    stopped = client.post(
        "/api/timer/stop",
        json={"activity_name": "sport:lifting"},
        headers=headers,
    ).json()
    assert stopped["running"] is False
    assert stopped["stopped"]["id"] == switched["entry"]["id"]

    # 5. Conditional stop for sport:lifting leaves "Duschen" running untouched
    duschen_run = client.post(
        "/api/timer/start",
        json={"activity_id": shower["id"]},
        headers=headers,
    ).json()
    skipped = client.post(
        "/api/timer/stop",
        json={"activity_name": "sport:lifting"},
        headers=headers,
    ).json()
    assert skipped["running"] is True
    assert skipped["stopped"] is None
    assert skipped["skipped_different_activity"] is True
    curr = client.get("/api/timer/current", headers=headers).json()
    assert curr["running"] is True
    assert curr["entry"]["id"] == duschen_run["entry"]["id"]







