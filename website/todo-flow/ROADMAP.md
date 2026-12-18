# Todo-Flow — Roadmap Report

Datum: 2026-12-18 (aktualisiert)
Grundlage: Suite 51/51 (Chromium) + 33/33 (Firefox), layout-repro 31/31,
Fuzz 200/200, Fuzzdrag 40/40, Unit 85/85 — Stand feat/test-optimization.
Punkte 1-9 erledigt. Kanonische Version wird auf feat/test-optimization
versioniert (test-ressources.md liegt dort ebenfalls).

---

## 1. Kategorie-Analyse

### A. Features (Layout, Pfeile, Bänder, Blackbox, Interaktion, Gruppen-Leiste)

| Dimension | Bewertung |
|---|---|
| **Performance** | Gut für normale Graphen: 60 Todos Layout 620 ms / 60,9 fps Zoom, 120 Todos 433 ms / 60,9 fps. Problem: dichte Graphen (DAG 50 Nodes/130 Kanten) laufen in 30-s-Timeout. |
| **Robustheit** | Live-Routing hat Koordinaten-Probleme (Fuzz-Drag-Fehler), Whole-Node-Drop und Blackbox-Remapping sind getestet (D6d/e, B2g/h). |
| **Aussehen** | Konsistentes Dark-Design, Blackbox und Gruppen-Leiste stimmig. MiniMap entfernt, Mausrad zoomt. Aber: nur Dark, harte Farben. |
| **Funktionalität** | Breite Feature-Abdeckung. Lücken: kein Persistenz (State geht bei Reload verloren), keine Undo, Theme fehlt. |

### B. Rules-Engine & Debug-Schnittstelle

| Dimension | Bewertung |
|---|---|
| **Performance** | Violations werden bei jeder State-Änderung neu gerechnet (O(E²·Boxen) für Kreuzungen) — bei dichten Graphen spürbar. |
| **Robustheit** | Absolute/relative Koordinaten-Falle wurde gefixt; synthetische Bands für collapsed States behandelt. |
| **Aussehen** | Debug-Panel lesbar, Violations rot markiert. |
| **Funktionalität** | 7 Regeln aktiv, serverseitig abrufbar (`/__debug/state`) — browser-unabhängig, sehr wertvoll für Analyse. |

### C. Test-Infrastruktur

| Dimension | Bewertung |
|---|---|
| **Performance** | Klassische Suite ~68 s (viele fixe Wartezeiten). Neue Runner (run-optimized, parallel) deutlich schneller (6 Szenarien in 7 s). Parallelisierung vorhanden, Speedup-Anzeige aber falsch gerechnet. |
| **Robustheit** | Statischer Server löst Lock-Flakiness in run.mjs/repro.mjs; andere Runner nutzen noch vite preview. Firefox-Lauf defekt. Auf feat/test-optimization ist B2g rot (isBand-Fix fehlt). |
| **Aussehen** | Konsolen-Reports lesbar, JSON-Report vorhanden. |
| **Funktionalität** | 49 Browser-Tests + 85 Unit-Tests + 31 Layout-Repros + Fuzz. Gute Abdeckung, aber redundante Branch-Stände und Inkonsistenzen. |

### D. Branches & Arbeitstände

| Dimension | Bewertung |
|---|---|
| **Performance** | n/a |
| **Robustheit** | DreiBranches mit überlappendem Inhalt (Blackbox-Feature identisch auf zwei Branches) —Merge-Risiko. |
| **Aussehen** | n/a |
| **Funktionalität** | feat/test-optimization ist die bessere Basis (mehr Infrastruktur); feat/todo-flow-blackbox hat den vollständigeren Test-Stand (49/49). |

### E. Offene Bugs & Theme

| Dimension | Bewertung |
|---|---|
| **Performance** | Hop-Berechnung bei kurzen Segmenten überspringt Hoops → Violations. |
| **Robustheit** | Hop-Renderer-Bug reproduzierbar (layout-repro: DAG/Bipartit/Convergence rot), Fuzz seed=68 offen. |
| **Aussehen** | Dark-only; Light-Mode nicht kompatibel (nur Kanten als CSS-Variablen). |
| **Funktionalität** | Hop-Bug blockiert dichte Graphen als „fehlerfrei"-Zertifikat. |

