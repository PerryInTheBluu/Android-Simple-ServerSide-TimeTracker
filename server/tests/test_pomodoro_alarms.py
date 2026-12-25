"""Tests for server-side alarms, Pomodoro cycles, presence WebSocket, and scheduler."""
import os
import tempfile
from datetime import datetime, timedelta, timezone

os.environ.setdefault("DATABASE_URL", "sqlite://")
os.environ.setdefault("SECRET_KEY_FILE", os.path.join(tempfile.mkdtemp(), "secret.key"))

from fastapi.testclient import TestClient  # noqa: E402

from app.db import Alarm, Base, PomodoroCycle, SessionLocal, User, engine, new_id, utcnow  # noqa: E402
from app.main import app  # noqa: E402
from app.scheduler import ALARM_RING_SECONDS, check_due_alarms_and_pomodoro  # noqa: E402
from app.security import create_api_token, hash_password  # noqa: E402


def _make_user(username: str) -> str:
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.username == username).first()
        if user is None:
            user = User(id=new_id(), username=username, password_hash=hash_password("password123"))
            db.add(user)
            db.commit()
            db.refresh(user)
        return create_api_token(db, user.id, name="test-pomodoro-alarms")
    finally:
        db.close()


def _headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def test_alarm_crud_snooze_scheduler_and_dismiss():
    client = TestClient(app)
    token = _make_user("alarm-crud-user")
    headers = _headers(token)

    now = utcnow()
    fire_at = (now + timedelta(minutes=10)).isoformat()

    # Create
    created = client.post(
        "/api/alarms",
        json={"fire_at": fire_at, "label": "Pause Bib", "bib_mode": True},
        headers=headers,
    )
    assert created.status_code == 200, created.text
    alarm = created.json()
    alarm_id = alarm["id"]
    assert alarm["label"] == "Pause Bib"
    assert alarm["status"] == "scheduled"
    assert alarm["bib_mode"] is True
    assert alarm["snooze_count"] == 0

    # List
    listed = client.get("/api/alarms", headers=headers).json()
    assert any(a["id"] == alarm_id for a in listed)

    # Patch
    patched = client.patch(
        f"/api/alarms/{alarm_id}",
        json={"label": "Wecker Bib", "bib_mode": False},
        headers=headers,
    ).json()
    assert patched["label"] == "Wecker Bib"
    assert patched["bib_mode"] is False

    # Scheduler fires alarm when due
    db = SessionLocal()
    try:
        events = check_due_alarms_and_pomodoro(db, now=now + timedelta(minutes=11))
    finally:
        db.close()
    fired_events = [p for _, p in events if p.get("event") == "alarm_fired" and p["data"]["id"] == alarm_id]
    assert len(fired_events) == 1
    assert fired_events[0]["ring_seconds"] == ALARM_RING_SECONDS
    assert fired_events[0]["bib_mode"] is False
    assert fired_events[0]["data"]["status"] == "firing"
    assert fired_events[0]["data"]["ring_until"] is not None

    # Repeatable snooze +5m
    s1 = client.post(f"/api/alarms/{alarm_id}/snooze", json={"minutes": 5}, headers=headers).json()
    assert s1["status"] == "snoozed"
    assert s1["snooze_count"] == 1
    assert s1["fired_at"] is None
    assert s1["ring_until"] is None

    s2 = client.post(f"/api/alarms/{alarm_id}/snooze", json={"minutes": 5}, headers=headers).json()
    assert s2["status"] == "snoozed"
    assert s2["snooze_count"] == 2

    # Dismiss
    dis = client.post(f"/api/alarms/{alarm_id}/dismiss", headers=headers).json()
    assert dis["status"] == "dismissed"
    assert dis["enabled"] is False

    # Soft-delete
    deleted = client.delete(f"/api/alarms/{alarm_id}", headers=headers)
    assert deleted.status_code == 200
    assert all(a["id"] != alarm_id for a in client.get("/api/alarms", headers=headers).json())


