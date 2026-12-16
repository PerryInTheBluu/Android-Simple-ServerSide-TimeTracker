#!/usr/bin/env python3
"""Simple Time Tracker - Linux Overlay App.

A minimal always-on-top overlay that shows the current activity duration.
Uses WebSocket push events (primary) with HTTP polling fallback.
Click opens the tracking view (web dashboard). Drag to move, Shift+drag to scale.

Battery-optimized: timer display ticks locally (no poll needed while running),
dashboard/YT stats poll only every stats_interval_ms, WebSocket pushes on changes.
"""

import json
import os
import sys
import threading
import time
import webbrowser
from datetime import datetime
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import URLError

try:
    import tkinter as tk
except ImportError:
    print("tkinter is required (python3-tk)", file=sys.stderr)
    sys.exit(1)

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
    "theme_check_ms": 30000,
    "use_websocket": True,
    "timer_interval_ms": 5000,
    "stats_interval_ms": 60000,
    "ws_reconnect_ms": 10000,
    "workday_goal_seconds": 8 * 3600,
    "weekend_goal_seconds": 5 * 3600,
    "yt_daily_budget_seconds": 2 * 3600,
}

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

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


def fmt_duration(seconds):
    seconds = int(seconds)
    h = seconds // 3600
    m = (seconds % 3600) // 60
    s = seconds % 60
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


def fmt_remaining(seconds):
    if seconds <= 0:
        return "0:00"
    return fmt_duration(seconds)


def is_weekend():
    return datetime.now().weekday() >= 5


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