---

## 2. Roadmap — 10-Punkte-Plan

1. **Branch-Konsolidierung** (kurz, hoher Hebel)
   feat/test-optimization als Basis festlegen, isBand-/`-suffix`-Checker-Fix dorthin portieren,
   feat/todo-flow-blackbox nach erfolgreichiem Merge aufgeben. Verifikation: Suite auf beiden Ständen grün.

2. **Hop-Renderer-Bug fixen** — ERLEDIGT (Commit 67108cd55 auf feat/test-optimization)
   Wurzelursache war `rules.ts:segsCross` (falscher Schnittpunkt-Parameter), nicht nur
   der Renderer. Fix: korrekte parametrische Schnittpunkt-Formel, Hops exakt an der
   Kreuzung mit adaptivem Radius, Merge nur segment-lokal, Corner-Arcs nur ohne Hops.
   Zusaetzlich Tag-Deoverlap-Layout (tagLayout.ts) gegen Tag-Ueberlappung.
   Verifikation erledigt: layout-repro 31/31, Suite 49/49, Fuzz 200/200 (seed=68 fixed).

3. **Live-Routing-Koordinaten bereinigen** — ERLEDIGT (Commit 8e429e5ca auf feat/test-optimization)
   Drei Defekte behoben: (1) posOf ohne Band-Container-Offset (relative statt
   absolute Koordinaten), (2) CustomEdge zeichnete Live-Kanten einen eigenen
   Z-Pfad statt data.pts (zwei Routing-Implementierungen), (3) naive Live-Routen
   kreuzten fremde Boxen. Neu: liveRoute.ts (track-basierter Dijkstra-Router,
   obstacle-aware, Taken-Penalty gegen Kanten-Überlappung); data.pts ist einzige
   Quelle der Wahrheit. Zusaetzlich GroupFocus-Refit nach jedem Drag-Stop entfernt.
   Test fuzzdrag: Szenario-Isolation pro Seed + kollisionsfreie Drag-Ziele.
   Verifikation erledigt: fuzzdrag 40/40, layout-repro 31/31 + alle Kategorien,
   Suite 49/49, Fuzz 200/200.

4. **Firefox-Testlauf reparieren** — ERLEDIGT (Commit e5da15fd1 auf feat/test-optimization)
   Drei Defekte behoben: (1) relatives/fehlendes HOME liess Firefox mit
   "Could not find profile folder" abbrechen und Port 2828 nie oeffnen —
   Runner setzt jetzt `cleanEnv.HOME = os.userInfo().homedir`;
   (2) Firefox-load() zaehlte Band-Boxen mit (Timeout bei Baender-Szenarios) —
   zaehlt jetzt `:not([data-id^='band:'])`, analog Chromium-Hook;
   (3) Navigate auf identische URL kann no-op sein — Cache-Buster `?ff=` erzwingt Reload.
   Marionette-Protokoll (TCP, Port 2828) war korrekt und blieb unveraendert.
   Verifikation erledigt: `run.mjs firefox` 32/32, `run.mjs all` 81/81 PASS
   (Chromium 49 + Firefox 32, parallel). Fallen in test-ressources.md Abschnitt 9.

5. **Theme-System bauen** — ERLEDIGT (Commit 4d3b9d087 auf feat/test-optimization)
   Semantische CSS-Variablen auf :root (Dark, Werte unveraendert) plus komplettes
   [data-theme='light']-Override in index.css; Alpha-Varianten via color-mix;
   RF-Controls theme-faehig. Neu theme.ts (Theme-Store mit localStorage,
   useTheme-Hook, Marker-Farben, Band-Paletten pro Theme). DemoBar-Toggle
   "Theme: Dark/Light". BandNode bandColor(name, theme) mit Light-Palette;
   TodoFlowGraph: Band-Farben, Background-Punkte und markerEnd-Farben folgen
   dem Theme (baseEdges mappt bei Wechsel neu, ohne ELK-Neurechnung);
   useElkLayout Marker ueber markerColor(). Test D10 (Toggle + Persistenz +
   Screenshot). Verifikation: run.mjs all 82/82, fuzzdrag 10/10, Light-
   Screenshot visuell geprueft.

