# TODO — Simple Time Tracker

Stand: 2026-12-18 (Branch `dev`)

---

## Offene Aufgaben

### Auto-Close Debugging (Stand 2026-12-18)

- [ ] **Auto-Close verifizieren** — Add-on-Fix lokal testen via `about:debugging` → `/tmp/wt-autoclose-fix/firefox-addon/manifest.json`
- [ ] **Debug-Buttons entfernen** — nach Verifizierung aus `website/index.html` entfernen und redeployen (ct-caddy)
- [ ] **Branch mergen** — `feat/autoclose-token-fix` in dev mergen erst NACH Verifizierung

### Overlay

- [ ] **O2 [P3] Overlay-Fenster optisch abgerundete Ecken** (X11 XShape) — aktuell nur runde Skalier-Hitbox.

### Web-Dashboard / Website

- [ ] **C8 [P4] Anbindung an Simple Time Tracker** — Todos mit Aktivitäten verknüpfen: Picker als Grid farbiger Aktivitäts-Kacheln (Farbe + Name). Datenquelle: `website/todo_api.py` / SyncEngine/Room. **Erst nach Abnahme der Flowchart-Logik.**

### Globale UX-Regeln (projektweit)

- [ ] **G1: Keine Text-Dropdowns für Auswahlen** — stattdessen visuell reichere Picker, insb. Aktivitäts-Picker als Grid farbiger Kacheln. Gilt projektweit.
- [ ] **G2: Tippen filtert, Pfeiltasten navigieren** — In jedem Kachel-/Listen-Picker: Texteingabe filtert live, Pfeiltasten bewegen Auswahl, Enter übernimmt, Esc schließt.

---

## Erledigt (Archiv)

### Desktop-Overlay & Release

- [x] Aktivitätsfarbe im Overlay (Palette per `color_id`, YIQ-Kontrast)
- [x] Kategorie-Gesamtdauer der getrackten Aktivität (live, zeitzonensicher)
- [x] hh:mm:ss-Anzeige überall (Label + Sublabel + Kategorie-Summe)
- [x] Pause-Button und Repeat-Letzte-Button (monochrome Icons, Action-Lock)
- [x] Rechtsklick öffnet Einstellungen, Dialog folgt Gerätetheme
- [x] Ecken-Skalierung unten rechts (runde Hitbox, plattformsicherer Resize-Cursor)
- [x] Kein Blinken mehr (Render-Cache), nur Toplevel-Bindings
- [x] Akku-Pass (WS an: 60s-Fallback-Poll, 10-Min-Cache für Activities/Kategorien)
- [x] Release-Fix (`publish-addon.sh` bumped bei AMO-409 automatisch)
- [x] Headless Tests (`desktop-overlay/test_overlay.py`, 34 Tests)
- [x] Startbares Icon (`st-overlay.desktop` + SVG-Icon, Autostart)
- [x] Pause-Button startet "Pause" (via `/api/timer/start` getrackt)
- [x] Zuletzt-Button während Pause (zeigt "zuletzt" statt zweitem Pause-Button)
- [x] O1a: Overlay-Layout — Vibe-Ecke rechts oben, Aktions-Icon links
- [x] O1: Webdash Uni-Tab Klickverhalten (1-Klick Start/Stop ohne Rückfrage)
- [x] ARGB-Farben auf #RRGGBB gekürzt (Tkinter/Alphaprobleme) — Commit `3ca20cf5a`

### Web-Dashboard (Allgemein)

- [x] Nicht verfolgte Zeit im Dashboard sichtbar & zuordenbar (Lücken ≥ 2 Min als klickbare Blöcke)
- [x] Tageskalender: Falsche 2-Spalten-Darstellung bei deaktiviertem Multitasking behoben
- [x] Einheitliche Kachel-Anordnung zwischen Handy und Dashboard (bidirektional `sort_order`)
- [x] Live-Status-Update in den App-Einstellungen
- [x] Todo-Tombstone-Handling nach Backup-Restore robuster
- [x] `website/test_edge_cases.js` datumsunabhängig gefixt
- [x] Firefox Add-on dauerhaft signiert und veröffentlicht
- [x] Lokales Repo aufgeräumt (`.gitignore` um `*.zip`, `*.xpi`, `addon-inspiration/`)
- [x] Geister-Timer & Überschneidungen bei Multi-Device-Sync behoben
- [x] Login in der Release-App (Obtainium) funktioniert
- [x] Firefox Developer Edition Setup für Add-on-Debugging
- [x] Dezenter Versions- und Update-Hinweis im Firefox-Add-on und Dashboard

