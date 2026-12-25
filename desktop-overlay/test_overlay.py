#!/usr/bin/env python3
"""Headless tests for overlay.py display logic.

Runs without tkinter and without a display: the render decision lives in the
pure compute_display(), which takes the clock (mono, now) as parameters, so
these tests exercise the exact code path the overlay shows on screen.

Run: python3 test_overlay.py   (or: python3 -m unittest test_overlay -v)
"""

import unittest
from datetime import datetime, timezone

import overlay

# Fixed clock: Monday 2024-01-01 12:00 UTC (2024-01-01 was a Monday).
NOW = datetime(2024, 1, 1, 12, 0, 0, tzinfo=timezone.utc)
MONO = 1000.0
THEME_BG = "#000000"  # dark theme background


def make_cfg():
    cfg = dict(overlay.DEFAULT_CONFIG)
    cfg["dark_mode"] = True
    # keep the pure display tests independent of the alarm feature
    cfg["pomodoro_minutes"] = 0
    cfg["countdown_minutes"] = 0
    return cfg


def running_timer(activity, duration_at_base):
    """Shape of GET /api/timer/current while a timer runs."""
    return {
        "running": True,
        "entry": {
            "id": "e-run",
            "activity_id": activity["id"],
            "started_at": "2024-01-01T10:00:00+00:00",
            "ended_at": None,
            "duration_seconds": duration_at_base,
            "activity": activity,
        },
        "has_active_fixed_entry": False,
        "fixed_entry": None,
    }


def fixed_timer(fixed_activity):
    """Shape of GET /api/timer/current with an active fixed entry."""
    return {
        "running": False,
        "entry": None,
        "has_active_fixed_entry": True,
        "fixed_entry": {
            "id": "f1",
            "activity_id": fixed_activity["id"],
            "started_at": "2024-01-01T11:30:00+00:00",
            "ended_at": "2024-01-01T13:00:00+00:00",
            "duration_seconds": 5400,
            "activity": fixed_activity,
        },
    }


# The server stores activity.category as a JSON list of category IDS
# (e.g. '["7"]'); GET /api/categories maps id -> name. Tests must use this
# real shape - a name like '["uni"]' only matches via the name fallback.
CAT_UNI = {"id": "7", "name": "Uni", "sort_order": 0}
CAT_SPORT = {"id": "8", "name": "Sport", "sort_order": 1}
CATEGORIES = [CAT_UNI, CAT_SPORT]

ACT_CRT = {"id": "a-crt", "name": "lernen crt", "color": "", "color_id": 6, "category": '["7"]'}
ACT_SPORT = {"id": "a-sport", "name": "sport", "color": "", "color_id": 10, "category": '["8"]'}
ACT_YT = {"id": "a-yt", "name": "youtube", "color": "", "color_id": 1, "category": ""}
ACT_WORK = {"id": "a-work", "name": "arbeit projekt", "color": "", "color_id": 15, "category": ""}
ACT_VL = {"id": "a-vl", "name": "vorlesung mathe", "color": "", "color_id": 9, "category": '["7"]'}
ACT_PAUSE = {"id": "a-pause", "name": "pause", "color": "", "color_id": 7, "category": '["7"]'}

# Shape of /api/dashboard/day + /api/site-usage/today + /api/activities +
# /api/categories merged, as stored in OverlayApp._stats_data.
STATS = {
    "day": {
        "date": "2024-01-01",
        "total_seconds": 25200,
        "entries": [
            # finished uni entry: 08:00-09:30 = 5400s
            {"id": "e1", "activity_id": "a-crt", "started_at": "2024-01-01T08:00:00+00:00",
             "ended_at": "2024-01-01T09:30:00+00:00", "duration_seconds": 5400},
            # running uni entry: started 10:00, no end -> live 2h at NOW
            {"id": "e2", "activity_id": "a-crt", "started_at": "2024-01-01T10:00:00+00:00",
             "ended_at": None, "duration_seconds": 0},
            # sport entry, must be excluded from the uni total
            {"id": "e3", "activity_id": "a-sport", "started_at": "2024-01-01T11:00:00+00:00",
             "ended_at": "2024-01-01T11:30:00+00:00", "duration_seconds": 1800},
        ],
    },
    "yt": {"watched_seconds": 0},
    "activities": {
        "a-crt": {"id": "a-crt", "name": "lernen crt", "category": '["7"]'},
        "a-sport": {"id": "a-sport", "name": "sport", "category": '["8"]'},
    },
    "categories": CATEGORIES,
}