6. **Test-Runner harmonisieren** — ERLEDIGT (Commit e62611248 auf feat/test-optimization)
   static-server.mjs in ALLE Runner uebernommen (parallel, full-test,
   phase3-complete, run-optimized, layout-repro, generators/integration/
   mutations.e2e) — kein vite preview mehr; waitPort/spawn/net entfernt.
   Fake-Speedup (elapsed * workerCount / elapsed) durch echten gemessenen
   Speedup ersetzt: summierte Worker-Arbeitszeit bzw. summierte Test-Dauern
   / Wall-Clock. B2g auf feat/test-optimization in beiden Browsern gruen
   (bestätigt). Verifikation: parallel 10/10, full-test 52 PASS/0 FAIL,
   phase3-complete 6 PASS/0 FAIL, run-optimized gruen, generators 5/5,
   integration 48/48, mutations 9/9, layout-repro 31/31 + alle Kategorien.

7. **ELK-Performance bei dichten Graphen** — ERLEDIGT (Commit auf feat/test-optimization)
   Wurzelursache war NICHT der ELK-Layout selbst (~1 s für 50 Nodes/166 Kanten),
   sondern der Geometrie-Checker CHECK_SRC der Test-Infrastruktur: O(S²) über alle
   Segmente mit linearem edges.find() pro Segment-Endpunkt (~20 s bei dag-50-80).
   Fix in test/shared.mjs: Bounding-Box-Prefilter (EPS-expanding für Junction-,
   exakt für Kreuzungs-Schleife), Map + Memoisation für Hop-Punkt-Lookups,
   Grid für Hop-Nähe-Abfragen — semantisch identisch, per A/B-Vergleich alt/neu
   auf 7 Fällen bestätigt (identische failures + metrics).
   Ergebnis: dag-50-80 von ~18–29 s auf 1,8 s (Ziel < 5 s erreicht),
   layout-repro 31/31, Suite 82/82 (Chromium + Firefox), Fuzz 200/200,
   Fuzzdrag 40/40, Unit 85/85.

8. **Persistenz** — ERLEDIGT (Commit auf feat/test-optimization)
   Todos (deps, Tags, done) und Graph-Overlays (addedDeps/removedDeps,
   deletedIds, manuelle Positionen) liegen in localStorage (neu:
   persistence.ts; Todos im etablierten Key 'todo-flow:test-todos',
   Overlays neu 'todo-flow:overlays') und überstehen Reload.
   Demo-/Seed-Hash bleiben Vorschau-Modi ohne Persistenz. __setTodos und
   DemoBar-Reset erzwingen über __resetOverlays einen definierten Stand —
   der Overlays-Reset läuft im selben Polling-Tick wie setTodos (Race-Fix
   gegen Zwischen-Layouts). Verifikation: P1-Reload-Tests in run.mjs für
   Chromium (voller Roundtrip: UI-Actions -> Persist -> Reload -> Laden,
   inkl. manueller Position) und Firefox (Lade-Pfad via localStorage-Seed);
   Suite 51/51 + 33/33, Fuzz 200/200, Fuzzdrag 40/40, layout-repro 31/31,
   Unit 85/85.