### Flowchart-Todo (`website/todo-flow/`) — Teil 1 (A-Serie)

- [x] **A1** Blinken/Flackern beim Verschieben behoben (`onNodeDragStop` statt `onNodeDrag`)
- [x] **A2** "Hubel" am Kreuzungspunkt (Hop-Erkennung in `hops.ts`)
- [x] **A3** Hover-Highlight (nur direkte Nachbarn, dezent)
- [x] **A4** Runde Ecken an den Pfeilen (Viertelkreis-Arc r=8)

### Flowchart-Todo — Teil 2 (B-Serie)

- [x] **B1** Selection-Window lässt sich ziehen, selektiert aber nichts (Rubber-Band-Selection)
- [x] **B2** Gruppieren in Bänder (ELK-Compound-Layout, Band als Container)
- [x] **B5** "offen/erledigt"-Hinweis in der Todo-Box entfernt
- [x] **B3** Serien hinzufügen (Bulk-Create) — `SeriesModal.tsx`: Titel-Vorlage `{n}`, Von/Bis/Schritt, Chain-Option — erledigt 2026-12-18 (Commit `1a74e6188`, Branch `feat/agent-website`)
- [x] **B4** Start-Todos von Bändern hervorheben — `kind`-Feld (`single`/`start`/`graph`), CSS `.kind-start` (blau) / `.kind-single` (pink) — erledigt 2026-12-18 (Commit `1a74e6188`)
- [x] **B6** Suchfunktion — Suchfeld in DemoBar, Filter/Highlight per `.search-hit`, Treffer-Anzahl — erledigt 2026-12-18 (Commit `1a74e6188`)

### Flowchart-Todo — Teil 3 (C-Serie)

- [x] **C1** Manuelles Pfeile ziehen (Todos verbinden/lösen per Drag)
- [x] **C2** Löschen von Todos (Delete-Taste / Kontextmenü / ×-Button)
- [x] **C4** Hover über Pfeil hebt Pfeil farblich hervor (CSS-Variablen)
- [x] **C5** Dauerregel: Theme & Textlesbarkeit bei jeder Farbänderung
- [x] **C3** Bänder einklappbar — Blackbox + Start/End-Karten (Tests B2g/B2h), Collapse-Zustand persistiert — erledigt 2026-12-18 (persistiert seit Commit `9ce2d6196`)
- [x] **C6** Deadlines an Todos — `deadline`-Feld, `parseDeadline`/`formatDeadline` + `effective_deadline`-Vererbung in `inheritance.ts`, Anzeige in der Box — erledigt 2026-12-18 (Commit `1a74e6188`)
- [x] **C7** Vererben von Tags — `effective_tags`-Vererbung in `inheritance.ts`, Chips in `CustomNode` — erledigt 2026-12-18 (Commit `1a74e6188`)

### Globale Regeln (erledigt)

- [x] **G3: Monochrome Icons** — SVG-Icons (`currentColor`), keine Emoji-Icons (Webdash umgesetzt, App/Add-on/Overlay noch auszurollen)
- [x] **G4: Dauerregel Theme & Textlesbarkeit** — Farben als CSS-Variablen auf `:root`, Akzent `#8ab661`, Zyklus-Rot `#e5484d`

---

## Flowchart-Session-Tracks

Die restlichen Flowchart-Features sind in drei parallele Session-Tracks aufgeteilt:

| Track | Datei | Themen |
|---|---|---|
| S1 | `to-do_timetracker_website_flow-s1.md` | Interaktion: B1, C1, C2, B5 |
| S2 | `to-do_timetracker_website_flow-s2.md` | Bänder+Daten: B2, B3, B6, C6, C7, B4, C3 |
| S3 | `to-do_timetracker_website_flow-s3.md` | Edge/Doku: C4, C5 |

C8 (STT-Anbindung) erst nach Abnahme aller Sessions.
