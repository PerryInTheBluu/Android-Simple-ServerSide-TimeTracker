# Self-Hosted Release- & Auto-Update-Blueprint

Dieses Setup trennt sauber zwischen projektspezifischem Server-Deploy (`deploy-server.sh`) und generischer Client-Verteilung (`publish-addon.sh`, `publish-apk.sh`) über einen einzigen statischen Update-Hub auf `ct-caddy`. Du kannst denselben Aufbau unverändert für alle weiteren Apps, Firefox-Add-ons und Server-Projekte übernehmen.

## 1. Architektur-Überblick

```text
Entwicklungsrechner (cachyos-T14s oder pius-pc)
  ├── scripts/deploy-server.sh ──► ct-time (DB-Backup + git pull + docker compose up -d --build)
  │                             └─► ct-caddy (/var/www/timetracker/index.html)
  ├── scripts/publish-addon.sh ───► AMO Signing (unlisted) ─► ct-caddy (/var/www/updates/firefox/<projekt>/)
  └── scripts/publish-apk.sh   ───► Gradle Release Build   ─► ct-caddy (/var/www/updates/android/<projekt>/)

Endgeräte im Tailnet:
  ├── Firefox (PC/Laptop/Android) prüft automatisch updates.ts.piusdischinger.com/firefox/<projekt>/updates.json
  └── Android (Handy/Tablet) über Obtainium prüft updates.ts.piusdischinger.com/android/<projekt>/
```

Alle Einstellungen, Tokens und Datenbanken auf Server und Clients bleiben beim Update erhalten.

---

## 2. Einmalige Einrichtung (pro Host bzw. Gerät)

### A. Statischer Update-Hub auf `ct-caddy`

1. Auf `ct-caddy` das Update-Verzeichnis anlegen:
   ```bash
   mkdir -p /var/www/updates/firefox /var/www/updates/android
   chown -R caddy:caddy /var/www/updates
   chmod -R 755 /var/www/updates
   ```
2. Den Server-Block aus [Caddyfile.updates](../server/caddy/Caddyfile.updates) in `/etc/caddy/Caddyfile` aufnehmen.
3. Konfiguration prüfen und Caddy neu laden:
   ```bash
   /usr/local/bin/caddy-cloudflare validate --envfile /etc/caddy/cloudflare.env --config /etc/caddy/Caddyfile
   systemctl reload caddy
   ```
4. Sicherstellen, dass `updates.ts.piusdischinger.com` (wie `time.ts.piusdischinger.com`) per DNS auf `ct-caddy` zeigt.

### B. Firefox AMO API-Zugang (einmalig auf PC & Laptop)

1. Im Mozilla Add-on Developer Hub unter *Tools -> Manage API Keys* einen API-Key (`JWT issuer` und `JWT secret`) anlegen.
2. Lokal (außerhalb von Git!) speichern unter `~/.config/homelab-release/amo.env` mit Modus `0600`:
   ```bash
   mkdir -p ~/.config/homelab-release
   cat > ~/.config/homelab-release/amo.env <<'EOF'
   WEB_EXT_API_KEY=<dein-jwt-issuer>
   WEB_EXT_API_SECRET=<dein-jwt-secret>
   EOF
   chmod 600 ~/.config/homelab-release/amo.env
   ```
3. Ab dann reicht `./scripts/publish-addon.sh` (benötigt `web-ext` oder Node `npx`). `./scripts/publish-addon.sh` übergibt `WEB_EXT_API_KEY` und `WEB_EXT_API_SECRET` ausschließlich über Umgebungsvariablen (niemals als CLI-Argumente) und maskiert sie zusätzlich in der Terminal-Ausgabe (`[REDACTED_API_KEY]` / `[REDACTED_API_SECRET]`), sodass kopierte Logs keine Keys preisgeben. Solange die feste `gecko.id` und die `update_url` im `manifest.json` stehen, aktualisiert Firefox signierte Add-ons ab einer hochgezählten `version` selbstständig ohne Datenverlust in `browser.storage.local`.

### C. Gemeinsames Android-Signing (PC & Laptop kompatibel)