9. **UX-Polish** — ERLEDIGT (Commit auf feat/test-optimization)
   (1) Konsistente Typografie/Farben: Tags nutzen semantische CSS-Variablen
   (--tag-bg/--tag-text/--tag-border, referenzieren die Theme-Werte) statt
   harter Hell-Werte — Dark/Light konsistent und lesbar; Blackbox-Titel-
   Weight an Node-Titel angeglichen (600).
   (2) Band-Label-Lesbarkeit: Label als Pill (Surface-Hintergrund, Radius),
   lange Band-Namen (Tag-Union) mit Ellipsis statt Überlauf.
   (3) Gruppen-Leiste schmale Viewports: .todo-flow-graph ist Flex-Column,
   ReactFlow füllt den Rest (flex:1, min-height:0) — die gewrappte Leiste
   überdeckt/schneidet den Graph nicht mehr ab; Gruppen-Buttons mit
   Max-Width + Ellipsis.
   (4) Blackbox-Feinschliff: korrekte Pluralisierung („1 Karte“/„N Karten
   gebündelt“), Titel-Ellipsis; lange Tags ellipsieren innerhalb der Boxen.
   Zusatz-Fixes dabei gefunden: (a) onNodeDrag schrieb bei jedem Move in
   React-State (livePos) — A1-Verstoß, Re-Renders während Drag; entfernt,
   RF dragged intern flüssig. (b) fuzzdrag-Test: flowBoxes nutzten
   child-relative style.transform-Werte bei Band-Kindern (blocked()-Check
   inkonsistent) und React Flow verlor das erste Move-Delta (~5/6-Distanz)
   — Test jetzt mit absoluten rect-basierten Boxen + Dummy-Move.
   Verifikation: Suite 51/51 + 33/33, layout-repro 31/31, Fuzz 200/200,
   Fuzzdrag 40/40, Unit 85/85; Screenshots Dark/Light/schmal (500px)
   visuell geprüft.

10. **Doku & Skills aktuell halten** — ERLEDIGT (dieser Commit)
    test-ressources.md Abschnitt 1+2 aktualisiert (Worktree-Branches
    feat/test-optimization, Ports mit static-server.mjs: 5399/5401/5440,
    setsid-Muster für Hintergrund-Testläufe). ROADMAP.md wird auf
    feat/test-optimization versioniert (war zuvor untracked im Haupt-Repo).
    LEARNINGS.md (director/for-agents) um Learnings aus Punkten 7-9 ergänzt.
    Parallele Sessions informieren sich über test-ressources.md Abschnitte 1+2.

---

## Priorisierung

Sofort (1-4): Branch-Chaos auflösen und die drei Robustheits-Blocker (Hop, Routing, Firefox)
angreifen — sie determinieren, ob Tests aussagekräftig sind.
Danach (5-7):Theme, Runner-Harmonisierung, dichte-Graphen-Performance.
Langfristig (8-10): Persistenz, Polish, Doku.

---

## Nachtrag: Routing-Engine-Switch auf libavoid-js (ERLEDIGT, Commit 89b615c7a)

- **Adapter**: `avoidRouter.ts` routet mit libavoid-js 0.5 (echte libavoid,
  C++→WASM); obstacle-router und reactflow-edge-routing entfernt. Die Engine
  routet inkrementell per `moveShape` bei Struktur-Gleichheit, Neuaufbau bei
  Struktur-Aenderung. `liveRoute.ts` bleibt Fallback-Router.
- **WASM-Load**: in `main.tsx` VOR dem React-Render (5s-Timeout-Fallback).
  Firefox-Befund: ein spaetes `avoidReady`-State-Update liess Edge-Groups
  dauerhaft unerendert (nodes da, edges 0, keine Konsolenwarnung) — durch Load
  vor dem Render behoben.
- **Guard**: Avoid aktiv nur fuer kleine Graphen (<=16 Kanten, Grad <=12);
  Messungen in `test/routing-bench.mjs` (K4,4 ~80 ms, Stern/InStar n=10 ~40 ms;
  K5,5 und Stern/InStar n>=20 ~2 s bis >45 s bleiben auf dem Fallback-Routing).
- **Hit-Pfad**: segmentuebergreifend um 14 px getrimmt, sichtbarer Pfad
  `pointer-events: none` — Connection-Drags (D6/D7) wieder funktionsfaehig.
- **Validierung**: avoid 8/8 (T8 inkrementell == Full-Rebuild), Unit 85/85,
  Chromium 52/52, Firefox 33/33, Verify 21/21, fuzzdrag 75/120 clean
  (Baseline 73/120).
- **Phase 4 (ERLEDIGT)**: `test/phase4-special-cases.mjs` deckt Bands/Drag,
  Blackbox Einklappen/Drag/Ausklappen, RTL und Zyklen mit aktivem libavoid ab
  (14/14 PASS; Regression: fuzzdrag-avoid 60/60, Chromium 52/52, Firefox 33/33).
- **Offen**: breiterer Rollout fuer grosse Graphen (Web Worker).
