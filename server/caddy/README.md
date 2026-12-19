# Caddy Reverse Proxy & Static Hosting Setup

Diese Anleitung beschreibt die Einrichtung von Caddy auf dem Proxmox LXC Container **`ct-caddy`**, um:
1. Das FastAPI-Backend auf **`ct-time` (`192.168.0.15:8080`)** per HTTPS (Cloudflare DNS-01 Challenge) im Tailnet bereitzustellen.
2. Das Web-Dashboard (`website/index.html`) 24/7 für PC und Laptop direkt über Caddy auszuliefern (Handy & Tablet nutzen die Android-App).

---

## 1. Architektur-Übersicht

```
[ Clients im Tailnet (Handy, Tablet, Laptop, PC) ]
                    │
                    ▼ (HTTPS: https://time.ts.piusdischinger.com)
     ┌───────────────────────────────────────────┐
     │ ct-caddy (/usr/local/bin/caddy-cloudflare)│
     │ TLS: dns cloudflare {env.CLOUDFLARE_API_TOKEN}
     └──────────────┬────────────────────────────┘
                    │
         ┌──────────┴──────────┐
         │                     │
         ▼                     ▼
    `/api/*`               `/*` (Web-Dashboard)
[ ct-time: 192.168.0.15:8080 ]   [ /var/www/timetracker/index.html ]
```

---

## 2. Caddy-Konfiguration (`/etc/caddy/Caddyfile` auf `ct-caddy`)

Auf `ct-caddy` läuft Caddy über das Custom-Binary `/usr/local/bin/caddy-cloudflare` mit `EnvironmentFile=/etc/caddy/cloudflare.env` (damit Paket-Updates das Cloudflare-DNS-Plugin nicht überschreiben).

```caddyfile
time.ts.piusdischinger.com {
    tls {
        dns cloudflare {env.CLOUDFLARE_API_TOKEN}
    }

    encode gzip zstd

    header Strict-Transport-Security "max-age=15552000; includeSubDomains"

    handle /api/* {
        reverse_proxy 192.168.0.15:8080 {
            header_up X-Real-IP {remote_host}
            header_up X-Forwarded-For {remote_host}
            header_up X-Forwarded-Proto {scheme}
        }
    }

    handle {
        root * /var/www/timetracker
        file_server
        try_files {path} /index.html
    }

    header {
        X-Content-Type-Options nosniff
        X-Frame-Options SAMEORIGIN
        Referrer-Policy strict-origin-when-cross-origin
    }
}
```

### Prüfen & Neuladen (auf `ct-caddy`)

Wichtig: Zum Validieren **nicht** `/usr/bin/caddy` (Standard-Binary ohne Cloudflare-Plugin) aufrufen, sondern das Custom-Binary:

```bash
/usr/local/bin/caddy-cloudflare validate --envfile /etc/caddy/cloudflare.env --config /etc/caddy/Caddyfile
systemctl reload caddy
```

---

## 3. Website-Dateien bereitstellen / aktualisieren

Vom Entwicklungs-PC aus die aktuelle `website/index.html` auf `ct-caddy` kopieren:

```bash
scp website/index.html root@<ip-von-caddy>:/var/www/timetracker/index.html
```

Beim ersten Mal zuvor auf `ct-caddy` das Verzeichnis anlegen und Rechte setzen:

```bash
mkdir -p /var/www/timetracker
chown -R caddy:caddy /var/www/timetracker
chmod -R 755 /var/www/timetracker
```

Alternativ auf `ct-caddy` selbst, falls das Repo dort lokal liegt:
```bash
./server/caddy/deploy_website.sh
```

---

## 4. Verifikation

- **Web-Dashboard:** `https://time.ts.piusdischinger.com` im Browser öffnen (PC, Laptop).
- **API Health (von `ct-caddy` oder PC):**
  ```bash
  curl -i https://time.ts.piusdischinger.com/api/docs
  ```
- **API direkt auf `ct-time`:**
  ```bash
  curl -i http://192.168.0.15:8080/api/docs
  ```
- **Android App Sync:** In der App unter *Einstellungen → Synchronisierung → Server* `https://time.ts.piusdischinger.com` mit Benutzername & Passwort eintragen.

---

## 5. Statischer Update-Hub (`updates.ts.piusdischinger.com`)

Für automatische Firefox-Add-on-Updates (`updates.json` + `.xpi`) und Android-APK-Updates (Obtainium-HTML / `latest.json` + `.apk`) liefert `ct-caddy` zusätzlich den statischen Host `updates.ts.piusdischinger.com` aus `/var/www/updates`:

```text
/var/www/updates/
├── firefox/<project>/   (updates.json + *.xpi)
└── android/<project>/   (index.html, latest.json + *.apk)
```

- Caddy-Konfiguration: Siehe [Caddyfile.updates](Caddyfile.updates) (in `/etc/caddy/Caddyfile` ergänzen, danach mit `/usr/local/bin/caddy-cloudflare validate --envfile /etc/caddy/cloudflare.env --config /etc/caddy/Caddyfile` prüfen und `systemctl reload caddy` ausführen).
- Verzeichnis einmalig auf `ct-caddy` anlegen:
  ```bash
  mkdir -p /var/www/updates/firefox /var/www/updates/android
  chown -R caddy:caddy /var/www/updates
  chmod -R 755 /var/www/updates
  ```