def render(timer, stats=STATS, base_ts=MONO, base_dur=0, mono=MONO, now=NOW, cfg=None):
    return overlay.compute_display(timer, stats, base_ts, base_dur, cfg or make_cfg(), THEME_BG, mono, now)


class TestActivityColor(unittest.TestCase):
    def test_palette_by_color_id(self):
        self.assertEqual(overlay.activity_color(ACT_CRT), "#2196F3")
        self.assertEqual(overlay.activity_color(ACT_SPORT), "#4CAF50")
        self.assertEqual(overlay.activity_color({"color": "", "color_id": 0}), "#000000")

    def test_hex_passthrough(self):
        self.assertEqual(overlay.activity_color({"color": "#FF8800", "color_id": 6}), "#FF8800")

    def test_argb_int_string(self):
        # ARGB int wird absichtlich auf #RRGGBB gekuerzt (Tkinter/Alphaprobleme).
        self.assertEqual(overlay.activity_color({"color": str(0xFF2196F3 - (1 << 32)), "color_id": 6}), "#2196F3")

    def test_empty(self):
        self.assertEqual(overlay.activity_color({}), "")
        self.assertEqual(overlay.activity_color(None), "")


class TestCategorySecondsToday(unittest.TestCase):
    UNI_KEYS = overlay.category_keys_of(ACT_CRT, CATEGORIES)

    def test_includes_running_entry_live(self):
        # 5400 (finished) + 7200 (running since 10:00, NOW=12:00) = 12600
        self.assertEqual(overlay.category_seconds_today(STATS, self.UNI_KEYS, NOW), 12600)

    def test_excludes_other_category(self):
        stats = {"day": {"entries": [STATS["day"]["entries"][2]]},
                 "activities": STATS["activities"], "categories": CATEGORIES}
        self.assertEqual(overlay.category_seconds_today(stats, self.UNI_KEYS, NOW), 0)

    def test_category_matched_by_id_not_name(self):
        # real server shape: category is a JSON list of category ids
        self.assertIn("7", self.UNI_KEYS)
        self.assertIn("uni", self.UNI_KEYS)

    def test_legacy_name_based_category_still_matches(self):
        stats = {
            "day": {"entries": [{"activity_id": "x", "started_at": "2024-01-01T08:00:00+00:00",
                                 "ended_at": "2024-01-01T09:00:00+00:00", "duration_seconds": 3600}]},
            "activities": {"x": {"category": '["uni"]'}},  # legacy: name instead of id
            "categories": CATEGORIES,
        }
        self.assertEqual(overlay.category_seconds_today(stats, self.UNI_KEYS, NOW), 3600)

    def test_empty_stats(self):
        self.assertEqual(overlay.category_seconds_today({}, self.UNI_KEYS, NOW), 0)
        self.assertEqual(overlay.category_seconds_today(None, self.UNI_KEYS, NOW), 0)

    def test_running_entry_live_duration_is_timezone_safe(self):
        # server timestamps are UTC; local "now" may carry another offset and
        # must be converted, not reinterpreted (regression: CET added +1h)
        from datetime import timedelta, timezone
        stats = {
            "day": {"entries": [{"activity_id": "a-crt", "started_at": "2024-01-01T11:00:00+00:00",
                                 "ended_at": None, "duration_seconds": 0}]},
            "activities": {"a-crt": {"category": '["7"]'}},
            "categories": CATEGORIES,
        }
        # 13:00 at UTC+2 == 11:00 UTC == started_at -> live duration must be 0
        now_utc2 = datetime(2024, 1, 1, 13, 0, 0, tzinfo=timezone(timedelta(hours=2)))
        self.assertEqual(overlay.category_seconds_today(stats, self.UNI_KEYS, now_utc2), 0)
        # one real hour later: 14:00 UTC+2 == 12:00 UTC -> 3600s
        now_utc2_later = datetime(2024, 1, 1, 14, 0, 0, tzinfo=timezone(timedelta(hours=2)))
        self.assertEqual(overlay.category_seconds_today(stats, self.UNI_KEYS, now_utc2_later), 3600)


