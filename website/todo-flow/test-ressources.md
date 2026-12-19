# Test-Ressourcen Todo-Flow — Orientierung für Sessions

Stand: 2026-12-18. Diese Datei beschreibt, wo eine Session arbeiten darf/muss,
welche Server-Ports belegt sind und alles Wichtige zum Testen.

## 1. Arbeitsort — ein kanonischer Stand

| Ort | Branch | Zweck |
|---|---|---|
| `/home/piusd/Projekte/Android-Simple-ServerSide-TimeTracker` | `feat/todo-graph-planner` | **kanonischer Stand**: Haupt-Repo — hier wird entwickelt, getestet, committet |

- Todo-Flow-Code liegt ONLY unter `website/todo-flow/` im Haupt-Repo.
- `/tmp/wt-merge` (Branch `feat/test-optimization`) ist ein alter Arbeitsworktree —
  nicht mit dem aktuellen Stand vermischen. `/tmp/wt-gui` wurde entfernt: der
  User-Server lief daraus und war zur wiederkehrenden Falsch-Stand-Quelle.
- **Regel gegen Falsch-Stand (3x aufgetreten):** Der Server auf 5173 laeuft aus
  dem Haupt-Repo. Nach jedem `git pull`/Branchwechsel: Seite hart neu laden
  (Strg+Shift+R) und Stand pruefen (Abschnitt 2).

## 2. Ports — Trennung parallel laufender Sessions

| Port | Wer | Nicht anfassen |
|---|---|---|
| **5173** | GUI-Dev-Server (Haupt-Repo, `vite --port 5173`) | User testet live darin |
| **5399** | Test-Suite `node test/run.mjs` (static-server.mjs auf `dist`) | nur für Tests |
| **5401** | Fuzz `node test/repro.mjs fuzz|fuzzdrag` (static-server.mjs) | nur für Tests |
| **5440** | Layout-Repro `node test/layout-repro.mjs` (static-server.mjs) | nur für Tests |

- Seit Roadmap Punkt 6 nutzen ALLE Runner `static-server.mjs` — kein `vite preview` mehr.
- **Stand pruefen (wichtigster Schutz gegen Falsch-Stand):**
  `curl -s http://127.0.0.1:5173/__stand.json` (oder `npm run stand`) liefern
  Branch/Commit/dirty/cwd DES Servers — muss zu `git log -1` im Haupt-Repo
  passen. Der Badge unten links in der Todo-Flow-UI zeigt denselben Commit
  (Endpoint in `vite.config.ts`, Badge in `TodoFlowGraph.tsx`).
- Eigene Ad-hoc-Testskripte auf einen freien Port ausweichen (z. B. 5492+), Server
  im Scratch und danach schließen.
- Vor Testläufen prüfen: `ss -tln | grep -E ':(5399|5401|5440)'` — ein verwaister Server
  auf dem Port liefert still den falschen `dist`-Stand.
- `pkill -f <muster>` matcht die eigene Shell — `[b]racket`-Muster oder `pkill -x <binary>`.
- Lange Testläufe im Hintergrund: mit `setsid env -i … node test/… > /tmp/log 2>&1 < /dev/null &`
  abtrennen (plain `&` stirbt mit dem Bash-Call) und das Log pollen.

## 3. Node-Umgebung (GLIBCXX-Falle)

Alle node/npm/npx-Befehle mit sauberer Umgebung:

```bash
env -i PATH=/usr/bin:/bin HOME=$USER USER=$USER LOGNAME=$USER <command>
```

Ohne das bricht das vscode-gebündelte libstdc++ das System-Node (GLIBCXX_3.4.30 nicht gefunden).

## 4. Test-Befehle (aus `/home/piusd/Projekte/Android-Simple-ServerSide-TimeTracker/website/todo-flow`)

```bash
npm run build                       # TypeScript + Vite-Build — IMMER vor den Verify-Suites
npm run test:ux                     # Build + alle Verify-Suites (verify-ab/b/fixes/arrows)
node test/run.mjs chromium          # Suite
node test/repro.mjs fuzz 200        # 200 Zufalls-Seeds
node test/repro.mjs fuzzdrag 40     # 40 Seeds mit Maus-Drags
```

Wichtig: `verify-*.mjs` und `run.mjs` testen gegen `dist/` — ohne frischen Build
testet man den alten Stand (eine weitere Falsch-Stand-Quelle). `npm test` und
`npm run test:ux` bauen deshalb automatisch.

## 5. Test-Architektur

- `test/shared.mjs`: `CHECK_SRC` (In-Page-Geometrie-Checker), `SET_AND_WAIT_SRC`
  (Todos setzen + auf Layout warten), `SCENARIOS` (base, branching, cycle, bands, bandBig, E1–E15).
