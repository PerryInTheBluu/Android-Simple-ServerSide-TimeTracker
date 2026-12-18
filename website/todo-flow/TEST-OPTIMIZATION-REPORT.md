# Endreport: Test-Optimierung + ELK-Layout-Analyse

**Branch:** `feat/test-optimization`
**Für:** Parallele Feature-Session (Band-Komprimierung)
**Datum:** 2026-12-18

---

## 1. Was wurde umgesetzt

### Phase 1: Test-Daten-Generator
- `test/generators.mjs` — konfigurierbare Testdaten (1-100 Todos, 30-90% Bands)
- `test/generators.test.mjs` — 15/15 Unit-Tests

### Phase 2: Daten-Mutationen
- `test/mutations.mjs` — addTodo, removeTodo, compressBand, expandBand, groupSingles
- `test/mutations.test.mjs` — 25/25 Unit-Tests
- Bugfix: `sanitizeTags()` entfernt Tags von Single-Notes

### Phase 3a: Parallele Testausführung
- `test/parallel.mjs` — N Chromium-Instanzen parallel
- `run.mjs` — Chromium+Firefox via Promise.all
- Speedup: linear (2x bei 2 Workern, 4x bei 4 Workern)

### Phase 3b: Ressourcen-Analyse
- `test/resources.mjs` — CPU/Memory/Load Monitoring
- Auto-Worker-Empfehlung + `--max-workers` Flag

### Phase 3c: Optimierte Helfer
- `test/wait-helper.mjs` — MutationObserver statt Polling
- `test/checker.mjs` — CHECK_SRC als separates Modul

### Phase 3d: JSON-Report
- `test/report.mjs` — TestReport-Klasse (JSON, Filter, Zeitmessung)
- `test/report.test.mjs` — 26/26 Unit-Tests

### Layout-Repro-Test
- `test/layout-repro.mjs` — dokumentierte ELK-Layout-Reproduktionen

---

## 2. ELK-Layout-Probleme: Analyse

### Symptom

Bei dichten Graphen (DAGs, bipartite) treten `hop-bei-kreuzung` Violations auf:

```
hop-bei-kreuzung: r1->r2 x r3->r4 bei 904,1085
```

### Ursache (NICHT ELK selbst)

Das Problem liegt in der **Hop-Berechnung und dem Rendering**, nicht in ELK:

**ELK routet korrekt** — Kanten kreuzen sich wie erwartet.
**Der Hop-Renderer versagt** — Kreuzungen bekommen keine Hop-Bögen.

### Konkrete Bugs

#### `hops.ts` (Hop-Berechnung)

| # | Code | Problem |
|---|---|---|
| 1 | `if (segLen < 2 * HOP_RADIUS + 4) continue;` (Zeile 88) | Segmente < 20px bekommen KEINEN Hop |
| 2 | `t = Math.max(HOP_RADIUS + 2, Math.min(segLen - HOP_RADIUS - 2, ...))` (Zeile 92) | Hop wird vom Kreuzungspunkt weggeclampt auf Segment |

#### `CustomEdge.tsx` (Hop-Rendering)

| # | Code | Problem |
|---|---|---|
| 3 | `onSeg()` Filter in `buildPath()` | Hop-Punkte auf Bends (Ecken) werden nicht gefiltert/gezeichnet |

### Test-Ergebnisse

| Struktur | Ergebnis | Grund |
|---|---|---|
| Dichte DAGs (50 Nodes, 130 Kanten) | FAIL | Kurze Segmente + Kreuzungen an Bends |
| Bipartite (K5,5, K7,7) | FAIL | Viele Kreuzungen, kurze Segmente |
| Stern (1→40 Ziele) | PASS | Keine Kreuzungen zwischen Ketten |
| Extreme (100-150 Todos, Ketten) | PASS | Ketten-Struktur, wenig Kreuzungen |
| Ketten mit Quer-deps | PASS | Max. 1 dep pro Node |

**Fazit:** ELK scheitert an **hoher Kanten-Dichte** (viele Kreuzungen pro Node), nicht an Größe.

