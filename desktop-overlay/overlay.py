#!/usr/bin/env python3
"""Simple Time Tracker - Linux Overlay App.

A minimal always-on-top overlay that shows the current activity duration.
Uses WebSocket push events (primary) with HTTP polling fallback.
Click opens the tracking view (web dashboard). Drag to move, drag from the
bottom-right corner to scale, right-click opens the settings window.

Battery-optimized: timer display ticks locally (no poll needed while running),
WebSocket pushes on changes; while WS is connected the HTTP timer poll only runs
as a slow fallback (timer_poll_ws_ms), stats poll every stats_interval_ms and
activities/categories only every stats_meta_interval_ms. System theme is only
re-detected (subprocess) when dark_mode=auto.
"""

import json
import os
import re
import socket
import sys
import threading
import time
import webbrowser
from datetime import datetime
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import URLError
from urllib.parse import quote

try:
    import tkinter as tk
except ImportError:
    # Keep the module importable headless (e.g. for tests); only running the
    # app requires tkinter.
    tk = None

try:
    import websocket  # websocket-client
    HAS_WS = True
except ImportError:
    HAS_WS = False

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

CONFIG_DIR = Path.home() / ".config" / "st-overlay"
CONFIG_FILE = CONFIG_DIR / "config.json"

APP_VERSION = "1.0.0"

DEFAULT_CONFIG = {
    "server_url": "https://time.ts.piusdischinger.com",
    "api_token": "",
    "dashboard_url": "https://time.ts.piusdischinger.com/dashboard",
    "width": 120,
    "height": 40,
    "x": None,
    "y": None,
    "scale": 1.0,
    "dark_mode": "auto",
    "theme_check_ms": 120000,
    "use_websocket": True,
    "timer_interval_ms": 5000,        # HTTP poll while WebSocket is disconnected
    "timer_poll_ws_ms": 60000,         # slow fallback poll while WebSocket is connected
    "stats_interval_ms": 60000,       # dashboard/day + site-usage poll
    "stats_meta_interval_ms": 600000,  # activities/categories refresh (rarely change)
    "ws_reconnect_ms": 10000,
    "workday_goal_seconds": 8 * 3600,
    "weekend_goal_seconds": 5 * 3600,
    "yt_daily_budget_seconds": 2 * 3600,
    "vibe_activity_keyword": "vibe",  # KDE activity name containing this -> corner accent
    "activity_check_ms": 5000,
    "show_vibe_corner": True,   # toggle: white-green corner accent
    "show_scale_grip": True,    # toggle: scale grip triangle bottom-right
    "pomodoro_minutes": 25,   # pomodoro phase from activity start (0 = off); overlay blinks on expiry
    "show_pomodoro": False,     # show pomodoro remaining time as an extra overlay row (blink works without it)
    "countdown_minutes": 0,    # extra countdown from activity start (0 = off); blinks on expiry too
    "alarm_sound": False,      # audible bell when pomodoro/countdown expires (blinking is always on)
    "pomodoro_paused": False,  # pause pomodoro/countdown without stopping the activity
    "pomodoro_paused_at": None,      # ISO timestamp when current pause started
    "pomodoro_paused_seconds": 0,    # accumulated pause duration for the paused entry
    "pomodoro_pause_entry_id": None, # entry id that paused_seconds applies to
    "dashboard_autoclose": True,  # dashboard opened from the overlay closes when another activity starts
    "device_name": "",            # optional override: "laptop" or "pc" (auto-detected if empty)
}

# Server-Prefs (app_settings), die das Web-Dashboard steuert. Wenn der Server
# einen Wert liefert, hat er Vorrang vor der lokalen Config (Umzug der
# Pomodoro-Steuerung vom Overlay-Zusatzfenster ins Dashboard).
POMODORO_PREF_KEYS = (
    "pomodoro_minutes",
    "show_pomodoro",
    "countdown_minutes",
    "alarm_sound",
    "pomodoro_paused",
    "pomodoro_paused_at",
    "pomodoro_paused_seconds",
    "pomodoro_pause_entry_id",
)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _shade(hex_color, factor):
    """Pastell-Helligkeit anpassen (factor > 1 heller)."""
    try:
        h = hex_color.lstrip("#")
        r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
        r = min(255, int(r * factor)); g = min(255, int(g * factor)); b = min(255, int(b * factor))
        return f"#{r:02x}{g:02x}{b:02x}"
    except Exception:
        return hex_color


def load_config():
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    if CONFIG_FILE.exists():
        try:
            data = json.loads(CONFIG_FILE.read_text())
            cfg = dict(DEFAULT_CONFIG)
            cfg.update(data)
            return cfg
        except Exception:
            pass
    return dict(DEFAULT_CONFIG)


def save_config(cfg):
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2))


def api_get(cfg, path):
    url = cfg["server_url"].rstrip("/") + path
    req = Request(url, headers={"Authorization": f"Bearer {cfg['api_token']}"})
    with urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode())