- `test/run.mjs`: Suite (S1–S3, B1–B2, C1–C2, D1–D8, E-Fälle), Chromium via puppeteer-core.
- `test/repro.mjs`: `fuzz` (Zufalls-Graphen), `fuzzdrag` (Zufalls-Graphen + Maus-Drags).
- **`expectNodes` zählt nur Todo-Nodes, NICHT Band-Boxen** (`band:*`). Band-Anzahl separat
  über `metrics.bands` bzw. `expectBands` prüfen.
- Screenshots landen in `/tmp/vibe-scratchpad/`.

## 6. Debug-Schnittstelle (Browser-unabhängig)

- URL: `http://127.0.0.1:5173/todo-flow/#demo=cross&debug`
- `#demo=cross`: festes Szenario alpha..echo (alle verbunden = 1 Band, Tags:
  alpha=Vorlesung, bravo=Übung, delta=Übung+Klausur, echo=Klausur).
- `#debug`: ID-Tags an jeder Box/Kante, Debug-Panel, Fit-View-Hotkey `f`.
- Live-Ist-Zustand serverseitig: `curl -s http://127.0.0.1:5173/__debug/state`
  (App postet debounced per `POST /__debug/state`; Endpoint in `vite.config.ts`).
- In-Page: `window.__debugState()`, `window.__actions`, `window.__violations`,
  Test-Hook `window.__setTodos(todos)`. `window.__setV2(...)` ist nur noch ein
  Kompatibilitäts-No-op, weil Ziehen dauerhaft aktiv ist.

## 7. Domänen-Regeln (Rules-Engine `src/features/todoFlow/rules.ts`)

`ALL_RULES` (7 Regeln): `nur-pfeil`, `nur-strichstart-und-pfeilspitze`,
`keine-kante-durch-karte`, `hop-bei-kreuzung`, `keine-tag-ueberdeckung`,
`band-ab-zwei-abhaengigen`, `tags-nur-in-baendern`.

**Bänder sind abgeleitet, nicht zugewiesen** (NEU, in Arbeit):
- Band = Zusammenhangskomponente von >= 2 Boxen über deps (ungerichtet), siehe
  `src/features/todoFlow/bands.ts` (`computeBands`). Single-Note = kein Band.
- Dep zwischen Single-Note und Band → Note wird automatisch Band-Mitglied, behält alle Daten.
- Tags sitzen an den Notizen (`todo.tags?: string[]`); das Band zeigt die Union
  (Header-Chips). Ein Tag kann 1..n Notizen haben.
- Tag auf einer Single-Note = Regelverstoß `tags-nur-in-baendern`.
- Kontextmenü (Rechtsklick auf Todo) = **Tag-Editor** (früher: Band-Zuweisung — entfernt).
- **Whole-Node-Drop (C1)**: Pfeil von einem Handle auf eine ganze Box ziehen verbindet
  automatisch: Start rechts (out) -> Ziel links (in); Start links (in) -> Ziel rechts (out).
  Implementierung: onConnectStart/onConnectEnd + elementsFromPoint in TodoFlowGraph.
- **Einklappen (Blackbox)**: Band-Header-Button ⊞ klappt ein: Start-Karten (nur out) und
  End-Karten (nur in) bleiben sichtbar, Middle-Karten fliessen in eine Blackbox-Node
  (Band-Titel). Kanten werden remappt (start->blackbox, blackbox->end, start->end direkt),
  middle->middle entfallen. Ausklappen über ↔-Button auf der Blackbox.
- Band-Container sind `pointer-events: none !important` (Todo-Children `all !important`),
  sonst blockiert das Band Rubber-Band-Selektion und Pane-Interaktion.

**Phase-4-Sonderfälle (erledigt)**: `node test/phase4-special-cases.mjs` prüft
mit aktivem libavoid Band-Drag + Containment, Blackbox Einklappen/Drag/
Ausklappen inkl. Edge-Remapping, RTL nach legalem Child-Drag und Zyklen
(gestrichelte Rückkante, zyklische Geometrie ausgenommen). Ergebnis 14/14 PASS.

## 8. Offene Punkte

