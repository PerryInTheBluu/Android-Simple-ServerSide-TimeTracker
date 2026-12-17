# ST Desktop Overlay

Minimale Linux-Overlay-App für Simple Time Tracker. Zeigt die laufende Aktivitätsdauer als immer-oben-Fenster ohne Titelleiste.

## Start

```bash
sudo pacman -S tk python-websocket-client   # CachyOS/Arch (kein pip systemweit, PEP 668)
python3 overlay.py
```

Ohne `websocket-client` läuft die App mit HTTP-Polling (Fallback). Alternativ venv: `python3 -m venv ~/.venv/st-overlay && source ~/.venv/st-overlay/bin/activate && pip install websocket-client`.

**Launcher/Icon fürs Anwendungsmenü** (pro Maschine, nicht im Repo versioniert — Config liegt in `~/.config/st-overlay/config.json`):

```bash
scripts/install-overlay-launcher.sh   # installiert ~/.local/share/applications/st-overlay.desktop + Icon
```

## Akku-Optimierung

| Mechanismus | Wirkung |
|---|---|
| **Lokaler Tick** | Die Timer-Anzeige tickt lokal jede Sekunde weiter — kein Netzwerk nötig zwischen Polls |
| **Gemischte Intervalle** | Timer-Poll alle `timer_interval_ms` (default 5s), Stats (Dashboard/YT) alle `stats_interval_ms` (default 60s) |
| **WebSocket-Push** | Bei `use_websocket: true` hält die App eine WS-Verbindung zum Server (`/api/ws`). Server pusht `timer_started`, `timer_stopped`, `site_usage_updated`, `sync_completed` — im Idle keine Netzwerk-Wakeups |
| **HTTP-Fallback** | Wenn WS nicht verfügbar oder getrennt: automatisches Polling mit Reconnect |

Geschätzter Verbrauch: **< 0.2% Akku/8h** mit WebSocket, ~1% mit reinem 5s-Polling aller Endpoints.

## Konfiguration

`~/.config/st-overlay/config.json` (per Rechtsklick auf das Overlay im Settings-Dialog änderbar):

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
| `timer_poll_ws_ms` | 60000 | Timer-Poll-Fallback-Intervall während WS verbunden (ms) |
| `stats_meta_interval_ms` | 600000 | Intervall für Activities/Kategorien-Meta (ms) |
| `activity_check_ms` | 5000 | KDE-Aktivitäts-Check (ms) |
| `vibe_activity_keyword` | `vibe` | KDE-Aktivität, die die Vibe-Ecke anzeigt |
| `show_vibe_corner` | true | Grüne Ecke rechts oben in der „Vibe Coding"-Aktivität |
| `show_scale_grip` | true | Skalier-Griff (◢) rechts unten anzeigen |

## Bedienung

- **Ziehen**: Overlay verschieben
- **Ecke rechts unten (◢) ziehen**: Overlay skalieren (runde Hitbox, halbe Empfindlichkeit via dx/800)
- **Klick** (ohne Ziehen, nicht auf Icon/Griff): Dashboard im Browser öffnen
- **Rechtsklick**: Einstellungsfenster öffnen (Titelleiste + ✕, einklappbare „Erweiterte Einstellungen", Update/Neustart-Buttons, Fußleiste mit Version + Datenstand)
- **Pause-Icon** (links, bei Uni/Arbeit/Lernen): startet die Aktivität „Pause" (Wort-Match `pause`/`kaffee`/`break`, z. B. nicht „breakfast") — der laufende Timer wird dabei beendet
- **Zuletzt-Icon** (links, sonst und während Pause läuft): startet die zuletzt beendete Aktivität erneut

## Anzeige

- Hintergrund ist immer die Farbe der laufenden Aktivität (aus der API), Text kontrastierend hell/dunkel (YIQ)
- Laufender Timer: `HH:MM:SS` (tickt lokal sekündlich)
- Zeile 2 bei laufendem Timer: Gesamtdauer der Kategorie der laufenden Aktivität heute (z. B. Uni `HH:MM:SS`); YouTube: YT-Restbudget; Arbeit: Restzeit zum Tagesziel
- Fixe Aktivität mit eingetragenem Ende (z. B. Vorlesung 90 Min): Zeile 1 `M:SS f` (Dauer + `f` = fixes Ende), Zeile 2 Kategorie-Summe
- Kein Timer: `--:--`

## Updates

Die App liegt versioniert im TimeTracker-Repo (Branch `feat/todo-graph-planner`):
`git pull` im Repo, dann Overlay neu starten. Config in `~/.config/st-overlay/config.json` bleibt erhalten.
