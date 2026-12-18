# TODO — aktueller Stand

## Erledigt: Desktop-Overlay & Release (Overlay-Session)

- [x] **Aktivitätsfarbe im Overlay** – Palette per `color_id` (`activity_color()` in `desktop-overlay/overlay.py`), YIQ-Kontrast wie im Webdash (weiß auf Grün)
- [x] **Kategorie-Gesamtdauer der getrackten Aktivität** – Kategorie-IDs über `/api/categories` auflösen, laufende Einträge live, zeitzonensicher (aware `now`)
- [x] **hh:mm:ss-Anzeige** überall (Label + Sublabel + Kategorie-Summe)
- [x] **Pause-Button** (lernen/arbeit/uni) und **Repeat-Letzte-Button** sonst – monochrome Icons in Kontrastfarbe, Action-Lock gegen Doppelklick
- [x] **Rechtsklick öffnet Einstellungen** (nicht mehr Doppelklick), Dialog folgt Gerätetheme, Fußleiste mit Version + Datenstand („last changed")
- [x] **Ecken-Skalierung** unten rechts (runde Hitbox, Griff `◢`, dx/800), plattformsicherer Resize-Cursor
- [x] **Kein Blinken mehr** (Render-Cache), **nur Toplevel-Bindings** (kein doppeltes Einstellungsfenster, kein Dashboard bei Icon-Klick)
- [x] **Akku-Pass** – WS an: Timer nur noch 60s-Fallback-Poll; Activities/Kategorien 10-Min-Cache; Theme-Auto nur bei `dark_mode=auto`
- [x] **Release-Fix** – `publish-addon.sh` bumped bei AMO-409 automatisch weiter und retried
- [x] **Headless Tests** – `desktop-overlay/test_overlay.py`, 34 Tests gegen pure Display-Logik
- [x] **Startbares Icon** – `~/.local/share/applications/st-overlay.desktop` ( ausführbar, validiert) + SVG-Icon; Autostart vorhanden
- [x] **Pause-Button startet „Pause"** – statt nur zu stoppen wird die Pause-Aktivität via `/api/timer/start` getrackt (`find_pause_activity`, Wortgrenzen-Match `\b(pause|kaffee|break)\b` gegen „breakfast"); Fallback ohne Pause-Aktivität: Stop
- [x] **Zuletzt-Button während Pause** – läuft die Pause-Aktivität selbst, zeigt das Overlay „zuletzt" statt eines zweiten Pause-Buttons (beides gegen Live-Serverdaten verifiziert)

## Offen (neu)

- [x] **O1a [P2] Overlay-Layout: Vibe-Ecke nach rechts oben, Aktions-Icon (Pause/Repeat) nach links** — Skalier-Griff (rechts unten) und Icon überlappen nicht mehr.
- [x] **O1 [P2] Webdash Uni-Tab Klickverhalten (`website/index.html`)** — Klick auf Vorlesungs-Icon = als Vorlesung mit Standarddauer buchen (ohne Rückfrage); Klick auf Kartenfläche = als „lernen" starten, ebenfalls ohne Rückfrage. `handleTileClick` startet bei Uni-Aktivitäten direkt den Timer (Tag-Picker entfällt); Nicht-Uni-Kacheln mit Prompt-Tags öffnen den Picker wie bisher.
- [ ] **O2 [P3] Overlay-Fenster optisch abgerundete Ecken** (X11 XShape) — aktuell nur runde Skalier-Hitbox.

## Flowchart-Todo-Altlasten (unverändert offen: A1–A4, B1–B6, C1–C8, G1–G2 siehe unten)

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

- [x] **7. Firefox Add-on dauerhaft signieren (`firefox-addon/simple-time-tracker-1.1.0.zip`)**
  - Signiert und via `./scripts/publish-addon.sh` auf `ct-caddy` veröffentlicht (`updates.ts.piusdischinger.com/firefox/timetracker/`).

- [x] **8. Lokales Repo aufräumen**
  - `.gitignore` um `*.zip`, `firefox-addon/*.xpi` und `firefox-addon/addon-inspiration/` ergänzt; lokale Altlasten auf dem Laptop (`cachyos-T14s`) bereinigt (offene lokale Reste auf `pius-pc` ggf. dort kurz prüfen).

- [x] **9. Geister-Timer & Überschneidungen bei Multi-Device-Sync beheben (`SyncEngine.kt`, `server/app/api.py`)**
  - `SyncEngine.applyServerRunningEntry()` nutzt jetzt `addAfterChange()` statt `startTimer()` (löst kein `processMultitasking` / `removeWithRecordAdd` mehr aus), `importEntry()` beendet bei deaktiviertem Multitasking veraltete lokale Running-Timer aller Aktivitäten sauber über `remove()`, und `POST /api/sync/push` ignoriert veraltete Running-Timer (`stale_running_ignored`) bzw. schließt ältere offene Server-Timer; `POST /api/timer/start` berücksichtigt zudem überlappende beendete Einträge.

