import { useEffect, useRef, useState } from 'react';
import TodoFlowGraph from './features/todoFlow/TodoFlowGraph';
import DemoBar from './features/todoFlow/DemoBar';
import SeriesModal, { type SeriesConfig } from './features/todoFlow/SeriesModal';
import { testTodos } from './features/todoFlow/testData';
import { buildDemoTodos, baseDemoTodos } from './features/todoFlow/demoScenario';
import type { TodoItem } from './features/todoFlow/types';
import { useTheme, setTheme } from './features/todoFlow/theme';
import { loadTodos, saveTodos } from './features/todoFlow/persistence';
import { buildVersionLine, copyVersionLine, setVersionLinePref, useVersionLinePref, type StandInfo } from './features/todoFlow/versionLine';

function readHashSeed(): number | null {
  const m = /seed=(\d+)/.exec(window.location.hash);
  return m ? parseInt(m[1], 10) : null;
}

// Debug-Demo: `#demo=cross` lädt ein festes, eindeutig benanntes Szenario
// (Alpha..Echo + lange Kante Alpha->Echo, die durch die Mittelspalte läuft).
// Alle fünf hängen zusammen -> ein Band; die Tags zeigen die Band-Tags.
// `#debug` (oder im Hash enthalten) zeigt auf jeder Karte die Node-ID als Tag.
export function readHashDemo(): TodoItem[] | null {
  if (!/demo=cross/.test(window.location.hash)) return null;
  return [
    { id: 'alpha', title: 'Alpha — Start', done: false, deps: [], tags: ['Vorlesung'] },
    { id: 'bravo', title: 'Bravo (braucht Alpha)', done: false, deps: ['alpha'], tags: ['Übung'] },
    { id: 'charlie', title: 'Charlie (braucht Bravo)', done: false, deps: ['bravo'] },
    { id: 'delta', title: 'Delta (braucht Alpha)', done: false, deps: ['alpha'], tags: ['Übung', 'Klausur'] },
    { id: 'echo', title: 'Echo (braucht Alpha, lange Kante)', done: false, deps: ['alpha'], tags: ['Klausur'] },
  ];
}

export function isDebugHash(): boolean {
  return /debug/.test(window.location.hash);
}

