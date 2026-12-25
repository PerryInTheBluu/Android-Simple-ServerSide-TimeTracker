"""Background scheduler checking due alarms and Pomodoro phase transitions."""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy.orm import Session

from app.db import Alarm, PomodoroCycle, SessionLocal, utcnow

logger = logging.getLogger(__name__)

ALARM_RING_SECONDS = 15 * 60
SCHEDULER_INTERVAL_SECONDS = 30


def _iso(value: Optional[datetime]) -> Optional[str]:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.isoformat()


def _aware(value: Optional[datetime]) -> Optional[datetime]:
    if value is None:
        return None
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def alarm_payload(a: Alarm) -> dict:
    return {
        "id": a.id,
        "label": a.label,
        "fire_at": _iso(a.fire_at),
        "enabled": a.enabled,
        "bib_mode": a.bib_mode,
        "status": a.status,
        "snooze_count": a.snooze_count,
        "fired_at": _iso(a.fired_at),
        "ring_until": _iso(a.ring_until),
        "created_at": _iso(a.created_at),
        "updated_at": _iso(a.updated_at),
    }


def cycle_payload(c: PomodoroCycle) -> dict:
    return {
        "id": c.id,
        "started_at": _iso(c.started_at),
        "ended_at": _iso(c.ended_at),
        "work_min": c.work_min,
        "break_min": c.break_min,
        "phase": c.phase,
        "phase_started_at": _iso(c.phase_started_at),
        "phase_ends_at": _iso(c.phase_ends_at),
        "extra_break_min": c.extra_break_min,
        "aborted": c.aborted,
        "activity_id": c.activity_id,
        "created_at": _iso(c.created_at),
        "updated_at": _iso(c.updated_at),
    }


def check_due_alarms_and_pomodoro(
    db: Session,
    now: Optional[datetime] = None,
) -> list[tuple[str, dict]]:
    """Mark due alarms as firing and expired Pomodoro phases as awaiting_confirm.

    Returns a list of ``(user_id, ws_event_payload)`` tuples to broadcast.
    """
    current = _aware(now or utcnow())
    assert current is not None
    events: list[tuple[str, dict]] = []
    dirty = False

    due_alarms = (
        db.query(Alarm)
        .filter(
            Alarm.deleted_at.is_(None),
            Alarm.enabled.is_(True),
            Alarm.status.in_(("scheduled", "snoozed")),
            Alarm.fire_at <= current,
        )
        .all()
    )
    for alarm in due_alarms:
        alarm.status = "firing"
        alarm.fired_at = current
        alarm.ring_until = current + timedelta(seconds=ALARM_RING_SECONDS)
        alarm.updated_at = current
        dirty = True
        events.append((
            alarm.user_id,
            {
                "event": "alarm_fired",
                "data": alarm_payload(alarm),
                "ring_seconds": ALARM_RING_SECONDS,
                "bib_mode": alarm.bib_mode,
            },
        ))

    due_cycles = (
        db.query(PomodoroCycle)
        .filter(
            PomodoroCycle.phase.in_(("work", "break")),
            PomodoroCycle.phase_ends_at <= current,
        )
        .all()
    )
    for cycle in due_cycles:
        prev_phase = cycle.phase
        cycle.phase = "awaiting_confirm"
        cycle.updated_at = current
        dirty = True
        events.append((
            cycle.user_id,
            {
                "event": "pomodoro_phase_changed",
                "data": cycle_payload(cycle),
                "expired_phase": prev_phase,
            },
        ))

    if dirty:
        db.commit()
    return events


async def run_scheduler_loop(manager, interval_seconds: int = SCHEDULER_INTERVAL_SECONDS) -> None:
    """Periodic asyncio loop running every ``interval_seconds``."""
    logger.info("Starting alarm/pomodoro scheduler (interval=%ss)", interval_seconds)
    while True:
        try:
            await asyncio.sleep(interval_seconds)
            db = SessionLocal()
            try:
                events = check_due_alarms_and_pomodoro(db)
            finally:
                db.close()
            for user_id, payload in events:
                await manager.broadcast_to_user(user_id, payload)
        except asyncio.CancelledError:
            logger.info("Alarm/pomodoro scheduler stopped")
            raise
        except Exception:
            logger.exception("Error in alarm/pomodoro scheduler tick")