def test_pomodoro_lifecycle_scheduler_and_consecutive_streak():
    client = TestClient(app)
    token = _make_user("pomodoro-lifecycle-user")
    headers = _headers(token)

    # Create Study and Pause activities
    study = client.post(
        "/api/activities",
        json={"name": "Mathe", "color": "#2196F3", "color_id": 1, "icon": "book"},
        headers=headers,
    ).json()
    pause = client.post(
        "/api/activities",
        json={"name": "Pause", "color": "#4CAF50", "color_id": 2, "icon": "coffee"},
        headers=headers,
    ).json()

    # Configure Pomodoro
    cfg = client.post(
        "/api/pomodoro/config",
        json={"work_min": 25, "break_min": 5, "auto_alternate": True, "bib_mode": True},
        headers=headers,
    ).json()
    assert cfg["work_min"] == 25
    assert cfg["break_min"] == 5
    assert cfg["auto_alternate"] is True
    assert client.get("/api/pomodoro/config", headers=headers).json() == cfg

    # Backwards compatibility: pomodoro_minutes synced in app-settings prefs
    prefs = client.get("/api/app-settings/prefs", headers=headers).json()["prefs"]
    assert prefs["pomodoro_minutes"] == 25

    # Start Study timer, then start Pomodoro cycle
    client.post("/api/timer/start", json={"activity_id": study["id"]}, headers=headers)
    c1 = client.post("/api/pomodoro/start", headers=headers).json()
    assert c1["phase"] == "work"
    assert c1["activity_id"] == study["id"]

    # Scheduler marks work phase as awaiting_confirm after expiry
    work_end = datetime.fromisoformat(c1["phase_ends_at"])
    db = SessionLocal()
    try:
        events = check_due_alarms_and_pomodoro(db, now=work_end + timedelta(seconds=5))
    finally:
        db.close()
    phase_events = [
        p for _, p in events
        if p.get("event") == "pomodoro_phase_changed" and p["data"]["id"] == c1["id"]
    ]
    assert len(phase_events) == 1
    assert phase_events[0]["expired_phase"] == "work"
    assert phase_events[0]["data"]["phase"] == "awaiting_confirm"

    # Next -> break (switches running timer to Pause)
    nxt = client.post("/api/pomodoro/next", json={"switch_activity": True}, headers=headers).json()
    assert nxt["completed_cycle"] is None
    assert nxt["current_cycle"]["phase"] == "break"
    curr_timer = client.get("/api/timer/current", headers=headers).json()
    assert curr_timer["running"] is True
    assert curr_timer["entry"]["activity"]["id"] == pause["id"]

    # Extend break by 5 min
    ext = client.post("/api/pomodoro/extend-break", json={"minutes": 5}, headers=headers).json()
    assert ext["extra_break_min"] == 5
    assert datetime.fromisoformat(ext["phase_ends_at"]) > datetime.fromisoformat(nxt["current_cycle"]["phase_ends_at"])

    # Next -> completes cycle 1 and auto-starts cycle 2 (restarts Study)
    nxt2 = client.post("/api/pomodoro/next", json={"switch_activity": True}, headers=headers).json()
    assert nxt2["completed_cycle"]["phase"] == "completed"
    assert nxt2["completed_cycle"]["aborted"] is False
    assert nxt2["current_cycle"]["phase"] == "work"
    curr_timer2 = client.get("/api/timer/current", headers=headers).json()
    assert curr_timer2["entry"]["activity"]["id"] == study["id"]

    stats1 = client.get("/api/pomodoro/stats", headers=headers).json()
    assert stats1["consecutive_cycles"] == 1
    assert stats1["total_completed_today"] == 1
    assert stats1["total_aborted_today"] == 0

    # Complete cycle 2 (disable auto_alternate first)
    client.post("/api/pomodoro/config", json={"auto_alternate": False}, headers=headers)
    client.post("/api/pomodoro/next", json={"switch_activity": False}, headers=headers)
    nxt3 = client.post("/api/pomodoro/next", json={"switch_activity": False}, headers=headers).json()
    assert nxt3["completed_cycle"]["phase"] == "completed"
    assert nxt3["current_cycle"] is None

    stats2 = client.get("/api/pomodoro/stats", headers=headers).json()
    assert stats2["consecutive_cycles"] == 2
    assert stats2["total_completed_today"] == 2

    # Abort a cycle -> resets consecutive streak to 0
    client.post("/api/pomodoro/start", headers=headers)
    stopped = client.post("/api/pomodoro/stop", headers=headers).json()
    assert stopped["stopped"]["phase"] == "aborted"
    assert stopped["stopped"]["aborted"] is True

    stats3 = client.get("/api/pomodoro/stats", headers=headers).json()
    assert stats3["consecutive_cycles"] == 0
    assert stats3["total_completed_today"] == 2
    assert stats3["total_aborted_today"] == 1


def test_websocket_device_presence():
    client = TestClient(app)
    token = _make_user("ws-presence-user")

    with client.websocket_connect(f"/api/ws?token={token}&device=laptop") as ws:
        msg = ws.receive_json()
        assert msg["event"] == "connected"
        assert msg["device"] == "laptop"
        assert "laptop" in msg["connected_devices"]
