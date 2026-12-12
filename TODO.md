# TODO (nach dem 3-Tage-Test)

- [x] **1. Nicht verfolgte Zeit im Dashboard sichtbar & zuordenbar machen (`website/index.html`)**
  - Lücken zwischen getrackten Einträgen (`>= 2 Min`, bis zur aktuellen Uhrzeit) werden im Tageskalender als klickbare „Nicht verfolgt“-Blöcke gerendert und öffnen direkt das Zuordnen-Modal mit vorausgefüllter Zeitspanne.

- [x] **2. Tageskalender: Falsche 2-Spalten-Darstellung bei deaktiviertem Multitasking beheben (`website/index.html`)**
  - `layoutVisualSlots` trennt jetzt echte zeitliche Überlappung (`sMinutes`/`eMinutes`) von visueller Mindesthöhe; sequenzielle kurze Einträge bleiben einspaltig und überlappen nicht mehr in 2 Spalten.

- [x] **3. Einheitliche Kachel-Anordnung zwischen Handy und Dashboard (`SyncEngine.kt`, `website/index.html`, `firefox-addon/popup.js`)**
  - `SyncEngine.kt` synchronisiert `sort_order` für Aktivitäten, Kategorien und Tags jetzt bidirektional (über `PrefsInteractor` und `SortCardsInteractor`); Dashboard-Kacheln, Filter-Chips, Dropdowns und das Firefox-Add-on nutzen einheitlich diese Reihenfolge.

- [x] **4. Live-Status-Update in den App-Einstellungen (`SettingsSyncViewModelDelegate.kt`)**
  - `SettingsSyncViewModelDelegate` beobachtet `syncEngine.status` jetzt live (`drop(1).distinctUntilChanged()`) und aktualisiert die Anzeige sofort bei Statuswechseln.

- [x] **5. Todo-Tombstone-Handling nach Backup-Restore robuster machen (`SyncEngine.kt`)**
  - Bei `tombstone_kept` vom Server bereinigt `SyncEngine.kt` die lokal wiederhergestellte Entität (inkl. Mapping und Mirror) automatisch, sodass keine dauerhaften Konflikt-Schleifen mehr entstehen.

- [x] **6. `website/test_edge_cases.js` datumsunabhängig fixen**
  - Test 4 pinnt explizit den 10-Tage-Datensatz (`2026-09-26` bis `2026-10-06`) und prüft zusätzlich Einspaltigkeit sowie „Nicht verfolgt“-Lücken.

- [ ] **7. Firefox Add-on dauerhaft signieren (`firefox-addon/simple-time-tracker-1.1.0.zip`)**
  - Fertiges v1.1.0-ZIP (inkl. YouTube-/Shorts-Tracking, 5-Min-Rückfrage & External-Bridge) ist lokal unter `firefox-addon/simple-time-tracker-1.1.0.zip` gebaut. Noch manuell im Mozilla Add-on Developer Hub zur Selbst-Distribution hochladen.

- [x] **8. Lokales Repo aufräumen**
  - `.gitignore` um `*.zip`, `firefox-addon/*.xpi` und `firefox-addon/addon-inspiration/` ergänzt; lokale Altlasten auf dem Laptop (`cachyos-T14s`) bereinigt (offene lokale Reste auf `pius-pc` ggf. dort kurz prüfen).