---

## 3. Konsequenzen für die parallele Feature-Session

### Wenn das Band-Feature das Layout ändert

Das Band-Komprimierungs-Feature (BlackboxNode, collapsed bands) verändert das Layout:
- Komprimierte Bands werden zu einzelnen Boxen
- Direkte Verbindungen Start→End bleiben sichtbar
- Das kann die Kanten-Dichte erhöhen oder verringern

**Wichtig:** Wenn das Band-Feature das Layout ändert, können neue `hop-bei-kreuzung` Violations entstehen ODER bestehende behoben werden. Die Layout-Repro-Tests (`test/layout-repro.mjs`) sollten nach dem Merge erneut laufen.

### Mögliche Optionen für den Hop-Bug

#### Option A: Hop-Logik in `hops.ts` fixen

1. **Kürzere Segmente zulassen**: HOP_RADIUS reduzieren oder adaptive Strategie
   ```typescript
   // Aktuell: if (segLen < 2 * HOP_RADIUS + 4) continue;
   // Besser: Dynamischer Radius basierend auf segLen
   const effectiveRadius = Math.min(HOP_RADIUS, segLen / 4);
   if (segLen < 2 * effectiveRadius + 2) continue;
   ```

2. **Hop-Clamping verbessern**: Hop nicht weiter als nötig vom Kreuzungspunkt entfernen
   ```typescript
   // Aktuell clamt auf [r+2, segLen-r-2]
   // Besser: Nur clamen wenn wirklich nötig (z.B. am Segmentende)
   ```

#### Option B: Hop-Rendering in `CustomEdge.tsx` fixen

1. **Hops auf Bends rendern**: `onSeg()` Filter erweitern um Bend-Punkte
2. **Alternative Hop-Darstellung**: Bei zu kurzen Segmenten andere Visualisierung (z.B. Punkt statt Bogen)

#### Option C: Layout-Anpassung

1. **ELK-Parameter tunen**: Weniger Kreuzungen durch besseres Routing
2. **Band-Layout anpassen**: Komprimierte Bands so platzieren dass weniger Kreuzungen entstehen

---

## 4. Was der andere Agent wissen sollte

### Aktueller Stand

- Alle Test-Dateien sind auf `feat/test-optimization` committet
- `test/layout-repro.mjs` kann ELK-Probleme reproduzierbar machen
- Die Band-Feature-Änderungen wurden in `feat/test-optimization` übernommen (Commit `4454058de`)

### Empfohlene nächste Schritte

1. **Layout-Repro-Tests nach Band-Feature-Merge laufen lassen**:
   ```bash
   node test/layout-repro.mjs all
   ```

2. **Hop-Bug priorisieren**: Die `hop-bei-kreuzung` Violations blockieren dichte Graphen

3. **Band-Feature mit Layout-Repro-Tests verifizieren**: Prüfen ob komprimierte Bands neue Layout-Probleme verursachen

### Relevante Dateien

| Datei | Zweck |
|---|---|
| `src/features/todoFlow/hops.ts` | Hop-Berechnung (Bug 1+2) |
| `src/features/todoFlow/CustomEdge.tsx` | Hop-Rendering (Bug 3) |
| `src/features/todoFlow/rules.ts` | Rules-Engine (hop-bei-kreuzung Rule) |
| `test/layout-repro.mjs` | Layout-Reproduktionen |
| `test/checker.mjs` | Geometrie-Checker |

---

## 5. Test-Usage für den anderen Agenten

```bash
# Layout-Probleme reproduzierbar machen
node test/layout-repro.mjs dag         # Dichte DAGs (FAIL expected)
node test/layout-repro.mjs bipartite   # Bipartit (FAIL expected)
node test/layout-repro.mjs star        # Stern (PASS expected)
node test/layout-repro.mjs chain       # Ketten (PASS expected)
node test/layout-repro.mjs all         # Alle Kategorien

# Gesamttest alle Phasen
node test/full-test.mjs 0 3            # Auto-Worker

# JSON-Report
node test/full-test.mjs 2 3 --json
```