class TestComputeDisplay(unittest.TestCase):
    def test_running_uni_shows_hhmm_and_uni_total_and_color(self):
        d = render(running_timer(ACT_CRT, 47 * 3600), base_dur=47 * 3600)
        self.assertEqual(d["label"], "47:00:00")
        self.assertEqual(d["sublabel"], "3:30:00")  # 5400 + 7200 live = 12600s
        self.assertEqual(d["bg"], "#2196F3")      # palette[color_id=6]
        self.assertEqual(d["fg"], "#f5f5f5")      # YIQ ~125.6 < 135 -> white text
        self.assertTrue(d["show_pause"])          # "lernen" tracked -> pause button

    def test_running_uni_ticks_locally(self):
        d = render(running_timer(ACT_CRT, 47 * 3600), base_dur=47 * 3600, mono=MONO + 60)
        self.assertEqual(d["label"], "47:01:00")

    def test_uni_detection_uses_category_not_name(self):
        # "lernen crt" matches no name keyword; category ["uni"] must still win
        d = render(running_timer(ACT_CRT, 3600), base_dur=3600)
        self.assertEqual(d["label"], "1:00:00")
        self.assertEqual(d["sublabel"], "3:30:00")

    def test_running_non_uni_shows_own_category_total(self):
        # sport has category id 8 -> sublabel = sport total today (1800s)
        d = render(running_timer(ACT_SPORT, 3600), base_dur=3600)
        self.assertEqual(d["label"], "1:00:00")
        self.assertEqual(d["sublabel"], "30:00")  # fmt_duration: m:ss below 1h
        self.assertEqual(d["bg"], "#4CAF50")
        self.assertEqual(d["fg"], "#f5f5f5")  # YIQ 134.6 < 135 -> white on green
        self.assertFalse(d["show_pause"])
        self.assertTrue(d["show_repeat"])  # non-uni, non-work -> repeat-last btn

    def test_pause_for_arbeit(self):
        d = render(running_timer(ACT_WORK, 60), base_dur=60)
        self.assertTrue(d["show_pause"])
        self.assertFalse(d["show_repeat"])

    def test_running_without_category(self):
        act = {"id": "a-x", "name": "freizeit", "color": "", "color_id": 12, "category": ""}
        d = render(running_timer(act, 3600), base_dur=3600)
        self.assertEqual(d["label"], "1:00:00")
        self.assertEqual(d["sublabel"], "")
        self.assertEqual(d["bg"], "#CDDC39")

    def test_running_yt_budget(self):
        d = render(running_timer(ACT_YT, 600), base_dur=600)
        self.assertEqual(d["label"], "10:00")
        self.assertEqual(d["sublabel"], "YT: -2:00:00")  # budget 7200, watched 0

    def test_running_yt_partially_used(self):
        stats = dict(STATS)
        stats["yt"] = {"watched_seconds": 1800}
        d = render(running_timer(ACT_YT, 600), stats=stats, base_dur=600)
        self.assertEqual(d["sublabel"], "YT: -1:30:00")

    def test_running_work_shows_goal_left_on_weekday(self):
        # NOW is a Monday -> workday goal 28800, total_today 25200 -> 3600 left
        d = render(running_timer(ACT_WORK, 60), base_dur=60)
        self.assertEqual(d["sublabel"], "left: 1:00:00")

    def test_running_work_weekend_goal(self):
        saturday = datetime(2024, 1, 6, 12, 0, 0, tzinfo=timezone.utc)  # Saturday
        d = render(running_timer(ACT_WORK, 60), base_dur=60, now=saturday)
        # weekend goal 18000, total 25200 -> already over -> 0:00
        self.assertEqual(d["sublabel"], "left: 0:00")

    def test_fixed_entry_display(self):
        d = render(fixed_timer(ACT_VL), base_dur=1800)  # 30 min elapsed
        self.assertEqual(d["label"], "30:00 f")  # fmt_duration without hours -> m:ss
        self.assertEqual(d["sublabel"], "3:30:00")
        self.assertEqual(d["bg"], "#009688")  # palette[color_id=9]

    def test_fixed_entry_ticks(self):
        d = render(fixed_timer(ACT_VL), base_dur=1800, mono=MONO + 125)
        self.assertEqual(d["label"], "32:05 f")

    def test_idle(self):
        d = render({"running": False, "entry": None, "has_active_fixed_entry": False, "fixed_entry": None})
        self.assertEqual(d["label"], "--:--")
        self.assertEqual(d["sublabel"], "")
        self.assertEqual(d["bg"], THEME_BG)
        self.assertFalse(d["show_pause"])
        self.assertFalse(d["show_repeat"])

    def test_pause_shown_for_uni_category_even_without_lernen_in_name(self):
        d = render(running_timer(ACT_VL, 600), base_dur=600)  # "vorlesung mathe", category uni
        self.assertTrue(d["show_pause"])
        self.assertFalse(d["show_repeat"])

    def test_pause_activity_gets_repeat_not_pause(self):
        # tracking "pause" itself (uni category) must show the repeat-last
        # button, not a second pause button
        d = render(running_timer(ACT_PAUSE, 600), base_dur=600)
        self.assertFalse(d["show_pause"])
        self.assertTrue(d["show_repeat"])

    def test_breakfast_gets_pause_button_not_repeat(self):
        # "breakfast" contains "break" but is NOT the pause activity:
        # while tracking it (uni category) the pause button must show
        act = {"id": "a-b", "name": "breakfast", "color": "", "color_id": 18, "category": '["7"]'}
        d = render(running_timer(act, 600), base_dur=600)
        self.assertTrue(d["show_pause"])
        self.assertFalse(d["show_repeat"])

    def test_pause_hidden_for_yt_and_fixed(self):
        d = render(running_timer(ACT_YT, 600), base_dur=600)
        self.assertFalse(d["show_pause"])
        self.assertTrue(d["show_repeat"])  # yt is running but not lernen/work -> repeat btn
        d = render(fixed_timer(ACT_VL), base_dur=1800)
        self.assertFalse(d["show_pause"])
        self.assertFalse(d["show_repeat"])

    def test_no_color_falls_back_to_theme(self):
        act = {"id": "a-x", "name": "irgendwas", "color": "", "color_id": 99, "category": ""}
        d = render(running_timer(act, 60), base_dur=60)
        self.assertEqual(d["bg"], THEME_BG)

    def test_vibe_corner_only_on_matching_kde_activity(self):
        d = render(running_timer(ACT_CRT, 60), base_dur=60)
        self.assertFalse(d["show_vibe_corner"])  # no activity name
        cfg = make_cfg()
        d = render(running_timer(ACT_CRT, 60), base_dur=60, cfg=cfg)
        # render() doesn't pass activity_name -> default ""
        self.assertFalse(d["show_vibe_corner"])

    def test_vibe_corner_via_activity_name(self):
        cfg = make_cfg()
        timer = running_timer(ACT_CRT, 60)
        d = overlay.compute_display(timer, STATS, MONO, 60, cfg, THEME_BG, MONO, NOW,
                                    kde_activity="vibe coding")
        self.assertTrue(d["show_vibe_corner"])
        d = overlay.compute_display(timer, STATS, MONO, 60, cfg, THEME_BG, MONO, NOW,
                                    kde_activity="Standard")
        self.assertFalse(d["show_vibe_corner"])
        # custom keyword
        cfg2 = make_cfg()
        cfg2["vibe_activity_keyword"] = "coding"
        d = overlay.compute_display(timer, STATS, MONO, 60, cfg2, THEME_BG, MONO, NOW,
                                    kde_activity="Vibe Coding")
        self.assertTrue(d["show_vibe_corner"])

    def test_toggles_disable_corner_and_grip(self):
        cfg = make_cfg()
        cfg["show_vibe_corner"] = False
        cfg["show_scale_grip"] = False
        timer = running_timer(ACT_CRT, 60)
        d = overlay.compute_display(timer, STATS, MONO, 60, cfg, THEME_BG, MONO, NOW,
                                    kde_activity="vibe coding")
        self.assertFalse(d["show_vibe_corner"])
        self.assertFalse(d["show_grip"])
        # defaults: both on
        d = overlay.compute_display(timer, STATS, MONO, 60, make_cfg(), THEME_BG, MONO, NOW,
                                    kde_activity="vibe coding")
        self.assertTrue(d["show_vibe_corner"])
        self.assertTrue(d["show_grip"])


