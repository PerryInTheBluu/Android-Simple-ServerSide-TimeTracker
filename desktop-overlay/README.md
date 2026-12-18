# ST Desktop Overlay

Minimale Linux-Overlay-App für Simple Time Tracker. Zeigt die laufende Aktivitätsdauer als immer-oben-Fenster ohne Titelleiste.

## Start

```bash
sudo pacman -S tk python-websocket-client   # CachyOS/Arch (kein pip systemweit, PEP 668)
python3 overlay.py
```

Ohne `websocket-client` läuft die App mit HTTP-Polling (Fallback). Alternativ venv: `python3 -m venv ~/.venv/st-overlay && source ~/.venv/st-overlay/bin/activate && pip install websocket-client`.

## Akku-Optimierung

| Mechanismus | Wirkung |
|---|---|
| **Lokaler Tick** | Die Timer-Anzeige tickt lokal jede Sekunde weiter — kein Netzwerk nötig zwischen Polls |
| **Gemischte Intervalle** | Timer-Poll alle `timer_interval_ms` (default 5s), Stats (Dashboard/YT) alle `stats_interval_ms` (default 60s) |
| **WebSocket-Push** | Bei `use_websocket: true` hält die App eine WS-Verbindung zum Server (`/api/ws`). Server pusht `timer_started`, `timer_stopped`, `site_usage_updated`, `sync_completed` — im Idle keine Netzwerk-Wakeups |
| **HTTP-Fallback** | Wenn WS nicht verfügbar oder getrennt: automatisches Polling mit Reconnect |

Geschätzter Verbrauch: **< 0.2% Akku/8h** mit WebSocket, ~1% mit reinem 5s-Polling aller Endpoints.

## Konfiguration

`~/.config/st-overlay/config.json` (per Doppelklick auf das Overlay im Settings-Dialog änderbar):

| Feld | Default | Bedeutung |
|---|---|---|
| `server_url` | `https://time.ts.piusdischinger.com` | Server URL |
| `api_token` | `""` | API Token (Bearer) |
| `dashboard_url` | `.../dashboard` | URL die per Klick geöffnet wird |
| `width` / `height` | 120 / 40 | Basis-Größe (px) |
| `scale` | 1.0 | Skalierung (0.4–3.0) |
| `dark_mode` | `auto` | `auto` = folgt dem System-Theme (KDE `kdeglobals` / GNOME `color-scheme`, Check alle `theme_check_ms`), `true`/`false` = manuell |
| `theme_check_ms` | 30000 | Intervall für System-Theme-Check bei `auto` |
| `use_websocket` | true | WebSocket-Push aktivieren |
| `timer_interval_ms` | 5000 | Timer-Poll-Intervall (ms) |
| `stats_interval_ms` | 60000 | Stats-Poll-Intervall (ms) |
| `ws_reconnect_ms` | 10000 | WS-Reconnect-Verzögerung (ms) |
| `yt_daily_budget_seconds` | 7200 | YT-Tagesbudget (s) |
| `workday_goal_seconds` | 28800 | Werktags-Ziel (s) |
| `weekend_goal_seconds` | 18000 | Wochenend-Ziel (s) |
| `pomodoro_minutes` | 25 | Pomodoro ab Start der laufenden Aktivität (min, 0=aus); Overlay blinkt bei Ablauf |
| `show_pomodoro` | false | Pomodoro-Restzeit als zusätzliche Zeile im Overlay (aus = nur Aktivität + Kategorie; Blinken bei Ablauf immer aktiv) |
| `countdown_minutes` | 0 | Zusätzlicher Countdown ab Aktivitäts-Start (min, 0=aus); blinkt ebenfalls |
| `alarm_sound` | false | Weckton (Bell) wenn Pomodoro/Countdown abläuft (Blinken ist immer an) |
| `dashboard_autoclose` | true | Per Overlay geöffnetes Dashboard (`?stt_autoclose=1`) schließt sich, sobald eine andere Aktivität getrackt wird |

## Bedienung

- **Ziehen**: Overlay verschieben
- **Shift + Ziehen**: Overlay skalieren
- **Klick** (ohne Ziehen): Dashboard im Browser öffnen (mit `dashboard_autoclose` inkl. `?stt_autoclose=1`, Tab schließt sich bei Aktivitätswechsel selbst). Ausnahme: Blinkt das Overlay gerade wegen abgelaufenem Pomodoro/Countdown, quittiert der **erste** Klick nur den Alarm (Blinken aus), erst der nächste Klick öffnet das Dashboard
- **Rechter Klick**: Einstellungen öffnen
- **Pomodoro/Countdown abgelaufen**: Overlay blinkt rot (1s-Takt); erster Klick quittiert das Blinken, Weckton nur wenn `alarm_sound` an

## Anzeige

- Hintergrund ist immer die Farbe der laufenden Aktivität (aus der API), Text kontrastierend hell/dunkel
- Laufender Timer: `H:MM:SS` / `M:SS` (tickt lokal sekündlich)
- YouTube-Aktivität: zusätzlich YT-Restbudget in Zeile 2
- Uni/Arbeit: zusätzlich Restzeit zum Tagesziel (8h werktags / 5h WE) in Zeile 2
- Fixe Aktivität mit eingetragenem Ende (z. B. Vorlesung 90 Min): Zeile 1 `M:SS f` (Dauer + `f` = fixes Ende), Zeile 2 `H:MM` = heute getrackte Zeit der Kategorie Uni
- Kein Timer: `--:--`

## Updates

Die App liegt versioniert im TimeTracker-Repo (Branch `feat/todo-graph-planner`):
`git pull` im Repo, dann Overlay neu starten. Config in `~/.config/st-overlay/config.json` bleibt erhalten.