- [x] **10. Login in der Release-App (Obtainium) prüfen**
  - Anmeldung in der per Obtainium installierten Release-App funktioniert jetzt (nach dem R8-/Moshi-Fix in `app/proguard-rules.pro`).

- [x] **11. Firefox Developer Edition Setup für Add-on-Debugging**
  - `/usr/bin/firefox-developer-edition` ist installiert; `scripts/dev-addon.sh` startet Firefox Developer Edition mit Live-Reload + Browser-Konsole (`--profile` für dauerhafte Sessions, `--lint` für Staging-Prüfung), dokumentiert in `firefox-addon/README.md`.

- [x] **12. Dezenten Versions- und Update-Hinweis im Firefox-Add-on (und Dashboard) einbauen**
  - Ganz unten im Web-Dashboard (`#dashboardVersionFooter`) sowie im Firefox-Add-on (`#versionFooter` in `popup.html` & `options.html`) wird ein dezenter grauer Hinweis mit eigener Version und dem letzten Dashboard-Update (`dashboard-meta.json`, erzeugt von `scripts/deploy-server.sh`) angezeigt.

# Flowchart-Todo (`website/todo-flow/`) — Teil 1

- [x] **A1 [P1] Blinken/Flackern beim Verschieben von Todos beheben (`TodoFlowGraph.tsx`, `useElkLayout.ts`)** — Gruppe: Performance — erledigt 2026-12-17 (Commit `054cfcb4f`)
  - Ursache war `onNodeDrag` -> `setManualPos` pro Mousemove -> kompletter Re-Render inkl. aller Kanten. Jetzt `onNodeDragStop` (einmalig nach Drag-Ende). Gemessen: DOM-Mutationen pro Drag Chromium 5812 -> 307, Firefox headed 5086 -> 224; FPS konstant 60 (headed). FPS-Anzeige in DemoBar v2. Tests 27/27 + Fuzz-Drag 40/40.

- [x] **A2 [P2] „Hubel" am Kreuzungspunkt** — erledigt 2026-12-17 (Commit `0f94b5f4b`)
  - `hops.ts` erkennt proper intersections aller Kanten-Segmente (ELK + Live), Hop (Halbkreis r=8) auf der Kante mit groesserer id, geclampt/merged. Checker: crossings brauchen Hop, Hop-Punkte zaehlen nicht als Junction. Chromium 27/27 + Fuzz 200/200 + FuzzDrag 40/40, Firefox headed E8: 99 crossings / 0 ohne Hop.

- [x] **A3 [P3] Hover-Highlight** — erledigt 2026-12-17 (Commit `6d9612668`), nur direkte Nachbarn (Vorschlag aus dem Todo)
  - Hover ueber Todo: direkte Prereqs gruen, direkte Dependents rot — nur Boxen (dezente Flaeche + farbiger Rand), nie Pfeile. DOM-Klassen per useEffect (Re-Render wuerde Drag abbrechen, siehe A1). Tests D3/D3b: Chromium 29/29, Fuzz 200/200, FuzzDrag 40/40, Firefox headed identisch.

- [x] **A4 [P4] Runde Ecken an den Pfeilen** — erledigt 2026-12-17 (Commit `5cf9d932a`)
  - Innere Bends als Viertelkreis-Arc (r=8, sweep aus cross dirIn x dirOut), fuer ELK-Wegpunkte UND Live-Pfade. Erster/letzter Punkt exakt am Boxrand -> Clipping unberuehrt. Checker: Arc-Sehnen zaehlen nicht als Junction/Crossing/Self-Overlap. D4 + Chromium 30/30, Fuzz 200/200, FuzzDrag 40/40, Firefox headed clean.

# Flowchart-Todo (`website/todo-flow/`) — Teil 2: Fehlende Funktionen 1

- [x] **B1 [P1] Bug: Selection-Window lässt sich ziehen, selektiert aber nichts (`TodoFlowGraph.tsx`)** — Gruppe: Bug/Interaktion — erledigt in `feat/todo-flow-s1`
  - Rubber-Band-Selection implementieren/fixen: Drag auf leerem Canvas zeichnet Rechteck, alle Todos im Rechteck werden selektiert (visuell markiert), Drag auf einem Todo verschiebt weiterhin nur dieses. Test: Drag über mehrere Nodes → Selection-Klasse gesetzt.