class TestPomodoroCountdownAlarm(unittest.TestCase):
    # running_timer started at 10:00, NOW = 12:00 -> 2h elapsed

    def test_pomodoro_fires_after_configured_minutes(self):
        cfg = make_cfg()
        cfg["pomodoro_minutes"] = 25
        d = render(running_timer(ACT_CRT, 7200), base_dur=7200, cfg=cfg, mono=1000.0)
        self.assertEqual(d["alarm"], "pomodoro")
        self.assertEqual(d["bg"], overlay.ALARM_BG)  # even mono -> blink phase on

    def test_blink_phase_alternates_bg(self):
        cfg = make_cfg()
        cfg["pomodoro_minutes"] = 25
        timer = running_timer(ACT_CRT, 7200)
        d_on = render(timer, base_dur=7200, cfg=cfg, mono=1000.0)
        d_off = render(timer, base_dur=7200, cfg=cfg, mono=1001.0)
        self.assertEqual(d_on["bg"], overlay.ALARM_BG)
        self.assertEqual(d_off["bg"], "#2196F3")  # normal activity color in off phase
        self.assertEqual(d_on["alarm"], d_off["alarm"])

    def test_not_expired_no_alarm(self):
        cfg = make_cfg()
        cfg["pomodoro_minutes"] = 180  # 3h > 2h elapsed
        d = render(running_timer(ACT_CRT, 7200), base_dur=7200, cfg=cfg)
        self.assertIsNone(d["alarm"])
        self.assertEqual(d["bg"], "#2196F3")

    def test_pomodoro_disabled_with_zero(self):
        cfg = make_cfg()
        cfg["pomodoro_minutes"] = 0
        d = render(running_timer(ACT_CRT, 7200), base_dur=7200, cfg=cfg)
        self.assertIsNone(d["alarm"])

    def test_countdown_fires(self):
        cfg = make_cfg()
        cfg["countdown_minutes"] = 60  # 2h elapsed >= 60min
        d = render(running_timer(ACT_CRT, 7200), base_dur=7200, cfg=cfg)
        self.assertEqual(d["alarm"], "countdown")

    def test_both_fire(self):
        cfg = make_cfg()
        cfg["pomodoro_minutes"] = 25
        cfg["countdown_minutes"] = 30
        d = render(running_timer(ACT_CRT, 7200), base_dur=7200, cfg=cfg)
        self.assertEqual(d["alarm"], "pomodoro+countdown")

    def test_no_alarm_when_not_running(self):
        d = render({"running": False, "entry": None,
                    "has_active_fixed_entry": False, "fixed_entry": None})
        self.assertIsNone(d["alarm"])

    def test_pomodoro_row_hidden_by_default(self):
        cfg = make_cfg()
        cfg["pomodoro_minutes"] = 25
        d = render(running_timer(ACT_CRT, 7200), base_dur=7200, cfg=cfg)
        self.assertEqual(d["pomodoro_label"], "")

    def test_pomodoro_row_shows_remaining(self):
        cfg = make_cfg()
        cfg["pomodoro_minutes"] = 180  # 3h; 2h elapsed -> 1h left
        cfg["show_pomodoro"] = True
        d = render(running_timer(ACT_CRT, 7200), base_dur=7200, cfg=cfg)
        self.assertEqual(d["pomodoro_label"], "P 1:00:00")

    def test_pomodoro_row_zero_when_expired_blink_still_on(self):
        cfg = make_cfg()
        cfg["pomodoro_minutes"] = 25
        cfg["show_pomodoro"] = True
        d = render(running_timer(ACT_CRT, 7200), base_dur=7200, cfg=cfg)
        self.assertEqual(d["pomodoro_label"], "P 0:00")
        self.assertEqual(d["alarm"], "pomodoro")

    def test_alarm_ack_stops_blink(self):
        # erster Klick auf das blinkende Overlay quittiert den Alarm:
        # kein Blinken mehr (bg normal), bis die naechste Aktivitaet startet
        cfg = make_cfg()
        cfg["pomodoro_minutes"] = 25
        timer = running_timer(ACT_CRT, 7200)
        d = overlay.compute_display(timer, STATS, MONO, 7200, cfg, THEME_BG, 1000.0, NOW,
                                    alarm_ack=True)
        self.assertIsNone(d["alarm"])
        self.assertEqual(d["bg"], "#2196F3")
        # ohne ack blinkt es weiterhin
        d = overlay.compute_display(timer, STATS, MONO, 7200, cfg, THEME_BG, 1000.0, NOW,
                                    alarm_ack=False)
        self.assertEqual(d["alarm"], "pomodoro")
        self.assertEqual(d["bg"], overlay.ALARM_BG)

    def test_defaults(self):
        cfg = overlay.DEFAULT_CONFIG
        self.assertEqual(cfg["pomodoro_minutes"], 25)
        self.assertFalse(cfg["show_pomodoro"])      # pomodoro-zeile default aus
        self.assertEqual(cfg["countdown_minutes"], 0)
        self.assertFalse(cfg["alarm_sound"])       # weckton default aus
        self.assertFalse(cfg["pomodoro_paused"])
        self.assertIsNone(cfg["pomodoro_paused_at"])
        self.assertEqual(cfg["pomodoro_paused_seconds"], 0)
        self.assertIsNone(cfg["pomodoro_pause_entry_id"])
        self.assertTrue(cfg["dashboard_autoclose"])  # auto-close default an

    def test_pomodoro_paused_suppresses_alarm_and_shows_label(self):
        cfg = make_cfg()
        cfg["pomodoro_minutes"] = 25
        cfg["show_pomodoro"] = True
        cfg["pomodoro_paused"] = True
        d = render(running_timer(ACT_CRT, 7200), base_dur=7200, cfg=cfg, mono=1000.0)
        self.assertIsNone(d["alarm"])
        self.assertEqual(d["pomodoro_label"], "P Pause")
        self.assertEqual(d["bg"], "#2196F3")

    def test_pomodoro_paused_seconds_offsets_only_matching_entry(self):
        cfg = make_cfg()
        cfg["pomodoro_minutes"] = 25
        cfg["show_pomodoro"] = True
        # 2h (7200s) elapsed, 100m (6000s) paused -> 20m (1200s) effective -> 5m left
        cfg["pomodoro_paused_seconds"] = 6000
        timer = running_timer(ACT_CRT, 7200)
        cfg["pomodoro_pause_entry_id"] = timer["entry"]["id"]
        d_match = render(timer, base_dur=7200, cfg=cfg, mono=1000.0)
        self.assertIsNone(d_match["alarm"])
        self.assertEqual(d_match["pomodoro_label"], "P 5:00")

        # different entry id -> offset must NOT apply
        cfg["pomodoro_pause_entry_id"] = "other-entry-id"
        d_other = render(timer, base_dur=7200, cfg=cfg, mono=1000.0)
        self.assertEqual(d_other["alarm"], "pomodoro")
        self.assertEqual(d_other["pomodoro_label"], "P 0:00")

    def test_detect_device_name(self):
        self.assertEqual(overlay.detect_device_name({"device_name": "laptop"}), "laptop")
        self.assertEqual(overlay.detect_device_name({}, hostname="cachyos-T14s", has_battery=True), "laptop")
        self.assertEqual(overlay.detect_device_name({}, hostname="pius-pc", has_battery=False), "pc")
        self.assertEqual(overlay.detect_device_name({}, hostname="workstation", has_battery=True), "laptop")

    def test_server_alarm_blink_ack_and_ring_until(self):
        cfg = make_cfg()
        timer = {"running": False, "entry": None, "has_active_fixed_entry": False, "fixed_entry": None}
        # NOW is 2024-01-01T12:00:00+00:00 -> within ring_until (12:10)
        sa_active = {
            "kind": "server_alarm",
            "label": "Bib Pause",
            "ring_until": (NOW.replace(minute=10)).isoformat(),
        }
        d = overlay.compute_display(timer, STATS, None, 0, cfg, THEME_BG, 1000.0, NOW,
                                    alarm_ack=False, server_alarm=sa_active)
        self.assertEqual(d["alarm"], "server_alarm")
        self.assertTrue(d["alarm_audible"])
        self.assertEqual(d["bg"], overlay.ALARM_BG)
        self.assertEqual(d["pomodoro_label"], "Bib Pause")

        # After ack -> no blink, no sound
        d_ack = overlay.compute_display(timer, STATS, None, 0, cfg, THEME_BG, 1000.0, NOW,
                                        alarm_ack=True, server_alarm=sa_active)
        self.assertIsNone(d_ack["alarm"])
        self.assertFalse(d_ack["alarm_audible"])

        # After ring_until expired (11:55 < NOW 12:00) -> visual blink stays, audible stops
        sa_expired = {
            "kind": "server_alarm",
            "label": "Bib Pause",
            "ring_until": (NOW.replace(hour=11, minute=55)).isoformat(),
        }
        d_exp = overlay.compute_display(timer, STATS, None, 0, cfg, THEME_BG, 1000.0, NOW,
                                        alarm_ack=False, server_alarm=sa_expired)
        self.assertEqual(d_exp["alarm"], "server_alarm")
        self.assertFalse(d_exp["alarm_audible"])
        self.assertEqual(d_exp["bg"], overlay.ALARM_BG)