- **fuzzdrag Routing-Debt (pre-existent)**: 120 Seeds getestet (3 Batches à 40):
  Baseline 73 clean, 47 mit Fehlern; nach libavoid-Switch (Commit 89b615c7a)
  erneut gemessen: 75 clean, 45 mit Fehlern — keine Regression.
  Fehlerbilder: Kanten durch Boxen, Junctions
  (Endpunkte beruehren Mittelstuecke fremder Kanten), Kanten-Ueberlappungen —
  v. a. in dichten Band-Graphen (Fallback-Routing teilt sich Tracks).
  Baseline-Vergleich Seeds 1-40: identische failing Seeds vor/nach den
  Multi-Drag/RTL-Fixes (keine Regression). Gezielte Zwei-Notes-Drag-Tests
  (`node test/repro-two-drag.mjs`: gleiche Band, gemischt Band+Single,
  beide Drag-Richtungen) sind alle clean — die Violations entstehen im
  dichten Random-Graph-Kontext, nicht im einfachen Multi-Drag.
- **Test-Semantik-Hinweis**: fuzzdrag Selection-Modus dragged jeden
  selektierten Node sequenziell; mit Multi-Drag bewegt sich die GANZE
  Selektion pro Drag (N-fach Delta). Test-Anpassung noetig (ein Drag
  reicht) — nicht geaendert, da User die Tests parallel optimiert.
- Violations-Memo muss absolute Positionen verwenden (Child-Nodes sind relativ zum
  Band-Container) — bei Band-Szenarien können sonst False-Positives entstehen.

## 9. Test-Runner: Firefox/Marionette (Roadmap Punkt 4, erledigt)

- Aufruf: `node test/run.mjs [chromium|firefox|all]` — `all` laeuft beide Browser parallel.
- **HOME muss absolut sein**: Der Runner setzt `cleanEnv.HOME = os.userInfo().homedir`,
  weil Firefox mit relativem HOME (z. B. `env -i ... HOME=$USER`) mit
  "Could not find profile folder" abbricht und Port 2828 nie oeffnet.
  Node selbst verträgt relatives HOME, Firefox nicht.
- Firefox-Szenarien werden per `localStorage['todo-flow:test-todos']` + Reload geladen
  (Live-Updates via Marionette erreichen React nicht). Navigate nutzt einen
  Cache-Buster (`?ff=...`), damit das Reload garantiert passiert.
- **Band-Boxen zaehlen nicht mit**: Firefox-load() zaehlt
  `.react-flow__node:not([data-id^='band:'])` — analog zum Chromium-Hook.
- Marionette laeuft nativ ueber TCP (Frames "<laenge>:<json>"), Responses als
  `[1,id,null,{value}]`; Port 2828, Profil `/tmp/ff-robustness-profile`.
- Status: firefox 32/32, all 81/81 PASS (Chromium 49 + Firefox 32).

## 10. Test-Runner harmonisiert (Roadmap Punkt 6, erledigt)

- Alle Runner nutzen static-server.mjs — kein vite preview mehr:
  run.mjs, repro.mjs, parallel.mjs, full-test.mjs, phase3-complete.mjs,
  run-optimized.mjs, layout-repro.mjs, generators/integration/mutations.e2e.mjs.
  startStaticServer wartet aufs Listening; close() ersetzt preview.kill().
- Fake-Speedup (elapsed * workerCount / elapsed = workerCount) ersetzt durch
  gemessene Werte: summierte Worker-Arbeitszeit bzw. summierte Test-Dauern
  geteilt durch Wall-Clock (parallel.mjs, full-test.mjs, phase3-complete.mjs).
- B2g ist auf feat/test-optimization in beiden Browsern gruen (run.mjs all).

## 11. SET_AND_WAIT: Fresh-Layout-Wartebedingung (Race-Fix)

- useElkLayout erhoeht `window.__layoutNonce` bei jedem Layout-Result.
- SET_AND_WAIT_SRC (shared.mjs + wait-helper.mjs) verlangt jetzt:
  `__layoutNonce > startLayout` (frisches Layout nach __setTodos) UND
  Zaehler-Gleichstand UND 200ms Stabilitaet.
- Vorher konnte der Wait auf Zaehler-Gleichstand des ALTEN Graphen aufloesen
  (z. B. zwei Seeds mit gleichen Node-/Kanten-Zahlen); der Checker traf dann
  das ~20ms-Edge-Flacker-Fenster beim naechsten Layout-Result.
- Bisect: Seed 108 bestand auf a0107c6bc und 67108cd55, schlug auf 8e429e5ca
  (Punkt 3) fehl — Punkt 3 verschob das Timing, der Race selbst ist aelter.
  Das Edge-Flackern beim Layout-Result ist React-Flow-Verhalten und bleibt
  bestehen (kosmetisch, ~20ms); der Test ist jetzt davor gefeit.

## 12. CHECK_SRC-Performance (Roadmap Punkt 7, erledigt)

