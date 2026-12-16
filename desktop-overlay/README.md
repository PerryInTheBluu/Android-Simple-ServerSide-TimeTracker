# ST Desktop Overlay

Minimale Linux-Overlay-App für Simple Time Tracker. Zeigt die laufende Aktivitätsdauer als immer-oben-Fenster ohne Titelleiste.

## Start

```bash
python3 overlay.py
```

Voraussetzung: `python3-tk` installiert.

## Konfiguration

Die Konfiguration liegt in `~/.config/st-overlay/config.json` und kann über Doppelklick auf das Overlay (Settings-Dialog) angepasst werden:

| Feld | Bedeutung |
|---|---|
| `server_url` | TimeTracker Server URL |
| `api_token` | API Token (Bearer) |
| `dashboard_url` | URL die per Klick geöffnet wird |
| `width` / `height` | Basis-Größe des Overlays (px) |
| `scale` | Skalierungsfaktor (0.4 - 3.0) |
| `dark_mode` | Dark/Light Mode |
| `poll_interval_ms` | Abruf-Intervall (ms) |
| `yt_daily_budget_seconds` | Tägliches YT-Budget (Sekunden) |
| `workday_goal_seconds` | Werktags-Ziel (8h = 28800) |
| `weekend_goal_seconds` | Wochenend-Ziel (5h = 18000) |

## Bedienung

- **Ziehen** (Maus gedrückt bewegen): Overlay verschieben
- **Shift + Ziehen**: Overlay skalieren
- **Klick** (ohne Ziehen): Dashboard im Browser öffnen
- **Doppelklick**: Einstellungen öffnen

## Anzeige

- Laufender Timer: `H:MM:SS` oder `M:SS`
- Bei YouTube-Aktivität: zusätzlich verbleibendes Tagesbudget, Hintergrundfarbe zeigt Fortschritt (grün → rot)
- Bei Uni/Arbeit: zusätzlich verbleibende Zeit zum Tagesziel, Hintergrundfarbe zeigt Fortschritt
- Kein laufender Timer: `--:--`