#### Weg 1: Bestehende `.dev`-App nahtlos von beiden Rechnern updaten
Wenn die aktuell installierte Debug-App vom **PC (`pius-pc`)** stammt und nicht zurückgesetzt werden soll, kopiere einmalig `~/.android/debug.keystore` vom PC auf den Laptop (`cachyos-T14s`). Danach akzeptiert Android `adb install -r` von beiden Rechnern ohne Datenverlust.

#### Weg 2: Sauberer gemeinsamer Release-Keystore (empfohlen für Blueprint & Obtainium)
[app/build.gradle.kts](../app/build.gradle.kts) lädt optional einen gemeinsamen Release-Keystore über lokale Gradle-Properties oder Umgebungsvariablen:

1. Einmalig auf einem Rechner einen persönlichen Release-Keystore erzeugen (nie ins Git committen!):
   ```bash
   mkdir -p ~/.config/android-signing
   keytool -genkeypair -v -keystore ~/.config/android-signing/homelab-release.jks \
     -alias timetracker -keyalg RSA -keysize 2048 -validity 10000
   ```
2. Den identischen Keystore sicher auf den zweiten Rechner kopieren (`~/.config/android-signing/homelab-release.jks`).
3. Auf **beiden** Rechnern in `~/.gradle/gradle.properties` (lokal, außerhalb von Git) eintragen:
   ```properties
   ANDROID_RELEASE_STORE_FILE=/home/piusd/.config/android-signing/homelab-release.jks
   ANDROID_RELEASE_STORE_PASSWORD=<store-passwort>
   ANDROID_RELEASE_KEY_ALIAS=timetracker
   ANDROID_RELEASE_KEY_PASSWORD=<key-passwort>
   ```
   *(Alternativ pro Projekt mit Prefix `TIMETRACKER_RELEASE_*`.)*
4. Hinweis beim einmaligen Wechsel von `.dev` auf `release`: Beide Build-Typen haben unterschiedliche Paketnamen (`de.piusdischinger.timetracker.dev` vs. `de.piusdischinger.timetracker`). Vor dem Umstieg einmal in der alten App *Sicherung -> Backup speichern*, dann `release`-APK installieren und das Backup wieder einspielen (oder vom Server synchronisieren). Ab da gehen alle weiteren Updates nahtlos über denselben Signatur-Key.

### D. Obtainium auf Handy & Tablet einrichten

In **Obtainium** auf Handy & Tablet eine neue App hinzufügen:
- **App-Quelle-URL:** `https://updates.ts.piusdischinger.com/android/timetracker/`
- **Version extraction RegEx:** `timetracker-([0-9]+\.[0-9]+(?:\.[0-9]+)?)-release\.apk` (Match-Gruppe `1` bzw. `$1`)
  *(Ohne diese RegEx verwendet Obtainiums HTML-Source-Scraper standardmäßig einen ~8-stelligen alphanumerischen Link-/HTML-Hash als Pseudo-Version statt `1.61`.)*
- **Versionsnummer vom OS verwenden** (*Use the version string detected from the OS*) aktivieren – dann vergleicht Obtainium die aus dem Dateinamen extrahierte Version sauber mit der auf dem Gerät installierten `versionName` (`1.61`) und erkennt jedes Update zuverlässig.
- Obtainium lädt dann direkt `<slug>-<version>-release.apk` und installiert Updates mit einem Tipp als In-Place-Update.
- **Akkuschonendes Update-Intervall:** Das Hintergrund-Abfrageintervall in Obtainium kann problemlos hochgesetzt werden (z. B. auf 6–24 Stunden oder manuell). Bei jedem Release-Publish schreibt [scripts/publish-apk.sh](../scripts/publish-apk.sh) die aktuelle `latest.json` zusätzlich nach `/data/android_latest.json` im `time`-Container, sodass der Server veraltete Clients direkt beim normalen Sync über `client_compatibility` markiert und die App ein Update-Banner (mit Direkt-Sprung zu Obtainium) anzeigt.

---

## 3. Updates im Alltag (Ein-Kommando-Ablauf)

Alle Skripte nutzen [scripts/release.conf](../scripts/release.conf). Lokale SSH-Overrides (z. B. Tailscale-Hostnamen) kannst du bei Bedarf in `~/.config/homelab-release/local.env` oder `scripts/release.local.env` ablegen.