class TestDashboardUrl(unittest.TestCase):
    def test_autoclose_appends_param(self):
        cfg = make_cfg()
        cfg["dashboard_url"] = "https://x.example/dashboard"
        self.assertEqual(overlay.dashboard_url(cfg),
                         "https://x.example/dashboard?stt_autoclose=1")

    def test_autoclose_disabled_returns_plain_url(self):
        cfg = make_cfg()
        cfg["dashboard_url"] = "https://x.example/dashboard"
        cfg["dashboard_autoclose"] = False
        self.assertEqual(overlay.dashboard_url(cfg), "https://x.example/dashboard")

    def test_existing_query_uses_ampersand(self):
        cfg = make_cfg()
        cfg["dashboard_url"] = "https://x.example/dashboard?tab=uni"
        self.assertEqual(overlay.dashboard_url(cfg),
                         "https://x.example/dashboard?tab=uni&stt_autoclose=1")

    def test_token_in_fragment_with_autoclose(self):
        cfg = make_cfg()
        cfg["dashboard_url"] = "https://x.example/dashboard"
        cfg["api_token"] = "tok/1+2"
        self.assertEqual(
            overlay.dashboard_url(cfg),
            "https://x.example/dashboard?stt_autoclose=1#token=tok%2F1%2B2",
        )

    def test_token_in_fragment_without_autoclose(self):
        cfg = make_cfg()
        cfg["dashboard_url"] = "https://x.example/dashboard"
        cfg["dashboard_autoclose"] = False
        cfg["api_token"] = "secret-abc"
        self.assertEqual(
            overlay.dashboard_url(cfg),
            "https://x.example/dashboard#token=secret-abc",
        )

    def test_token_in_fragment_with_existing_query(self):
        cfg = make_cfg()
        cfg["dashboard_url"] = "https://x.example/dashboard?tab=uni"
        cfg["api_token"] = "secret-xyz"
        self.assertEqual(
            overlay.dashboard_url(cfg),
            "https://x.example/dashboard?tab=uni&stt_autoclose=1#token=secret-xyz",
        )


