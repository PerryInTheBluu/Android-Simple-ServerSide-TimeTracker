"""API routes for the time tracker server."""
import csv
import difflib
import io
import json
import os
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import (
    APIRouter,
    Body,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import Config
from app.db import (
    Activity,
    Alarm,
    ConflictLog,
    Goal,
    PomodoroCycle,
    SessionLocal,
    SiteUsageDaily,
    SyncCategory,
    SyncAppConfig,
    SyncLog,
    SyncTag,
    SyncTimetable,
    TimeEntry,
    User,
    new_id,
    utcnow,
)
from app.events import manager
from app.scheduler import alarm_payload, cycle_payload
from app.mqtt import (
    MQTT_TOPIC_PREFIX,
    get_ha_device_info,
    get_ha_discovery_payloads,
    publish_discovery_and_state,
)
from app.security import (
    authenticate_token,
    create_api_token,
    create_refresh_token,
    get_db,
    hash_password,
    require_user,
    token_hash,
    verify_password,
)

api_router = APIRouter()


def iso(value: Optional[datetime]) -> Optional[str]:
    if value is None:
        return None
    return value.isoformat()

def _aware(value):
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def parse_dt(value: str) -> datetime:
    try:
        return datetime.fromisoformat(value)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid datetime: {value}") from exc


_ANDROID_META_CACHE: dict[str, object] = {"path": None, "mtime": None, "value": None}


def _parse_int_header(raw: Optional[str], default: int) -> int:
    if raw is None:
        return default
    try:
        return int(str(raw).strip())
    except (TypeError, ValueError):
        return default


def _load_latest_android_meta() -> tuple[int, str, str]:
    default_code = int(Config.LATEST_ANDROID_VERSION_CODE or 0)
    default_name = str(Config.LATEST_ANDROID_VERSION_NAME or "")
    default_url = str(Config.ANDROID_UPDATE_URL or "")
    meta_path = Config.ANDROID_LATEST_META_FILE
    if not meta_path or not os.path.isfile(meta_path):
        return default_code, default_name, default_url

    try:
        mtime = os.path.getmtime(meta_path)
        if (
            _ANDROID_META_CACHE["path"] == meta_path
            and _ANDROID_META_CACHE["mtime"] == mtime
            and _ANDROID_META_CACHE["value"] is not None
        ):
            return _ANDROID_META_CACHE["value"]  # type: ignore[return-value]

        with open(meta_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return default_code, default_name, default_url

        try:
            code = int(data.get("versionCode") or default_code)
        except (TypeError, ValueError):
            code = default_code
        name = str(data.get("versionName") or default_name).strip()
        url = str(data.get("updateUrl") or default_url).strip()
        value = (code, name, url)
        _ANDROID_META_CACHE["path"] = meta_path
        _ANDROID_META_CACHE["mtime"] = mtime
        _ANDROID_META_CACHE["value"] = value
        return value
    except Exception:
        return default_code, default_name, default_url


def _build_client_compatibility(request: Request) -> dict:
    platform = (request.headers.get("x-client-platform") or "").strip().lower()
    raw_version_code = request.headers.get("x-client-version-code")
    raw_protocol = request.headers.get("x-sync-protocol-version")

    client_version_code = _parse_int_header(raw_version_code, 0)
    client_protocol = _parse_int_header(raw_protocol, 1)

    min_protocol = int(Config.MIN_SYNC_PROTOCOL_VERSION or 1)
    min_android_code = int(Config.MIN_ANDROID_VERSION_CODE or 0)
    latest_code, latest_name, update_url = _load_latest_android_meta()

    # Older clients omit X-Sync-Protocol-Version and speak protocol v1; when
    # min_sync_protocol_version stays 1 they continue syncing normally, while
    # bumping MIN_SYNC_PROTOCOL_VERSION > 1 flags/blocks them safely.
    protocol_too_old = (
        client_protocol < min_protocol
        if (raw_protocol is not None or min_protocol > 1)
        else False
    )
    android_too_old = (
        platform == "android"
        and min_android_code > 0
        and client_version_code > 0
        and client_version_code < min_android_code
    )
    update_required = bool(protocol_too_old or android_too_old)
    client_outdated = bool(
        update_required
        or (
            platform == "android"
            and latest_code > 0
            and client_version_code > 0
            and client_version_code < latest_code
        )
    )
    if update_required:
        message = (
            f"Sync benötigt App-Update ({latest_name})"
            if latest_name
            else "Sync benötigt ein App-Update"
        )
    else:
        message = ""

    return {
        "sync_protocol_version": Config.SYNC_PROTOCOL_VERSION,
        "min_sync_protocol_version": min_protocol,
        "min_android_version_code": min_android_code,
        "latest_android_version_code": latest_code,
        "latest_android_version_name": latest_name,
        "update_url": update_url,
        "client_outdated": client_outdated,
        "update_required": update_required,
        "message": message,
    }


def _set_compatibility_headers(response: Response, compat: dict) -> None:
    response.headers["X-Sync-Protocol-Version"] = str(compat["sync_protocol_version"])
    response.headers["X-Client-Outdated"] = "true" if compat["client_outdated"] else "false"
    response.headers["X-Update-Required"] = "true" if compat["update_required"] else "false"


# ---------------------------------------------------------------------------
# Auth
# ---------------------------------------------------------------------------

class LoginRequest(BaseModel):
    username: str
    password: str


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int


@api_router.post("/auth/login", response_model=TokenResponse)
def login(body: LoginRequest, db: Session = Depends(get_db)):
    user = db.query(User).filter(User.username == body.username).first()
    if user is None or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid credentials")
    refresh = create_refresh_token(db, user.id)
    api = create_api_token(db, user.id)
    return TokenResponse(
        access_token=api,
        refresh_token=refresh,
        expires_in=Config.API_TOKEN_TTL_DAYS * 86400,
    )


class RefreshRequest(BaseModel):
    refresh_token: str


@api_router.post("/auth/refresh", response_model=TokenResponse)
def refresh(body: RefreshRequest, db: Session = Depends(get_db)):
    from app.db import ApiToken, RefreshToken

    hashed = token_hash(body.refresh_token)
    token_row = (
        db.query(RefreshToken)
        .filter(RefreshToken.token_hash == hashed, RefreshToken.revoked.is_(False))
        .first()
    )
    if token_row is None or _aware(token_row.expires_at) < utcnow():
        raise HTTPException(status_code=401, detail="Invalid refresh token")
    api = create_api_token(db, token_row.user_id)
    return TokenResponse(
        access_token=api,
        refresh_token=body.refresh_token,
        expires_in=Config.API_TOKEN_TTL_DAYS * 86400,
    )


@api_router.post("/auth/logout")
def logout(request: Request, db: Session = Depends(get_db)):
    from app.security import _bearer_token  # noqa: PLC2701

    token = _bearer_token(request)
    if token:
        hashed = token_hash(token)
        from app.db import ApiToken, RefreshToken

        for table in (ApiToken, RefreshToken):
            row = db.query(table).filter(table.token_hash == hashed).first()
            if row is not None:
                row.revoked = True
                db.commit()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Setup (single user bootstrap; only possible when no user exists)
# ---------------------------------------------------------------------------

class SetupRequest(BaseModel):
    username: str
    password: str = Field(min_length=8)


@api_router.post("/auth/setup")
def setup(body: SetupRequest, db: Session = Depends(get_db)):
    if db.query(User).count() > 0:
        raise HTTPException(status_code=400, detail="User already exists")
    user = User(
        id=new_id(),
        username=body.username,
        password_hash=hash_password(body.password),
    )
    db.add(user)
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Activities
# ---------------------------------------------------------------------------

class ActivityIn(BaseModel):
    id: Optional[str] = None
    name: str
    color: str = ""
    color_id: int = 0
    icon: str = ""
    sort_order: int = 0
    archived: bool = False
    parent_activity_id: Optional[str] = None
    category: str = ""
    goal_seconds_per_week: Optional[int] = None
    goal_seconds_total: Optional[int] = None
    goal_days_per_month: Optional[int] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    deleted_at: Optional[str] = None


def activity_out(a: Activity) -> dict:
    return {
        "id": a.id,
        "name": a.name,
        "color": a.color,
        "color_id": a.color_id,
        "icon": a.icon,
        "sort_order": a.sort_order,
        "archived": a.archived,
        "parent_activity_id": a.parent_activity_id,
        "category": a.category,
        "goal_seconds_per_week": a.goal_seconds_per_week,
        "goal_seconds_total": a.goal_seconds_total,
        "goal_days_per_month": a.goal_days_per_month,
        "created_at": iso(a.created_at),
        "updated_at": iso(a.updated_at),
        "deleted_at": iso(a.deleted_at),
    }


@api_router.get("/activities")
def list_activities(
    include_archived: bool = False,
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    query = db.query(Activity).filter(Activity.user_id == user_id)
    if not include_archived:
        query = query.filter(Activity.archived.is_(False), Activity.deleted_at.is_(None))
    return [activity_out(a) for a in query.order_by(Activity.sort_order).all()]


@api_router.post("/activities")
def create_activity(body: ActivityIn, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    activity = Activity(
        id=body.id or new_id(),
        user_id=user_id,
        name=body.name,
        color=body.color,
        color_id=body.color_id,
        icon=body.icon,
        sort_order=body.sort_order,
        archived=body.archived,
        parent_activity_id=body.parent_activity_id,
        category=body.category,
        goal_seconds_per_week=body.goal_seconds_per_week,
        goal_seconds_total=body.goal_seconds_total,
        goal_days_per_month=body.goal_days_per_month,
        created_at=parse_dt(body.created_at) if body.created_at else utcnow(),
        updated_at=parse_dt(body.updated_at) if body.updated_at else utcnow(),
        deleted_at=parse_dt(body.deleted_at) if body.deleted_at else None,
    )
    db.add(activity)
    db.commit()
    db.add(SyncLog(id=new_id(), user_id=user_id, entity_type="activity", entity_id=activity.id, action="created"))
    db.commit()
    return activity_out(activity)


@api_router.patch("/activities/{activity_id}")
def update_activity(activity_id: str, body: ActivityIn, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    activity = db.query(Activity).filter(Activity.id == activity_id, Activity.user_id == user_id).first()
    if activity is None:
        raise HTTPException(status_code=404, detail="Activity not found")
    incoming_updated = parse_dt(body.updated_at) if body.updated_at else utcnow()
    if incoming_updated < _aware(activity.updated_at):
        db.add(
            ConflictLog(
                id=new_id(),
                user_id=user_id,
                entity_type="activity",
                entity_id=activity_id,
                resolution="server_kept_newer",
                detail=f"server_updated_at={iso(activity.updated_at)} incoming_updated_at={body.updated_at}",
            ),
        )
        db.commit()
        return activity_out(activity)
    for field in (
        "name", "color", "color_id", "icon", "sort_order", "archived", "parent_activity_id",
        "category", "goal_seconds_per_week", "goal_seconds_total", "goal_days_per_month",
    ):
        setattr(activity, field, getattr(body, field))
    activity.updated_at = incoming_updated
    db.commit()
    return activity_out(activity)


@api_router.post("/activities/{activity_id}/archive")
def archive_activity(activity_id: str, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    activity = db.query(Activity).filter(Activity.id == activity_id, Activity.user_id == user_id).first()
    if activity is None:
        raise HTTPException(status_code=404, detail="Activity not found")
    activity.archived = True
    activity.updated_at = utcnow()
    db.commit()
    return activity_out(activity)


@api_router.post("/activities/{activity_id}/restore")
def restore_activity(activity_id: str, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    activity = db.query(Activity).filter(Activity.id == activity_id, Activity.user_id == user_id).first()
    if activity is None:
        raise HTTPException(status_code=404, detail="Activity not found")
    activity.archived = False
    activity.updated_at = utcnow()
    db.commit()
    return activity_out(activity)


# ---------------------------------------------------------------------------
# Time entries
# ---------------------------------------------------------------------------

class TimeEntryIn(BaseModel):
    id: Optional[str] = None
    activity_id: str
    parent_activity_ids: Optional[str] = None
    started_at: str
    ended_at: Optional[str] = None
    duration_seconds: Optional[int] = None
    comment: str = ""
    tags: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    deleted_at: Optional[str] = None


def _compute_duration_seconds(started_at: datetime, ended_at: Optional[datetime], provided: int = 0) -> int:
    if ended_at is not None:
        return max(0, int((_aware(ended_at) - _aware(started_at)).total_seconds()))
    return max(0, int(provided or 0))


def entry_out(e: TimeEntry) -> dict:
    return {
        "id": e.id,
        "activity_id": e.activity_id,
        "parent_activity_ids": e.parent_activity_ids,
        "started_at": iso(e.started_at),
        "ended_at": iso(e.ended_at),
        "duration_seconds": e.duration_seconds,
        "comment": e.comment,
        "tags": e.tags,
        "created_at": iso(e.created_at),
        "updated_at": iso(e.updated_at),
        "sync_status": e.sync_status,
        "deleted_at": iso(e.deleted_at),
    }


@api_router.get("/time-entries")
def list_time_entries(
    from_: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    query = db.query(TimeEntry).filter(TimeEntry.user_id == user_id, TimeEntry.deleted_at.is_(None))
    if from_:
        query = query.filter(TimeEntry.started_at >= parse_dt(from_))
    if to:
        query = query.filter(TimeEntry.started_at < parse_dt(to))
    return [entry_out(e) for e in query.order_by(TimeEntry.started_at).all()]


@api_router.post("/time-entries")
def create_time_entry(body: TimeEntryIn, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    started = parse_dt(body.started_at)
    ended = parse_dt(body.ended_at) if body.ended_at else None
    computed_dur = _compute_duration_seconds(started, ended, body.duration_seconds or 0)
    if body.id:
        existing = db.query(TimeEntry).filter(TimeEntry.id == body.id, TimeEntry.user_id == user_id).first()
        if existing is not None:
            if existing.deleted_at is not None:
                # Restore previously deleted entry (e.g. Undo action)
                existing.deleted_at = None
                existing.activity_id = body.activity_id
                if body.parent_activity_ids is not None:
                    existing.parent_activity_ids = body.parent_activity_ids
                existing.started_at = started
                existing.ended_at = ended
                existing.duration_seconds = computed_dur
                existing.comment = body.comment
                if body.tags is not None:
                    existing.tags = body.tags
                existing.updated_at = utcnow()
                existing.sync_status = "synced"
                db.commit()
                return entry_out(existing)
            else:
                raise HTTPException(status_code=409, detail="Time entry already exists")

    entry = TimeEntry(
        id=body.id or new_id(),
        user_id=user_id,
        activity_id=body.activity_id,
        parent_activity_ids=body.parent_activity_ids or "",
        started_at=started,
        ended_at=ended,
        duration_seconds=computed_dur,
        comment=body.comment,
        tags=body.tags or "",
        created_at=parse_dt(body.created_at) if body.created_at else utcnow(),
        updated_at=parse_dt(body.updated_at) if body.updated_at else utcnow(),
        sync_status="synced",
    )
    db.add(entry)
    db.commit()
    return entry_out(entry)


@api_router.patch("/time-entries/{entry_id}")
def update_time_entry(entry_id: str, body: TimeEntryIn, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    entry = db.query(TimeEntry).filter(TimeEntry.id == entry_id, TimeEntry.user_id == user_id).first()
    if entry is None:
        raise HTTPException(status_code=404, detail="Time entry not found")
    if body.updated_at:
        incoming_updated = parse_dt(body.updated_at)
        if incoming_updated < _aware(entry.updated_at):
            db.add(
                ConflictLog(
                    id=new_id(),
                    user_id=user_id,
                    entity_type="time_entry",
                    entity_id=entry_id,
                    resolution="server_kept_newer",
                    detail=f"server_updated_at={iso(entry.updated_at)} incoming_updated_at={body.updated_at}",
                ),
            )
            db.commit()
            return entry_out(entry)
    else:
        incoming_updated = max(utcnow(), _aware(entry.updated_at) + timedelta(milliseconds=1))
    started = parse_dt(body.started_at)
    ended = parse_dt(body.ended_at) if body.ended_at else None
    entry.activity_id = body.activity_id
    if body.parent_activity_ids is not None:
        entry.parent_activity_ids = body.parent_activity_ids
    entry.started_at = started
    entry.ended_at = ended
    entry.duration_seconds = _compute_duration_seconds(started, ended, body.duration_seconds or 0)
    entry.comment = body.comment
    if body.tags is not None:
        entry.tags = body.tags
    entry.updated_at = incoming_updated
    entry.sync_status = "synced"
    db.commit()
    return entry_out(entry)


@api_router.delete("/time-entries/{entry_id}")
def delete_time_entry(entry_id: str, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    entry = db.query(TimeEntry).filter(TimeEntry.id == entry_id, TimeEntry.user_id == user_id).first()
    if entry is None:
        raise HTTPException(status_code=404, detail="Time entry not found")
    entry.deleted_at = utcnow()
    entry.updated_at = utcnow()
    entry.sync_status = "synced"
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Timer (Start / Stop / Current)
# ---------------------------------------------------------------------------

@api_router.get("/tags")
def list_tags(db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    """Return all non-deleted synced tags with explicit and historically used activity IDs."""
    tag_rows = (
        db.query(SyncTag)
        .filter(SyncTag.user_id == user_id, SyncTag.deleted_at.is_(None))
        .all()
    )
    used_by_tag: dict[str, set[str]] = {}
    entry_rows = (
        db.query(TimeEntry.activity_id, TimeEntry.tags)
        .filter(
            TimeEntry.user_id == user_id,
            TimeEntry.deleted_at.is_(None),
            TimeEntry.tags != "",
        )
        .all()
    )
    for act_id, raw_tags in entry_rows:
        if not raw_tags or not raw_tags.startswith("["):
            continue
        try:
            parsed = json.loads(raw_tags)
        except Exception:
            continue
        if not isinstance(parsed, list):
            continue
        for item in parsed:
            if isinstance(item, dict) and isinstance(item.get("id"), str):
                used_by_tag.setdefault(item["id"], set()).add(act_id)

    result = []
    for row in tag_rows:
        try:
            payload = json.loads(row.data) if row.data else {}
        except Exception:
            payload = {}
        if not isinstance(payload, dict):
            payload = {}
        tag_id = payload.get("id") or row.id
        explicit_ids = payload.get("activity_ids")
        if not isinstance(explicit_ids, list):
            explicit_ids = []
        explicit_ids = [str(x) for x in explicit_ids if x]
        used_ids = sorted(used_by_tag.get(tag_id, set()))
        payload["id"] = tag_id
        payload["activity_ids"] = explicit_ids
        payload["used_activity_ids"] = used_ids
        payload["sort_order"] = int(payload.get("sort_order") or 0)
        payload["updated_at"] = iso(row.updated_at)
        result.append(payload)

    result.sort(key=lambda t: (int(t.get("sort_order") or 0), str(t.get("name") or "").lower()))
    return result


@api_router.get("/categories")
def list_categories(db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    """Return all non-deleted synced categories sorted by sort_order and name."""
    cat_rows = (
        db.query(SyncCategory)
        .filter(SyncCategory.user_id == user_id, SyncCategory.deleted_at.is_(None))
        .all()
    )
    result = []
    for row in cat_rows:
        try:
            payload = json.loads(row.data) if row.data else {}
        except Exception:
            payload = {}
        if not isinstance(payload, dict):
            payload = {}
        payload["id"] = payload.get("id") or row.id
        payload["sort_order"] = int(payload.get("sort_order") or 0)
        payload["updated_at"] = iso(row.updated_at)
        result.append(payload)

    result.sort(key=lambda c: (int(c.get("sort_order") or 0), str(c.get("name") or "").lower()))
    return result


class UniModeMigrateIn(BaseModel):
    direction: str = Field(..., pattern="^(to_uni|to_tags)$")
    dry_run: bool = False
    source_activities: list[str] = Field(default_factory=lambda: ["Lernen", "Vorlesung"])
    uni_category_name: str = "Uni"
    default_source_activity: str = "Lernen"


def _parse_json_list(raw: Optional[str]) -> list:
    if not raw or not isinstance(raw, str):
        return []
    trimmed = raw.strip()
    if not trimmed.startswith("["):
        return []
    try:
        parsed = json.loads(trimmed)
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def _parse_sync_payload(raw: Optional[str]) -> dict:
    if not raw or not isinstance(raw, str):
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _parse_entry_tags(raw: Optional[str]) -> list[dict]:
    items = []
    for item in _parse_json_list(raw):
        if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip():
            items.append({"id": item["id"].strip(), "value": item.get("value")})
    return items


def _encode_entry_tags(items: list[dict]) -> str:
    if not items:
        return ""
    return json.dumps(items, separators=(",", ":"))


def _category_payload(
    cat_id: str,
    name: str,
    color: str = "",
    color_id: int = 4,
    note: str = "",
    sort_order: int = 0,
) -> dict:
    return {
        "id": cat_id,
        "name": name,
        "color": color,
        "color_id": int(color_id),
        "note": note,
        "sort_order": int(sort_order),
    }


def _tag_payload(
    existing_payload: Optional[dict],
    tag_id: str,
    name: str,
    color: str = "",
    color_id: int = 0,
    icon: str = "",
    sort_order: int = 0,
    archived: bool = False,
    activity_ids: Optional[list[str]] = None,
) -> dict:
    base = dict(existing_payload) if isinstance(existing_payload, dict) else {}
    clean_act_ids = sorted({str(x).strip() for x in (activity_ids or []) if str(x).strip()})
    base.update({
        "id": tag_id,
        "name": name,
        "icon": icon,
        "color": color,
        "color_id": int(color_id),
        "icon_color_source": int(base.get("icon_color_source") or 0),
        "note": str(base.get("note") or ""),
        "archived": bool(archived),
        "value_type": str(base.get("value_type") or "NONE"),
        "value_suffix": str(base.get("value_suffix") or ""),
        "sort_order": int(sort_order),
        "activity_ids": clean_act_ids,
    })
    return base


@api_router.post("/migrate/uni-mode")
def migrate_uni_mode(
    body: UniModeMigrateIn,
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    """Reversibly translate between Lernen/Vorlesung+lecture-tags and Uni-category lecture activities."""
    now = utcnow()
    uni_cat_name = (body.uni_category_name or "Uni").strip() or "Uni"
    uni_cat_lower = uni_cat_name.lower()

    source_names = [s.strip() for s in body.source_activities if s and s.strip()]
    if not source_names:
        source_names = ["Lernen", "Vorlesung"]
    source_names_lower = {s.lower() for s in source_names}

    all_activities = (
        db.query(Activity)
        .filter(Activity.user_id == user_id, Activity.deleted_at.is_(None))
        .all()
    )
    all_categories = (
        db.query(SyncCategory)
        .filter(SyncCategory.user_id == user_id, SyncCategory.deleted_at.is_(None))
        .all()
    )
    all_tags = (
        db.query(SyncTag)
        .filter(SyncTag.user_id == user_id, SyncTag.deleted_at.is_(None))
        .all()
    )
    all_entries = (
        db.query(TimeEntry)
        .filter(TimeEntry.user_id == user_id, TimeEntry.deleted_at.is_(None))
        .all()
    )

    cat_records = []
    for row in all_categories:
        payload = _parse_sync_payload(row.data)
        cid = str(payload.get("id") or row.id)
        cat_records.append((row, payload, cid))

    tag_records = []
    for row in all_tags:
        payload = _parse_sync_payload(row.data)
        tid = str(payload.get("id") or row.id)
        tag_records.append((row, payload, tid))

    activities_created = 0
    updated_act_ids: set[str] = set()
    tags_created = 0
    updated_tag_ids: set[str] = set()
    entries_migrated = 0
    entries_skipped_untagged = 0
    lecture_names: list[str] = []

    if body.direction == "to_uni":
        source_activities = [a for a in all_activities if a.name.strip().lower() in source_names_lower]
        if not source_activities:
            return {
                "direction": "to_uni",
                "dry_run": body.dry_run,
                "uni_category_id": None,
                "activities_created": 0,
                "activities_updated": 0,
                "tags_created": 0,
                "tags_updated": 0,
                "entries_migrated": 0,
                "entries_skipped_untagged": 0,
                "lecture_names": [],
                "message": "Keine Aktivitäten 'Lernen' oder 'Vorlesung' gefunden.",
            }

        source_act_ids = {a.id for a in source_activities}
        used_on_source_entries: set[str] = set()
        for entry in all_entries:
            if entry.activity_id not in source_act_ids:
                continue
            for item in _parse_entry_tags(entry.tags):
                used_on_source_entries.add(item["id"])

        lecture_tags = []
        for row, payload, tid in tag_records:
            tname = str(payload.get("name") or "").strip()
            if not tname or tname.lower() in source_names_lower:
                continue
            explicit_ids = [str(x).strip() for x in (payload.get("activity_ids") or []) if str(x).strip()]
            linked_to_source = any(aid in source_act_ids for aid in explicit_ids)
            used_on_source_without_other_link = (tid in used_on_source_entries) and (len(explicit_ids) == 0)
            if linked_to_source or used_on_source_without_other_link:
                lecture_tags.append((row, payload, tid, tname))

        lecture_tags.sort(key=lambda item: (int(item[1].get("sort_order") or 0), item[3].lower()))

        # Ensure "Uni" category exists
        uni_cat_entry = next(
            ((r, p, cid) for r, p, cid in cat_records if str(p.get("name") or "").strip().lower() == uni_cat_lower),
            None,
        )
        if uni_cat_entry is not None:
            uni_cat_id = uni_cat_entry[2]
        else:
            uni_cat_id = new_id()
            cat_payload = _category_payload(
                cat_id=uni_cat_id,
                name=uni_cat_name,
                color_id=4,
                sort_order=len(cat_records),
            )
            db.add(
                SyncCategory(
                    id=uni_cat_id,
                    user_id=user_id,
                    data=json.dumps(cat_payload),
                    updated_at=now,
                )
            )

        act_by_lower_name: dict[str, Activity] = {}
        for act in all_activities:
            if act.id not in source_act_ids:
                act_by_lower_name.setdefault(act.name.strip().lower(), act)

        lecture_act_by_tag_id: dict[str, Activity] = {}
        for row, payload, tid, tname in lecture_tags:
            existing_act = act_by_lower_name.get(tname.lower())
            if existing_act is not None:
                cats = [str(x) for x in _parse_json_list(existing_act.category) if x]
                changed = False
                if uni_cat_id not in cats:
                    cats = sorted(set(cats + [uni_cat_id]))
                    existing_act.category = json.dumps(cats)
                    changed = True
                if existing_act.archived:
                    existing_act.archived = False
                    changed = True
                if changed:
                    existing_act.updated_at = now
                    updated_act_ids.add(existing_act.id)
                target_act = existing_act
            else:
                target_act = Activity(
                    id=new_id(),
                    user_id=user_id,
                    name=tname,
                    color=str(payload.get("color") or ""),
                    color_id=int(payload.get("color_id") or 0),
                    icon=str(payload.get("icon") or ""),
                    sort_order=int(payload.get("sort_order") or 0),
                    archived=False,
                    category=json.dumps([uni_cat_id]),
                    created_at=now,
                    updated_at=now,
                )
                db.add(target_act)
                act_by_lower_name[tname.lower()] = target_act
                activities_created += 1
            lecture_act_by_tag_id[tid] = target_act
            if tname not in lecture_names:
                lecture_names.append(tname)

        all_uni_act_ids: set[str] = {act.id for act in lecture_act_by_tag_id.values()}
        for act in all_activities:
            if act.id in source_act_ids:
                continue
            if uni_cat_id in [str(x) for x in _parse_json_list(act.category)]:
                all_uni_act_ids.add(act.id)

        tag_by_lower_name = {
            str(p.get("name") or "").strip().lower(): (r, p, tid)
            for r, p, tid in tag_records
            if str(p.get("name") or "").strip()
        }

        source_tag_by_act_id: dict[str, str] = {}
        next_tag_sort = max((int(p.get("sort_order") or 0) for _, p, _ in tag_records), default=-1) + 1
        for src_act in source_activities:
            src_name = src_act.name.strip()
            existing_tag = tag_by_lower_name.get(src_name.lower())
            if existing_tag is not None:
                trow, tpayload, tid = existing_tag
                prev_ids = [
                    str(x)
                    for x in (tpayload.get("activity_ids") or [])
                    if str(x).strip() and str(x) not in source_act_ids
                ]
                merged_ids = sorted(set(prev_ids) | all_uni_act_ids)
                new_payload = _tag_payload(
                    existing_payload=tpayload,
                    tag_id=tid,
                    name=src_name,
                    color=str(tpayload.get("color") or src_act.color or ""),
                    color_id=int(tpayload.get("color_id") if tpayload.get("color_id") is not None else src_act.color_id),
                    icon=str(tpayload.get("icon") or src_act.icon or ""),
                    sort_order=int(tpayload.get("sort_order") or 0),
                    archived=False,
                    activity_ids=merged_ids,
                )
                if new_payload != tpayload:
                    trow.data = json.dumps(new_payload)
                    trow.updated_at = now
                    updated_tag_ids.add(tid)
                source_tag_by_act_id[src_act.id] = tid
            else:
                new_tid = new_id()
                new_payload = _tag_payload(
                    existing_payload=None,
                    tag_id=new_tid,
                    name=src_name,
                    color=src_act.color or "",
                    color_id=int(src_act.color_id or 0),
                    icon=src_act.icon or "",
                    sort_order=next_tag_sort,
                    archived=False,
                    activity_ids=sorted(all_uni_act_ids),
                )
                next_tag_sort += 1
                new_trow = SyncTag(
                    id=new_tid,
                    user_id=user_id,
                    data=json.dumps(new_payload),
                    updated_at=now,
                )
                db.add(new_trow)
                tag_by_lower_name[src_name.lower()] = (new_trow, new_payload, new_tid)
                tags_created += 1
                source_tag_by_act_id[src_act.id] = new_tid

        for entry in all_entries:
            if entry.activity_id not in source_act_ids:
                continue
            parsed_tags = _parse_entry_tags(entry.tags)
            match_idx = next((idx for idx, item in enumerate(parsed_tags) if item["id"] in lecture_act_by_tag_id), None)
            if match_idx is None:
                entries_skipped_untagged += 1
                continue
            matched_tag_id = parsed_tags[match_idx]["id"]
            target_act = lecture_act_by_tag_id[matched_tag_id]
            src_tag_id = source_tag_by_act_id[entry.activity_id]

            new_tags: list[dict] = []
            has_src_tag = any(
                i != match_idx and item["id"] == src_tag_id for i, item in enumerate(parsed_tags)
            )
            for idx, item in enumerate(parsed_tags):
                if idx == match_idx:
                    if not has_src_tag:
                        new_tags.append({"id": src_tag_id, "value": None})
                        has_src_tag = True
                else:
                    new_tags.append(item)

            entry.activity_id = target_act.id
            entry.tags = _encode_entry_tags(new_tags)
            entry.updated_at = now
            entry.sync_status = "synced"
            entries_migrated += 1

        # Archive migrated lecture tags
        for trow, tpayload, tid, tname in lecture_tags:
            if not tpayload.get("archived", False):
                archived_payload = _tag_payload(
                    existing_payload=tpayload,
                    tag_id=tid,
                    name=tname,
                    color=str(tpayload.get("color") or ""),
                    color_id=int(tpayload.get("color_id") or 0),
                    icon=str(tpayload.get("icon") or ""),
                    sort_order=int(tpayload.get("sort_order") or 0),
                    archived=True,
                    activity_ids=list(tpayload.get("activity_ids") or []),
                )
                trow.data = json.dumps(archived_payload)
                trow.updated_at = now
                updated_tag_ids.add(tid)

        # Archive source activities (Lernen / Vorlesung)
        for src_act in source_activities:
            if not src_act.archived:
                src_act.archived = True
                src_act.updated_at = now
                updated_act_ids.add(src_act.id)

        if body.dry_run:
            db.rollback()
        else:
            db.commit()

        return {
            "direction": "to_uni",
            "dry_run": body.dry_run,
            "uni_category_id": uni_cat_id,
            "activities_created": activities_created,
            "activities_updated": len(updated_act_ids),
            "tags_created": tags_created,
            "tags_updated": len(updated_tag_ids),
            "entries_migrated": entries_migrated,
            "entries_skipped_untagged": entries_skipped_untagged,
            "lecture_names": lecture_names,
        }

    # direction == "to_tags" (rollback)
    uni_cat_ids = {
        cid for _, payload, cid in cat_records if str(payload.get("name") or "").strip().lower() == uni_cat_lower
    }
    uni_activities = []
    for act in all_activities:
        if act.name.strip().lower() in source_names_lower:
            continue
        act_cats = [str(x) for x in _parse_json_list(act.category)]
        if any(cid in uni_cat_ids for cid in act_cats):
            uni_activities.append(act)

    uni_activities.sort(key=lambda a: (int(a.sort_order or 0), a.name.strip().lower()))
    if not uni_activities:
        return {
            "direction": "to_tags",
            "dry_run": body.dry_run,
            "uni_category_id": next(iter(uni_cat_ids), None),
            "activities_created": 0,
            "activities_updated": 0,
            "tags_created": 0,
            "tags_updated": 0,
            "entries_migrated": 0,
            "entries_skipped_untagged": 0,
            "lecture_names": [],
            "message": "Keine Uni-Aktivitäten zum Zurückübersetzen gefunden.",
        }

    uni_act_ids = {a.id for a in uni_activities}
    tag_by_lower_name = {
        str(p.get("name") or "").strip().lower(): (r, p, tid)
        for r, p, tid in tag_records
        if str(p.get("name") or "").strip()
    }

    default_src_name = (body.default_source_activity or "Lernen").strip() or "Lernen"
    required_source_names = list(source_names)
    if default_src_name.lower() not in source_names_lower:
        required_source_names.append(default_src_name)

    act_by_lower_name: dict[str, Activity] = {}
    for act in all_activities:
        act_by_lower_name.setdefault(act.name.strip().lower(), act)

    source_act_by_lower_name: dict[str, Activity] = {}
    next_act_sort = max((int(a.sort_order or 0) for a in all_activities), default=-1) + 1
    for sname in required_source_names:
        existing_act = act_by_lower_name.get(sname.lower())
        if existing_act is not None:
            if existing_act.archived:
                existing_act.archived = False
                existing_act.updated_at = now
                updated_act_ids.add(existing_act.id)
            source_act_by_lower_name[sname.lower()] = existing_act
        else:
            existing_tag = tag_by_lower_name.get(sname.lower())
            tag_p = existing_tag[1] if existing_tag is not None else {}
            default_cid = 10 if sname.lower() == "lernen" else 5
            new_act = Activity(
                id=new_id(),
                user_id=user_id,
                name=sname,
                color=str(tag_p.get("color") or ""),
                color_id=int(tag_p.get("color_id") if tag_p.get("color_id") is not None else default_cid),
                icon=str(tag_p.get("icon") or ""),
                sort_order=next_act_sort,
                archived=False,
                category="",
                created_at=now,
                updated_at=now,
            )
            next_act_sort += 1
            db.add(new_act)
            act_by_lower_name[sname.lower()] = new_act
            source_act_by_lower_name[sname.lower()] = new_act
            activities_created += 1

    default_src_act = source_act_by_lower_name[default_src_name.lower()]
    source_act_ids_list = sorted({a.id for a in source_act_by_lower_name.values()})

    source_tag_id_to_act: dict[str, Activity] = {}
    source_tag_rows_to_archive: list[tuple[SyncTag, dict, str]] = []
    for trow, tpayload, tid in tag_records:
        tname_lower = str(tpayload.get("name") or "").strip().lower()
        if tname_lower in source_act_by_lower_name:
            source_tag_id_to_act[tid] = source_act_by_lower_name[tname_lower]
            source_tag_rows_to_archive.append((trow, tpayload, tid))

    lecture_tag_by_uni_act_id: dict[str, str] = {}
    for uni_act in uni_activities:
        uname = uni_act.name.strip()
        existing_tag = tag_by_lower_name.get(uname.lower())
        if existing_tag is not None:
            trow, tpayload, tid = existing_tag
            prev_ids = [
                str(x)
                for x in (tpayload.get("activity_ids") or [])
                if str(x).strip() and str(x) not in uni_act_ids
            ]
            merged_ids = sorted(set(prev_ids) | set(source_act_ids_list))
            new_payload = _tag_payload(
                existing_payload=tpayload,
                tag_id=tid,
                name=uname,
                color=str(tpayload.get("color") or uni_act.color or ""),
                color_id=int(tpayload.get("color_id") if tpayload.get("color_id") is not None else uni_act.color_id),
                icon=str(tpayload.get("icon") or uni_act.icon or ""),
                sort_order=int(tpayload.get("sort_order") if tpayload.get("sort_order") is not None else uni_act.sort_order),
                archived=bool(uni_act.archived),
                activity_ids=merged_ids,
            )
            if new_payload != tpayload:
                trow.data = json.dumps(new_payload)
                trow.updated_at = now
                updated_tag_ids.add(tid)
            lecture_tag_by_uni_act_id[uni_act.id] = tid
        else:
            new_tid = new_id()
            new_payload = _tag_payload(
                existing_payload=None,
                tag_id=new_tid,
                name=uname,
                color=uni_act.color or "",
                color_id=int(uni_act.color_id or 0),
                icon=uni_act.icon or "",
                sort_order=int(uni_act.sort_order or 0),
                archived=bool(uni_act.archived),
                activity_ids=source_act_ids_list,
            )
            new_trow = SyncTag(
                id=new_tid,
                user_id=user_id,
                data=json.dumps(new_payload),
                updated_at=now,
            )
            db.add(new_trow)
            tag_by_lower_name[uname.lower()] = (new_trow, new_payload, new_tid)
            tags_created += 1
            lecture_tag_by_uni_act_id[uni_act.id] = new_tid

        if not uni_act.archived and uname not in lecture_names:
            lecture_names.append(uname)

    for entry in all_entries:
        if entry.activity_id not in lecture_tag_by_uni_act_id:
            continue
        lecture_tag_id = lecture_tag_by_uni_act_id[entry.activity_id]
        parsed_tags = _parse_entry_tags(entry.tags)
        matched_src_act = next(
            (source_tag_id_to_act[item["id"]] for item in parsed_tags if item["id"] in source_tag_id_to_act),
            None,
        )
        target_src_act = matched_src_act or default_src_act

        new_tags = [item for item in parsed_tags if item["id"] not in source_tag_id_to_act]
        if not any(item["id"] == lecture_tag_id for item in new_tags):
            new_tags.append({"id": lecture_tag_id, "value": None})

        entry.activity_id = target_src_act.id
        entry.tags = _encode_entry_tags(new_tags)
        entry.updated_at = now
        entry.sync_status = "synced"
        entries_migrated += 1

    # Archive migrated Uni activities
    for uni_act in uni_activities:
        if not uni_act.archived:
            uni_act.archived = True
            uni_act.updated_at = now
            updated_act_ids.add(uni_act.id)

    # Archive Lernen / Vorlesung source tags
    for trow, tpayload, tid in source_tag_rows_to_archive:
        if not tpayload.get("archived", False):
            archived_payload = _tag_payload(
                existing_payload=tpayload,
                tag_id=tid,
                name=str(tpayload.get("name") or ""),
                color=str(tpayload.get("color") or ""),
                color_id=int(tpayload.get("color_id") or 0),
                icon=str(tpayload.get("icon") or ""),
                sort_order=int(tpayload.get("sort_order") or 0),
                archived=True,
                activity_ids=list(tpayload.get("activity_ids") or []),
            )
            trow.data = json.dumps(archived_payload)
            trow.updated_at = now
            updated_tag_ids.add(tid)

    if body.dry_run:
        db.rollback()
    else:
        db.commit()

    return {
        "direction": "to_tags",
        "dry_run": body.dry_run,
        "uni_category_id": next(iter(uni_cat_ids), None),
        "activities_created": activities_created,
        "activities_updated": len(updated_act_ids),
        "tags_created": tags_created,
        "tags_updated": len(updated_tag_ids),
        "entries_migrated": entries_migrated,
        "entries_skipped_untagged": 0,
        "lecture_names": lecture_names,
    }


class TimerStartIn(BaseModel):
    activity_id: Optional[str] = None
    activity_name: Optional[str] = None
    comment: Optional[str] = ""
    tags: Optional[str] = ""
    tag_ids: Optional[list[str]] = None
    started_at: Optional[str] = None
    if_not_running: bool = False


class TimerStopIn(BaseModel):
    entry_id: Optional[str] = None
    ended_at: Optional[str] = None
    activity_name: Optional[str] = None


class AssistIn(BaseModel):
    text: str


class AssistOut(BaseModel):
    intent: str  # "start", "stop", "status", "unknown"
    response: str
    running: bool
    activity_name: Optional[str] = None
    duration_seconds: Optional[int] = None
    entry: Optional[dict] = None


@api_router.get("/timer/current")
def get_current_timer(db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    running = (
        db.query(TimeEntry)
        .filter(
            TimeEntry.user_id == user_id,
            TimeEntry.ended_at.is_(None),
            TimeEntry.deleted_at.is_(None),
        )
        .order_by(TimeEntry.started_at.desc())
        .first()
    )
    now = utcnow()
    if not running:
        recent_finished = (
            db.query(TimeEntry)
            .filter(
                TimeEntry.user_id == user_id,
                TimeEntry.ended_at.is_not(None),
                TimeEntry.deleted_at.is_(None),
                TimeEntry.ended_at >= now - timedelta(hours=12),
            )
            .all()
        )
        active_fixed = max(
            (
                e
                for e in recent_finished
                if e.started_at is not None
                and e.ended_at is not None
                and _aware(e.started_at) <= now < _aware(e.ended_at)
            ),
            key=lambda e: _aware(e.ended_at),
            default=None,
        )
        fixed_data = None
        if active_fixed is not None:
            fixed_act = (
                db.query(Activity)
                .filter(Activity.id == active_fixed.activity_id, Activity.user_id == user_id)
                .first()
            )
            fixed_data = entry_out(active_fixed)
            fixed_data["activity"] = activity_out(fixed_act) if fixed_act else None
        return {
            "running": False,
            "entry": None,
            "has_active_fixed_entry": active_fixed is not None,
            "active_fixed_entry_ends_at": iso(active_fixed.ended_at) if active_fixed else None,
            "fixed_entry": fixed_data,
            "show_comment_input": _get_user_show_comment_input(db, user_id),
        }
    activity = db.query(Activity).filter(Activity.id == running.activity_id, Activity.user_id == user_id).first()
    data = entry_out(running)
    data["activity"] = activity_out(activity) if activity else None
    started = _aware(running.started_at)
    data["duration_seconds"] = max(0, int((now - started).total_seconds()))
    return {
        "running": True,
        "entry": data,
        "has_active_fixed_entry": False,
        "fixed_entry": None,
        "show_comment_input": _get_user_show_comment_input(db, user_id),
    }


@api_router.get("/app-settings/prefs")
def get_app_settings_prefs(
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    row = (
        db.query(SyncAppConfig)
        .filter(
            SyncAppConfig.user_id == user_id,
            SyncAppConfig.entity_type == "app_settings",
            SyncAppConfig.id == "default",
            SyncAppConfig.deleted_at.is_(None),
        )
        .first()
    )
    prefs: dict[str, Any] = {}
    updated_at = None
    if row is not None and row.data:
        try:
            payload = json.loads(row.data)
            loaded = payload.get("prefs")
            if isinstance(loaded, dict):
                prefs = loaded
        except Exception:
            prefs = {}
        updated_at = iso(row.updated_at)
    return {"prefs": prefs, "updated_at": updated_at}


class AppSettingsPrefsPatch(BaseModel):
    prefs: dict[str, Any] = Field(default_factory=dict)


@api_router.patch("/app-settings/prefs")
def patch_app_settings_prefs(
    body: AppSettingsPrefsPatch,
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    if not isinstance(body.prefs, dict) or len(body.prefs) > 50:
        raise HTTPException(status_code=400, detail="Invalid prefs payload")
    now = utcnow()
    row = (
        db.query(SyncAppConfig)
        .filter(
            SyncAppConfig.user_id == user_id,
            SyncAppConfig.entity_type == "app_settings",
            SyncAppConfig.id == "default",
        )
        .first()
    )
    payload: dict[str, Any] = {}
    if row is not None and row.deleted_at is None and row.data:
        try:
            loaded = json.loads(row.data)
            if isinstance(loaded, dict):
                payload = loaded
        except Exception:
            payload = {}
    prefs_map = payload.get("prefs")
    if not isinstance(prefs_map, dict):
        prefs_map = {}
    prefs_map.update(body.prefs)
    payload["id"] = "default"
    payload["prefs"] = prefs_map
    serialized = json.dumps(payload, sort_keys=True)
    if row is None:
        row = SyncAppConfig(
            id="default",
            user_id=user_id,
            entity_type="app_settings",
            data=serialized,
            created_at=now,
            updated_at=now,
        )
        db.add(row)
    else:
        row.data = serialized
        row.deleted_at = None
        row.updated_at = now
    db.commit()
    return {"prefs": prefs_map, "updated_at": iso(row.updated_at)}


def get_tracking_status(db: Session, user_id: str) -> dict:
    """Helper to return standardized status dictionary for Home Assistant and WebSockets."""
    curr = get_current_timer(db=db, user_id=user_id)
    if curr.get("running") and curr.get("entry"):
        entry = curr["entry"]
        act = entry.get("activity")
        act_name = act.get("name") if act else "Aktiv"
        dur_sec = entry.get("duration_seconds", 0)
        return {
            "running": True,
            "state": "tracking",
            "activity": act_name,
            "duration_seconds": dur_sec,
            "duration_minutes": max(0, dur_sec // 60),
            "started_at": entry.get("started_at"),
            "entry_id": entry.get("id"),
        }
    return {
        "running": False,
        "state": "idle",
        "activity": None,
        "duration_seconds": 0,
        "duration_minutes": 0,
        "started_at": None,
        "entry_id": None,
    }


def _entry_tag_ids(raw_tags: Optional[str]) -> set[str]:
    return {item["id"] for item in _parse_entry_tags(raw_tags)}


def _find_sync_tag_id_by_name(db: Session, user_id: str, tag_name: str) -> Optional[str]:
    target_tag = tag_name.strip().lower()
    if not target_tag:
        return None
    tag_rows = (
        db.query(SyncTag)
        .filter(SyncTag.user_id == user_id, SyncTag.deleted_at.is_(None))
        .all()
    )
    matched_tag = None
    matched_archived = None
    for row in tag_rows:
        payload = _parse_sync_payload(row.data)
        t_name = (payload.get("name") or "").strip().lower()
        if t_name == target_tag:
            if not payload.get("archived", False):
                matched_tag = row
                break
            if matched_archived is None:
                matched_archived = row
    chosen_tag = matched_tag or matched_archived
    return chosen_tag.id if chosen_tag is not None else None


def _resolve_activity_and_inferred_tag(
    db: Session,
    user_id: str,
    activity_id: Optional[str],
    activity_name: Optional[str],
) -> tuple[Optional[Activity], Optional[str]]:
    if activity_id:
        act = db.query(Activity).filter(Activity.id == activity_id, Activity.user_id == user_id).first()
        return act, None
    if not activity_name:
        return None, None

    name_clean = activity_name.strip()
    # 1. Exact match (case-insensitive), preferring active (non-archived) activities
    activity = (
        db.query(Activity)
        .filter(
            Activity.user_id == user_id,
            Activity.deleted_at.is_(None),
            func.lower(Activity.name) == name_clean.lower(),
        )
        .order_by(Activity.archived.asc(), Activity.sort_order.asc())
        .first()
    )
    if activity:
        return activity, None

    all_acts = (
        db.query(Activity)
        .filter(Activity.user_id == user_id, Activity.deleted_at.is_(None), Activity.archived.is_(False))
        .all()
    )
    # 1b. Support "activity:tag" shorthand (e.g. "sport:lifting") when no literal activity matches
    if ":" in name_clean:
        act_part, tag_part = [p.strip() for p in name_clean.split(":", 1)]
        if act_part:
            act_low = act_part.lower()
            activity = (
                db.query(Activity)
                .filter(
                    Activity.user_id == user_id,
                    Activity.deleted_at.is_(None),
                    func.lower(Activity.name) == act_low,
                )
                .order_by(Activity.archived.asc(), Activity.sort_order.asc())
                .first()
            )
            if not activity:
                activity = next(
                    (a for a in all_acts if act_low in a.name.lower() or a.name.lower() in act_low),
                    None,
                )
            if not activity:
                matches = difflib.get_close_matches(act_low, [a.name.lower() for a in all_acts], n=1, cutoff=0.5)
                if matches:
                    activity = next((a for a in all_acts if a.name.lower() == matches[0]), None)
            if activity:
                tag_id = _find_sync_tag_id_by_name(db, user_id, tag_part) if tag_part else None
                return activity, tag_id

    # 2. Substring or prefix match
    activity = next(
        (a for a in all_acts if name_clean.lower() in a.name.lower() or a.name.lower() in name_clean.lower()),
        None,
    )
    # 3. Fuzzy match
    if not activity:
        matches = difflib.get_close_matches(name_clean.lower(), [a.name.lower() for a in all_acts], n=1, cutoff=0.5)
        if matches:
            activity = next((a for a in all_acts if a.name.lower() == matches[0]), None)
    return activity, None


@api_router.post("/timer/start")
def start_timer(body: TimerStartIn, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    if not body.activity_id and not body.activity_name:
        raise HTTPException(status_code=400, detail="Either activity_id or activity_name must be provided")

    activity, inferred_tag_id = _resolve_activity_and_inferred_tag(
        db=db,
        user_id=user_id,
        activity_id=body.activity_id,
        activity_name=body.activity_name,
    )
    if activity is None:
        raise HTTPException(status_code=404, detail="Activity not found")

    tags_str = (body.tags or "").strip()
    if len(tags_str) > 4096:
        raise HTTPException(status_code=400, detail="tags payload too large")
    if not tags_str and body.tag_ids:
        if len(body.tag_ids) > 50:
            raise HTTPException(status_code=400, detail="Too many tag_ids")
        clean_ids = [str(tid).strip() for tid in body.tag_ids if str(tid).strip()]
        if any(len(tid) > 128 for tid in clean_ids):
            raise HTTPException(status_code=400, detail="Invalid tag_id length")
        if clean_ids:
            tags_str = json.dumps([{"id": tid, "value": None} for tid in clean_ids])
    elif not tags_str and inferred_tag_id:
        tags_str = json.dumps([{"id": inferred_tag_id, "value": None}])

    now = utcnow()
    start_dt = parse_dt(body.started_at) if body.started_at else now

    # Query running timers for this user before modifying anything
    active_entries = (
        db.query(TimeEntry)
        .filter(
            TimeEntry.user_id == user_id,
            TimeEntry.ended_at.is_(None),
            TimeEntry.deleted_at.is_(None),
        )
        .all()
    )

    if body.if_not_running:
        target_tag_ids = _entry_tag_ids(tags_str)
        existing_match = next(
            (
                active
                for active in active_entries
                if active.activity_id == activity.id and _entry_tag_ids(active.tags) == target_tag_ids
            ),
            None,
        )
        if existing_match is not None:
            data = entry_out(existing_match)
            data["activity"] = activity_out(activity)
            data["duration_seconds"] = max(0, int((now - _aware(existing_match.started_at)).total_seconds()))
            return {"running": True, "entry": data, "already_running": True}

    # Stop any running timers for this user first
    for active in active_entries:
        if _aware(start_dt) <= _aware(active.started_at):
            active.ended_at = active.started_at
            active.duration_seconds = 0
            active.deleted_at = now
            active.updated_at = now
            active.sync_status = "synced"
        else:
            active.ended_at = start_dt
            active.duration_seconds = max(0, int((_aware(start_dt) - _aware(active.started_at)).total_seconds()))
            active.updated_at = now
            active.sync_status = "synced"

    if _aware(start_dt) < now:
        overlapping_finished = (
            db.query(TimeEntry)
            .filter(
                TimeEntry.user_id == user_id,
                TimeEntry.ended_at.isnot(None),
                TimeEntry.deleted_at.is_(None),
                TimeEntry.ended_at > start_dt,
                TimeEntry.started_at < now,
            )
            .order_by(TimeEntry.started_at)
            .all()
        )
        for finished in overlapping_finished:
            f_start = _aware(finished.started_at)
            f_end = _aware(finished.ended_at)
            if f_start >= _aware(start_dt):
                start_dt = min(now, max(_aware(start_dt), f_end))
        for finished in overlapping_finished:
            f_start = _aware(finished.started_at)
            f_end = _aware(finished.ended_at)
            if f_start < _aware(start_dt) < f_end:
                finished.ended_at = start_dt
                finished.duration_seconds = max(0, int((_aware(start_dt) - f_start).total_seconds()))
                finished.updated_at = now
                finished.sync_status = "synced"

    entry = TimeEntry(
        id=new_id(),
        user_id=user_id,
        activity_id=activity.id,
        parent_activity_ids=activity.parent_activity_id or "",
        started_at=start_dt,
        ended_at=None,
        duration_seconds=0,
        comment=body.comment or "",
        tags=tags_str,
        created_at=now,
        updated_at=now,
        sync_status="synced",
    )
    db.add(entry)
    db.commit()

    data = entry_out(entry)
    data["activity"] = activity_out(activity)
    data["duration_seconds"] = max(0, int((now - _aware(entry.started_at)).total_seconds()))

    st = get_tracking_status(db=db, user_id=user_id)
    manager.broadcast_sync(user_id, {"event": "timer_started", "data": st})
    publish_discovery_and_state(
        running=True,
        activity_name=activity.name,
        duration_seconds=data["duration_seconds"],
        started_at=iso(entry.started_at),
    )
    return {"running": True, "entry": data}


@api_router.post("/timer/stop")
def stop_timer(body: Optional[TimerStopIn] = Body(default=None), db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    now = utcnow()
    entry_id = body.entry_id if body else None
    stop_dt = parse_dt(body.ended_at) if (body and body.ended_at) else now

    query = db.query(TimeEntry).filter(
        TimeEntry.user_id == user_id,
        TimeEntry.ended_at.is_(None),
        TimeEntry.deleted_at.is_(None),
    )
    if entry_id:
        query = query.filter(TimeEntry.id == entry_id)

    running_entries = query.order_by(TimeEntry.started_at.desc()).all()
    if not running_entries:
        return {"running": False, "stopped": None}

    entries_to_stop = running_entries
    if body and body.activity_name:
        target_act, target_tag_id = _resolve_activity_and_inferred_tag(
            db=db,
            user_id=user_id,
            activity_id=None,
            activity_name=body.activity_name,
        )
        if target_act is None:
            return {"running": True, "stopped": None, "skipped_different_activity": True}
        entries_to_stop = [
            e
            for e in running_entries
            if e.activity_id == target_act.id and (target_tag_id is None or target_tag_id in _entry_tag_ids(e.tags))
        ]
        if not entries_to_stop:
            return {"running": True, "stopped": None, "skipped_different_activity": True}

    stopped_entries = []
    for entry in entries_to_stop:
        entry.ended_at = stop_dt
        entry.duration_seconds = max(0, int((_aware(stop_dt) - _aware(entry.started_at)).total_seconds()))
        entry.updated_at = now
        entry.sync_status = "synced"
        data = entry_out(entry)
        act = db.query(Activity).filter(Activity.id == entry.activity_id).first()
        if act:
            data["activity_name"] = act.name
            data["activity"] = activity_out(act)
        stopped_entries.append(data)

    db.commit()

    st = get_tracking_status(db=db, user_id=user_id)
    still_running = bool(st.get("running"))
    manager.broadcast_sync(user_id, {"event": "timer_stopped", "data": st})
    publish_discovery_and_state(
        running=still_running,
        activity_name=st.get("activity") if still_running else None,
        duration_seconds=int(st.get("duration_seconds") or 0) if still_running else 0,
        started_at=st.get("started_at") if still_running else None,
    )
    return {"running": still_running, "stopped": stopped_entries[0] if stopped_entries else None}


# ---------------------------------------------------------------------------
# Home Assistant Assist / Voice Control & Sensor
# ---------------------------------------------------------------------------

@api_router.get("/assist/status")
def assist_status(db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    """Convenient endpoint for Home Assistant REST sensors."""
    return get_tracking_status(db=db, user_id=user_id)


@api_router.post("/assist/process", response_model=AssistOut)
def assist_process(body: AssistIn, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    """Processes natural language voice/assist commands with fuzzy activity matching."""
    raw = body.text.strip()
    low = raw.lower()

    # 1. Stop Intent
    stop_triggers = ["stopp", "stop", "beende", "anhalt", "fertig", "aus", "pause beenden", "aufhören", "halt an"]
    if any(t in low for t in stop_triggers) and not any(t in low for t in ["was ", "status", "wie lange"]):
        stop_res = stop_timer(body=None, db=db, user_id=user_id)
        stopped = stop_res.get("stopped")
        if stopped:
            act_name = stopped.get("activity_name") or "Aktivität"
            dur_sec = stopped.get("duration_seconds") or 0
            dur_min = max(1, dur_sec // 60)
            return AssistOut(
                intent="stop",
                response=f"Tracking für {act_name} nach {dur_min} Minuten beendet.",
                running=False,
                activity_name=act_name,
                duration_seconds=dur_sec,
                entry=stopped,
            )
        return AssistOut(
            intent="stop",
            response="Aktuell läuft keine aktive Zeiterfassung zum Stoppen.",
            running=False,
        )

    # 2. Status / Query Intent
    query_triggers = ["was läuft", "was tracke", "status", "wie lange", "läuft gerade", "was mache ich", "aktuelle aktivität"]
    if any(t in low for t in query_triggers) or low in ["was", "läuft was", "läuft noch was"]:
        curr = get_current_timer(db=db, user_id=user_id)
        if curr.get("running") and curr.get("entry"):
            entry = curr["entry"]
            act = entry.get("activity")
            act_name = act.get("name") if act else "Unbekannt"
            dur_sec = entry.get("duration_seconds", 0)
            dur_min = max(0, dur_sec // 60)
            return AssistOut(
                intent="status",
                response=f"Aktuell läuft seit {dur_min} Minuten die Aktivität {act_name}.",
                running=True,
                activity_name=act_name,
                duration_seconds=dur_sec,
                entry=entry,
            )
        return AssistOut(
            intent="status",
            response="Aktuell läuft keine Zeiterfassung.",
            running=False,
        )

    # 3. Start Intent: Extract candidate activity text
    candidate = re.sub(
        r"^(bitte\s+)?(starte|tracke|beginne|logge|erfasse|mache|nimm|start|track)\s+(mal\s+)?(das\s+|die\s+|den\s+|ein\s+|eine\s+)?(tracking\s+(von|für)\s+|zeiterfassung\s+(von|für)\s+)?",
        "",
        low,
        flags=re.IGNORECASE,
    ).strip()
    candidate = re.sub(r"^(die|das|der|den|ein|eine|für|von)\s+", "", candidate).strip()
    candidate = candidate.rstrip(".!?,")

    if not candidate:
        return AssistOut(
            intent="unknown",
            response="Welche Aktivität möchtest du starten?",
            running=False,
        )

    all_acts = (
        db.query(Activity)
        .filter(Activity.user_id == user_id, Activity.deleted_at.is_(None), Activity.archived.is_(False))
        .all()
    )
    if not all_acts:
        return AssistOut(
            intent="unknown",
            response="Es sind noch keine Aktivitäten im TimeTracker angelegt.",
            running=False,
        )

    # A) Exact or case-insensitive match
    matched = next((a for a in all_acts if a.name.lower() == candidate), None)

    # B) Substring / prefix match
    if not matched:
        matched = next((a for a in all_acts if candidate in a.name.lower() or a.name.lower() in candidate), None)

    # C) Fuzzy match using difflib
    if not matched:
        matches = difflib.get_close_matches(candidate, [a.name.lower() for a in all_acts], n=1, cutoff=0.45)
        if matches:
            matched = next((a for a in all_acts if a.name.lower() == matches[0]), None)

    if matched:
        start_res = start_timer(body=TimerStartIn(activity_id=matched.id), db=db, user_id=user_id)
        return AssistOut(
            intent="start",
            response=f"Tracking für {matched.name} gestartet.",
            running=True,
            activity_name=matched.name,
            entry=start_res.get("entry"),
        )
    else:
        top_names = ", ".join(a.name for a in all_acts[:4])
        return AssistOut(
            intent="unknown",
            response=f"Aktivität '{candidate}' wurde nicht gefunden. Verfügbar sind z. B.: {top_names}.",
            running=False,
        )


@api_router.get("/assist/mqtt_discovery")
def assist_mqtt_discovery(user_id: str = Depends(require_user)):
    """Returns Home Assistant MQTT Autodiscovery configurations and state topics."""
    return {
        "device": get_ha_device_info(),
        "configs": get_ha_discovery_payloads(),
        "state_topic": f"{MQTT_TOPIC_PREFIX}/state",
    }


ALLOWED_WS_DEVICES = {"laptop", "pc", "handy", "tablet", "web"}


def _normalize_ws_device(raw: Optional[str]) -> str:
    val = (raw or "").strip().lower()
    return val if val in ALLOWED_WS_DEVICES else "unknown"


@api_router.websocket("/ws")
async def websocket_events(
    websocket: WebSocket,
    token: Optional[str] = Query(None),
    device: Optional[str] = Query(None),
):
    """Real-time event stream over WebSocket for Web dashboards, overlays, and Home Assistant."""
    db = SessionLocal()
    user_id = None
    norm_device = _normalize_ws_device(device)
    try:
        if token:
            user_id = authenticate_token(token, db)
        if not user_id:
            await websocket.close(code=4003)
            return

        await manager.connect(user_id, websocket, device=norm_device)
        connected_devices = await manager.connected_devices(user_id)

        # Immediately send current state snapshot
        status = assist_status(db=db, user_id=user_id)
        await websocket.send_json({
            "event": "connected",
            "server_time": iso(utcnow()),
            "device": norm_device,
            "connected_devices": connected_devices,
            "status": status,
        })

        while True:
            msg = await websocket.receive_text()
            try:
                data = json.loads(msg)
                action = data.get("action")
                if action == "status":
                    st = assist_status(db=db, user_id=user_id)
                    await websocket.send_json({"event": "status", "data": st})
                elif action == "ping":
                    await websocket.send_json({"event": "pong", "time": iso(utcnow())})
            except Exception:
                pass
    except WebSocketDisconnect:
        if user_id:
            await manager.disconnect(user_id, websocket)
    except Exception:
        if user_id:
            await manager.disconnect(user_id, websocket)
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Server-side Alarms & Pomodoro
# ---------------------------------------------------------------------------

class AlarmCreateIn(BaseModel):
    fire_at: str
    label: str = ""
    bib_mode: bool = True


class AlarmPatchIn(BaseModel):
    label: Optional[str] = None
    fire_at: Optional[str] = None
    enabled: Optional[bool] = None
    bib_mode: Optional[bool] = None


class AlarmSnoozeIn(BaseModel):
    minutes: int = 5


@api_router.post("/alarms")
def create_alarm(
    body: AlarmCreateIn,
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    now = utcnow()
    fire_dt = parse_dt(body.fire_at)
    alarm = Alarm(
        id=new_id(),
        user_id=user_id,
        label=(body.label or "").strip()[:200],
        fire_at=fire_dt,
        enabled=True,
        bib_mode=bool(body.bib_mode),
        status="scheduled",
        snooze_count=0,
        created_at=now,
        updated_at=now,
    )
    db.add(alarm)
    db.commit()
    db.refresh(alarm)
    out = alarm_payload(alarm)
    manager.broadcast_sync(user_id, {"event": "alarm_updated", "data": out})
    return out


@api_router.get("/alarms")
def list_alarms(
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    rows = (
        db.query(Alarm)
        .filter(Alarm.user_id == user_id, Alarm.deleted_at.is_(None))
        .order_by(Alarm.fire_at.asc())
        .all()
    )
    return [alarm_payload(a) for a in rows]


@api_router.patch("/alarms/{alarm_id}")
def update_alarm(
    alarm_id: str,
    body: AlarmPatchIn,
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    alarm = (
        db.query(Alarm)
        .filter(Alarm.id == alarm_id, Alarm.user_id == user_id, Alarm.deleted_at.is_(None))
        .first()
    )
    if alarm is None:
        raise HTTPException(status_code=404, detail="Alarm not found")
    if body.label is not None:
        alarm.label = body.label.strip()[:200]
    if body.fire_at is not None:
        alarm.fire_at = parse_dt(body.fire_at)
        alarm.status = "scheduled"
        alarm.fired_at = None
        alarm.ring_until = None
    if body.enabled is not None:
        alarm.enabled = bool(body.enabled)
    if body.bib_mode is not None:
        alarm.bib_mode = bool(body.bib_mode)
    alarm.updated_at = utcnow()
    db.commit()
    db.refresh(alarm)
    out = alarm_payload(alarm)
    manager.broadcast_sync(user_id, {"event": "alarm_updated", "data": out})
    return out


@api_router.delete("/alarms/{alarm_id}")
def delete_alarm(
    alarm_id: str,
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    alarm = (
        db.query(Alarm)
        .filter(Alarm.id == alarm_id, Alarm.user_id == user_id, Alarm.deleted_at.is_(None))
        .first()
    )
    if alarm is None:
        raise HTTPException(status_code=404, detail="Alarm not found")
    now = utcnow()
    alarm.deleted_at = now
    alarm.enabled = False
    alarm.updated_at = now
    db.commit()
    manager.broadcast_sync(user_id, {"event": "alarm_dismissed", "data": alarm_payload(alarm)})
    return {"deleted": True, "id": alarm_id}


@api_router.post("/alarms/{alarm_id}/snooze")
def snooze_alarm(
    alarm_id: str,
    body: Optional[AlarmSnoozeIn] = Body(default=None),
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    alarm = (
        db.query(Alarm)
        .filter(Alarm.id == alarm_id, Alarm.user_id == user_id, Alarm.deleted_at.is_(None))
        .first()
    )
    if alarm is None:
        raise HTTPException(status_code=404, detail="Alarm not found")
    mins = max(1, min(60, int(body.minutes) if body else 5))
    now = utcnow()
    alarm.fire_at = now + timedelta(minutes=mins)
    alarm.status = "snoozed"
    alarm.enabled = True
    alarm.snooze_count = (alarm.snooze_count or 0) + 1
    alarm.fired_at = None
    alarm.ring_until = None
    alarm.updated_at = now
    db.commit()
    db.refresh(alarm)
    out = alarm_payload(alarm)
    manager.broadcast_sync(user_id, {"event": "alarm_updated", "data": out})
    return out


@api_router.post("/alarms/{alarm_id}/dismiss")
def dismiss_alarm(
    alarm_id: str,
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    alarm = (
        db.query(Alarm)
        .filter(Alarm.id == alarm_id, Alarm.user_id == user_id, Alarm.deleted_at.is_(None))
        .first()
    )
    if alarm is None:
        raise HTTPException(status_code=404, detail="Alarm not found")
    alarm.status = "dismissed"
    alarm.enabled = False
    alarm.updated_at = utcnow()
    db.commit()
    db.refresh(alarm)
    out = alarm_payload(alarm)
    manager.broadcast_sync(user_id, {"event": "alarm_dismissed", "data": out})
    return out


class PomodoroConfigIn(BaseModel):
    work_min: Optional[int] = None
    break_min: Optional[int] = None
    auto_alternate: Optional[bool] = None
    bib_mode: Optional[bool] = None


class PomodoroStartIn(BaseModel):
    activity_id: Optional[str] = None
    work_min: Optional[int] = None
    break_min: Optional[int] = None


class PomodoroNextIn(BaseModel):
    switch_activity: bool = True


class PomodoroExtendBreakIn(BaseModel):
    minutes: int = 5


def _load_pomodoro_config(db: Session, user_id: str) -> dict:
    row = (
        db.query(SyncAppConfig)
        .filter(
            SyncAppConfig.user_id == user_id,
            SyncAppConfig.entity_type == "app_settings",
            SyncAppConfig.id == "default",
            SyncAppConfig.deleted_at.is_(None),
        )
        .first()
    )
    prefs: dict[str, Any] = {}
    if row is not None and row.data:
        try:
            loaded = json.loads(row.data)
            if isinstance(loaded.get("prefs"), dict):
                prefs = loaded["prefs"]
        except Exception:
            prefs = {}
    work_raw = prefs.get("pomodoro_work_min", prefs.get("pomodoro_minutes", 25))
    try:
        work_min = max(1, min(240, int(work_raw)))
    except (TypeError, ValueError):
        work_min = 25
    try:
        break_min = max(1, min(120, int(prefs.get("pomodoro_break_min", 5))))
    except (TypeError, ValueError):
        break_min = 5
    return {
        "work_min": work_min,
        "break_min": break_min,
        "auto_alternate": bool(prefs.get("pomodoro_auto_alternate", True)),
        "bib_mode": bool(prefs.get("pomodoro_bib_mode", True)),
    }


def _find_pause_activity(db: Session, user_id: str) -> Optional[Activity]:
    acts = (
        db.query(Activity)
        .filter(Activity.user_id == user_id, Activity.deleted_at.is_(None), Activity.archived.is_(False))
        .order_by(Activity.sort_order.asc())
        .all()
    )
    exact = next((a for a in acts if a.name.strip().lower() == "pause"), None)
    if exact:
        return exact
    return next(
        (a for a in acts if "pause" in a.name.lower() or "break" in a.name.lower()),
        None,
    )


def _get_open_pomodoro_cycle(db: Session, user_id: str) -> Optional[PomodoroCycle]:
    return (
        db.query(PomodoroCycle)
        .filter(
            PomodoroCycle.user_id == user_id,
            PomodoroCycle.phase.in_(("work", "break", "awaiting_confirm")),
        )
        .order_by(PomodoroCycle.started_at.desc())
        .first()
    )


@api_router.get("/pomodoro/config")
def get_pomodoro_config(
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    return _load_pomodoro_config(db, user_id)


@api_router.post("/pomodoro/config")
def set_pomodoro_config(
    body: PomodoroConfigIn,
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    cur = _load_pomodoro_config(db, user_id)
    work_min = max(1, min(240, int(body.work_min))) if body.work_min is not None else cur["work_min"]
    break_min = max(1, min(120, int(body.break_min))) if body.break_min is not None else cur["break_min"]
    auto_alternate = bool(body.auto_alternate) if body.auto_alternate is not None else cur["auto_alternate"]
    bib_mode = bool(body.bib_mode) if body.bib_mode is not None else cur["bib_mode"]
    patch_app_settings_prefs(
        body=AppSettingsPrefsPatch(
            prefs={
                "pomodoro_work_min": work_min,
                "pomodoro_break_min": break_min,
                "pomodoro_auto_alternate": auto_alternate,
                "pomodoro_bib_mode": bib_mode,
                "pomodoro_minutes": work_min,
            }
        ),
        db=db,
        user_id=user_id,
    )
    out = {
        "work_min": work_min,
        "break_min": break_min,
        "auto_alternate": auto_alternate,
        "bib_mode": bib_mode,
    }
    manager.broadcast_sync(user_id, {"event": "pomodoro_config_updated", "data": out})
    return out


@api_router.post("/pomodoro/start")
def start_pomodoro(
    body: Optional[PomodoroStartIn] = Body(default=None),
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    now = utcnow()
    cfg = _load_pomodoro_config(db, user_id)
    work_min = max(1, min(240, int(body.work_min))) if (body and body.work_min is not None) else cfg["work_min"]
    break_min = max(1, min(120, int(body.break_min))) if (body and body.break_min is not None) else cfg["break_min"]

    open_cycles = (
        db.query(PomodoroCycle)
        .filter(
            PomodoroCycle.user_id == user_id,
            PomodoroCycle.phase.in_(("work", "break", "awaiting_confirm")),
        )
        .all()
    )
    for old in open_cycles:
        old.phase = "aborted"
        old.aborted = True
        old.ended_at = now
        old.updated_at = now

    activity_id = body.activity_id if (body and body.activity_id) else None
    if not activity_id:
        running = (
            db.query(TimeEntry)
            .filter(TimeEntry.user_id == user_id, TimeEntry.ended_at.is_(None), TimeEntry.deleted_at.is_(None))
            .order_by(TimeEntry.started_at.desc())
            .first()
        )
        if running:
            activity_id = running.activity_id

    cycle = PomodoroCycle(
        id=new_id(),
        user_id=user_id,
        started_at=now,
        ended_at=None,
        work_min=work_min,
        break_min=break_min,
        phase="work",
        phase_started_at=now,
        phase_ends_at=now + timedelta(minutes=work_min),
        extra_break_min=0,
        aborted=False,
        activity_id=activity_id,
        created_at=now,
        updated_at=now,
    )
    db.add(cycle)
    db.commit()
    db.refresh(cycle)
    out = cycle_payload(cycle)
    manager.broadcast_sync(user_id, {"event": "pomodoro_phase_changed", "data": out})
    return out


@api_router.post("/pomodoro/next")
def next_pomodoro_phase(
    body: Optional[PomodoroNextIn] = Body(default=None),
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    switch_activity = bool(body.switch_activity) if body is not None else True
    cycle = _get_open_pomodoro_cycle(db, user_id)
    if cycle is None:
        raise HTTPException(status_code=404, detail="No active Pomodoro cycle")

    now = utcnow()
    cfg = _load_pomodoro_config(db, user_id)
    is_work = cycle.phase == "work" or (
        cycle.phase == "awaiting_confirm"
        and cycle.ended_at is None
        and _aware(cycle.phase_started_at) == _aware(cycle.started_at)
    )

    if is_work:
        cycle.phase = "break"
        cycle.phase_started_at = now
        cycle.phase_ends_at = now + timedelta(minutes=cycle.break_min)
        cycle.updated_at = now
        db.commit()
        db.refresh(cycle)
        if switch_activity:
            pause_act = _find_pause_activity(db, user_id)
            if pause_act is not None:
                start_timer(body=TimerStartIn(activity_id=pause_act.id), db=db, user_id=user_id)
        out = cycle_payload(cycle)
        manager.broadcast_sync(user_id, {"event": "pomodoro_phase_changed", "data": out})
        return {"completed_cycle": None, "current_cycle": out}

    # Completing break phase
    prev_activity_id = cycle.activity_id
    cycle.phase = "completed"
    cycle.ended_at = now
    cycle.aborted = False
    cycle.updated_at = now
    db.commit()
    db.refresh(cycle)
    completed_out = cycle_payload(cycle)

    next_out = None
    if cfg["auto_alternate"]:
        new_cycle = PomodoroCycle(
            id=new_id(),
            user_id=user_id,
            started_at=now,
            ended_at=None,
            work_min=cfg["work_min"],
            break_min=cfg["break_min"],
            phase="work",
            phase_started_at=now,
            phase_ends_at=now + timedelta(minutes=cfg["work_min"]),
            extra_break_min=0,
            aborted=False,
            activity_id=prev_activity_id,
            created_at=now,
            updated_at=now,
        )
        db.add(new_cycle)
        db.commit()
        db.refresh(new_cycle)
        next_out = cycle_payload(new_cycle)
        if switch_activity and prev_activity_id:
            prev_act = (
                db.query(Activity)
                .filter(Activity.id == prev_activity_id, Activity.user_id == user_id, Activity.deleted_at.is_(None))
                .first()
            )
            if prev_act is not None:
                start_timer(body=TimerStartIn(activity_id=prev_act.id), db=db, user_id=user_id)

    broadcast_data = next_out if next_out is not None else completed_out
    manager.broadcast_sync(user_id, {"event": "pomodoro_phase_changed", "data": broadcast_data})
    return {"completed_cycle": completed_out, "current_cycle": next_out}


@api_router.post("/pomodoro/extend-break")
def extend_pomodoro_break(
    body: Optional[PomodoroExtendBreakIn] = Body(default=None),
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    cycle = _get_open_pomodoro_cycle(db, user_id)
    if cycle is None:
        raise HTTPException(status_code=404, detail="No active Pomodoro cycle")
    in_break = cycle.phase == "break" or (
        cycle.phase == "awaiting_confirm"
        and cycle.ended_at is None
        and _aware(cycle.phase_started_at) != _aware(cycle.started_at)
    )
    if not in_break:
        raise HTTPException(status_code=400, detail="Current Pomodoro phase is not a break")
    mins = max(1, min(60, int(body.minutes) if body else 5))
    now = utcnow()
    base_end = max(_aware(cycle.phase_ends_at), now)
    cycle.phase = "break"
    cycle.extra_break_min = (cycle.extra_break_min or 0) + mins
    cycle.phase_ends_at = base_end + timedelta(minutes=mins)
    cycle.updated_at = now
    db.commit()
    db.refresh(cycle)
    out = cycle_payload(cycle)
    manager.broadcast_sync(user_id, {"event": "pomodoro_phase_changed", "data": out})
    return out


@api_router.post("/pomodoro/stop")
def stop_pomodoro(
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    cycle = _get_open_pomodoro_cycle(db, user_id)
    if cycle is None:
        return {"stopped": None}
    now = utcnow()
    cycle.phase = "aborted"
    cycle.aborted = True
    cycle.ended_at = now
    cycle.updated_at = now
    db.commit()
    db.refresh(cycle)
    out = cycle_payload(cycle)
    manager.broadcast_sync(user_id, {"event": "pomodoro_phase_changed", "data": out})
    return {"stopped": out}


@api_router.get("/pomodoro/stats")
def get_pomodoro_stats(
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    cfg = _load_pomodoro_config(db, user_id)
    current = _get_open_pomodoro_cycle(db, user_id)
    finished = (
        db.query(PomodoroCycle)
        .filter(
            PomodoroCycle.user_id == user_id,
            PomodoroCycle.phase.in_(("completed", "aborted")),
        )
        .order_by(PomodoroCycle.started_at.desc(), PomodoroCycle.created_at.desc())
        .all()
    )
    consecutive = 0
    for c in finished:
        if c.phase == "completed" and not c.aborted:
            consecutive += 1
        else:
            break
    today_start = utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    completed_today = sum(
        1
        for c in finished
        if c.phase == "completed" and not c.aborted and _aware(c.started_at) >= today_start
    )
    aborted_today = sum(
        1
        for c in finished
        if c.aborted and _aware(c.started_at) >= today_start
    )
    return {
        "config": cfg,
        "current_cycle": cycle_payload(current) if current else None,
        "consecutive_cycles": consecutive,
        "total_completed_today": completed_today,
        "total_aborted_today": aborted_today,
    }



# ---------------------------------------------------------------------------
# Dashboard
# ---------------------------------------------------------------------------

def _day_bounds(date_str: str) -> tuple:
    day = datetime.strptime(date_str, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    return day, day + timedelta(days=1)


@api_router.get("/dashboard/day")
def dashboard_day(date: str, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    start, end = _day_bounds(date)
    entries = (
        db.query(TimeEntry)
        .filter(
            TimeEntry.user_id == user_id,
            TimeEntry.deleted_at.is_(None),
            TimeEntry.started_at >= start,
            TimeEntry.started_at < end,
        )
        .order_by(TimeEntry.started_at)
        .all()
    )
    total = sum((e.duration_seconds or 0) for e in entries)
    return {
        "date": date,
        "total_seconds": total,
        "entries": [entry_out(e) for e in entries],
    }


@api_router.get("/dashboard/summary")
def dashboard_summary(
    from_: str = Query(alias="from"),
    to: str = Query(alias="to"),
    group_by: str = "activity",
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    start = parse_dt(from_)
    end = parse_dt(to)
    entries = (
        db.query(TimeEntry)
        .filter(
            TimeEntry.user_id == user_id,
            TimeEntry.deleted_at.is_(None),
            TimeEntry.started_at >= start,
            TimeEntry.started_at < end,
        )
        .all()
    )
    total = sum((e.duration_seconds or 0) for e in entries)
    buckets: dict = {}
    for e in entries:
        key = e.activity_id
        current = buckets.get(key, 0)
        buckets[key] = current + (e.duration_seconds or 0)
    return {
        "from": from_,
        "to": to,
        "total_seconds": total,
        "by_activity": [{"activity_id": k, "seconds": v} for k, v in sorted(buckets.items())],
    }


@api_router.get("/dashboard/heatmap")
def dashboard_heatmap(
    from_: str = Query(alias="from"),
    to: str = Query(alias="to"),
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    start = parse_dt(from_)
    end = parse_dt(to)
    rows = (
        db.query(
            func.date(TimeEntry.started_at).label("day"),
            func.sum(TimeEntry.duration_seconds).label("seconds"),
        )
        .filter(
            TimeEntry.user_id == user_id,
            TimeEntry.deleted_at.is_(None),
            TimeEntry.started_at >= start,
            TimeEntry.started_at < end,
        )
        .group_by("day")
        .all()
    )
    return {"days": [{"date": str(r.day), "seconds": int(r.seconds or 0)} for r in rows]}


# ---------------------------------------------------------------------------
# Goals
# ---------------------------------------------------------------------------

class GoalIn(BaseModel):
    id: Optional[str] = None
    activity_id: str
    goal_type: str = "seconds_per_week"
    goal_value: float = 0
    updated_at: Optional[str] = None


def goal_out(g: Goal) -> dict:
    return {
        "id": g.id,
        "activity_id": g.activity_id,
        "goal_type": g.goal_type,
        "goal_value": g.goal_value,
        "created_at": iso(g.created_at),
        "updated_at": iso(g.updated_at),
        "deleted_at": iso(g.deleted_at),
    }


@api_router.get("/goals")
def list_goals(db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    goals = db.query(Goal).filter(Goal.user_id == user_id, Goal.deleted_at.is_(None)).all()
    return [goal_out(g) for g in goals]


@api_router.post("/goals")
def create_goal(body: GoalIn, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    goal = Goal(
        id=body.id or new_id(),
        user_id=user_id,
        activity_id=body.activity_id,
        goal_type=body.goal_type,
        goal_value=body.goal_value,
        updated_at=parse_dt(body.updated_at) if body.updated_at else utcnow(),
    )
    db.add(goal)
    db.commit()
    return goal_out(goal)


@api_router.patch("/goals/{goal_id}")
def update_goal(goal_id: str, body: GoalIn, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    goal = db.query(Goal).filter(Goal.id == goal_id, Goal.user_id == user_id).first()
    if goal is None:
        raise HTTPException(status_code=404, detail="Goal not found")
    goal.activity_id = body.activity_id
    goal.goal_type = body.goal_type
    goal.goal_value = body.goal_value
    goal.updated_at = parse_dt(body.updated_at) if body.updated_at else utcnow()
    db.commit()
    return goal_out(goal)


# ---------------------------------------------------------------------------
# Sync
# ---------------------------------------------------------------------------

class SyncPushItem(BaseModel):
    entity_type: str
    data: dict


class SyncPushRequest(BaseModel):
    items: list[SyncPushItem]


TIMETABLE_TYPES = (
    "timetable_event",
    "timetable_override",
    "timetable_day",
    "timetable_todo",
    "subject_goal",
)

CONFIG_TYPES = (
    "app_settings",
    "app_config_extras",
)


def _get_user_app_setting_bool(
    db: Session,
    user_id: str,
    key: str,
    default: bool = False,
    config_map: dict[tuple[str, str], SyncAppConfig] | None = None,
) -> bool:
    row = config_map.get(("app_settings", "default")) if config_map is not None else None
    if row is None:
        row = (
            db.query(SyncAppConfig)
            .filter(
                SyncAppConfig.user_id == user_id,
                SyncAppConfig.entity_type == "app_settings",
                SyncAppConfig.id == "default",
                SyncAppConfig.deleted_at.is_(None),
            )
            .first()
        )
    if row is None or row.deleted_at is not None:
        return default
    try:
        payload = json.loads(row.data)
        val = (payload.get("prefs") or {}).get(key, default)
        return default if val is None else bool(val)
    except Exception:
        return default


def _get_user_allow_multitasking(
    db: Session,
    user_id: str,
    config_map: dict[tuple[str, str], SyncAppConfig] | None = None,
) -> bool:
    return _get_user_app_setting_bool(
        db=db,
        user_id=user_id,
        key="allowMultitasking",
        default=False,
        config_map=config_map,
    )


def _get_user_show_comment_input(
    db: Session,
    user_id: str,
    config_map: dict[tuple[str, str], SyncAppConfig] | None = None,
) -> bool:
    return _get_user_app_setting_bool(
        db=db,
        user_id=user_id,
        key="showCommentInput",
        default=False,
        config_map=config_map,
    )


def _has_newer_entry_than(
    db: Session,
    entries_map: dict[str, TimeEntry],
    user_id: str,
    incoming_started: datetime,
    exclude_id: str,
) -> bool:
    incoming_dt = _aware(incoming_started)
    grace_dt = incoming_dt + timedelta(seconds=5)
    future_limit = utcnow() + timedelta(seconds=5)
    has_newer_db = (
        db.query(TimeEntry.id)
        .filter(
            TimeEntry.user_id == user_id,
            TimeEntry.deleted_at.is_(None),
            TimeEntry.id != exclude_id,
            or_(
                TimeEntry.started_at > grace_dt,
                and_(
                    TimeEntry.ended_at.is_not(None),
                    TimeEntry.ended_at > grace_dt,
                    TimeEntry.ended_at <= future_limit,
                ),
            ),
        )
        .first()
        is not None
    )
    if has_newer_db:
        return True
    return any(
        e.user_id == user_id
        and e.deleted_at is None
        and e.id != exclude_id
        and (
            _aware(e.started_at) > grace_dt
            or (e.ended_at is not None and grace_dt < _aware(e.ended_at) <= future_limit)
        )
        for e in entries_map.values()
    )


def _close_other_running_entries(
    db: Session,
    entries_map: dict[str, TimeEntry],
    user_id: str,
    cutoff_dt: datetime,
    exclude_id: str,
    incoming_ended: datetime | None = None,
) -> None:
    other_running = {
        e.id: e
        for e in (
            db.query(TimeEntry)
            .filter(
                TimeEntry.user_id == user_id,
                TimeEntry.ended_at.is_(None),
                TimeEntry.deleted_at.is_(None),
                TimeEntry.id != exclude_id,
            )
            .all()
        )
    }
    for mem_entry in entries_map.values():
        if (
            mem_entry.user_id == user_id
            and mem_entry.ended_at is None
            and mem_entry.deleted_at is None
            and mem_entry.id != exclude_id
        ):
            other_running[mem_entry.id] = mem_entry

    now_sync = utcnow()
    cutoff_aware = _aware(cutoff_dt)
    end_aware = _aware(incoming_ended) if incoming_ended is not None else None
    for other in other_running.values():
        o_start = _aware(other.started_at)
        if end_aware is not None and o_start >= end_aware:
            # Running timer started after this finished record ended — keep it active.
            continue
        if o_start < cutoff_aware:
            other.ended_at = cutoff_aware
            other.duration_seconds = max(0, int((cutoff_aware - o_start).total_seconds()))
        else:
            other.deleted_at = now_sync
        other.updated_at = now_sync
        other.sync_status = "synced"


def is_resurrection(existing, incoming_deleted) -> bool:
    """A non tombstone push can not bring a deleted entity back.

    Deletions always win: a device that has not seen the tombstone yet
    would otherwise resurrect the entity with its next stale push.
    Re-adding an entity creates a new id, so nothing is lost.
    """
    return (
        existing is not None
        and existing.deleted_at is not None
        and incoming_deleted is None
    )


@api_router.post("/sync/push")
def sync_push(
    body: SyncPushRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    compat = _build_client_compatibility(request)
    _set_compatibility_headers(response, compat)
    if compat["update_required"]:
        return {
            "applied": 0,
            "conflicts": [],
            "server_time": iso(utcnow()),
            "client_compatibility": compat,
        }

    applied = 0
    conflicts = []

    # Batch prefetch existing entities to eliminate N+1 queries
    activity_ids = [item.data["id"] for item in body.items if item.entity_type == "activity" and "id" in item.data]
    entry_ids = [item.data["id"] for item in body.items if item.entity_type == "time_entry" and "id" in item.data]
    category_ids = [item.data["id"] for item in body.items if item.entity_type == "category" and "id" in item.data]
    tag_ids = [item.data["id"] for item in body.items if item.entity_type == "record_tag" and "id" in item.data]
    timetable_ids = [item.data["id"] for item in body.items if item.entity_type in TIMETABLE_TYPES and "id" in item.data]
    config_ids = [item.data.get("id", "default") for item in body.items if item.entity_type in CONFIG_TYPES]

    activities_map = {a.id: a for a in db.query(Activity).filter(Activity.id.in_(activity_ids)).all()} if activity_ids else {}
    entries_map = {e.id: e for e in db.query(TimeEntry).filter(TimeEntry.id.in_(entry_ids)).all()} if entry_ids else {}
    categories_map = {c.id: c for c in db.query(SyncCategory).filter(SyncCategory.id.in_(category_ids)).all()} if category_ids else {}
    tags_map = {t.id: t for t in db.query(SyncTag).filter(SyncTag.id.in_(tag_ids)).all()} if tag_ids else {}
    timetable_map = {(t.id, t.entity_type): t for t in db.query(SyncTimetable).filter(SyncTimetable.id.in_(timetable_ids)).all()} if timetable_ids else {}
    config_map = {
        (c.entity_type, c.id): c
        for c in db.query(SyncAppConfig)
        .filter(
            SyncAppConfig.user_id == user_id,
            SyncAppConfig.entity_type.in_(CONFIG_TYPES),
            SyncAppConfig.id.in_(config_ids),
        )
        .all()
    } if config_ids else {}

    push_entry_act_ids = {
        item.data["activity_id"]
        for item in body.items
        if item.entity_type == "time_entry" and item.data.get("activity_id") and item.data.get("ended_at")
    }
    active_finished_by_act: dict[str, list[TimeEntry]] = {}
    if push_entry_act_ids:
        existing_act_rows = (
            db.query(TimeEntry)
            .filter(
                TimeEntry.user_id == user_id,
                TimeEntry.activity_id.in_(push_entry_act_ids),
                TimeEntry.deleted_at.is_(None),
                TimeEntry.ended_at.is_not(None),
            )
            .all()
        )
        for row in existing_act_rows:
            active_finished_by_act.setdefault(row.activity_id, []).append(row)

    allow_multitasking = _get_user_allow_multitasking(db, user_id, config_map)

    for item in body.items:
        data = item.data
        entity_type = item.entity_type
        incoming_updated = parse_dt(data.get("updated_at")) if data.get("updated_at") else utcnow()
        incoming_deleted = parse_dt(data["deleted_at"]) if data.get("deleted_at") else None
        if entity_type == "activity":
            existing = activities_map.get(data["id"])
            if existing is not None and existing.user_id != user_id:
                conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "rejected"})
                continue
            if existing is None:
                if incoming_deleted is not None:
                    # Tombstone for an unknown activity: nothing to delete.
                    applied += 1
                    continue
                new_act = Activity(
                    id=data["id"],
                    user_id=user_id,
                    name=data.get("name", ""),
                    color=data.get("color", ""),
                    color_id=data.get("color_id", 0),
                    icon=data.get("icon", ""),
                    sort_order=data.get("sort_order", 0),
                    archived=data.get("archived", False),
                    parent_activity_id=data.get("parent_activity_id"),
                    category=data.get("category", ""),
                    goal_seconds_per_week=data.get("goal_seconds_per_week"),
                    goal_seconds_total=data.get("goal_seconds_total"),
                    goal_days_per_month=data.get("goal_days_per_month"),
                    created_at=parse_dt(data["created_at"]) if data.get("created_at") else utcnow(),
                    updated_at=incoming_updated,
                )
                db.add(new_act)
                activities_map[data["id"]] = new_act
                applied += 1
            elif is_resurrection(existing, incoming_deleted):
                conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "tombstone_kept"})
            elif incoming_updated >= _aware(existing.updated_at):
                existing.name = data.get("name", existing.name)
                existing.color = data.get("color", existing.color)
                existing.color_id = data.get("color_id", existing.color_id)
                existing.icon = data.get("icon", existing.icon)
                existing.sort_order = data.get("sort_order", existing.sort_order)
                existing.archived = data.get("archived", existing.archived)
                existing.parent_activity_id = data.get("parent_activity_id")
                existing.category = data.get("category", existing.category)
                existing.goal_seconds_per_week = data.get("goal_seconds_per_week")
                existing.goal_seconds_total = data.get("goal_seconds_total")
                existing.goal_days_per_month = data.get("goal_days_per_month")
                existing.deleted_at = incoming_deleted
                existing.updated_at = incoming_updated
                applied += 1
            else:
                conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "server_kept_newer"})
        elif entity_type == "time_entry":
            existing = entries_map.get(data["id"])
            if existing is not None and existing.user_id != user_id:
                conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "rejected"})
                continue
            if existing is None:
                if incoming_deleted is not None:
                    # Tombstone for an unknown entry: nothing to delete.
                    applied += 1
                    continue
                if not data.get("activity_id") or not data.get("started_at"):
                    conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "invalid"})
                    continue
                incoming_started = parse_dt(data["started_at"])
                incoming_ended = parse_dt(data["ended_at"]) if data.get("ended_at") else None
                computed_dur = _compute_duration_seconds(incoming_started, incoming_ended, data.get("duration_seconds", 0))
                twin = None
                if incoming_ended is not None:
                    for cand in active_finished_by_act.get(data["activity_id"], []):
                        if cand.deleted_at is not None or cand.ended_at is None:
                            continue
                        if (
                            abs((_aware(cand.started_at) - _aware(incoming_started)).total_seconds()) <= 5
                            and abs((_aware(cand.ended_at) - _aware(incoming_ended)).total_seconds()) <= 5
                        ):
                            twin = cand
                            break
                if twin is not None:
                    tomb_now = utcnow()
                    tomb_entry = TimeEntry(
                        id=data["id"],
                        user_id=user_id,
                        activity_id=data["activity_id"],
                        parent_activity_ids=data.get("parent_activity_ids", ""),
                        started_at=incoming_started,
                        ended_at=incoming_ended,
                        duration_seconds=computed_dur,
                        comment=data.get("comment", ""),
                        tags=data.get("tags", ""),
                        created_at=parse_dt(data["created_at"]) if data.get("created_at") else tomb_now,
                        updated_at=tomb_now,
                        deleted_at=tomb_now,
                        sync_status="synced",
                    )
                    db.add(tomb_entry)
                    entries_map[data["id"]] = tomb_entry
                    conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "tombstone_kept"})
                    continue
                if incoming_ended is None and not allow_multitasking:
                    if _has_newer_entry_than(db, entries_map, user_id, incoming_started, data["id"]):
                        conflicts.append(
                            {"entity_type": entity_type, "id": data["id"], "resolution": "stale_running_ignored"}
                        )
                        continue
                    _close_other_running_entries(
                        db, entries_map, user_id, incoming_started, data["id"], incoming_ended=None
                    )
                elif incoming_ended is not None and not allow_multitasking:
                    _close_other_running_entries(
                        db, entries_map, user_id, incoming_started, data["id"], incoming_ended=incoming_ended
                    )
                new_entry = TimeEntry(
                    id=data["id"],
                    user_id=user_id,
                    activity_id=data["activity_id"],
                    parent_activity_ids=data.get("parent_activity_ids", ""),
                    started_at=incoming_started,
                    ended_at=incoming_ended,
                    duration_seconds=computed_dur,
                    comment=data.get("comment", ""),
                    tags=data.get("tags", ""),
                    created_at=parse_dt(data["created_at"]) if data.get("created_at") else utcnow(),
                    updated_at=incoming_updated,
                    sync_status="synced",
                )
                db.add(new_entry)
                entries_map[data["id"]] = new_entry
                if incoming_ended is not None:
                    active_finished_by_act.setdefault(data["activity_id"], []).append(new_entry)
                applied += 1
            elif incoming_deleted is not None:
                # Tombstone for a known entry: mark deleted, keep content.
                if incoming_updated >= _aware(existing.updated_at):
                    existing.deleted_at = incoming_deleted
                    existing.updated_at = incoming_updated
                    existing.sync_status = "synced"
                    applied += 1
                else:
                    conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "server_kept_newer"})
            elif is_resurrection(existing, incoming_deleted):
                conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "tombstone_kept"})
            else:
                upd_started = parse_dt(data["started_at"])
                upd_ended = parse_dt(data["ended_at"]) if data.get("ended_at") else None
                if upd_ended is None and not allow_multitasking and _has_newer_entry_than(
                    db, entries_map, user_id, upd_started, data["id"]
                ):
                    if existing.ended_at is None and existing.deleted_at is None:
                        now_sync = utcnow()
                        existing.deleted_at = now_sync
                        existing.updated_at = now_sync
                        existing.sync_status = "synced"
                    conflicts.append(
                        {"entity_type": entity_type, "id": data["id"], "resolution": "stale_running_ignored"}
                    )
                    continue
                if incoming_updated >= _aware(existing.updated_at):
                    if upd_ended is None and not allow_multitasking:
                        _close_other_running_entries(
                            db, entries_map, user_id, upd_started, data["id"], incoming_ended=None
                        )
                    elif upd_ended is not None and not allow_multitasking:
                        _close_other_running_entries(
                            db, entries_map, user_id, upd_started, data["id"], incoming_ended=upd_ended
                        )
                    existing.activity_id = data["activity_id"]
                    existing.parent_activity_ids = data.get("parent_activity_ids", "")
                    existing.started_at = upd_started
                    existing.ended_at = upd_ended
                    existing.duration_seconds = _compute_duration_seconds(upd_started, upd_ended, data.get("duration_seconds", 0))
                    existing.comment = data.get("comment", "")
                    existing.tags = data.get("tags", "")
                    existing.deleted_at = incoming_deleted
                    existing.updated_at = incoming_updated
                    existing.sync_status = "synced"
                    applied += 1
                else:
                    conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "server_kept_newer"})
        elif entity_type in ("category", "record_tag"):
            # Generic opaque payload storage: the app owns the data layout.
            table = SyncCategory if entity_type == "category" else SyncTag
            current_map = categories_map if entity_type == "category" else tags_map
            existing = current_map.get(data["id"])
            if existing is not None and existing.user_id != user_id:
                conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "rejected"})
                continue
            incoming_deleted = parse_dt(data["deleted_at"]) if data.get("deleted_at") else None
            if existing is None:
                if incoming_deleted is not None:
                    # Tombstone for an unknown entity: nothing to delete.
                    applied += 1
                    continue
                new_cat_or_tag = table(
                    id=data["id"],
                    user_id=user_id,
                    data=json.dumps(data),
                    updated_at=incoming_updated,
                )
                db.add(new_cat_or_tag)
                current_map[data["id"]] = new_cat_or_tag
                applied += 1
            elif incoming_deleted is not None:
                if incoming_updated >= _aware(existing.updated_at):
                    existing.deleted_at = incoming_deleted
                    existing.updated_at = incoming_updated
                    applied += 1
                else:
                    conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "server_kept_newer"})
            elif is_resurrection(existing, incoming_deleted):
                conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "tombstone_kept"})
            elif incoming_updated >= _aware(existing.updated_at):
                existing.data = json.dumps(data)
                existing.deleted_at = None
                existing.updated_at = incoming_updated
                applied += 1
            else:
                conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "server_kept_newer"})
        elif entity_type in TIMETABLE_TYPES:
            # Generic opaque payload storage: the app owns the data layout.
            existing = timetable_map.get((data["id"], entity_type))
            if existing is not None and existing.user_id != user_id:
                conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "rejected"})
                continue
            if existing is None:
                if incoming_deleted is not None:
                    # Tombstone for an unknown entity: nothing to delete.
                    applied += 1
                    continue
                new_tt = SyncTimetable(
                    id=data["id"],
                    user_id=user_id,
                    entity_type=entity_type,
                    data=json.dumps(data),
                    updated_at=incoming_updated,
                )
                db.add(new_tt)
                timetable_map[(data["id"], entity_type)] = new_tt
                applied += 1
            elif is_resurrection(existing, incoming_deleted):
                conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "tombstone_kept"})
            elif incoming_deleted is not None:
                if incoming_updated >= _aware(existing.updated_at):
                    existing.deleted_at = incoming_deleted
                    existing.updated_at = incoming_updated
                    applied += 1
                else:
                    conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "server_kept_newer"})
            elif incoming_updated >= _aware(existing.updated_at):
                existing.data = json.dumps(data)
                existing.deleted_at = None
                existing.updated_at = incoming_updated
                applied += 1
            else:
                conflicts.append({"entity_type": entity_type, "id": data["id"], "resolution": "server_kept_newer"})
        elif entity_type in CONFIG_TYPES:
            config_id = str(data.get("id") or "default")
            existing = config_map.get((entity_type, config_id))
            if existing is None:
                if incoming_deleted is not None:
                    applied += 1
                    continue
                new_cfg = SyncAppConfig(
                    id=config_id,
                    user_id=user_id,
                    entity_type=entity_type,
                    data=json.dumps(data, sort_keys=True),
                    created_at=incoming_updated,
                    updated_at=incoming_updated,
                )
                db.add(new_cfg)
                config_map[(entity_type, config_id)] = new_cfg
                applied += 1
            elif incoming_deleted is not None:
                if incoming_updated >= _aware(existing.updated_at):
                    existing.deleted_at = incoming_deleted
                    existing.updated_at = incoming_updated
                    applied += 1
                else:
                    conflicts.append({"entity_type": entity_type, "id": config_id, "resolution": "server_kept_newer"})
            elif incoming_updated >= _aware(existing.updated_at):
                existing.data = json.dumps(data, sort_keys=True)
                existing.deleted_at = None
                existing.updated_at = incoming_updated
                applied += 1
            else:
                conflicts.append({"entity_type": entity_type, "id": config_id, "resolution": "server_kept_newer"})
        else:
            conflicts.append({"entity_type": entity_type, "id": data.get("id", ""), "resolution": "unknown_type"})
    for conflict in conflicts:
        db.add(
            ConflictLog(
                id=new_id(),
                user_id=user_id,
                entity_type=conflict["entity_type"],
                entity_id=conflict["id"],
                resolution=conflict["resolution"],
            ),
        )
    db.commit()
    manager.broadcast_sync(user_id, {"event": "sync_completed", "data": {"applied": applied, "conflicts": len(conflicts)}})
    return {
        "applied": applied,
        "conflicts": conflicts,
        "server_time": iso(utcnow()),
        "client_compatibility": compat,
    }


@api_router.get("/sync/pull")
def sync_pull(
    request: Request,
    response: Response,
    since: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    compat = _build_client_compatibility(request)
    _set_compatibility_headers(response, compat)
    since_dt = parse_dt(since) if since else datetime(1970, 1, 1, tzinfo=timezone.utc)
    activities = db.query(Activity).filter(Activity.user_id == user_id, Activity.updated_at > since_dt).all()
    entries = db.query(TimeEntry).filter(TimeEntry.user_id == user_id, TimeEntry.updated_at > since_dt).all()
    goals = db.query(Goal).filter(Goal.user_id == user_id, Goal.updated_at > since_dt).all()
    categories = db.query(SyncCategory).filter(SyncCategory.user_id == user_id, SyncCategory.updated_at > since_dt).all()
    tags = db.query(SyncTag).filter(SyncTag.user_id == user_id, SyncTag.updated_at > since_dt).all()

    def generic_out(row) -> dict:
        return {
            **json.loads(row.data),
            "updated_at": iso(row.updated_at),
            "deleted_at": iso(row.deleted_at),
        }

    timetable_rows = (
        db.query(SyncTimetable)
        .filter(SyncTimetable.user_id == user_id, SyncTimetable.updated_at > since_dt)
        .all()
    )
    timetable_out: dict[str, list[dict]] = {
        kind: [] for kind in (
            "timetable_events",
            "timetable_overrides",
            "timetable_days",
            "timetable_todos",
            "subject_goals",
        )
    }
    for row in timetable_rows:
        kind = row.entity_type + "s"
        if kind in timetable_out:
            timetable_out[kind].append(generic_out(row))

    config_rows = (
        db.query(SyncAppConfig)
        .filter(SyncAppConfig.user_id == user_id, SyncAppConfig.updated_at > since_dt)
        .all()
    )
    config_out: dict[str, list[dict]] = {kind: [] for kind in CONFIG_TYPES}
    for row in config_rows:
        if row.entity_type in config_out:
            config_out[row.entity_type].append({
                "id": row.id,
                **generic_out(row),
            })

    active_running = (
        db.query(TimeEntry)
        .filter(
            TimeEntry.user_id == user_id,
            TimeEntry.ended_at.is_(None),
            TimeEntry.deleted_at.is_(None),
        )
        .order_by(TimeEntry.started_at.desc())
        .all()
    )

    return {
        **{kind: items for kind, items in timetable_out.items()},
        **config_out,
        "activities": [activity_out(a) for a in activities],
        "time_entries": [entry_out(e) for e in entries],
        "active_running_entries": [entry_out(e) for e in active_running],
        "goals": [goal_out(g) for g in goals],
        "categories": [generic_out(c) for c in categories],
        "tags": [generic_out(t) for t in tags],
        "server_time": iso(utcnow()),
        "client_compatibility": compat,
    }


@api_router.get("/version")
def get_version_compatibility(request: Request, response: Response):
    compat = _build_client_compatibility(request)
    _set_compatibility_headers(response, compat)
    return compat


@api_router.get("/sync/conflicts")
def sync_conflicts(db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    rows = (
        db.query(ConflictLog)
        .filter(ConflictLog.user_id == user_id)
        .order_by(ConflictLog.created_at.desc())
        .limit(100)
        .all()
    )
    return [
        {
            "id": r.id,
            "entity_type": r.entity_type,
            "entity_id": r.entity_id,
            "resolution": r.resolution,
            "detail": r.detail,
            "created_at": iso(r.created_at),
        }
        for r in rows
    ]


@api_router.post("/sync/deduplicate")
def sync_deduplicate(db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    """Soft-delete exact-duplicate finished time entries and repair stale duration_seconds."""
    now = utcnow()
    active_finished = (
        db.query(TimeEntry)
        .filter(
            TimeEntry.user_id == user_id,
            TimeEntry.deleted_at.is_(None),
            TimeEntry.ended_at.is_not(None),
        )
        .order_by(TimeEntry.activity_id, TimeEntry.started_at, TimeEntry.ended_at, TimeEntry.created_at, TimeEntry.id)
        .all()
    )

    repaired_durations = 0
    deduplicated = 0
    kept_by_act: dict[str, list[TimeEntry]] = {}

    for entry in active_finished:
        computed = _compute_duration_seconds(entry.started_at, entry.ended_at)
        if entry.duration_seconds != computed:
            entry.duration_seconds = computed
            entry.updated_at = now
            entry.sync_status = "synced"
            repaired_durations += 1

        bucket = kept_by_act.setdefault(entry.activity_id, [])
        match_idx = None
        for idx in range(len(bucket) - 1, -1, -1):
            kept = bucket[idx]
            if (
                abs((_aware(kept.started_at) - _aware(entry.started_at)).total_seconds()) <= 5
                and abs((_aware(kept.ended_at) - _aware(entry.ended_at)).total_seconds()) <= 5
            ):
                match_idx = idx
                break
            if (_aware(entry.started_at) - _aware(kept.started_at)).total_seconds() > 5:
                break

        if match_idx is None:
            bucket.append(entry)
        else:
            kept = bucket[match_idx]
            entry_score = (bool((entry.tags or "").strip()), bool((entry.comment or "").strip()))
            kept_score = (bool((kept.tags or "").strip()), bool((kept.comment or "").strip()))
            if entry_score > kept_score:
                kept.deleted_at = now
                kept.updated_at = now
                kept.sync_status = "synced"
                bucket[match_idx] = entry
            else:
                entry.deleted_at = now
                entry.updated_at = now
                entry.sync_status = "synced"
            deduplicated += 1

    if repaired_durations > 0 or deduplicated > 0:
        db.commit()
        manager.broadcast_sync(
            user_id,
            {"event": "sync_completed", "data": {"deduplicated": deduplicated, "repaired_durations": repaired_durations}},
        )

    return {"deduplicated": deduplicated, "repaired_durations": repaired_durations}


# ---------------------------------------------------------------------------
# Export / Import
# ---------------------------------------------------------------------------

@api_router.get("/export")
def export_data(format: str = "json", db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    activities = db.query(Activity).filter(Activity.user_id == user_id).all()
    entries = db.query(TimeEntry).filter(TimeEntry.user_id == user_id).all()
    goals = db.query(Goal).filter(Goal.user_id == user_id).all()
    if format == "csv":
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["id", "activity_id", "started_at", "ended_at", "duration_seconds", "comment", "tags"])
        for e in entries:
            writer.writerow([e.id, e.activity_id, iso(e.started_at), iso(e.ended_at), e.duration_seconds, e.comment, e.tags])
        return Response(
            content=output.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=timetracker.csv"},
        )
    data = {
        "activities": [activity_out(a) for a in activities],
        "time_entries": [entry_out(e) for e in entries],
        "goals": [goal_out(g) for g in goals],
        "exported_at": iso(utcnow()),
    }
    return Response(content=json.dumps(data, indent=2), media_type="application/json")


class SimpleTimeTrackerCsvRow(BaseModel):
    rows: list[dict]


@api_router.post("/import/simple-time-tracker")
def import_simple_time_tracker(body: SimpleTimeTrackerCsvRow, db: Session = Depends(get_db), user_id: str = Depends(require_user)):
    """Import records from the Simple Time Tracker CSV export format.

    Expected columns: activity name, start time, end time (or duration), optional comment.
    """
    created = 0
    for row in body.rows:
        name = row.get("activity") or row.get("name") or ""
        if not name:
            continue
        activity = db.query(Activity).filter(Activity.user_id == user_id, Activity.name == name).first()
        if activity is None:
            activity = Activity(id=new_id(), user_id=user_id, name=name)
            db.add(activity)
            db.flush()
        started = row.get("started_at") or row.get("start")
        ended = row.get("ended_at") or row.get("end")
        if not started:
            continue
        start_dt = parse_dt(started)
        end_dt = parse_dt(ended) if ended else None
        duration = row.get("duration_seconds")
        if duration is None and end_dt is not None:
            duration = int((end_dt - start_dt).total_seconds())
        db.add(
            TimeEntry(
                id=new_id(),
                user_id=user_id,
                activity_id=activity.id,
                started_at=start_dt,
                ended_at=end_dt,
                duration_seconds=int(duration or 0),
                comment=row.get("comment", ""),
            ),
        )
        created += 1
    db.commit()
    return {"created": created}


# ---------------------------------------------------------------------------
# Per-Site Usage Tracking (e.g. YouTube total & YouTube Shorts across devices)
# ---------------------------------------------------------------------------

SITE_USAGE_GROUPS: dict[str, tuple[str, ...]] = {
    "youtube": ("youtube", "youtube_video", "youtube_shorts"),
}

_SITE_KEY_RE = re.compile(r"^[a-z0-9._-]{1,64}$")
_DEVICE_ID_RE = re.compile(r"^[a-zA-Z0-9._:@-]{1,64}$")
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _normalize_site_key(raw: str) -> str:
    site = (raw or "").strip().lower()
    if site == "*":
        return "*"
    if not _SITE_KEY_RE.match(site):
        raise HTTPException(status_code=400, detail="Invalid site key")
    return site


def _normalize_device_id(raw: Optional[str]) -> str:
    dev = (raw or "default").strip()
    if not dev:
        return "default"
    if not _DEVICE_ID_RE.match(dev):
        raise HTTPException(status_code=400, detail="Invalid device_id")
    return dev


def _normalize_usage_date(raw: Optional[str]) -> str:
    if not raw:
        return utcnow().strftime("%Y-%m-%d")
    val = raw.strip()
    if not _DATE_RE.match(val):
        raise HTTPException(status_code=400, detail="Date must be YYYY-MM-DD")
    try:
        datetime.strptime(val, "%Y-%m-%d")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid calendar date") from exc
    return val


def _site_filter_values(site: str) -> Optional[tuple[str, ...]]:
    if site == "*":
        return None
    if site in SITE_USAGE_GROUPS:
        return SITE_USAGE_GROUPS[site]
    return (site,)


def _aggregate_site_usage_rows(site: str, rows: list[SiteUsageDaily]) -> dict:
    total_seconds = 0
    breakdown: dict[str, int] = {}
    by_device: dict[str, int] = {}
    by_device_breakdown: dict[str, dict[str, int]] = {}
    latest_updated: Optional[datetime] = None

    if site == "youtube":
        breakdown["youtube_video"] = 0
        breakdown["youtube_shorts"] = 0

    for row in rows:
        secs = max(0, int(row.watched_seconds or 0))
        total_seconds += secs
        breakdown[row.site] = breakdown.get(row.site, 0) + secs
        by_device[row.device_id] = by_device.get(row.device_id, 0) + secs
        dev_map = by_device_breakdown.setdefault(row.device_id, {})
        dev_map[row.site] = dev_map.get(row.site, 0) + secs
        if row.updated_at is not None:
            row_ts = _aware(row.updated_at)
            if latest_updated is None or row_ts > latest_updated:
                latest_updated = row_ts

    return {
        "total_seconds": total_seconds,
        "total_minutes": total_seconds // 60,
        "breakdown": breakdown,
        "by_device": by_device,
        "by_device_breakdown": by_device_breakdown,
        "updated_at": iso(latest_updated),
    }


def _query_site_usage_day(db: Session, user_id: str, site: str, usage_date: str) -> dict:
    q = db.query(SiteUsageDaily).filter(
        SiteUsageDaily.user_id == user_id,
        SiteUsageDaily.usage_date == usage_date,
    )
    site_values = _site_filter_values(site)
    if site_values is not None:
        q = q.filter(SiteUsageDaily.site.in_(site_values))
    rows = q.all()
    agg = _aggregate_site_usage_rows(site, rows)
    return {
        "site": site,
        "date": usage_date,
        **agg,
    }


class SiteUsageHeartbeatItem(BaseModel):
    site: str
    delta_seconds: int = Field(..., ge=1, le=3600)
    usage_date: Optional[str] = None
    device_id: Optional[str] = "default"


class SiteUsageHeartbeatIn(BaseModel):
    site: Optional[str] = None
    delta_seconds: Optional[int] = Field(default=None, ge=1, le=3600)
    usage_date: Optional[str] = None
    device_id: Optional[str] = "default"
    items: Optional[list[SiteUsageHeartbeatItem]] = None


@api_router.post("/site-usage/heartbeat")
def record_site_usage_heartbeat(
    body: SiteUsageHeartbeatIn,
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    """Accumulate active watch/usage time deltas per site, local date, and device."""
    raw_items: list[SiteUsageHeartbeatItem] = []
    if body.items:
        raw_items.extend(body.items)
    elif body.site is not None and body.delta_seconds is not None:
        raw_items.append(
            SiteUsageHeartbeatItem(
                site=body.site,
                delta_seconds=body.delta_seconds,
                usage_date=body.usage_date,
                device_id=body.device_id,
            )
        )
    else:
        raise HTTPException(status_code=400, detail="Provide either (site, delta_seconds) or items[]")

    if len(raw_items) > 100:
        raise HTTPException(status_code=400, detail="Too many heartbeat items in one batch")

    now = utcnow()
    # Pre-aggregate duplicate (site, usage_date, device_id) keys in the batch so
    # autoflush=False cannot trigger duplicate primary-key inserts.
    aggregated: dict[tuple[str, str, str], int] = {}
    affected_dates: list[tuple[str, str]] = []
    accepted = 0
    total_batch_delta = 0

    for item in raw_items:
        site_key = _normalize_site_key(item.site)
        if site_key == "*":
            raise HTTPException(status_code=400, detail="Wildcard site not allowed in heartbeat")
        usage_date = _normalize_usage_date(item.usage_date)
        device_id = _normalize_device_id(item.device_id)
        delta = int(item.delta_seconds)
        total_batch_delta += delta
        if total_batch_delta > 7200:
            raise HTTPException(status_code=400, detail="Batch delta_seconds exceeds limit")
        key = (site_key, usage_date, device_id)
        aggregated[key] = aggregated.get(key, 0) + delta
        accepted += 1
        group_site = "youtube" if site_key in SITE_USAGE_GROUPS["youtube"] else site_key
        affected_dates.append((group_site, usage_date))

    for (site_key, usage_date, device_id), delta in aggregated.items():
        updated_rows = (
            db.query(SiteUsageDaily)
            .filter(
                SiteUsageDaily.user_id == user_id,
                SiteUsageDaily.site == site_key,
                SiteUsageDaily.usage_date == usage_date,
                SiteUsageDaily.device_id == device_id,
            )
            .update(
                {
                    SiteUsageDaily.watched_seconds: SiteUsageDaily.watched_seconds + delta,
                    SiteUsageDaily.updated_at: now,
                },
                synchronize_session=False,
            )
        )
        if updated_rows == 0:
            try:
                with db.begin_nested():
                    db.add(
                        SiteUsageDaily(
                            user_id=user_id,
                            site=site_key,
                            usage_date=usage_date,
                            device_id=device_id,
                            watched_seconds=delta,
                            updated_at=now,
                        )
                    )
                    db.flush()
            except IntegrityError:
                db.query(SiteUsageDaily).filter(
                    SiteUsageDaily.user_id == user_id,
                    SiteUsageDaily.site == site_key,
                    SiteUsageDaily.usage_date == usage_date,
                    SiteUsageDaily.device_id == device_id,
                ).update(
                    {
                        SiteUsageDaily.watched_seconds: SiteUsageDaily.watched_seconds + delta,
                        SiteUsageDaily.updated_at: now,
                    },
                    synchronize_session=False,
                )

    db.commit()

    primary_site, primary_date = affected_dates[-1]
    today_snapshot = _query_site_usage_day(db, user_id, primary_site, primary_date)
    manager.broadcast_sync(user_id, {"event": "site_usage_updated", "data": today_snapshot})
    return {
        "accepted": accepted,
        "today": today_snapshot,
    }


@api_router.get("/site-usage/today")
def get_site_usage_today(
    site: str = Query(default="youtube"),
    date: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    """Return total active usage time for a site (or group like 'youtube') on a given day."""
    site_key = _normalize_site_key(site)
    usage_date = _normalize_usage_date(date)
    return _query_site_usage_day(db, user_id, site_key, usage_date)


@api_router.get("/site-usage/summary")
def get_site_usage_summary(
    site: str = Query(default="youtube"),
    from_date: Optional[str] = Query(default=None, alias="from"),
    to_date: Optional[str] = Query(default=None, alias="to"),
    db: Session = Depends(get_db),
    user_id: str = Depends(require_user),
):
    """Return multi-day aggregated site usage across all devices."""
    site_key = _normalize_site_key(site)
    end_str = _normalize_usage_date(to_date)
    if from_date:
        start_str = _normalize_usage_date(from_date)
    else:
        start_dt = datetime.strptime(end_str, "%Y-%m-%d") - timedelta(days=6)
        start_str = start_dt.strftime("%Y-%m-%d")

    start_dt_parsed = datetime.strptime(start_str, "%Y-%m-%d")
    end_dt_parsed = datetime.strptime(end_str, "%Y-%m-%d")
    if start_dt_parsed > end_dt_parsed:
        raise HTTPException(status_code=400, detail="'from' must not be after 'to'")
    if (end_dt_parsed - start_dt_parsed).days > 366:
        raise HTTPException(status_code=400, detail="Date range must not exceed 366 days")

    q = db.query(SiteUsageDaily).filter(
        SiteUsageDaily.user_id == user_id,
        SiteUsageDaily.usage_date >= start_str,
        SiteUsageDaily.usage_date <= end_str,
    )
    site_values = _site_filter_values(site_key)
    if site_values is not None:
        q = q.filter(SiteUsageDaily.site.in_(site_values))
    rows = q.order_by(SiteUsageDaily.usage_date.asc()).all()

    by_day_rows: dict[str, list[SiteUsageDaily]] = {}
    for row in rows:
        by_day_rows.setdefault(row.usage_date, []).append(row)

    days = []
    for day_str in sorted(by_day_rows.keys()):
        day_agg = _aggregate_site_usage_rows(site_key, by_day_rows[day_str])
        days.append({"date": day_str, **day_agg})

    total_agg = _aggregate_site_usage_rows(site_key, rows)
    return {
        "site": site_key,
        "from": start_str,
        "to": end_str,
        **total_agg,
        "days": days,
    }