export default function App() {
  const [todos, setTodos] = useState<TodoItem[]>(() => {
    // Priorität: Demo-Hash (#demo=...) > Seed-Hash (#seed=...) > Persistenz
    // (localStorage) > Testdaten. Demo-/Seed-Modi sind Vorschau und laden
    // bewusst nicht den persistenten Stand.
    const demo = readHashDemo();
    if (demo) return demo;
    const seed = readHashSeed();
    if (seed != null) return buildDemoTodos(seed);
    const stored = loadTodos();
    if (stored) return stored;
    return testTodos;
  });
  // Roadmap Punkt 8: Todos (inkl. deps/Tags) bei jeder Änderung persistieren.
  useEffect(() => { saveTodos(todos); }, [todos]);
  const [seed, setSeed] = useState<number | null>(readHashSeed);
  const [dragging, setDragging] = useState(false);
  const [seriesOpen, setSeriesOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const graphControlsRef = useRef<{ undo: () => void; redo: () => void } | null>(null);
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const theme = useTheme();
  // Coordinator-Präferenz: kopierbare Versionszeile (globale Präferenz,
  // persistiert unter todo-flow:version-line, Default an).
  const versionLineOn = useVersionLinePref();
  const [stand, setStand] = useState<StandInfo | null>(null);
  const [versionCopied, setVersionCopied] = useState(false);
  // Stand-Endpoint nur auf vite dev/preview verfuegbar (wie Stand-Badge im Graph).
  useEffect(() => {
    let cancelled = false;
    fetch('/__stand.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (!cancelled) setStand(d); })
      .catch(() => { /* static-server: kein Stand-Endpoint */ });
    return () => { cancelled = true; };
  }, []);
  const versionLine = buildVersionLine(stand);
  const onCopyVersionLine = async () => {
    if (await copyVersionLine(versionLine)) {
      setVersionCopied(true);
      setTimeout(() => setVersionCopied(false), 1500);
    }
  };
  // Tags einer Notiz setzen (Band-Zugehörigkeit ergibt sich aus den deps).
  const setTags = (todoId: string, tags: string[]) => {
    setTodos((ts) => ts.map((t) => (t.id === todoId ? { ...t, tags } : t)));
  };

  // B3: Serie anlegen (Bulk-Create). Erzeugt n Todos aus einer Vorlage,
  // optional als Kette (jedes hängt vom vorherigen ab) oder unabhängig.
  const createSeries = (config: SeriesConfig) => {
    const newTodos: TodoItem[] = [];
    const count = Math.floor((config.to - config.from) / config.step) + 1;
    let prevId: string | null = null;
    for (let i = 0; i < count; i++) {
      const n = config.from + i * config.step;
      const id = `series-${Date.now()}-${i}`;
      const deps = config.chain && prevId ? [prevId] : [];
      newTodos.push({
        id,
        title: config.titleTemplate.replace('{n}', String(n)),
        done: false,
        deps,
        tags: config.tags && config.tags.length > 0 ? [...config.tags] : undefined,
        deadline: config.deadline,
      });
      prevId = id;
    }
    setTodos((ts) => [...ts, ...newTodos]);
  };

  // Test-Hook: erlaubt Headless-Tests, die Todo-Liste zur Laufzeit zu wechseln.
  // Polling statt direktem Setter-Aufruf, damit es auch in Firefox/Marionette
  // zuverlässig ankommt (synthetische Events erreichen React dort nicht).
  useEffect(() => {
    const w = window as unknown as {
      __setTodos: (t: TodoItem[]) => void;
      __pendingTodos?: TodoItem[];
      __lastTodos?: TodoItem[];
      __setNonce?: number;
      __setV2: (v: boolean) => void;
      __resetOverlays?: () => void;
    };
    // Akku: Polling-Intervall erst starten, wenn ein Test-Hook wirklich
    // aufgerufen wurde (lazy) — im Idle-Betrieb laeuft kein Timer.
    let iv: ReturnType<typeof setInterval> | null = null;
    const ensureIv = () => {
      if (iv != null) return;
      iv = setInterval(() => {
        if (w.__pendingTodos) {
          const t = w.__pendingTodos;
          w.__pendingTodos = undefined;
          w.__lastTodos = t;
          // Overlays-Reset im selben Tick wie setTodos: React batched beide
          // Updates, es entsteht nur EIN Layout mit dem definierten Stand —
          // kein Zwischen-Layout mit altem todos-Stand + geleerten Overlays.
          w.__resetOverlays?.();
          setTodos(t);
        }
      }, 100);
    };
    w.__setTodos = (t: TodoItem[]) => {
      w.__setNonce = (w.__setNonce ?? 0) + 1;
      w.__pendingTodos = t;
      // Overlays-Reset (definierter Test-Stand) erfolgt im Polling-Tick
      // zusammen mit setTodos, damit die Updates gebatcht werden.
      ensureIv();
    };
    // Ziehen ist dauerhaft aktiv; der Hook bleibt nur fuer alte Tests.
    w.__setV2 = () => {};
    return () => { if (iv != null) clearInterval(iv); };
  }, []);

  const applySeed = (s: number) => {
    setSeed(s);
    setTodos(buildDemoTodos(s));
    window.location.hash = `seed=${s}`;
  };

  const edgeCount = todos.reduce((s, t) => s + t.deps.length, 0);

  // B6: Suche — filtert/highlightet Todos nach Titel.
  const handleSearch = (query: string) => {
    setSearchQuery(query);
  };
  // Treffer-Anzahl für DemoBar-Anzeige.
  const searchResultCount = searchQuery.trim()
    ? todos.filter((t) => t.title.toLowerCase().includes(searchQuery.trim().toLowerCase())).length
    : null;

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-header-title">
          <h1>Todo Flow — Flowchart-Logik</h1>
          <p>Kette A→B→C, Verzweigung A→D, isoliert: E</p>
          {versionLineOn && (
            <button
              className="version-line"
              onClick={onCopyVersionLine}
              title="Versionszeile kopieren — globale Präferenz todo-flow:version-line"
            >
              {versionCopied ? 'kopiert!' : versionLine}
            </button>
          )}
        </div>
        <div className="app-header-actions">
          <button
            className="icon-btn"
            onClick={() => setVersionLinePref(!versionLineOn)}
            title="Globale Präferenz: kopierbare Versionszeile ein/aus"
            aria-label="Versionszeile umschalten"
          >
            {versionLineOn ? 'V an' : 'V aus'}
          </button>
          <button
            className="icon-btn"
            onClick={() => graphControlsRef.current?.undo()}
            disabled={!historyState.canUndo}
            title="Undo (Strg+Z)"
            aria-label="Undo"
          >
            ↶
          </button>
          <button
            className="icon-btn"
            onClick={() => graphControlsRef.current?.redo()}
            disabled={!historyState.canRedo}
            title="Redo (Strg+Shift+Z)"
            aria-label="Redo"
          >
            ↷
          </button>
        </div>
      </header>
      <DemoBar
        dragging={dragging}
        seed={seed}
        todoCount={todos.length}
        edgeCount={edgeCount}
        theme={theme}
        onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
        onRandom={() => applySeed(Math.floor(Math.random() * 1_000_000_000))}
        onLoadSeed={applySeed}
        onReset={() => {
          setSeed(null);
          setTodos(baseDemoTodos());
          // Reset setzt auch die Graph-Overlays zurueck (Löschungen,
          // dep-Aenderungen, manuelle Positionen).
          (window as unknown as { __resetOverlays?: () => void }).__resetOverlays?.();
          window.location.hash = '';
        }}
        onAddSeries={() => setSeriesOpen(true)}
        onSearch={handleSearch}
        searchResultCount={searchResultCount}
      />
      <main className="app-main">
        <TodoFlowGraph
          todos={todos}
          draggable
          onDraggingChange={setDragging}
          onSetTags={setTags}
          controlsRef={graphControlsRef}
          onHistoryChange={setHistoryState}
          searchQuery={searchQuery}
        />
      </main>
      <SeriesModal
        open={seriesOpen}
        onClose={() => setSeriesOpen(false)}
        onCreate={createSeries}
      />
    </div>
  );
}