class TestFindLastFinishedEntry(unittest.TestCase):
    def test_picks_latest_finished_excluding_running_activity(self):
        # latest finished overall is e3 (sport, ended 11:30); excluding a-crt keeps e3
        last = overlay.find_last_finished_entry(STATS, "a-crt", NOW)
        self.assertEqual(last["id"], "e3")
        # excluding a-sport removes e3 -> falls back to e1 (a-crt, ended 09:30)
        last = overlay.find_last_finished_entry(STATS, "a-sport", NOW)
        self.assertEqual(last["id"], "e1")

    def test_without_exclusion_picks_latest(self):
        last = overlay.find_last_finished_entry(STATS, None, NOW)
        self.assertEqual(last["id"], "e3")  # ended 11:30 is latest

    def test_skips_future_ending_fixed_entries(self):
        stats = {"day": {"entries": [
            {"id": "fx", "activity_id": "a-crt", "started_at": "2024-01-01T11:00:00+00:00",
             "ended_at": "2024-01-01T13:30:00+00:00", "duration_seconds": 9000},  # ends in future vs NOW=12:00
        ]}, "activities": STATS["activities"]}
        self.assertIsNone(overlay.find_last_finished_entry(stats, None, NOW))

    def test_skips_archived_activity(self):
        stats = {"day": {"entries": [
            {"id": "ea", "activity_id": "a-old", "started_at": "2024-01-01T11:00:00+00:00",
             "ended_at": "2024-01-01T11:45:00+00:00", "duration_seconds": 2700},
        ]}, "activities": {"a-old": {"category": "", "archived": True}}}
        self.assertIsNone(overlay.find_last_finished_entry(stats, None, NOW))

    def test_empty(self):
        self.assertIsNone(overlay.find_last_finished_entry({}, None, NOW))
        self.assertIsNone(overlay.find_last_finished_entry(None, None, NOW))