- [x] **B2 [P2] Gruppieren in Bänder (`TodoFlowGraph.tsx`, neues `Band`-Konzept; Sections erstmal weg)** — erledigt 2026-02-17 (Branch feat/todo-flow-s2)
  - Band = benannte Gruppe von Todos, visuell als umschließende Box/Region. Band-Zugehörigkeit per Todo-Feld (z. B. `band`), per Drag oder Kontextmenü zuweisbar. **Ausführlich testen:** große Bänder erzeugen, indem Abhängigkeiten zwischen Todos verschiedener (großer) Bänder hinzugefügt werden — Band-Box muss mitwachsen/alle Mitglieder umschließen, keine Überlappung mit anderen Bändern, Kanten dürfen Band-Grenzen kreuzen ohne Band-Box zu schneiden. ELK-Layout mit Hierarchie (compound graph) oder Band-Boxen nachträglich um die ELK-Positionen.
  - **Erledigt:** Feld `band` am Todo; ELK-Compound-Layout (`hierarchyHandling: INCLUDE_CHILDREN`, Band als Container) — Band-Box wächst mit, keine Band-Überlappung garantiert; React-Flow-Parent-Nodes (`parentId`) mit zIndex 0/1; Kanten zwischen Bändern kreuzen Grenzen (Edge-Punkte um Container-Offset korrigiert); Zuweisung per Kontextmenü (Rechtsklick Todo/Pane, inkl. "Neues Band"); ReactFlow remountet bei Band-Struktur-Wechsel (Ghost-Node-Fix). Tests B2a–B2d in test/run.mjs (Chromium 34/34 PASS, fuzz 200/200, fuzzdrag 40/40).

- [ ] **B3 [P2] Serien hinzufügen (Bulk-Create)** — Gruppe: Bänder/Gruppierung (Erzeugung)
  - Dialog „Serie anlegen": Titel mit `{n}`, Von/Bis, Schritt → erzeugt n Todos (optional mit gegenseitigen deps als Kette oder unabhängig), ggf. direkt einem Band zugeordnet. Siehe `website/demo-todo-graph-v8.html` (`POST /api/todos/bulk`) als Vorlage.

- [ ] **B4 [P3] Start-Todos von Bändern hervorheben** — Gruppe: Darstellung/Highlight
  - `start` = keine Prerequisites, `single` = start ohne Dependents (wie v8: blauer/pinker Rand). Innerhalb eines Bands die Start-Todos markieren. Visuell konsistent zu `done`/`selected`.

- [x] **B5 [P3] „offen/erledigt"-Hinweis in der Todo-Box entfernen (`CustomNode.tsx`)** — Gruppe: Darstellung — erledigt in `feat/todo-flow-s1`
  - Sub-Label raus; Erledigt-Zustand weiterhin über Grün/durchgestrichen erkennbar.

- [ ] **B6 [P3] Suchfunktion** — Gruppe: Suche
  - Eingabefeld (Demo-Bar), filtert/highlightet Todos nach Titel (Treffer markieren, Nicht-Treffer abdunkeln), Enter springt zum ersten Treffer. Optional: Treffer-Anzahl anzeigen.

# Flowchart-Todo (`website/todo-flow/`) — Teil 3: Fehlende Funktionen 2

- [x] **C1 [P2] Manuelles Pfeile ziehen (Todos verbinden/lösen per Drag vom Handle) (`TodoFlowGraph.tsx`, `CustomNode.tsx`)** — Gruppe: Interaktion — erledigt in `feat/todo-flow-s1`
  - `nodesConnectable` aktivieren, `onConnect` → dep hinzufügen (mit Zyklusprüfung, Zyklus ablehnen oder als Zyklus markieren), Doppelklick/Klick auf Pfeil → dep entfernen. Handles nutzbar machen (Hover sichtbar).

- [x] **C2 [P2] Löschen von Todos** — Gruppe: Interaktion — erledigt in `feat/todo-flow-s1` (Commit 4693617f1)
  - Delete-Taste / Kontextmenü / ×-Button auf der Box; inkl. Kanten automatisch mit entfernen; Undo optional (v8 hatte 30-Schritte-Undo).

- [ ] **C3 [P2] Bänder einklappbar — reduziert auf Start- und End-Todos (`TodoFlowGraph.tsx`, Band-Komponente)** — Gruppe: Bänder
  - Collapse-Button am Band-Label: Band zeigt nur noch Start-Todos (keine Prereqs) und End-Todos (keine Dependents); Kanten auf eingeklappte Todos werden ausgeblendet/gebündelt, nichts darf brechen (vgl. v8-Collapse). Ausklappen stellt alles wieder her.