- **Nur Server + Website updaten (mit automatischem DB-Backup vorab):**
  ```bash
  ./scripts/deploy-server.sh
  ```
- **Nur Firefox-Add-on signieren & veröffentlichen** (zählt `version` in `firefox-addon/manifest.json` standardmäßig automatisch als **Patch** `+1` hoch; bei Fehlern wird automatisch zurückgerollt; Optionen: `--major`, `--minor`, `--no-bump`):
  ```bash
  ./scripts/publish-addon.sh
  ```
- **Nur Android-APK bauen & veröffentlichen** (zählt `versionName` standardmäßig automatisch als **Patch** `+1` und `versionCode` um `+2` in [version.properties](../version.properties) hoch — außerhalb von `buildSrc`, damit der Gradle-Build-Cache aller Module erhalten bleibt; bei fehlgeschlagenem Build/Upload wird automatisch zurückgerollt; Optionen: `--major`, `--minor`, `--no-bump`):
  ```bash
  ./scripts/publish-apk.sh
  ```
- **Alles auf einmal aktualisieren** (mit automatischem Patch-Bump für Add-on & APK; `--major` / `--minor` / `--no-bump` optional möglich, größere Releases möglichst max. 1× pro Tag als `--major`):
  ```bash
  ./scripts/release-all.sh --all
  ```
- **Nur geänderte Komponenten automatisch bauen & veröffentlichen** (vergleicht gegen den letzten `chore(release):`-Commit + lokalen Working Tree):
  ```bash
  ./scripts/release-all.sh --changed
  ```
- **Gezielt einzelne Ziele veröffentlichen** (empfohlen, um z. B. das Add-on nicht ohne Änderung neu zu signieren; `--clean` erzwingt bei Bedarf einen sauberen Gradle-Build):
  ```bash
  ./scripts/release-all.sh --apk --adb        # nur Android-APK + direkt auf Tablet/Handy installieren
  ./scripts/release-all.sh --apk --clean      # sauberer APK-Build nach Cache-/KSP-Fehlern
  ./scripts/release-all.sh --website --apk    # Web-Dashboard + Android-APK
  ```
- **Sicherheitsmechanismen in `release-all.sh`:**
  - **Parallelschutz (`flock`):** Verhindert gleichzeitige Releases (`/tmp/<slug>-release.lock`), damit sich Gradle/KSP-Daemons und Versionsdateien nicht gegenseitig zerschießen.
  - **Server-Schutz:** `--server` bricht ab, falls `server/` lokal uncommitted oder unpushed ist (weil `deploy-server.sh` auf `time` per `git pull` zieht; `--allow-dirty` überschreibt dies bei Bedarf).
  - **Automatisches Version-Commit & Push:** Nach erfolgreichem Bump von Add-on/APK committet `release-all.sh` per `git commit --only` **ausschließlich** die geänderten Versionsdateien mit App-Name + Versionsnummern (z. B. `chore(release): Simple Time Tracker — apk 1.62.4 (159)`) und pusht auf den konfigurierten Branch (`--no-commit` oder `--no-push` zum Deaktivieren).
- **Vorab testen ohne etwas hochzuladen:**
  ```bash
  ./scripts/release-all.sh --all --dry-run
  ./scripts/release-all.sh --changed --dry-run
  ```

---

## 4. Blueprint für neue Projekte übernehmen

Für ein neues Projekt (App, Firefox-Add-on oder Server-Dienst):
1. Ordner `scripts/` (ohne `*.local.env`) in das neue Repo kopieren.
2. In `scripts/release.conf` `PROJECT_SLUG`, `PROJECT_NAME` sowie Pfade für Server/Add-on/APK anpassen.
3. Bei Firefox-Add-ons `"update_url": "https://updates.ts.piusdischinger.com/firefox/<slug>/updates.json"` ins `manifest.json` eintragen.
4. Bei Android-Apps denselben Release-Signing-Block in `app/build.gradle.kts` verwenden (`ANDROID_RELEASE_*` aus `~/.gradle/gradle.properties` greifen sofort projektübergreifend).
5. In Obtainium `https://updates.ts.piusdischinger.com/android/<slug>/` eintragen. Fertig.