class TestFindPauseActivity(unittest.TestCase):
    def test_finds_pause_by_name(self):
        stats = dict(STATS)
        stats["activities"] = {**STATS["activities"],
                             "a-pause": {"id": "a-pause", "name": "Pause", "category": '["7"]'}}
        act = overlay.find_pause_activity(stats)
        self.assertIsNotNone(act)
        self.assertEqual(act["id"], "a-pause")

    def test_matches_kaffee_break_case_insensitive(self):
        stats = {"activities": {"a1": {"id": "a1", "name": "Kaffee"}}}
        self.assertEqual(overlay.find_pause_activity(stats)["id"], "a1")

    def test_breakfast_is_not_a_pause(self):
        # "break" must match as a whole word only - "breakfast" is a different
        # activity and must not be picked (regression: pause btn started
        # breakfast instead of Pause)
        stats = {"activities": {
            "a-b": {"id": "a-b", "name": "breakfast"},
            "a-p": {"id": "a-p", "name": "Pause"},
        }}
        self.assertEqual(overlay.find_pause_activity(stats)["id"], "a-p")
        stats_only_breakfast = {"activities": {"a-b": {"id": "a-b", "name": "breakfast"}}}
        self.assertIsNone(overlay.find_pause_activity(stats_only_breakfast))

    def test_ignores_archived_and_deleted(self):
        stats = {"activities": {
            "a1": {"id": "a1", "name": "Pause", "archived": True},
            "a2": {"id": "a2", "name": "break", "deleted_at": "2024-01-01"},
        }}
        self.assertIsNone(overlay.find_pause_activity(stats))

    def test_none_when_no_pause_activity(self):
        self.assertIsNone(overlay.find_pause_activity(STATS))
        self.assertIsNone(overlay.find_pause_activity({}))
        self.assertIsNone(overlay.find_pause_activity(None))