def color_for_progress(frac):
    frac = max(0.0, min(1.0, frac))
    if frac < 0.5:
        t = frac / 0.5
        r = int(60 + t * (220 - 60))
        g = int(180 - t * (180 - 140))
        b = int(80 - t * 40)
    else:
        t = (frac - 0.5) / 0.5
        r = int(220 + t * 30)
        g = int(140 - t * 100)
        b = int(40)
    return f"#{r:02x}{g:02x}{b:02x}"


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
        self.bg_color = "#1a1a2e" if self.dark else "#f0f0f0"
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
        self._resize_start = None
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

        self.sublabel = tk.Label(
            self.root,
            text="",
            bg=self.bg_color,
            fg=self.fg_color,
            font=("DejaVu Sans Mono", max(6, int(7 * self.cfg.get("scale", 1.0)))),
            justify="center",
        )
        self.sublabel.pack(expand=True, fill="both")

        for widget in (self.label, self.sublabel, self.root):
            widget.bind("<ButtonPress-1>", self._on_press)
            widget.bind("<B1-Motion>", self._on_motion)
            widget.bind("<ButtonRelease-1>", self._on_release)

        self.label.bind("<Double-Button-1>", lambda e: self._open_settings())
        self.sublabel.bind("<Double-Button-1>", lambda e: self._open_settings())

        # State
        self._timer_data = None       # last /api/timer/current response
        self._stats_data = None       # last dashboard/day + site-usage
        self._timer_base_ts = None    # local monotonic base for running timer
        self._timer_base_dur = 0      # duration at last update
        self._ws_thread = None
        self._ws_connected = False
        self._local_tick_job = None

        self._start_polling()
        self._start_local_tick()
        self._theme_job = self.root.after(max(5000, int(self.cfg.get("theme_check_ms", 30000))), self._theme_tick)
        self.root.mainloop()

    # ---- window drag/scale ----

    def _on_press(self, event):
        self._drag_start = (event.x_root, event.y_root, self.root.winfo_x(), self.root.winfo_y())
        self._resize_start = (
            event.x_root, event.y_root,
            self.root.winfo_width(), self.root.winfo_height(),
        )
        self._moved = False

    def _on_motion(self, event):
        if self._drag_start is None:
            return
        dx = event.x_root - self._drag_start[0]
        dy = event.y_root - self._drag_start[1]
        if abs(dx) + abs(dy) > 3:
            self._moved = True
        if self._resize_start and (event.state & 0x1):
            scale = self.cfg.get("scale", 1.0)
            new_scale = max(0.4, min(3.0, scale + dx / 200.0))
            self.cfg["scale"] = round(new_scale, 2)
            w = int(self.cfg["width"] * new_scale)
            h = int(self.cfg["height"] * new_scale)
            self.root.geometry(f"{w}x{h}+{self.root.winfo_x()}+{self.root.winfo_y()}")
            self._update_fonts()
        else:
            new_x = self._drag_start[2] + dx
            new_y = self._drag_start[3] + dy
            self.root.geometry(f"+{new_x}+{new_y}")

    def _on_release(self, event):
        if self._drag_start is not None and not self._moved:
            webbrowser.open(self.cfg["dashboard_url"])
        self._drag_start = None
        self._resize_start = None
        self.cfg["x"] = self.root.winfo_x()
        self.cfg["y"] = self.root.winfo_y()
        save_config(self.cfg)

    def _update_fonts(self):
        scale = self.cfg.get("scale", 1.0)
        self.label.config(font=("DejaVu Sans Mono", max(9, int(12 * scale))))
        self.sublabel.config(font=("DejaVu Sans Mono", max(6, int(7 * scale))))

    def _apply_theme(self):
        self.bg_color = "#1a1a2e" if self.dark else "#f0f0f0"
        self.fg_color = "#e0e0e0" if self.dark else "#1a1a1a"
        self.root.configure(bg=self.bg_color)
        self.label.config(bg=self.bg_color, fg=self.fg_color)
        self.sublabel.config(bg=self.bg_color, fg=self.fg_color)
        self._render()

    def _theme_tick(self):
        if not isinstance(self.cfg.get("dark_mode", "auto"), bool):
            new_dark = resolve_dark(self.cfg)
            if new_dark != self.dark:
                self.dark = new_dark
                self._apply_theme()
        self._theme_job = self.root.after(max(5000, int(self.cfg.get("theme_check_ms", 30000))), self._theme_tick)

    # ---- settings dialog ----

    def _open_settings(self):
        win = tk.Toplevel(self.root)
        win.title("ST Overlay Settings")
        win.geometry("420x560")
        win.attributes("-topmost", True)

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
            ("timer_interval_ms", "Timer poll (ms)"),
            ("stats_interval_ms", "Stats poll (ms)"),
            ("ws_reconnect_ms", "WS reconnect (ms)"),
            ("yt_daily_budget_seconds", "YT daily budget (s)"),
            ("workday_goal_seconds", "Workday goal (s)"),
            ("weekend_goal_seconds", "Weekend goal (s)"),
        ]
        for i, (key, label) in enumerate(fields):
            tk.Label(win, text=label).grid(row=i, column=0, sticky="w", padx=5, pady=2)
            e = tk.Entry(win, width=32)
            e.insert(0, str(self.cfg.get(key, "")))
            e.grid(row=i, column=1, padx=5, pady=2)
            entries[key] = e

        row = len(fields)
        ws_var = tk.BooleanVar(value=self.cfg.get("use_websocket", True))
        tk.Checkbutton(win, text="Use WebSocket (push, battery-saving)", variable=ws_var).grid(row=row, column=0, columnspan=2, sticky="w", padx=5, pady=3)

        def save():
            for key, e in entries.items():
                val = e.get()
                if key in ("width", "height", "timer_interval_ms", "stats_interval_ms",
                           "ws_reconnect_ms", "theme_check_ms", "yt_daily_budget_seconds",
                           "workday_goal_seconds", "weekend_goal_seconds"):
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
            save_config(self.cfg)
            self.dark = resolve_dark(self.cfg)
            self._apply_theme()
            w = int(self.cfg["width"] * self.cfg["scale"])
            h = int(self.cfg["height"] * self.cfg["scale"])
            self.root.geometry(f"{w}x{h}+{self.root.winfo_x()}+{self.root.winfo_y()}")
            self._update_fonts()
            win.destroy()
            self._restart_polling()

        tk.Button(win, text="Save", command=save).grid(row=row + 1, column=0, columnspan=2, pady=10)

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
        interval = max(1000, self.cfg.get("timer_interval_ms", 5000))
        self._timer_job = self.root.after(interval, self._poll_timer)

    def _poll_stats(self):
        threading.Thread(target=self._fetch_stats, daemon=True).start()
        interval = max(5000, self.cfg.get("stats_interval_ms", 60000))
        self._stats_job = self.root.after(interval, self._poll_stats)

    def _fetch_timer(self):
        try:
            data = api_get(self.cfg, "/api/timer/current")
            self.root.after(0, lambda: self._on_timer(data))
        except Exception as e:
            self.root.after(0, lambda: self._show_error(str(e)))

    def _fetch_stats(self):
        try:
            today = datetime.now().strftime("%Y-%m-%d")
            day_data = api_get(self.cfg, f"/api/dashboard/day?date={today}")
            yt_data = api_get(self.cfg, "/api/site-usage/today?site=youtube")
            self.root.after(0, lambda: self._on_stats(day_data, yt_data))
        except Exception:
            pass  # stats errors are non-critical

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
        url = f"{ws_url}/api/ws?token={self.cfg['api_token']}"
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
                        self.root.after(0, lambda: threading.Thread(target=self._fetch_stats, daemon=True).start())
                    elif event == "sync_completed":
                        self.root.after(0, lambda: threading.Thread(target=self._fetch_stats, daemon=True).start())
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
        fixed = data.get("fixed_entry") or {}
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
        self._render()

    def _on_stats(self, day_data, yt_data):
        self._stats_data = {"day": day_data, "yt": yt_data}
        self._render()

    def _show_error(self, msg):
        self.label.config(text="ERR", bg="#660000")
        self.sublabel.config(text=msg[:30], bg="#660000")

    def _render_ws_status(self, connected):
        pass  # could show a tiny dot; keep minimal

    # ---- render ----

    def _render(self):
        timer = self._timer_data or {}
        stats = self._stats_data or {}
        running = timer.get("running", False)
        entry = timer.get("entry") or {}
        activity = entry.get("activity") or {}
        activity_name = (activity.get("name") or "").lower()

        # compute current duration locally (ticked between polls)
        if running and self._timer_base_ts is not None:
            duration = self._timer_base_dur + int(time.monotonic() - self._timer_base_ts)
        else:
            duration = entry.get("duration_seconds", 0)

        is_yt = "youtube" in activity_name or activity_name == "yt"
        is_uni_work = any(k in activity_name for k in ["uni", "arbeit", "work", "study", "lecture", "vorlesung"])

        day_data = stats.get("day") or {}
        yt_data = stats.get("yt") or {}
        total_today = day_data.get("total_seconds", 0)

        if running:
            self.label.config(text=fmt_duration(duration), fg=self.fg_color)
            if is_yt:
                budget = self.cfg.get("yt_daily_budget_seconds", 7200)
                yt_used = yt_data.get("watched_seconds", 0)
                yt_remaining = max(0, budget - yt_used)
                self.sublabel.config(text=f"YT: -{fmt_remaining(yt_remaining)}", fg=self.fg_color)
                frac = yt_used / budget if budget > 0 else 1
                bg = color_for_progress(frac)
            elif is_uni_work:
                goal = self.cfg.get("weekend_goal_seconds", 18000) if is_weekend() else self.cfg.get("workday_goal_seconds", 28800)
                remaining = max(0, goal - total_today)
                self.sublabel.config(text=f"left: {fmt_remaining(remaining)}", fg=self.fg_color)
                frac = total_today / goal if goal > 0 else 1
                bg = color_for_progress(frac)
            else:
                self.sublabel.config(text="", fg=self.fg_color)
                bg = self.bg_color
            self.label.config(bg=bg)
            self.sublabel.config(bg=bg)
        elif timer.get("has_active_fixed_entry"):
            fixed = timer.get("fixed_entry") or {}
            fact = fixed.get("activity") or {}
            name = fact.get("name") or "Aktiv"
            if self._timer_base_ts is not None:
                duration = self._timer_base_dur + int(time.monotonic() - self._timer_base_ts)
            else:
                duration = 0
            end_iso = timer.get("active_fixed_entry_ends_at") or fixed.get("ended_at") or ""
            end_dt = _parse_iso(end_iso)
            end_str = end_dt.astimezone().strftime("%H:%M") if end_dt else (end_iso[11:16] if len(end_iso) >= 16 else "")
            self.label.config(text=f"{name} {fmt_duration(duration)}", bg=self.bg_color, fg=self.fg_color)
            hint = f"endet {end_str} (fix)" if end_str else "(fix)"
            self.sublabel.config(text=hint, bg=self.bg_color, fg=self.fg_color)
        else:
            self.label.config(text="--:--", bg=self.bg_color, fg=self.fg_color)
            self.sublabel.config(text="", bg=self.bg_color, fg=self.fg_color)


if __name__ == "__main__":
    OverlayApp()
