# Simple Time Tracker - Firefox Add-on

Kompaktes Firefox-Add-on für:
- **Live-Status** in der Toolbar-Badge (`12m`) und im Popup (was läuft gerade + Live-Uhr + 1-Klick-Stopp)
- **Schnellstart** per 1-Klick-Kacheln (inkl. optionaler Notiz und Start-Offset `Sofort`, `-5m`, `-15m`, `-30m`), sortiert nach der Server-Reihenfolge (`sort_order`)
- **Dashboard-Button** (`Dashboard ↗`): öffnet `https://time.ts.piusdischinger.com` mit einem Klick in einem **neuen Tab**
- **Android-Modus (Firefox für Android):**
  - Erkennt Firefox für Android automatisch (`runtime.getPlatformInfo()` -> `os === "android"`).
  - Das Add-on ist auf Android **nicht aufklappbar** (kein Popup, keine Aktivitätskacheln, kein Timer-Polling für eine Badge), um Dopplungen mit der Android-App zu vermeiden.
  - Vollständig aktiv bleiben **YouTube- & Shorts-Tracking** (inkl. 5-Minuten-Rückfrage-Overlay auf YouTube) sowie die **Schnittstelle für externe Add-ons**.
  - Einrichtung auf Android erfolgt über die Standard-Add-on-Einstellungen (**Erweiterungen verwalten → Simple Time Tracker → Einstellungen**, `options.html`): Server-URL, Login/Token, Gerätename (`deviceId`), YouTube-Tagesstatus inkl. Pause aufheben sowie erlaubte externe Add-on-IDs.
- **YouTube- & Shorts-Tracking:**
  - Erfasst parallel zur regulären Zeiterfassung die gesamte aktive YouTube-Wiedergabezeit (inkl. Lernvideos), getrennt nach regulären Videos (`youtube_video`) und Shorts (`youtube_shorts`), synchronisiert über den Server über alle Geräte hinweg.
  - Läuft YouTube 5 Minuten am Stück, während im Time Tracker **nicht** `YouTube` aktiv ist, erscheint direkt auf YouTube ein unaufdringliches Rückfrage-Overlay:
    - **Ja, ab HH:MM als YouTube tracken:** Stoppt die vorherige Aktivität (z. B. `Lernen`) exakt auf den Startzeitpunkt vor 5 Minuten und startet `YouTube` rückwirkend nahtlos ab diesem Zeitpunkt.
    - **Weiter [Aktivität] (30m):** Laufender Timer bleibt unverändert, Rückfrage pausiert für 30 Minuten.
    - **1 Std. zurückstellen:** Fragt zuerst eine Sicherheitsbestätigung ab und pausiert die Rückfrage erst danach für 60 Minuten.

## In Firefox laden (sofort nutzbar)

1. In Firefox `about:debugging#/runtime/this-firefox` öffnen.
2. Auf **Temporäres Add-on laden…** klicken.
3. Die Datei `firefox-addon/manifest.json` auswählen.
4. Auf das neue Time-Tracker-Symbol in der Toolbar klicken, unter **⚙** mit Benutzername + Passwort anmelden (oder vorhandenes Bearer-Token einfügen) und optional einen eindeutigen Gerätenamen (z. B. `laptop-firefox` oder `pc-firefox`) vergeben.

*(Für dauerhafte Installation ohne `about:debugging`: Den Inhalt von `firefox-addon/` ohne `addon-inspiration/` als `.zip` packen und über Mozilla AMO zur Selbst-Distribution signieren lassen.)*

## Schnittstelle für andere Add-ons (tägliche YouTube-Gesamtzeit)

Andere Add-ons können auf zwei Wegen auf die geräteübergreifende tägliche YouTube-Wiedergabezeit (inkl. Shorts-Aufschlüsselung) zugreifen:

### 1. Direkte Firefox-Add-on-Bridge (`runtime.sendMessage`, empfohlen)

Kein eigenes Login und keine Server-URL im anderen Add-on nötig. Zuerst in den Einstellungen (`⚙`) des Time-Tracker-Add-ons unter **Erlaubte externe Add-on-IDs** die ID des abfragenden Add-ons eintragen (standardmäßig sind fremde Add-ons aus Sicherheitsgründen gesperrt; `*` erlaubt alle lokalen Add-ons). Danach einfach eine Nachricht an `timetracker@piusdischinger.com` senden:

```js
// Gesamte heutige YouTube-Zeit (inkl. Breakdown Videos vs. Shorts und lokale ungesyncte Sekunden)
const usage = await browser.runtime.sendMessage("timetracker@piusdischinger.com", {
  type: "getSiteUsageToday",
  site: "youtube", // optional: "youtube" | "youtube_video" | "youtube_shorts"
  forceRefresh: false, // optional: true erzwingt Server-Abgleich (max. 1x alle 10s)
});

// Beispielantwort:
// {
//   ok: true,
//   site: "youtube",
//   date: "2026-12-12",
//   total_seconds: 3440,
//   total_minutes: 57,
//   breakdown: { youtube_video: 2840, youtube_shorts: 600 },
//   by_device: { "pc-firefox": 2100, "laptop-firefox": 1340 },
//   pending_local_seconds: 12,
//   synced_at: "2026-12-12T15:10:00+00:00"
// }
```

Weitere extern unterstützte Nachrichtentypen (nur Site-Usage, keine privaten Timer-Notizen):
- `{ type: "getSiteUsageSummary", site: "youtube", from: "2026-12-06", to: "2026-12-12" }`

### 2. Direkte Server-REST-API (+ WebSocket)

Für externe Clients, Dashboards oder Add-ons ohne direkte Extension-Kommunikation:

- **Tagesstand abfragen:** `GET /api/site-usage/today?site=youtube` (optional `&date=YYYY-MM-DD`, oder `site=youtube_shorts` / `site=youtube_video`)
- **Zeitraum abfragen:** `GET /api/site-usage/summary?site=youtube&from=YYYY-MM-DD&to=YYYY-MM-DD`
- **Heartbeat melden:** `POST /api/site-usage/heartbeat` mit `{ site, delta_seconds, usage_date, device_id }` oder `{ items: [...] }`
- **Live-Updates:** WebSocket `/api/ws` sendet `{"event": "site_usage_updated", "data": ...}` bei neuen Heartbeats.

Authentifizierung erfolgt per `Authorization: Bearer <api_token>`.