class TestDbusParsing(unittest.TestCase):
    def test_parse_qdbus_uuid(self):
        self.assertEqual(overlay._parse_dbus_output("{abc-123}\n"), "abc-123")

    def test_parse_busctl_property(self):
        self.assertEqual(overlay._parse_dbus_output('s "{abc-123}"'), "abc-123")

    def test_parse_name(self):
        self.assertEqual(overlay._parse_dbus_output("vibe coding\n"), "vibe coding")

    def test_parse_errors(self):
        self.assertEqual(overlay._parse_dbus_output("Error: org.freedesktop.DBus.Error.ServiceUnknown"), "")
        self.assertEqual(overlay._parse_dbus_output(""), "")


class TestHelpers(unittest.TestCase):
    def test_fmt_duration(self):
        self.assertEqual(overlay.fmt_duration(47 * 3600), "47:00:00")
        self.assertEqual(overlay.fmt_duration(600), "10:00")

    def test_is_weekend_at(self):
        self.assertFalse(overlay.is_weekend_at(datetime(2024, 1, 1)))   # Monday
        self.assertTrue(overlay.is_weekend_at(datetime(2024, 1, 6)))    # Saturday
        self.assertTrue(overlay.is_weekend_at(datetime(2024, 1, 7)))    # Sunday

    def test_fg_for_bg(self):
        self.assertEqual(overlay.fg_for_bg("#000000"), "#f5f5f5")
        self.assertEqual(overlay.fg_for_bg("#FFFFFF"), "#111111")
        # YIQ rule like the webdash (threshold 135): green 134.6 -> white text
        self.assertEqual(overlay.fg_for_bg("#4CAF50"), "#f5f5f5")
        self.assertEqual(overlay.fg_for_bg("#FFEB3B"), "#111111")  # yellow -> dark
        self.assertEqual(overlay.fg_for_bg("#000000"), "#f5f5f5")    # dark theme bg -> white


if __name__ == "__main__":
    unittest.main(verbosity=2)