- [x] **C4 [P3] Hover über Pfeil hebt Pfeil farblich hervor (`CustomEdge.tsx`)** — erledigt 2026-12-17 (feat/todo-flow-s3)
  - Hover → kräftigere Farbe + evtl. etwas dicker; Farbe muss in hellem und dunklem Theme funktionieren.
  - Umsetzung: Farben als CSS-Variablen auf `:root` (`--edge`, `--edge-hover`, `--edge-selected`, `--edge-cyclic`, `--edge-cyclic-hover`); Hover per CSS auf der `<g class="todo-edge">` (kein Re-Render). Pfeilspitze ist ein eigenes `<polygon class="todo-edge-arrow">` — `marker-end` als CSS-Property crasht Chromium, daher fill-Wechsel am Polygon. Sichtbarer Pfad behält Klasse `react-flow__edge-path` + `marker-end`-Attribut (Test-kompatibel).

- [x] **C5 [P3] Dauerregel: Theme & Textlesbarkeit bei jeder Farbänderung** — erledigt 2026-12-17 (feat/todo-flow-s3)
  - Kontrast prüfen (helles + dunkles Theme), Text auf farbigen Flächen lesbar halten, Akzentfarbe (#8ab661) konsistent nutzen.
  - Umsetzung: als Dauerregel G4 (siehe Globale Regeln) + im Skill `todo-flow-dev`.

- [ ] **C6 [P3] Deadlines an Todos** — Gruppe: Daten
  - Datumsfeld pro Todo (Format wie v8: `tt.mm` / `tt.mm.jjjj`), Anzeige in der Box, Vererbung an abhängige Todos optional (v8: `effective_deadline`).

- [ ] **C7 [P3] Vererben von Tags** — Gruppe: Daten
  - Todo hat Tags; abhängige Todos erben Tags der Prerequisites (v8: `effective_tags`), Anzeige als Chips in der Box.

- [ ] **C8 [P4] Anbindung an Simple Time Tracker** — Gruppe: Integration (eigener Schritt, erst nach Abnahme Flowchart-Logik + Teil 1–3)
  - Todos mit Aktivitäten verknüpfen: **Picker als Grid farbiger Aktivitäts-Kacheln** (Farbe + Name), keine Text-Dropdowns. Datenquelle: bestehende Todo-API (`website/todo_api.py` bzw. SyncEngine/Room), Felder `activity`, `tags`, `deadline`.
  - **Zeitpunkt:** sobald du die Flowchart-Logik (Step 1) und die Features aus Teil 1–3 abgenommen hast — dann starten wir mit der echten Datenanbindung.

# Globale Regeln (projektweit, von User gewünscht)

- [ ] **G1: Keine Text-Dropdowns für Auswahlen.** — Gruppe: UX-Regel (global)
  - Stattdessen visuell reichere Picker, insb. **Aktivitäts-Picker als Grid farbiger Kacheln** (Aktivitätsfarbe + Name aus den STT-Daten). Gilt für alle künftigen Auswahlen (Aktivitäten, Tags, Kategorien …), auch außerhalb des Flowcharts.

- [ ] **G2: Tippen filtert, Pfeiltasten navigieren.** — Gruppe: UX-Regel (global)
  - In jedem solchen Kachel-/Listen-Picker: Texteingabe filtert die Kacheln live; Pfeiltasten (↑↓←→) bewegen die Auswahl, Enter übernimmt, Esc schließt. Gilt für den Aktivitäts-Picker (C8) und alle künftigen Picker.

- [x] **G3: Monochrome Icons.** — Gruppe: UX-Regel (global)
  - Bedienelemente nutzen monochrome SVG-Icons (`currentColor`, Klasse `.monoIcon`), keine Emoji-Icons. Im Webdash umgesetzt (Edit-Modal: Stift/Löschen/Speichern/Uhr/Leeren als SVG); projektweit (App, Add-on, Overlay) noch auszurollen.

- [x] **G4: Dauerregel Theme & Textlesbarkeit (gilt für A2, A3, C4 und alle künftigen Farbregeln).** — Gruppe: Darstellung/Theme (global)
  - Farben als CSS-Variablen auf `:root` definieren; ein heller Theme-Switch überschreibt sie per `[data-theme='light']`, nie hartkodierte Einzelfarben in Komponenten.
  - Akzentfarbe `#8ab661` konsistent für Hover/Selektion; Zyklus-Rot `#e5484d` (Hover `#ff6b70`).
  - Kontrast in hellem UND dunklem Theme prüfen; Text auf farbigen Flächen lesbar halten.
  - SVG-Pfeilspitzen: `marker-end` als CSS-Property crasht Chromium — Spitzen als eigenes Polygon mit `fill` per CSS.
