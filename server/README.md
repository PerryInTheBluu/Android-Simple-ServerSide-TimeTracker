# Simple Time Tracker Server

Selbst gehosteter Single-User-Server für die Android-App und das Web-Dashboard.
Läuft im Proxmox-CT **`time` (`192.168.0.15`)** hinter **`caddy`** (Cloudflare DNS-01 TLS) und ist über das Tailnet unter `https://time.ts.piusdischinger.com` erreichbar.

**Kein** Internet-Exit Node, **keine** Cloud, **keine** Telemetrie.
Der Dienst öffnet selbst keine öffentlichen Ports.

## Deployment (`time` / Docker Compose)

Projektpfad auf `time`: `/home/piusd/Android-Simple-ServerSide-TimeTracker/server`

```bash
cd /home/piusd/Android-Simple-ServerSide-TimeTracker/server
cat > .env <<'EOF'
DB_PASSWORD=<starkes-passwort>
API_BIND_IP=192.168.0.15
EOF
docker compose up -d --build
```

Der API-Container hört gezielt auf `192.168.0.15:8080` (damit `caddy` ihn erreicht – `127.0.0.1:8080` ist bei gesetzter `API_BIND_IP` bewusst nicht gebunden). TLS-Terminierung übernimmt `caddy`, siehe [caddy/README.md](caddy/README.md).

### Troubleshooting auf `time`

- **Container-Status & Logs prüfen:**
  ```bash
  docker ps
  docker logs server-api-1 --tail 50
  ```
- **502 Bad Gateway / `could not translate host name "db"`:**
  Wenn `server-api-1` nach einem DB- oder CT-Neustart in einer Restart-Schleife hängt, Compose-Stack sauber neu verbinden:
  ```bash
  cd /home/piusd/Android-Simple-ServerSide-TimeTracker/server
  docker compose down && docker compose up -d
  ```
- **API direkt testen:**
  ```bash
  curl -i http://192.168.0.15:8080/api/docs
  ```

## Erster Start (Benutzer anlegen) & API-Token

Solange kein Benutzer existiert, ist einmalig der Setup-Endpunkt aufrufbar (Passwort mindestens 8 Zeichen):

```bash
curl -X POST https://time.ts.piusdischinger.com/api/auth/setup \
  -H 'Content-Type: application/json' \
  -d '{"username": "pius", "password": "mindestens-8-zeichen"}'
```

- **Android-App:** In der App unter *Einstellungen → Synchronisierung → Server* einfach URL (`https://time.ts.piusdischinger.com`), Benutzername und Passwort eingeben. Die App ruft `/api/auth/login` selbst auf und speichert das langlebige `access_token` (Standard: 10 Jahre) verschlüsselt im Android Keystore.
- **Web-Dashboard / Home Assistant / `curl`:** Token bei Bedarf direkt abrufen (bestehende App-Tokens bleiben dabei gültig):
  ```bash
  curl -X POST https://time.ts.piusdischinger.com/api/auth/login \
    -H 'Content-Type: application/json' \
    -d '{"username": "pius", "password": "..."}'
  ```
  Der Wert von `"access_token"` wird im Web-Dashboard als Bearer-Token eingetragen. Auf dem Server wird in der DB nur der SHA-256-Hash gespeichert. Widerrufbar über `/api/auth/logout`.

## API

OpenAPI: `GET /api/openapi.json`, Docs: `GET /api/docs`

- `POST /api/auth/setup`, `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout`
- `GET/POST /api/activities`, `PATCH /api/activities/{id}`,
  `POST /api/activities/{id}/archive`, `POST /api/activities/{id}/restore`
- `GET/POST /api/time-entries`, `PATCH /api/time-entries/{id}`, `DELETE /api/time-entries/{id}`
- `POST /api/timers/start`, `POST /api/timers/stop`, `GET /api/timers/current`
- `GET /api/dashboard/day?date=`, `GET /api/dashboard/summary?from=&to=`,
  `GET /api/dashboard/heatmap?from=&to=`
- `GET/POST /api/goals`, `PATCH /api/goals/{id}`
- `POST /api/sync/push`, `GET /api/sync/pull?since=`, `GET /api/sync/conflicts`
- `GET /api/export?format=json|csv`, `POST /api/import/simple-time-tracker` (für CSV-Zeiteinträge; `.backup`-Dateien werden direkt in der App über *Sicherung → Backup wiederherstellen* eingespielt)
- `WS /api/ws` (Echtzeit-Events) & MQTT-Autodiscovery (`server/app/mqtt.py`)

Konfliktstrategie:
- IDs, `updated_at`, `deleted_at` überall.
- Gleiche ID: neuere `updated_at` gewinnt; Verlierer wird im `conflict_log` protokolliert und über `/api/sync/conflicts` sichtbar.
- Löschungen (Tombstones) gewinnen immer (`tombstone_kept`), sodass gelöschte Einträge nicht durch einen veralteten Push wiederhergestellt werden.

## Migrationen

Versionierte SQL-Dateien in `migrations/` (`001`–`007`), angewendet beim Containerstart (`run_migrations.py`, Tabelle `schema_migrations`). Migration `007_sync_app_config.sql` speichert vollständige App-Einstellungen (`app_settings`) und Konfigurations-Tabellen (`app_config_extras`) pro Benutzer.

## Backups

- `db_data` (PostgreSQL) und `api_data` (Secret-Key) sind benannte Docker-Volumes und in jede Backup-Strategie (z. B. Proxmox Backup / `vzdump`) einbezogen.
- Zusätzlich: `GET /api/export?format=json` für vollständigen Datenexport.

## Tests

```bash
pip install -r requirements.txt pytest httpx
python -m pytest tests -q
```
