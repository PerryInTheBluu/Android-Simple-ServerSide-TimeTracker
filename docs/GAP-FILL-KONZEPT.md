# Konzept: Automatisches Auffüllen kleiner Lücken durch die vorherige Aktivität

Status: konzipiert und entschieden am 2026-12-15 (mistral). Umsetzung ist der nächste Schritt.

## 1. Ausgangslage

- Lücken zwischen zwei getrackten Einträgen entstehen, wenn ein Timer gestoppt und später ein neuer gestartet wird.
- Das Web-Dashboard zeigt diese Lücken bereits als klickbare "Nicht verfolgt"-Blöcke an. Das Zuordnen erfolgt manuell über das Zuordnen-Modal (`website/index.html`).
- Die Android-App hat einen manuellen One-Shot-Toggle "Auffüllen" (`FillGapModeInteractor`). Dabei startet die neue Aktivität rückwirkend am Ende der zuletzt getrackten Aktivität. Die Lücke wird also der neuen Aktivität zugeschlagen, nicht der vorherigen.
- Gewünscht ist nun eine automatische Variante: Kleine Lücken (unter einer konfigurierbaren Schwelle, Default 5 Minuten) sollen automatisch der vorherigen Aktivität zugeschlagen werden, also das `ended_at` des vorherigen Eintrags bis zum Start des neuen Eintrags verlängert werden.

## 2. Einstellung

- Neuer Toggle in den App-Einstellungen: "Kleine Lücken automatisch auffüllen" (Default aus).
- Neuer Wert in den App-Einstellungen: maximale Lückengröße als `mm:ss` (Default `05:00`).
- Beide Werte werden als normale Prefs in `PrefsInteractor` geführt und laufen über den bestehenden `app_settings`-Sync (`SyncAppConfig`, `PATCH /app-settings/prefs`) mit auf den Server. Damit kennt der Server Toggle und Schwelle ohne zusätzlichen Kanal.

## 3. Entscheidung: serverseitige Umsetzung

Die Umsetzung ist serverseitig technisch sinnvoller. Gründe:

1. Single Source of Truth: Alle Clients laufen serverseitig zusammen. Die Android-App ist local-first und pusht über `/sync/push`, Firefox-Add-on, Web-Dashboard und Home Assistant rufen direkt `/timer/start`, `/timer/stop` und `/time-entries` auf. Eine serverseitige Umsetzung greift an einer Stelle für alle Entry-Pfade.
2. Multi-Device-Konflikte: Eine clientseitige Umsetzung in der Android-App würde Lücken nur auf diesem Gerät füllen. Firefox-Add-on, Dashboard und HA blieben außen vor. Eine doppelte Umsetzung auf mehreren Clients erzeugt Sync-Konflikte und abweichende Datenstände.
3. Atomarität: Der Server kann die Verlängerung in derselben Transaktion wie den neuen Eintrag vornehmen und per Websocket (`timer_started`) an alle Geräte broadcasten.
4. Die Schwelle liegt bereits synced auf dem Server (`app_settings`-Prefs), der Server kann sie also direkt auslesen.

## 4. Umsetzungsplan serverseitig (`server/app/api.py`)

In allen drei Entry-Pfaden wird geprüft: Startet ein neuer Eintrag bei `start_dt` und endete der zeitlich direkt vorhergehende abgeschlossene Eintrag bei `e` mit `0 < start_dt - e <= max_gap`, dann wird dessen `ended_at` auf `start_dt` gesetzt und `duration_seconds` neu berechnet.

- `POST /timer/start`: nach dem Stoppen der laufenden Timer und vor dem Anlegen des neuen Eintrags. Der Code dort kürzt bereits überlappende abgeschlossene Einträge, der Fill-Hook sitzt an derselben Stelle.
- `POST /time-entries`: beim Anlegen eines abgeschlossenen Eintrags (z. B. manuelles Nachtragen).
- `POST /sync/push`: beim Push eines `time_entry` mit `ended_at = null` aus der Android-App. Hier muss der Server den vorherigen abgeschlossenen Eintrag des Users suchen und verlängern.

Rückgängig machen: Die Verlängerung ist eine normale Eintragsänderung mit `sync_status = "synced"` und wird über `/sync/pull` an alle Clients verteilt. Das manuelle Zuordnen über die "Nicht verfolgt"-Blöcke im Dashboard bleibt für größere Lücken erhalten.

## 5. Abgrenzung zum bestehenden One-Shot-"Auffüllen"

- One-Shot (bestehend): manuell, einmalig, die neue Aktivität startet rückwirkend am Ende der vorherigen. Die Lücke gehört der neuen Aktivität.
- Automatisch (dieses Konzept): konfigurierbar, dauerhaft, die Lücke wird der vorherigen Aktivität zugeschlagen. Beide Mechanismen schließen sich logisch aus, bei aktivem automatischem Auffüllen ist der One-Shot-Toggle wirkungslos für Lücken unter der Schwelle.
