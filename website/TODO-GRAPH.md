# Todo-Planer (Graph) — Projektbeschreibung

Stand: v8 (`website/demo-todo-graph-v8.html`), Backend `website/todo_api.py`, Daten `website/todo-graph-data.json`.

---

## 1. Daten & API

| Punkt | Beschreibung |
|---|---|
| Speicher | JSON-Datei `todo-graph-data.json`, gelesen/geschrieben von `todo_api.py` |
| REST-Endpoints | `GET /api/todos`, `POST /api/todos`, `PATCH /api/todos/{id}`, `DELETE /api/todos/{id}`, `POST /api/todos/bulk` (Serien), `GET /api/todos/graph` |
| Todo-Felder | `id, title, done, deps[], band, section, x, y, deadline, tags[], activity, notes, created_at` |
| Berechnete Felder (serverseitig) | `kind` (start/single/graph — dynamisch aus deps), `unlocked` (alle deps done), `effective_deadline` (erbt von nächster Prerequisite), `effective_tags` (erbt) |
| Deadline-Format | Eingabe `tt.mm` (aktuelles Jahr) oder `tt.mm.jjjj`, leer = erbt; Anzeige `tt.mm`, `*` = geerbt |
| Band vs. Section | `band` = äußere Gruppe, `section` = Unterteilung innerhalb des Bands. Single-Todo: `band=null` |
| Band-Merge | Beim Verbinden zweier Todos aus verschiedenen Bands übernimmt das Ziel Band/Section der Quelle |
| Serien (n++) | `POST /api/todos/bulk` mit `{title:"…{n}", from, to, step:1, cols, gap_x, gap_y, x, y, …}` erzeugt n Todos im Raster |

## 2. GUI: Canvas, Grid, Pan

- Canvas-Größe dynamisch: `max(Content, Viewport+100)`, auch bei Fenster-Resize
- Grid: graue Punkte via `radial-gradient`, Abstand = eine Karte (220×90px), Punkt-Radius 4.5px (3×)
- Canvas-Pan: Drag auf leerem Hintergrund verschiebt `scrollLeft/scrollTop`; `svg.edges` hat `pointer-events:none` (sonst frisst die SVG alle Klicks)
- Grid-Snap beim Verschieben: `snapX/snapY` auf 220/90-Raster

## 3. GUI: Kacheln (Nodes)

- Größe 160×64px, absolute Position (x/y), Drag zum Verschieben (snapt ans Grid)
- Zustände visuell: `start` (blauer Rand, keine deps), `single` (pinker Rand, keine deps + keine Dependents), `graph` (normal), `done` (grün, durchgestrichen), `locked` (gestrichelt, deps nicht erledigt), `next` (hervorgehoben = unlocked & offen), `selected` (Auswahl-Highlight)
- Interaktion: Klick = selektieren, Doppelklick = Bearbeiten-Modal, × = löschen (Undo-Toast), Checkbox = done
- Ports: grüne Punkte links/rechts (sichtbar on hover) zum Verbinden

## 4. GUI: Pfeile (Edges)

- Ein Pfeiltyp: orthogonale Kante `M x1,y1 L mx,y1 L mx,y2 L x2,y2`
- Richtung: startet an der dem Ziel zugewandten Seite (rechts wenn Ziel rechts, sonst links), endet an der Gegenseite
- Gefüllte Pfeilspitze: SVG-Marker 12×12 mit Hartfarbe (`#7bb661` done, sonst grau) — CSS-Variablen gehen in SVG-Markern nicht
- Routing: Spur-Offset `lane*14px` pro Ziel gruppiert → Pfeile überlappen sich nicht; Ausweichen nach rechts/links bei Node-Kollision
- Doppelklick auf Pfeil löscht die Kante (mit Undo)
- Klassen: `done` (grün), `next` (accent), `temp` (gestrichelt, während Drag)

## 5. GUI: Sections

- Section = Unterteilung innerhalb eines Bands, als **vertikaler Strich** (3px) links der Section dargestellt
- Sortierung: vertikal nach minY der Nodes
- Label innen (`top:4px`), damit es nicht mit Band-Label kollidiert
- Padding 16/56px — Box umschließt alle eigenen Nodes, überlappt keine andere Section

## 6. GUI: Bands

- Äußere Box um alle Nodes eines Bands, Padding 30/40px
- Label oben: `▸/▾` klickbar = einklappen (collapsed = 44px-Leiste, persistent in localStorage), Rest des Labels = Drag verschiebt **ganzes Band** (alle Nodes, Grid-Snap, ein Undo-Eintrag)
- Collapse blendet Nodes und Kanten aus, ohne dass etwas bricht

## 7. GUI: Buttons & Modals

- Topbar: Planer / Handy / + Todo / + Serie / Debug / Theme
- Modals: Neues Todo, Bearbeiten (Doppelklick), Serie anlegen, Toast (Undo)
- Modal schließt bei Klick auf Canvas außerhalb
- Serie: „+ Serie" (nicht „n++"), kein Schritt-Feld, Validierung Von/Bis/Spalten > 0 und Bis ≥ Von, Start an freier Stelle (kein X/Y-Feld)
- Neues Todo: Titelfeld hat autofocus, Enter legt an

## 8. Mouse-Grab

- Kachel-Drag: einzelner Node oder Multi-Select (alle selektierten bewegen sich mit)
- Band-Drag: Band-Label ziehen verschiebt alle Nodes des Bands
- Port-Drag: grüner Punkt ziehen → Temp-Linie → loslassen auf anderer Kachel = Kante erstellen (+ Auto-Placement Ziel rechts vom Quell, falls nötig)
- Rubber-Band: Shift+Drag auf Canvas zeichnet Auswahlfenster, selektiert alle Todos im Rechteck; Delete löscht alle, Esc leert Auswahl
- Canvas-Pan: Drag auf leerem Grund

## 9. Focus-Grab / Keyboard

- Enter (außerhalb Inputs): öffnet Todo-Dialog; im Dialog: Enter legt an/speichert
- Strg+Z = Undo (30 Einträge), Strg+Shift+Z / Strg+Y = Redo
- Delete = ausgewählte löschen, Esc = Auswahl leeren / Modal schließen
- Undo deckt ab: create, bulk, delete, bulkdelete, move, multimove, bandmove, edit, connect/disconnect, done

## 10. Mobile-Ansicht (minimiert)

- Pro Band: linkestes offenes unlocked Todo + Fortschrittsbalken (`done/total %`) + Deadline (tt.mm) + Tags
- Darunter: offene Single-Todos
- Erledigte: eigene Sektion, default eingeklappt, nach Reload immer eingeklappt (nicht persistiert)
- Button „⤢ Planer" öffnet Graph-Ansicht (Tablet: eigener Maximize-Button)

## 11. Debug

- Debug-Button: Live-Panel (2s-Intervall) mit Checks: Node-Überlappung, Containment Todo-in-Band/Section, Section-Überlappung, Pfeil-Richtung, Pfeil-Spur-Konflikte, Collapsed-State
- Konsole: `window.debug` = `{ nodes(), collapsed(), apiStatus(), check(), render }`
- `console.log('[debug] …')` in createSeries