- Der Geometrie-Checker CHECK_SRC (shared.mjs, Re-Export via checker.mjs) war
  bei dichten Graphen der Flaschenhals, NICHT der ELK-Layout selbst (~1 s für
  50 Nodes/166 Kanten). Ursache: O(S²)-Segmentpaar-Schleifen mit linearem
  edges.find() pro Segment-Endpunkt (~20 s bei dag-50-80).
- Optimierung (semantisch identisch, per A/B-Vergleich alt/neu auf 7 Fällen
  mit identischen failures + metrics bestätigt): Bounding-Box-Prefilter,
  Map + Memoisation für Hop-Punkt-Lookups, Grid für Hop-Nähe-Abfragen.
- Ergebnis: dag-50-80 von ~18–29 s auf 1,8 s (Ziel < 5 s). Verifikation:
  layout-repro 31/31, Suite 82/82 (Chromium + Firefox), Fuzz 200/200,
  Fuzzdrag 40/40, Unit 85/85.
- Bei neuen Check-Regeln Prefilter-Grundlagen beachten: EPS-expanding Boxen
  bei pointOnSeg-Toleranz (Junction-Schleife), exakte Boxen bei segIntersect
  (Kreuzungs-Schleife) — sonst semantische Abweichungen möglich.

## 13. Persistenz (Roadmap Punkt 8, erledigt)

- persistence.ts: Todos im Key 'todo-flow:test-todos' (etabliert, der
  Firefox-Runner seeded Szenarien darüber), Overlays (addedDeps/removedDeps/
  deletedIds/manualPos) neu im Key 'todo-flow:overlays'.
- Demo-/Seed-Hash (#demo=/#seed=) sind Vorschau-Modi ohne Persistenz-Lese
  und -Schreib; Priorität beim Start: Demo > Seed > Persistenz > Testdaten.
- __setTodos und DemoBar-Reset rufen window.__resetOverlays (registriert von
  TodoFlowGraph). Der Reset läuft IM Polling-Tick vor setTodos, damit React
  batched und kein Zwischen-Layout mit altem todos + leeren Overlays entsteht
  (verursachte einen fuzz-Wait-Timeout — behoben).
- Firefox-Runner: load() leert 'todo-flow:overlays' vor dem Navigate, damit
  Overlays des Vortests nicht ins neue Szenario wandern.
- P1-Tests in run.mjs: Chromium voller Roundtrip (Edge-Klick + ×-Button +
  echtes Drag -> Reload -> Stand inkl. manueller Position); Firefox Lade-Pfad
  (Overlays via localStorage geseedet — Marionette-UI-Actions kommen nicht
  reliably in React an).
- repro.mjs fuzz: WAIT-TIMEOUT wird jetzt mit Diagnose (nodes/edges/Nonces/
  Overlays) als Failure vermerkt statt den ganzen Lauf abzubrechen.

## 14. UX-Polish & Drag-Präzision (Roadmap Punkt 9, erledigt)

- Tags: --tag-bg/--tag-text/--tag-border in index.css :root referenzieren die
  Theme-Variablen (Light braucht keine Overrides). Lange Tags, Band-/Blackbox-
  Titel und Gruppen-Buttons: max-width + ellipsis.
- .todo-flow-graph ist Flex-Column; ReactFlow (direktes Kind) flex:1 +
  min-height:0 — wichtig bei Gruppen-Leisten-Wrap auf schmalen Viewports.
- Band-Label: Pill mit var(--surface), Ellipsis bei langen Tag-Unionen.
- Blackbox: Plural „1 Karte“/„N Karten gebündelt“.
- **Fluiddrag (korrigiert 2026-12-18)**: RF Controlled-Flow braucht `onNodesChange` —
  Positions-Changes gehen ueber `livePositions` in nodes/edges, `routeLive` routet
  live mit. Am Drag-Stop in `manualPos`, `livePositions` geleert. Die fruehere
  Annahme „RF dragged intern fluessig" war FALSCH — der visuelle Drag war binary.
  Multi-Drag laeuft ueber das `selected`-Flag in den nodes (RF dragged alle
  Selektierten mit); Snap-back revertet alle gezogenen Nodes.
- fuzzdrag (repro.mjs): flowBoxes werden ABSOLUT via getBoundingClientRect +
  Viewport + RF-Container-Offset gelesen (style.transform ist bei Band-
  kindern child-relativ → blocked()-Check sonst inkonsistent). Zusaetzlich
  Dummy-Move (+1px) direkt nach mouse.down, damit RF nicht das erste
  Move-Delta verliert (~5/6-Distanz → Drop auf fremde Box → unloesbarer Fall).
- Visuelle Verifikation: /tmp/ux-shots.mjs (Scratch) erzeugt Screenshots
  Dark/Light/schmal (500px) mit langem Tag-Union-Szenario.
