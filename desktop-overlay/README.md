# ST Desktop Overlay

Minimale Linux-Overlay-App für Simple Time Tracker. Zeigt die laufende Aktivitätsdauer als immer-oben-Fenster ohne Titelleiste.

## Start

```bash
pip install websocket-client   # optional, für WebSocket-Push
python3 overlay.py
```

Voraussetzung: `python3-tk`. Ohne `websocket-client` läuft die App mit HTTP-Polling (Fallback).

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
| `width` / `height` | 140 / 48 | Basis-Größe (px) |
| `scale` | 1.0 | Skalierung (0.4–3.0) |
| `dark_mode` | true | Dark/Light Mode |
| `use_websocket` | true | WebSocket-Push aktivieren |
| `timer_interval_ms` | 5000 | Timer-Poll-Intervall (ms) |
| `stats_interval_ms` | 60000 | Stats-Poll-Intervall (ms) |
| `ws_reconnect_ms` | 10000 | WS-Reconnect-Verzögerung (ms) |
| `yt_daily_budget_seconds` | 7200 | YT-Tagesbudget (s) |
| `workday_goal_seconds` | 28800 | Werktags-Ziel (s) |
| `weekend_goal_seconds` | 18000 | Wochenend-Ziel (s) |

## Bedienung

- **Ziehen**: Overlay verschieben
- **Shift + Ziehen**: Overlay skalieren
- **Klick** (ohne Ziehen): Dashboard im Browser öffnen
- **Doppelklick**: Einstellungen öffnen

## Anzeige

- Laufender Timer: `H:MM:SS` / `M:SS` (tickt lokal sekündlich)
- YouTube-Aktivität: zusätzlich YT-Restbudget, Hintergrund grün→rot nach Fortschritt
- Uni/Arbeit: zusätzlich Restzeit zum Tagesziel (8h werktags / 5h WE), Hintergrund grün→rot
- Kein Timer: `--:--`