def api_post(cfg, path, payload=None):
    url = cfg["server_url"].rstrip("/") + path
    body = json.dumps(payload or {}).encode()
    req = Request(
        url,
        data=body,
        headers={
            "Authorization": f"Bearer {cfg['api_token']}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode())


def fmt_duration(seconds):
    seconds = int(seconds)
    h = seconds // 3600
    m = (seconds % 3600) // 60
    s = seconds % 60
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


# Activity color palette indexed by color_id. Matches ColorMapper.availableColors
# in the Android app (core/.../ColorMapper.kt) - positions are persisted in the DB,
# do not reorder. The app stores color_id only; the "color" column is usually empty.
PALETTE = [
    "#000000", "#F53639", "#E91E63", "#9C27B0", "#673AB7", "#3F51B5",
    "#2196F3", "#03A9F4", "#00BCD4", "#009688", "#4CAF50", "#8BC34A",
    "#CDDC39", "#FFEB3B", "#FFC107", "#FF9800", "#FF5722", "#785248",
    "#607D8B",
]


def activity_color(activity):
    """Resolve an activity color: hex string, ARGB int string, or palette by color_id."""
    if not isinstance(activity, dict) or not activity:
        return ""
    raw = str(activity.get("color") or "").strip()
    if raw.startswith("#") and len(raw) in (4, 7, 9):
        return raw
    if raw.lstrip("-").isdigit():
        try:
            # ARGB int -> #RRGGBB: Tkinter kann kein Alpha (#RRGGBBAA),
            # eine 9-stellige Hex-Farbe wird als Grau fehlinterpretiert.
            return "#%06X" % (int(raw) & 0xFFFFFF)
        except Exception:
            pass
    try:
        cid = int(activity.get("color_id") or 0)
    except Exception:
        cid = 0
    if 0 <= cid < len(PALETTE):
        return PALETTE[cid]
    return ""


def fmt_remaining(seconds):
    if seconds <= 0:
        return "0:00"
    return fmt_duration(seconds)


def is_weekend_at(now):
    return now.weekday() >= 5


def is_weekend():
    return is_weekend_at(datetime.now())


def _parse_iso(s):
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except Exception:
        return None


def detect_system_dark():
    import subprocess
    for cmd in (
        ["kreadconfig6", "--file", "kdeglobals", "--group", "General", "--key", "ColorScheme"],
        ["kreadconfig5", "--file", "kdeglobals", "--group", "General", "--key", "ColorScheme"],
    ):
        try:
            out = subprocess.run(cmd, capture_output=True, text=True, timeout=3).stdout.strip()
            if out:
                return "dark" in out.lower()
        except Exception:
            pass
    try:
        out = subprocess.run(
            ["gsettings", "get", "org.gnome.desktop.interface", "color-scheme"],
            capture_output=True, text=True, timeout=3,
        ).stdout.strip().lower()
        if "dark" in out:
            return True
        if out:
            return False
    except Exception:
        pass
    return None


def resolve_dark(cfg):
    val = cfg.get("dark_mode", "auto")
    if isinstance(val, bool):
        return val
    s = str(val).strip().lower()
    if s in ("true", "1", "yes", "dark"):
        return True
    if s in ("false", "0", "no", "light"):
        return False
    detected = detect_system_dark()
    return detected if detected is not None else True


def fg_for_bg(hex_color):
    # Same YIQ rule as the web dashboard (website/index.html getContrastColor):
    # yiq >= 135 -> dark text, else white text. Green #4CAF50 has yiq ~134.6,
    # so it correctly gets white text.
    h = str(hex_color).lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    try:
        r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    except Exception:
        return "#e0e0e0"
    yiq = (r * 299 + g * 587 + b * 114) / 1000
    return "#111111" if yiq >= 135 else "#f5f5f5"


# ---------------------------------------------------------------------------
# Pure display logic (no tkinter, no implicit clock -> unit-testable)
# ---------------------------------------------------------------------------

def _now_in_tz(now, tz):
    if tz is None:
        return now.replace(tzinfo=None) if now.tzinfo else now
    return now.astimezone(tz) if now.tzinfo else now.replace(tzinfo=tz)


def _parse_json_list(raw):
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


def category_keys_of(activity, categories):
    """Normalized keys (category ids + lowercased names) of an activity.

    The server stores activity.category as a JSON list of category ids,
    e.g. '["7"]'; GET /api/categories maps id -> {"id", "name", ...}.
    Matching works on both ids and names so legacy name-based values still match.
    """
    cat_by_id = {}
    cat_by_name = {}
    for c in categories or []:
        if not isinstance(c, dict):
            continue
        cid = str(c.get("id") or "")
        name = str(c.get("name") or "").strip().lower()
        if cid:
            cat_by_id[cid] = name
            if name:
                cat_by_name[name] = cid
    keys = set()
    if isinstance(activity, dict):
        for item in _parse_json_list(activity.get("category")):
            s = str(item).strip()
            if not s:
                continue
            keys.add(s)
            keys.add(s.lower())
            if s in cat_by_id and cat_by_id[s]:
                keys.add(cat_by_id[s])
            if s.lower() in cat_by_name:
                keys.add(cat_by_name[s.lower()])
    return keys


def category_seconds_today(stats, cat_keys, now):
    """Total seconds today for entries whose activity belongs to any of cat_keys.

    Running entries (ended_at = None) count with their live duration, because
    the server still reports duration_seconds = 0 for them. `now` is passed in
    so tests are deterministic.
    """
    stats = stats or {}
    day = stats.get("day") or {}
    acts = stats.get("activities") or {}
    categories = stats.get("categories") or []
    total = 0
    for e in day.get("entries") or []:
        info = acts.get(e.get("activity_id")) or {}
        if not (category_keys_of(info, categories) & cat_keys):
            continue
        st = _parse_iso(e.get("started_at") or "")
        en = _parse_iso(e.get("ended_at") or "")
        if en is None and st is not None:
            dur = int((_now_in_tz(now, st.tzinfo) - st).total_seconds())
        elif st and en:
            dur = int((en - st).total_seconds())
        else:
            dur = int(e.get("duration_seconds") or 0)
        total += max(0, dur)
    return total


def detect_device_name(cfg=None, hostname=None, has_battery=None):
    """Return presence device name ('laptop' or 'pc', or configured override)."""
    cfg = cfg or {}
    override = str(cfg.get("device_name") or "").strip().lower()
    if override:
        return override
    host = (hostname if hostname is not None else socket.gethostname()).lower()
    if "t14" in host or "laptop" in host:
        return "laptop"
    if has_battery is None:
        try:
            has_battery = any(name.startswith("BAT") for name in os.listdir("/sys/class/power_supply"))
        except OSError:
            has_battery = False
    return "laptop" if has_battery else "pc"


def _is_within_ring_window(server_alarm, now):
    if not server_alarm:
        return False
    ring_until = _parse_iso(server_alarm.get("ring_until") or "")
    if ring_until is None:
        return True
    return _now_in_tz(now, ring_until.tzinfo) < ring_until


def compute_display(timer, stats, base_ts, base_dur, cfg, theme_bg, mono, now, kde_activity="", alarm_ack=False, server_alarm=None):
    """Pure render decision for the overlay window.

    Returns {"label", "sublabel", "pomodoro_label", "bg", "fg", "show_pause",
    "show_repeat", "show_vibe_corner", "alarm"}. All time-dependent inputs are
    passed explicitly (mono = time.monotonic(), now = datetime.now()) so the
    result is fully deterministic in tests. `kde_activity` = current KDE
    activity name. `alarm_ack` = user quittierte the blinking alarm with a
    click -> alarm is cleared (no more blink) until the next activity.
    """
    timer = timer or {}
    stats = stats or {}
    running = bool(timer.get("running", False))
    entry = timer.get("entry") or {}
    activity = entry.get("activity") or {}
    activity_name = str(activity.get("name") or "").lower()

    # compute current duration locally (ticked between polls)
    if running and base_ts is not None:
        duration = base_dur + int(mono - base_ts)
    else:
        duration = entry.get("duration_seconds") or 0

    is_yt = "youtube" in activity_name or activity_name == "yt"
    is_uni_work = any(k in activity_name for k in ["uni", "arbeit", "work", "study", "lecture", "vorlesung"])

    day_data = stats.get("day") or {}
    yt_data = stats.get("yt") or {}
    total_today = day_data.get("total_seconds", 0)
    categories = stats.get("categories") or []

    if running:
        act_color = activity_color(activity)
        # total duration of the tracked activity's category (e.g. uni)
        tracked_keys = category_keys_of(activity, categories)
        if tracked_keys:
            label = fmt_duration(duration)
            sublabel = fmt_duration(category_seconds_today(stats, tracked_keys, now))
        else:
            label = fmt_duration(duration)
            if is_yt:
                budget = cfg.get("yt_daily_budget_seconds", 7200)
                yt_used = yt_data.get("watched_seconds", 0)
                sublabel = f"YT: -{fmt_remaining(max(0, budget - yt_used))}"
            elif is_uni_work:
                goal = cfg.get("weekend_goal_seconds", 18000) if is_weekend_at(now) else cfg.get("workday_goal_seconds", 28800)
                sublabel = f"left: {fmt_remaining(max(0, goal - total_today))}"
            else:
                sublabel = ""
        bg = act_color or theme_bg
        # pause button for learning/work activities (by name or uni category);
        # every other running activity gets the repeat-last-activity button instead.
        # Exception: while the pause activity itself is tracked, offer repeat
        # instead of a second pause button.
        is_lernen_work = any(k in activity_name for k in ["lernen", "arbeit", "work", "study"])
        is_pause_activity = bool(PAUSE_NAME_RE.search(activity_name))
        show_pause = (is_lernen_work or "uni" in tracked_keys) and not is_pause_activity
        show_repeat = not show_pause
    elif timer.get("has_active_fixed_entry"):
        fixed = timer.get("fixed_entry") or {}
        fact = fixed.get("activity") or {}
        act_color = activity_color(fact)
        if base_ts is not None:
            duration = base_dur + int(mono - base_ts)
        else:
            duration = 0
        label = f"{fmt_duration(duration)} f"
        fact_keys = category_keys_of(fact, categories)
        sublabel = fmt_duration(category_seconds_today(stats, fact_keys, now)) if fact_keys else ""
        bg = act_color or theme_bg
        show_pause = False
        show_repeat = False
    else:
        label = "--:--"
        sublabel = ""
        bg = theme_bg
        show_pause = False
        show_repeat = False
    # Pomodoro/countdown alarm: both count from the running activity's
    # started_at. When one expires the overlay blinks - bg alternates between
    # alarm red and the normal bg every second (driven by mono, so tests are
    # deterministic).
    alarm = None
    pomodoro_label = ""
    pomodoro_paused = bool(cfg.get("pomodoro_paused", False))
    if running and not pomodoro_paused:
        st = _parse_iso(entry.get("started_at") or "")
        if st is not None:
            elapsed = (_now_in_tz(now, st.tzinfo) - st).total_seconds()
            try:
                raw_paused = int(cfg.get("pomodoro_paused_seconds") or 0)
            except (TypeError, ValueError):
                raw_paused = 0
            paused_sec = max(0, raw_paused) if cfg.get("pomodoro_pause_entry_id") == entry.get("id") else 0
            effective_elapsed = max(0.0, elapsed - paused_sec)
            fired = []
            try:
                pom = int(cfg.get("pomodoro_minutes") or 0)
            except (TypeError, ValueError):
                pom = 0
            try:
                cnt = int(cfg.get("countdown_minutes") or 0)
            except (TypeError, ValueError):
                cnt = 0
            if pom > 0 and effective_elapsed >= pom * 60:
                fired.append("pomodoro")
            if cnt > 0 and effective_elapsed >= cnt * 60:
                fired.append("countdown")
            if fired:
                alarm = "+".join(fired)
            # extra overlay row with the pomodoro remaining time (only when
            # the show_pomodoro toggle is on; blinking works without it)
            if pom > 0 and cfg.get("show_pomodoro", False):
                pomodoro_label = f"P {fmt_remaining(max(0, pom * 60 - int(effective_elapsed)))}"
    elif running and pomodoro_paused:
        # Paused: zeigen "Pausiert" statt Countdown
        if cfg.get("show_pomodoro", False):
            pomodoro_label = "P Pause"
    server_alarm_audible = False
    if server_alarm:
        kind = str(server_alarm.get("kind") or "server_alarm")
        alarm = f"{alarm}+{kind}" if alarm else kind
        server_alarm_audible = _is_within_ring_window(server_alarm, now)
        if not pomodoro_label and server_alarm.get("label"):
            pomodoro_label = str(server_alarm["label"])
    if alarm and alarm_ack:
        # user clicked the blinking overlay once -> quittieren, bis die
        # naechste Aktivitaet startet (kein Blinken mehr, Weckton aus)
        alarm = None
        server_alarm_audible = False
    if alarm and int(mono) % 2 == 0:
        bg = ALARM_BG
    fg = fg_for_bg(bg)
    keyword = str(cfg.get("vibe_activity_keyword", "vibe")).lower()
    show_vibe_corner = (
        bool(cfg.get("show_vibe_corner", True))
        and bool(kde_activity and keyword and keyword in kde_activity.lower())
    )
    show_grip = bool(cfg.get("show_scale_grip", True))
    return {"label": label, "sublabel": sublabel, "pomodoro_label": pomodoro_label,
            "bg": bg, "fg": fg,
            "show_pause": show_pause, "show_repeat": show_repeat,
            "show_vibe_corner": show_vibe_corner, "show_grip": show_grip,
            "alarm": alarm,
            "alarm_audible": bool(alarm and (not server_alarm or server_alarm_audible))}


def find_last_finished_entry(stats, exclude_activity_id, now):
    """Most recent finished entry (ended_at <= now) whose activity is not
    archived/deleted and not the currently running one.

    Mirrors the web dashboard's repeatLastActivity selection (findLastFinishedEntry).
    Pure: `now` is passed in so tests are deterministic.
    """
    stats = stats or {}
    day = stats.get("day") or {}
    acts = stats.get("activities") or {}
    best = None
    best_end = None
    for e in day.get("entries") or []:
        if not e or not e.get("ended_at") or not e.get("activity_id"):
            continue
        if exclude_activity_id and e.get("activity_id") == exclude_activity_id:
            continue
        info = acts.get(e.get("activity_id")) or {}
        if info.get("archived") or info.get("deleted_at"):
            continue
        en = _parse_iso(e.get("ended_at"))
        if en is None:
            continue
        if en > _now_in_tz(now, en.tzinfo):
            continue  # future-ending fixed entry
        if best_end is None or en > best_end:
            best = e
            best_end = en
    return best


# Word-boundary match: "break" must not hit "breakfast" (whole word only).
PAUSE_NAME_RE = re.compile(r"\b(pause|kaffee|break)\b")


def find_pause_activity(stats):
    """The break activity (whole-word name match pause/kaffee/break, not archived).

    Pure; returns the activity dict (with "id") or None. The overlay's pause
    button starts this activity, so clicking "pause" tracks a break instead
    of silently stopping the running timer ("abgebrochen").
    """
    stats = stats or {}
    acts = stats.get("activities") or {}
    for info in acts.values():
        if not info or info.get("archived") or info.get("deleted_at"):
            continue
        if PAUSE_NAME_RE.search(str(info.get("name") or "").lower()):
            return info
    return None


# Resize-cursor candidates per platform (X11 name first, Windows/macOS
# fallback); an invalid name raises TclError, so try them in order.
RESIZE_CURSORS = ("bottom_right_corner", "size_nw_se", "fleur", "")


# ---------------------------------------------------------------------------
# KDE activity (virtual desktop) detection via D-Bus
# ---------------------------------------------------------------------------

def _run(cmd, timeout=3):
    import subprocess
    # Sanitize the environment: when the overlay is started from a terminal
    # whose LD_LIBRARY_PATH points at an incompatible libstdc++ (e.g. editor
    # extensions), qdbus/qdbus6 crash with GLIBCXX errors and no activity is
    # ever detected. qdbus/busctl work fine with a clean env.
    env = dict(os.environ)
    env.pop("LD_LIBRARY_PATH", None)
    env.pop("LD_PRELOAD", None)
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env).stdout.strip()
    except Exception:
        return ""


def _parse_dbus_output(out):
    """Extract a value from qdbus/busctl output (pure, testable)."""
    out = (out or "").strip()
    if not out or "Error" in out or "Unknown" in out or "No such" in out:
        return ""
    if '"' in out:  # busctl get-property prints: s "<value>"
        out = out.split('"')[-2]
    return out.strip().strip("{}").strip()


def _kde_current_activity_uuid():
    # Verified on Plasma 6 (kactivitymanagerd owns org.kde.ActivityManager;
    # CurrentActivity is a METHOD, not a property). busctl first - it has no
    # Qt deps, so it also works when qdbus is broken by a polluted LD_LIBRARY_PATH.
    val = _parse_dbus_output(_run([
        "busctl", "--user", "call", "org.kde.ActivityManager",
        "/ActivityManager/Activities", "org.kde.ActivityManager.Activities",
        "CurrentActivity",
    ]))
    if val:
        return val
    for svc in ("org.kde.ActivityManager", "org.kde.kactivitymanagerd"):
        for qdbus in ("qdbus6", "qdbus"):
            for member in ("org.kde.ActivityManager.Activities.CurrentActivity",
                           "org.kde.ActivityManager.Activities.currentActivity"):
                val = _parse_dbus_output(_run([qdbus, svc, "/ActivityManager/Activities", member]))
                if val:
                    return val
    for qdbus in ("qdbus6", "qdbus"):  # KWin fallback
        val = _parse_dbus_output(_run([qdbus, "org.kde.KWin", "/KWin", "currentActivity"]))
        if val:
            return val
    return ""


def kde_activity_name():
    """Name of the currently focused KDE activity (virtual desktop), or ''."""
    uuid = _kde_current_activity_uuid()
    if not uuid:
        return ""
    # busctl needs the explicit signature for method args: ActivityName s "<uuid>"
    val = _parse_dbus_output(_run([
        "busctl", "--user", "call", "org.kde.ActivityManager",
        "/ActivityManager/Activities", "org.kde.ActivityManager.Activities",
        "ActivityName", "s", uuid,
    ]))
    if val:
        return val
    for svc in ("org.kde.ActivityManager", "org.kde.kactivitymanagerd"):
        for qdbus in ("qdbus6", "qdbus"):
            for member in ("org.kde.ActivityManager.Activities.ActivityName",
                           "org.kde.ActivityManager.Activities.activityName"):
                val = _parse_dbus_output(_run([qdbus, svc, "/ActivityManager/Activities", member, uuid]))
                if val:
                    return val
    return ""


# white-green corner accent shown while the "vibe" activity is focused
VIBE_CORNER_COLOR = "#d9f2dc"

# alarm blink color used when pomodoro/countdown expires
ALARM_BG = "#d40000"


def dashboard_url(cfg):
    """Dashboard URL to open on click. With dashboard_autoclose enabled,
    appends stt_autoclose=1 as a query param. Appends api_token as a URL
    fragment (#token=...) so it never leaves the browser in HTTP requests or
    server logs; website/index.html reads both."""
    url = cfg.get("dashboard_url") or ""
    token = cfg.get("api_token") or ""
    base, sep_hash, fragment = url.partition("#")
    if cfg.get("dashboard_autoclose", True):
        qsep = "&" if "?" in base else "?"
        base = f"{base}{qsep}stt_autoclose=1"
    if token:
        frag_part = f"token={quote(token, safe='')}"
        if sep_hash and fragment:
            fragment = f"{fragment}&{frag_part}"
        else:
            fragment = frag_part
        return f"{base}#{fragment}"
    return f"{base}#{fragment}" if sep_hash else base


def set_resize_cursor(widget):
    for name in RESIZE_CURSORS:
        try:
            widget.config(cursor=name)
            return
        except Exception:
            continue


# ---------------------------------------------------------------------------
# Overlay window
# ---------------------------------------------------------------------------

class OverlayApp:
    def __init__(self):
        self.cfg = load_config()
        self.root = tk.Tk()
        self.root.overrideredirect(True)
        self.root.attributes("-topmost", True)

        self.dark = resolve_dark(self.cfg)
        self.bg_color = "#000000" if self.dark else "#f0f0f0"
        self.fg_color = "#e0e0e0" if self.dark else "#1a1a1a"

        self.root.configure(bg=self.bg_color)

        w = int(self.cfg["width"] * self.cfg.get("scale", 1.0))
        h = int(self.cfg["height"] * self.cfg.get("scale", 1.0))
        x = self.cfg.get("x")
        y = self.cfg.get("y")
        if x is None:
            x = self.root.winfo_screenwidth() - w - 20
        if y is None:
            y = 20
        self.root.geometry(f"{w}x{h}+{x}+{y}")

        self._drag_start = None
        self._corner_drag = False
        self._moved = False

        self.label = tk.Label(
            self.root,
            text="--:--",
            bg=self.bg_color,
            fg=self.fg_color,
            font=("DejaVu Sans Mono", max(9, int(12 * self.cfg.get("scale", 1.0)))),
            justify="center",
        )
        self.label.pack(expand=True, fill="both")

        # optional middle row: pomodoro remaining time (show_pomodoro toggle)
        self.pomodoro_label = tk.Label(
            self.root,
            text="",
            bg=self.bg_color,
            fg=self.fg_color,
            font=("DejaVu Sans Mono", max(6, int(8 * self.cfg.get("scale", 1.0)))),
            justify="center",
        )

        self.sublabel = tk.Label(
            self.root,
            text="",
            bg=self.bg_color,
            fg=self.fg_color,
            font=("DejaVu Sans Mono", max(6, int(7 * self.cfg.get("scale", 1.0)))),
            justify="center",
        )
        self.sublabel.pack(expand=True, fill="both")

        # Pause button (stopwatch icon, monochrome in fg color), shown only
        # while a learning activity is tracked. Hidden by default via place_forget.
        self.pause_btn = tk.Canvas(
            self.root,
            width=16,
            height=16,
            bg=self.bg_color,
            highlightthickness=0,
            bd=0,
            cursor="hand2",
        )
        self.pause_btn.bind("<Button-1>", lambda e: self._pause_timer())
        self.pause_btn.place_forget()

        # Repeat-last-activity button (↺ glyph, monochrome in fg color), shown
        # instead of pause for non-learning running activities.
        self.repeat_btn = tk.Label(
            self.root,
            text="↺",
            bg=self.bg_color,
            fg=self.fg_color,
            font=("DejaVu Sans", max(10, int(14 * self.cfg.get("scale", 1.0))), "bold"),
            cursor="hand2",
        )
        self.repeat_btn.bind("<Button-1>", lambda e: self._repeat_last())
        self.repeat_btn.place_forget()

        # visible scale grip in the bottom-right corner (drag it to scale)
        self.grip = tk.Label(
            self.root,
            text="◢",
            bg=self.bg_color,
            fg=self.fg_color,
            font=("DejaVu Sans", max(8, int(10 * self.cfg.get("scale", 1.0))), "bold"),
        )
        set_resize_cursor(self.grip)
        self.grip.place(relx=1.0, rely=1.0, anchor="se")
        self.grip.bind("<ButtonPress-1>", self._on_press)
        self.grip.bind("<B1-Motion>", self._on_motion)
        self.grip.bind("<ButtonRelease-1>", self._on_release)

        # white-green corner accent (bottom-left) while the "vibe" KDE
        # activity is focused
        self.corner = tk.Canvas(
            self.root,
            width=10,
            height=10,
            bg=self.bg_color,
            highlightthickness=0,
            bd=0,
        )
        self.corner.place_forget()

        # Bind on the toplevel only: its bindtag receives events from all child
        # widgets as well, so per-widget bindings would fire multiple times
        # (double settings window, dashboard opening on icon clicks).
        self.root.bind("<ButtonPress-1>", self._on_press)
        self.root.bind("<B1-Motion>", self._on_motion)
        self.root.bind("<ButtonRelease-1>", self._on_release)
        self.root.bind("<Motion>", self._on_hover)
        # right-click opens the settings window (left click opens the dashboard)
        self.root.bind("<Button-3>", lambda e: self._open_settings())

        # State
        self._timer_data = None       # last /api/timer/current response
        self._stats_data = None       # last dashboard/day + site-usage
        self._timer_base_ts = None    # local monotonic base for running timer
        self._timer_base_dur = 0      # duration at last update
        self._ws_thread = None
        self._ws_connected = False
        self._meta_ts = None            # monotonic ts of last activities/categories fetch
        self._local_tick_job = None
        self._last_change = None      # datetime of last server data update ("last changed")
        self._last_display = None     # last compute_display() result applied to widgets
        self._last_btn = None         # last (mode, bg, fg) applied to the action button
        self._action_lock = False     # guards pause/repeat against double-clicks
        self._kde_activity = ""         # current KDE activity name (D-Bus)
        self._last_corner = None       # last (show_vibe_corner, bg) applied
        self._last_alarm = None        # last pomodoro/countdown alarm state (for one-shot bell)
        self._alarm_ack = False         # user quittierte the blinking alarm with a click
        self._alarm_activity = None    # activity_id the current alarm belongs to
        self._server_alarm = None      # active server-pushed alarm/pomodoro confirmation
        self._last_pomodoro = None     # last pomodoro row text (show/hide only on change)
        self._activity_job = None

        self._start_polling()
        self._start_local_tick()
        self._theme_job = self.root.after(max(5000, int(self.cfg.get("theme_check_ms", 120000))), self._theme_tick)
        self._activity_job = self.root.after(500, self._activity_tick)
        self.root.mainloop()

    def _activity_tick(self):
        name = kde_activity_name()
        if name != self._kde_activity:
            self._kde_activity = name
            if os.environ.get("ST_OVERLAY_DEBUG"):
                print(f"[overlay] KDE activity: {name!r}", file=sys.stderr)
            self._render()
        self._activity_job = self.root.after(max(1000, int(self.cfg.get("activity_check_ms", 10000))), self._activity_tick)

    def _draw_corner(self, bg):
        # top-right corner triangle (white-green)
        c = self.corner
        s = max(0.4, self.cfg.get("scale", 1.0))
        w = max(8, int(10 * s))
        c.config(width=w, height=w, bg=bg)
        c.delete("all")
        c.create_polygon(w, 0, 0, 0, w, w, fill=VIBE_CORNER_COLOR, outline="")

    # ---- window drag/scale ----
    # Drag = move. Drag from the bottom-right corner zone = scale.

    def _corner_zone(self):
        return max(18, int(22 * self.cfg.get("scale", 1.0)))

    def _in_corner(self, event):
        # round (quarter-circle) hit zone at the bottom-right corner
        cx = self.root.winfo_width()
        cy = self.root.winfo_height()
        dx = cx - event.x
        dy = cy - event.y
        r = self._corner_zone()
        return dx >= 0 and dy >= 0 and (dx * dx + dy * dy) <= r * r

    def _on_press(self, event):
        if event.widget in (self.pause_btn, self.repeat_btn):
            return  # action buttons handle their own clicks
        self._drag_start = (event.x_root, event.y_root, self.root.winfo_x(), self.root.winfo_y())
        self._corner_drag = self._in_corner(event) or event.widget is self.grip
        self._moved = False

    def _on_hover(self, event):
        for w in (self.label, self.sublabel, self.root):
            if self._in_corner(event):
                set_resize_cursor(w)
            else:
                w.config(cursor="")
        set_resize_cursor(self.grip)

    def _on_motion(self, event):
        if self._drag_start is None:
            return
        dx = event.x_root - self._drag_start[0]
        dy = event.y_root - self._drag_start[1]
        if abs(dx) + abs(dy) > 3:
            self._moved = True
        if self._corner_drag:
            scale = self.cfg.get("scale", 1.0)
            # quarter of the old Shift+drag sensitivity (dx/200 -> dx/800)
            new_scale = max(0.4, min(3.0, scale + dx / 800.0))
            self.cfg["scale"] = round(new_scale, 2)
            w = int(self.cfg["width"] * new_scale)
            h = int(self.cfg["height"] * new_scale)
            self.root.geometry(f"{w}x{h}+{self.root.winfo_x()}+{self.root.winfo_y()}")
            self._update_fonts()
            self._last_btn = None  # redraw the action icon at the new scale
            self._render()
        else:
            new_x = self._drag_start[2] + dx
            new_y = self._drag_start[3] + dy
            self.root.geometry(f"+{new_x}+{new_y}")

    def _on_release(self, event):
        if event.widget in (self.pause_btn, self.repeat_btn, self.grip):
            # icon/grip clicks must not open the dashboard
            self._drag_start = None
            self._corner_drag = False
            return
        if self._drag_start is not None and not self._moved:
            # Erster Klick waehrend aktivem Pomodoro/Countdown-Alarm quittiert
            # nur das Blinken - das Dashboard oeffnet erst beim naechsten Klick.
            last = self._last_display or {}
            if last.get("alarm") and not self._alarm_ack:
                self._alarm_ack = True
                self._last_display = None  # force re-render without blink
                self._render()
            else:
                webbrowser.open(dashboard_url(self.cfg))
        self._drag_start = None
        self._corner_drag = False
        self.cfg["x"] = self.root.winfo_x()
        self.cfg["y"] = self.root.winfo_y()
        save_config(self.cfg)

    def _update_fonts(self):
        scale = self.cfg.get("scale", 1.0)
        self.label.config(font=("DejaVu Sans Mono", max(9, int(12 * scale))))
        self.pomodoro_label.config(font=("DejaVu Sans Mono", max(6, int(8 * scale))))
        self.sublabel.config(font=("DejaVu Sans Mono", max(6, int(7 * scale))))
        self.grip.config(font=("DejaVu Sans", max(8, int(10 * scale)), "bold"))

    def _apply_theme(self):
        self.bg_color = "#000000" if self.dark else "#f0f0f0"
        self.fg_color = "#e0e0e0" if self.dark else "#1a1a1a"
        # A WM theme switch can remap/resize an override-redirect window; the
        # leftover area then shows the raw root bg (black in dark mode) as a bar
        # below the overlay. Re-assert the configured size and force a repaint.
        w = int(self.cfg["width"] * self.cfg.get("scale", 1.0))
        h = int(self.cfg["height"] * self.cfg.get("scale", 1.0))
        self.root.geometry(f"{w}x{h}+{self.root.winfo_x()}+{self.root.winfo_y()}")
        self._last_display = None  # invalidate render cache -> full re-apply
        self._last_btn = None
        self.root.configure(bg=self.bg_color)
        self.label.config(bg=self.bg_color, fg=self.fg_color)
        self.pomodoro_label.config(bg=self.bg_color, fg=self.fg_color)
        self.sublabel.config(bg=self.bg_color, fg=self.fg_color)
        self.grip.config(bg=self.bg_color, fg=self.fg_color)
        self.pause_btn.config(bg=self.bg_color)
        self.repeat_btn.config(bg=self.bg_color)
        self.corner.config(bg=self.bg_color)
        self._last_corner = None
        self.root.update_idletasks()
        self._render()

    def _theme_tick(self):
        # only auto-detect the system theme when dark_mode is "auto"; a fixed
        # setting never changes, so spawning kreadconfig/gsettings is wasted
        mode = self.cfg.get("dark_mode", "auto")
        if isinstance(mode, str) and mode.strip().lower() == "auto":
            new_dark = resolve_dark(self.cfg)
            if new_dark != self.dark:
                self.dark = new_dark
                self._apply_theme()
        self._theme_job = self.root.after(max(5000, int(self.cfg.get("theme_check_ms", 120000))), self._theme_tick)

    # ---- settings dialog ----

    def _theme_dialog(self, win):
        # follow the device/overlay theme (dark or light)
        bg, fg = self.bg_color, self.fg_color
        field_bg = "#262640" if self.dark else "#ffffff"   # slightly elevated fields
        accent = "#4CAF50"
        win.configure(bg=bg)

        def walk(w):
            yield w
            for child in w.winfo_children():
                yield from walk(child)

        for w in walk(win):
            cls = w.winfo_class()
            if cls == "Entry":
                w.configure(bg=field_bg, fg=fg, insertbackground=fg,
                            highlightthickness=1, highlightbackground=bg,
                            highlightcolor=accent, relief="flat")
            elif cls == "Checkbutton":
                w.configure(bg=bg, fg=fg, activebackground=bg, activeforeground=fg,
                            selectcolor=field_bg, highlightthickness=0, font=("DejaVu Sans", 9))
            elif cls == "Button":
                w.configure(bg=accent, fg="#111111", activebackground=accent,
                            activeforeground="#111111", relief="flat",
                            highlightthickness=0, padx=12, pady=4, font=("DejaVu Sans", 9, "bold"))
            elif cls == "Label":
                w.configure(bg=bg, fg=fg, font=("DejaVu Sans", 9))
            elif cls == "Frame":
                w.configure(bg=bg)

    def _open_settings(self):
        win = tk.Toplevel(self.root)
        win.title("ST Overlay Settings")
        # App-Icon in der Titelleiste
        try:
            icon_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "icon.png")
            if os.path.exists(icon_path):
                win.iconphoto(True, tk.PhotoImage(file=icon_path))
        except Exception:
            pass
        # update_idletasks + minsize, damit der WM die Groesse uebernimmt.
        win.update_idletasks()
        win.minsize(440, 320)
        win.geometry("560x760")
        win.resizable(True, True)
        # Nach dem Layout die tatsaechlich benoetigte Groesse uebernehmen,
        # damit keine Buttons/Felder abgeschnitten sind (req > gesetzte geom).
        win.after(50, lambda: win.geometry(f"{max(560, win.winfo_reqwidth())}x{max(760, win.winfo_reqheight())}"))
        win.attributes("-topmost", True)
        try:
            win.attributes("-alpha", 0.97)
        except Exception:
            pass
        glass_bg = "#2a2a33" if self.dark else "#f4f4f8"
        win.configure(bg=glass_bg)
        try:
            win.configure(highlightthickness=1, highlightbackground="#9AA1B2" if not self.dark else "#3a3a44")
        except Exception:
            pass

        def flat_btn(parent, text, color, command, width=12):
            # schlichter flacher Pastell-Button (kein Canvas — nicht verpixelt)
            b = tk.Button(parent, text=text, command=command, width=width,
                          bg=color, fg="#1a1a1a", activebackground=_shade(color, 1.12),
                          activeforeground="#1a1a1a", relief="flat", bd=0,
                          highlightthickness=0, padx=12, pady=6,
                          font=("DejaVu Sans", 9, "bold"), cursor="hand2")
            return b

        # (WM-Titelleiste hat eigenen Close-Button — kein × oben rechts noetig)

        entries = {}
        fields = [
            ("server_url", "Server URL"),
            ("api_token", "API Token"),
            ("dashboard_url", "Dashboard URL"),
            ("width", "Base width (px)"),
            ("height", "Base height (px)"),
            ("scale", "Scale"),
            ("dark_mode", "Dark mode (auto/true/false)"),
            ("theme_check_ms", "Theme check (ms)"),
            ("timer_interval_ms", "Timer poll (ms, WS aus)"),
            ("timer_poll_ws_ms", "Timer-Fallback-Poll (ms, WS an)"),
            ("stats_interval_ms", "Stats poll (ms)"),
            ("stats_meta_interval_ms", "Activities/Kategorien-Refresh (ms)"),
            ("ws_reconnect_ms", "WS reconnect (ms)"),
            ("yt_daily_budget_seconds", "YT daily budget (s)"),
            ("workday_goal_seconds", "Workday goal (s)"),
            ("weekend_goal_seconds", "Weekend goal (s)"),
            ("vibe_activity_keyword", "KDE activity keyword (corner accent)"),
            ("activity_check_ms", "KDE activity poll (ms)"),
            ("pomodoro_minutes", "Pomodoro (min ab Start, 0=aus)"),
            ("countdown_minutes", "Countdown (min ab Start, 0=aus)"),
        ]
        # collapsible "advanced" section - default OFFEN, Fenster ist gross genug

        def pretty_check(parent, text, var, r):
            # Canvas-Checkbox: abgerundetes Quadrat, pastellgruen wenn an
            box = tk.Canvas(parent, width=16, height=16, bg=glass_bg,
                            highlightthickness=0, bd=0)
            lbl = tk.Label(parent, text=text, bg=glass_bg,
                           fg="#9AA1B2" if self.dark else "#555", font=("DejaVu Sans", 9))
            def draw(*_):
                box.delete("all")
                on = bool(var.get())
                fill = "#88ADA1" if on else glass_bg
                box.create_polygon(3,5, 5,3, 11,3, 13,5, 13,11, 11,13, 5,13, 3,11,
                                   fill=fill, outline="#9AA1B2", width=1, smooth=True, tags="sq")
                if on:
                    box.create_line(5,8.5, 7.5,11, 11,5.5, fill="#1a1a1a", width=2,
                                    capstyle="round", joinstyle="round")
            var.trace_add("write", draw)
            draw()
            box.grid(row=r, column=0, sticky="w", padx=(5,4), pady=3)
            lbl.grid(row=r, column=1, sticky="w", pady=3)
            box.bind("<Button-1>", lambda e: var.set(not var.get()))
            lbl.bind("<Button-1>", lambda e: var.set(not var.get()))
            return box, lbl

        adv = tk.Frame(win, bg=glass_bg)
        adv.grid(row=2, column=0, columnspan=3, sticky="ew")
        adv.grid_remove()  # default geschlossen
        for i, (key, label) in enumerate(fields):
            tk.Label(adv, text=label, bg=glass_bg, fg="#9AA1B2" if self.dark else "#555").grid(row=i, column=0, sticky="w", padx=5, pady=2)
            e = tk.Entry(adv, width=32)
            e.insert(0, str(self.cfg.get(key, "")))
            e.grid(row=i, column=1, padx=5, pady=2)
            entries[key] = e

        adv_open = tk.BooleanVar(value=False)

        def toggle_adv():
            if adv_open.get():
                adv.grid()
            else:
                adv.grid_remove()
            adv_btn.config(text="Erweiterte Einstellungen ▾" if adv_open.get() else "Erweiterte Einstellungen ▸")

        adv_btn = flat_btn(win, "Erweiterte Einstellungen ▾", "#9AA1B2",
                           lambda: (adv_open.set(not adv_open.get()), toggle_adv()), width=30)
        adv_btn.grid(row=1, column=0, columnspan=3, sticky="w", padx=8, pady=4)

        row = 3
        ws_var = tk.BooleanVar(value=self.cfg.get("use_websocket", True))
        pretty_check(win, "Use WebSocket (push, battery-saving)", ws_var, row)
        grip_var = tk.BooleanVar(value=self.cfg.get("show_scale_grip", True))
        pretty_check(win, "Skalier-Dreieck anzeigen (Ecke unten rechts)", grip_var, row + 1)
        corner_var = tk.BooleanVar(value=self.cfg.get("show_vibe_corner", True))
        pretty_check(win, "KDE-Aktivitäts-Punkt anzeigen (Ecke rechts oben)", corner_var, row + 2)
        alarm_var = tk.BooleanVar(value=self.cfg.get("alarm_sound", False))
        pretty_check(win, "Weckton bei Pomodoro/Countdown-Ablauf (Blinken immer an)", alarm_var, row + 3)
        autoclose_var = tk.BooleanVar(value=self.cfg.get("dashboard_autoclose", True))
        pretty_check(win, "Dashboard schließt sich bei Wechsel der Aktivität", autoclose_var, row + 4)
        showpomodoro_var = tk.BooleanVar(value=self.cfg.get("show_pomodoro", False))
        pretty_check(win, "Pomodoro-Timer als zusätzliche Zeile im Overlay anzeigen", showpomodoro_var, row + 5)

        status_var = tk.StringVar(value="")

        def save():
            for key, e in entries.items():
                val = e.get()
                if key in ("width", "height", "timer_interval_ms", "timer_poll_ws_ms",
                           "stats_interval_ms", "stats_meta_interval_ms",
                           "ws_reconnect_ms", "theme_check_ms", "yt_daily_budget_seconds",
                           "workday_goal_seconds", "weekend_goal_seconds", "activity_check_ms",
                           "pomodoro_minutes", "countdown_minutes"):
                    try:
                        val = int(val)
                    except ValueError:
                        pass
                elif key == "scale":
                    try:
                        val = float(val)
                    except ValueError:
                        pass
                self.cfg[key] = val
            self.cfg["use_websocket"] = ws_var.get()
            self.cfg["show_scale_grip"] = grip_var.get()
            self.cfg["show_vibe_corner"] = corner_var.get()
            self.cfg["alarm_sound"] = alarm_var.get()
            self.cfg["dashboard_autoclose"] = autoclose_var.get()
            self.cfg["show_pomodoro"] = showpomodoro_var.get()
            save_config(self.cfg)
            self.dark = resolve_dark(self.cfg)
            self._apply_theme()
            w = int(self.cfg["width"] * self.cfg["scale"])
            h = int(self.cfg["height"] * self.cfg["scale"])
            self.root.geometry(f"{w}x{h}+{self.root.winfo_x()}+{self.root.winfo_y()}")
            self._update_fonts()
            win.destroy()
            self._restart_polling()

        def set_status(text):
            status_var.set(text)

        def do_update():
            set_status("Update läuft (git pull)…")
            win.update_idletasks()
            def work():
                repo = Path(__file__).resolve().parent.parent
                before = _run(["git", "-C", str(repo), "rev-parse", "--short", "HEAD"]).strip()
                out = _run(["git", "-C", str(repo), "pull", "--ff-only"], timeout=60)
                after = _run(["git", "-C", str(repo), "rev-parse", "--short", "HEAD"]).strip()
                if not out:
                    msg = "Update fehlgeschlagen (git nicht erreichbar?)"
                elif before and after and before != after:
                    msg = f"Update: {before} → {after} – Neustart empfohlen"
                elif "Already up to date" in out or "Bereits aktuell" in out:
                    msg = "Bereits aktuell ✔"
                else:
                    msg = "Update: " + out.splitlines()[-1][:60] if out else "Update OK"
                self.root.after(0, lambda: set_status(msg))
            threading.Thread(target=work, daemon=True).start()

        def do_restart():
            set_status("Neustart…")
            win.update_idletasks()
            save_config(self.cfg)
            os.execv(sys.executable, [sys.executable, os.path.abspath(__file__)])

        def do_close():
            save_config(self.cfg)
            self.root.destroy()

        def autostart_enabled():
            out = _run(["systemctl", "--user", "is-enabled", "st-overlay.service"], timeout=10)
            return out.strip() == "enabled"

        def do_toggle_autostart():
            enable = not autostart_enabled()
            action = "enable" if enable else "disable"
            out = _run(["systemctl", "--user", action, "st-overlay.service"], timeout=10)
            state = "an" if autostart_enabled() else "aus"
            set_status(f"Autostart {state}" + (f" ({out.strip()})" if out and "error" in out.lower() else ""))

        btn_row = row + 6
        # Reihenfolge: Save, Update, Neustart, Schließen (monochrome Icons), Autostart (Toggle)
        flat_btn(win, "✓", "#88ADA1", save, width=3).grid(row=btn_row, column=0, pady=10, padx=5)
        flat_btn(win, "⬇", "#89A7C2", do_update, width=3).grid(row=btn_row, column=1, pady=10, padx=5)
        flat_btn(win, "↻", "#9AA1B2", do_restart, width=3).grid(row=btn_row, column=2, pady=10, padx=5)
        flat_btn(win, "×", "#C48B8B", do_close, width=3).grid(row=btn_row, column=3, pady=10, padx=5)
        autostart_lbl = tk.Label(win, text="autostart: " + ("an" if autostart_enabled() else "aus"),
                                 bg=glass_bg, fg="#9AA1B2" if self.dark else "#555", font=("DejaVu Sans", 9, "bold"))
        autostart_lbl.grid(row=btn_row, column=4, pady=10, padx=(8,2), sticky="w")
        def _toggle_as():
            do_toggle_autostart()
            autostart_lbl.config(text="autostart: " + ("an" if autostart_enabled() else "aus"))
        flat_btn(win, "◉", "#9AA1B2", _toggle_as, width=3).grid(row=btn_row, column=5, pady=10, padx=5)
        tk.Label(win, textvariable=status_var, bg=glass_bg, fg="#9AA1B2" if self.dark else "#777").grid(row=btn_row + 1, column=0, columnspan=3, sticky="w", padx=5)

        # footer: version + last data change ("last changed")
        stand = self._last_change.strftime("%Y-%m-%d %H:%M:%S") if self._last_change else "–"
        tk.Label(
            win,
            text=f"ST Overlay v{APP_VERSION}  ·  Datenstand (last changed): {stand}",
            font=("DejaVu Sans Mono", 8),
        ).grid(row=btn_row + 2, column=0, columnspan=3, sticky="w", padx=5, pady=6)

        self._theme_dialog(win)

    # ---- polling (HTTP fallback + stats) ----

    def _start_polling(self):
        self._timer_job = self.root.after(100, self._poll_timer)
        self._stats_job = self.root.after(500, self._poll_stats)
        if self.cfg.get("use_websocket", True) and HAS_WS:
            self._start_ws()

    def _restart_polling(self):
        if self._timer_job:
            self.root.after_cancel(self._timer_job)
        if self._stats_job:
            self.root.after_cancel(self._stats_job)
        self._start_polling()

    def _poll_timer(self):
        threading.Thread(target=self._fetch_timer, daemon=True).start()
        # While the WebSocket is connected it pushes timer changes, so the HTTP
        # poll only needs to run as a slow fallback (battery saving).
        if self._ws_connected:
            # WS pusht Änderungen, aber als Fallback bei verpasstem Push
            # öfter pollen (sonst hängt eine gestoppte Aktivität bis zu 60s).
            interval = max(5000, int(self.cfg.get("timer_poll_ws_ms", 15000)))
        else:
            interval = max(1000, int(self.cfg.get("timer_interval_ms", 5000)))
        self._timer_job = self.root.after(interval, self._poll_timer)

    def _poll_stats(self):
        self._fetch_stats()
        interval = max(5000, self.cfg.get("stats_interval_ms", 60000))
        self._stats_job = self.root.after(interval, self._poll_stats)

    def _fetch_timer(self):
        try:
            data = api_get(self.cfg, "/api/timer/current")
            self.root.after(0, lambda: self._on_timer(data))
        except Exception as e:
            self.root.after(0, lambda msg=str(e): self._show_error(msg))

    def _fetch_stats(self, force_meta=False):
        threading.Thread(target=self._do_fetch_stats, args=(force_meta,), daemon=True).start()

    def _do_fetch_stats(self, force_meta=False):
        try:
            today = datetime.now().strftime("%Y-%m-%d")
            day_data = api_get(self.cfg, f"/api/dashboard/day?date={today}")
            yt_data = api_get(self.cfg, "/api/site-usage/today?site=youtube")
            # Pomodoro/Countdown-Steuerung kommt vom Dashboard (Server-Prefs);
            # Fehler sind non-critical, die lokale Config bleibt Fallback.
            try:
                prefs_data = api_get(self.cfg, "/api/app-settings/prefs")
                server_prefs = prefs_data.get("prefs") if isinstance(prefs_data, dict) else None
            except Exception:
                server_prefs = None
            # activities/categories change rarely: only refetch every
            # stats_meta_interval_ms or when forced (e.g. sync_completed push)
            now_m = time.monotonic()
            meta_age = (now_m - self._meta_ts) if self._meta_ts is not None else None
            need_meta = force_meta or meta_age is None or meta_age >= self.cfg.get("stats_meta_interval_ms", 600000) / 1000
            if need_meta:
                acts = api_get(self.cfg, "/api/activities")
                acts_map = {a.get("id"): a for a in acts} if isinstance(acts, list) else {}
                cats = api_get(self.cfg, "/api/categories")
                cats_list = cats if isinstance(cats, list) else []
                self._meta_ts = now_m
            else:
                prev = self._stats_data or {}
                acts_map = prev.get("activities") or {}
                cats_list = prev.get("categories") or []
            self.root.after(0, lambda: self._on_stats(day_data, yt_data, acts_map, cats_list))
            if server_prefs is not None:
                self.root.after(0, lambda p=server_prefs: self._apply_server_pomodoro_prefs(p))
        except Exception:
            pass  # stats errors are non-critical

    def _apply_server_pomodoro_prefs(self, prefs):
        if not isinstance(prefs, dict):
            return
        changed = False
        for key in POMODORO_PREF_KEYS:
            if key in prefs and prefs[key] is not None and self.cfg.get(key) != prefs[key]:
                self.cfg[key] = prefs[key]
                changed = True
        if changed:
            # lokal cachen, damit die Dashboard-Werte auch offline verfuegbar bleiben
            save_config(self.cfg)

    # ---- local tick (updates display every second without network) ----

    def _start_local_tick(self):
        self._local_tick()

    def _local_tick(self):
        self._render()
        self._local_tick_job = self.root.after(1000, self._local_tick)

    # ---- WebSocket push ----

    def _start_ws(self):
        if self._ws_thread and self._ws_thread.is_alive():
            return
        self._ws_thread = threading.Thread(target=self._ws_loop, daemon=True)
        self._ws_thread.start()

    def _ws_loop(self):
        ws_url = self.cfg["server_url"].rstrip("/").replace("https://", "wss://").replace("http://", "ws://")
        device = quote(detect_device_name(self.cfg), safe="")
        url = f"{ws_url}/api/ws?token={self.cfg['api_token']}&device={device}"
        while True:
            try:
                ws = websocket.create_connection(url, timeout=30)
                self._ws_connected = True
                self.root.after(0, lambda: self._render_ws_status(True))
                while True:
                    msg = ws.recv()
                    if not msg:
                        break
                    try:
                        data = json.loads(msg)
                    except Exception:
                        continue
                    event = data.get("event", "")
                    if event == "timer_started":
                        # refetch timer immediately
                        self.root.after(0, lambda: threading.Thread(target=self._fetch_timer, daemon=True).start())
                    elif event == "timer_stopped":
                        self.root.after(0, lambda: threading.Thread(target=self._fetch_timer, daemon=True).start())
                    elif event == "site_usage_updated":
                        self.root.after(0, lambda: self._fetch_stats(force_meta=False))
                    elif event == "sync_completed":
                        # sync may have changed activities/categories -> refetch meta too
                        self.root.after(0, lambda: self._fetch_stats(force_meta=True))
                    elif event == "alarm_fired":
                        payload = data.get("data") or {}
                        self._server_alarm = {
                            "kind": "server_alarm",
                            "label": payload.get("label") or "Wecker",
                            "ring_until": payload.get("ring_until"),
                            "bib_mode": bool(data.get("bib_mode", payload.get("bib_mode", True))),
                        }
                        self._alarm_ack = False
                        self.root.after(0, self._render)
                    elif event == "alarm_dismissed":
                        self._server_alarm = None
                        self.root.after(0, self._render)
                    elif event == "pomodoro_phase_changed":
                        payload = data.get("data") or {}
                        if payload.get("phase") == "awaiting_confirm":
                            expired = data.get("expired_phase") or "work"
                            lbl = "Pause fertig" if expired == "break" else "Pomodoro fertig"
                            self._server_alarm = {
                                "kind": "pomodoro_phase",
                                "label": lbl,
                                "ring_until": None,
                            }
                            self._alarm_ack = False
                        else:
                            self._server_alarm = None
                        self.root.after(0, self._render)
                ws.close()
            except Exception:
                pass
            self._ws_connected = False
            self.root.after(0, lambda: self._render_ws_status(False))
            time.sleep(max(1, self.cfg.get("ws_reconnect_ms", 10000) / 1000))

    # ---- data handlers ----

    def _on_timer(self, data):
        self._timer_data = data
        entry = data.get("entry") or {}
        # alarm quittierung zuruecksetzen, sobald eine andere (oder keine)
        # Aktivitaet laeuft - erst dann blinkt ein neuer Ablauf wieder
        aid = entry.get("activity_id") if data.get("running") else None
        if aid != self._alarm_activity:
            self._alarm_activity = aid
            self._alarm_ack = False
        fixed = data.get("fixed_entry") or {}
        # If the API does not embed the activity object, resolve it from the
        # cached activities map so the overlay color shows immediately
        # (otherwise the bg stays theme-colored until the next stats poll).
        acts = (self._stats_data or {}).get("activities") or {}
        for e in (entry, fixed):
            if e and not e.get("activity") and e.get("activity_id") in acts:
                e["activity"] = acts[e["activity_id"]]
        if data.get("running") and entry.get("duration_seconds") is not None:
            self._timer_base_ts = time.monotonic()
            self._timer_base_dur = entry.get("duration_seconds", 0)
        elif data.get("has_active_fixed_entry") and fixed.get("started_at"):
            started = _parse_iso(fixed["started_at"])
            if started is not None:
                self._timer_base_ts = time.monotonic()
                self._timer_base_dur = max(0, int((datetime.now(started.tzinfo) - started).total_seconds()))
            else:
                self._timer_base_ts = None
                self._timer_base_dur = 0
        else:
            self._timer_base_ts = None
            self._timer_base_dur = 0
        self._last_change = datetime.now()
        self._render()

    def _on_stats(self, day_data, yt_data, acts_map=None, categories=None):
        self._stats_data = {
            "day": day_data,
            "yt": yt_data,
            "activities": acts_map or {},
            "categories": categories or [],
        }
        self._last_change = datetime.now()
        self._render()

    def _show_error(self, msg):
        self._last_display = None  # force re-apply on next _render
        self.label.config(text="ERR", bg="#660000")
        self.sublabel.config(text=msg[:30], bg="#660000")

    # ---- pause button ----

    def _pause_timer(self):
        if self._action_lock:
            return  # ignore double-clicks while a request is in flight
        self._action_lock = True
        threading.Thread(target=self._do_pause, daemon=True).start()

    def _do_pause(self):
        # Clicking "pause" starts the break activity — the server stops the
        # currently running timer on start, so the work entry ends and the
        # break is tracked (instead of silently aborting all tracking).
        # Fallback: no pause activity configured -> just stop the timer.
        pause_act = find_pause_activity(self._stats_data or {})
        try:
            if pause_act and pause_act.get("id"):
                api_post(self.cfg, "/api/timer/start", {"activity_id": pause_act["id"]})
            else:
                api_post(self.cfg, "/api/timer/stop", {})
        except Exception as e:
            self.root.after(0, lambda msg=str(e): self._show_error(msg))
        finally:
            self._action_lock = False
        self.root.after(0, lambda: threading.Thread(target=self._fetch_timer, daemon=True).start())

    def _repeat_last(self):
        if self._action_lock:
            return  # ignore double-clicks: a second start would flip back to
            # the just-stopped activity and look like "tracking aborted"
        timer = self._timer_data or {}
        entry = timer.get("entry") or {}
        exclude = entry.get("activity_id") if timer.get("running") else None
        last = find_last_finished_entry(self._stats_data or {}, exclude, datetime.now().astimezone())
        if not last:
            return
        self._action_lock = True
        threading.Thread(target=self._do_repeat, args=(last.get("activity_id"),), daemon=True).start()

    def _do_repeat(self, act_id):
        if not act_id:
            self._action_lock = False
            return
        try:
            # server stops the currently running timer on start
            api_post(self.cfg, "/api/timer/start", {"activity_id": act_id})
        except Exception as e:
            self.root.after(0, lambda msg=str(e): self._show_error(msg))
        finally:
            self._action_lock = False
        self.root.after(0, lambda: threading.Thread(target=self._fetch_timer, daemon=True).start())

    def _repeat_btn_font(self):
        return ("DejaVu Sans", max(10, int(14 * self.cfg.get("scale", 1.0))), "bold")

    def _draw_pause_icon(self, fg):
        # monochrome stopwatch: crown, circle, hand - all in fg color
        c = self.pause_btn
        c.delete("all")
        s = max(0.4, self.cfg.get("scale", 1.0))
        w = max(14, int(16 * s))
        c.config(width=w, height=w)
        cx = cy = w / 2.0
        r = w * 0.30
        lw = max(1, int(round(1.5 * s)))
        c.create_rectangle(cx - 2 * s, cy - r - 3 * s, cx + 2 * s, cy - r - s, fill=fg, outline=fg)
        c.create_line(cx, cy - r - s, cx, cy - r + 1, fill=fg, width=lw)
        c.create_oval(cx - r, cy - r, cx + r, cy + r, outline=fg, width=lw)
        c.create_line(cx, cy, cx + r * 0.55, cy - r * 0.55, fill=fg, width=lw)

    def _update_action_btn(self, bg, fg, mode):
        # mode: "pause" | "repeat" | None - the two buttons are mutually
        # exclusive. Layout: action icon LEFT edge, timer/category text
        # CENTER, scale grip bottom-RIGHT, vibe corner top-RIGHT - so the
        # icon never collides with the scale grip.
        for btn in (self.pause_btn, self.repeat_btn):
            btn.place_forget()
        xoff = max(2, int(2 * self.cfg.get("scale", 1.0)))
        if mode == "pause":
            self.pause_btn.config(bg=bg)
            self._draw_pause_icon(fg)
            self.pause_btn.place(relx=0.0, rely=0.5, anchor="w", x=xoff)
        elif mode == "repeat":
            self.repeat_btn.config(bg=bg, fg=fg, font=self._repeat_btn_font())
            self.repeat_btn.place(relx=0.0, rely=0.5, anchor="w", x=xoff)

    def _render_ws_status(self, connected):
        pass  # could show a tiny dot; keep minimal

    # ---- render ----

    def _render(self):
        # All display decisions live in the pure compute_display(); here we
        # only apply the result to the tkinter widgets.
        d = compute_display(
            self._timer_data or {},
            self._stats_data or {},
            self._timer_base_ts,
            self._timer_base_dur,
            self.cfg,
            self.bg_color,
            time.monotonic(),
            # aware local time: server timestamps are UTC (+00:00), a naive
            # datetime.now() would be misread as UTC and inflate live durations
            # by the local UTC offset (e.g. +1h in CET)
            datetime.now().astimezone(),
            kde_activity=self._kde_activity,
            alarm_ack=self._alarm_ack,
            server_alarm=self._server_alarm,
        )
        # one-shot audible bell when a pomodoro/countdown alarm fires (opt-in,
        # default off; the visual blink is always active)
        alarm = d.get("alarm")
        if alarm and d.get("alarm_audible", True) and alarm != self._last_alarm and self.cfg.get("alarm_sound", False):
            try:
                self.root.bell()
            except Exception:
                pass
        self._last_alarm = alarm
        # Only touch the widgets when something actually changed - the local
        # tick runs every second and re-placing/redrawing the button icon each
        # tick made the overlay blink.
        if d != self._last_display:
            self._last_display = d
            self.root.configure(bg=d["bg"])
            self.label.config(text=d["label"], bg=d["bg"], fg=d["fg"])
            self.sublabel.config(text=d["sublabel"], bg=d["bg"], fg=d["fg"])
        # grip/corner/buttons follow the current bg on EVERY render, not only
        # on change — otherwise the grip keeps the initial theme bg (grey in
        # light mode) while root/labels already show the activity color.
        if d.get("show_grip"):
            self.grip.config(bg=d["bg"], fg=d["fg"])
            self.grip.place(relx=1.0, rely=1.0, anchor="se")
        else:
            self.grip.place_forget()
        pomodoro = d.get("pomodoro_label", "")
        if pomodoro != self._last_pomodoro:
            self._last_pomodoro = pomodoro
            # re-pack in row order: timer, pomodoro row (only when visible), category
            for w in (self.label, self.pomodoro_label, self.sublabel):
                w.pack_forget()
            self.label.pack(expand=True, fill="both")
            if pomodoro:
                self.pomodoro_label.config(text=pomodoro, bg=d["bg"], fg=d["fg"])
                self.pomodoro_label.pack(expand=True, fill="both")
            self.sublabel.pack(expand=True, fill="both")
        if d.get("show_pause"):
            mode = "pause"
        elif d.get("show_repeat"):
            mode = "repeat"
        else:
            mode = None
        btn_key = (mode, d["bg"], d["fg"])
        if btn_key != self._last_btn:
            self._last_btn = btn_key
            self._update_action_btn(d["bg"], d["fg"], mode)
        corner_key = (bool(d.get("show_vibe_corner")), d["bg"])
        if corner_key != self._last_corner:
            self._last_corner = corner_key
            if d.get("show_vibe_corner"):
                self._draw_corner(d["bg"])
                self.corner.place(relx=1.0, rely=0.0, anchor="ne")
            else:
                self.corner.place_forget()


    def dump_state(self, path="/tmp/st-overlay-state.json"):
        """Debug-Schnittstelle: kompletter Zustand als JSON — Geometrie aller
        Fenster, Widget-Baum mit bg/fg, Config, WS/API-Status, letzte Responses."""
        def walk_widgets(w, depth=0):
            out = []
            try:
                out.append({
                    "depth": depth, "cls": w.winfo_class(), "name": str(w),
                    "visible": bool(w.winfo_ismapped()),
                    "geometry": w.winfo_geometry() if w.winfo_ismapped() else None,
                    "bg": w.cget("bg") if "bg" in (w.keys() if hasattr(w, "keys") else []) else None,
                    "fg": w.cget("fg") if "fg" in (w.keys() if hasattr(w, "keys") else []) else None,
                    "text": (w.cget("text")[:40] if "text" in (w.keys() if hasattr(w, "keys") else []) else None),
                })
            except Exception:
                pass
            for c in w.winfo_children():
                out.extend(walk_widgets(c, depth + 1))
            return out
        state = {
            "timestamp": datetime.now().isoformat(),
            "host": os.uname().nodename,
            "root_geometry": self.root.winfo_geometry(),
            "root_actual_size": [self.root.winfo_width(), self.root.winfo_height()],
            "root_resizable": None,
            "toplevels": [
                {"title": t.wm_title() if hasattr(t, "wm_title") else "?",
                 "geometry": t.winfo_geometry(), "req": [t.winfo_reqwidth(), t.winfo_reqheight()],
                 "resizable": t.wm_resizable()}
                for t in self.root.winfo_children() if isinstance(t, tk.Toplevel)
            ],
            "widgets": walk_widgets(self.root),
            "config": self.cfg,
            "ws_connected": self._ws_connected,
            "timer_running": (self._timer_data or {}).get("running"),
            "last_display_bg": (self._last_display or {}).get("bg"),
            "self_bg_color": self.bg_color,
            "dark": self.dark,
        }
        with open(path, "w") as f:
            json.dump(state, f, indent=2, default=str)
        return path

    def _bind_debug_keys(self):
        # F12: State-Dump nach /tmp/st-overlay-state.json
        self.root.bind("<F12>", lambda e: print("state ->", self.dump_state()))


if __name__ == "__main__":
    if tk is None:
        print("tkinter is required (python3-tk)", file=sys.stderr)
        sys.exit(1)
    if "--dump" in sys.argv:
        # headless-ish: App starten, nach 3s State dumpen, dann weiterlaufen
        app = OverlayApp()
        app.root.after(3000, lambda: print("state ->", app.dump_state()))
        app.root.mainloop()
    else:
        OverlayApp()
