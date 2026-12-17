import { useEffect, useState } from 'react';
import TodoFlowGraph from './features/todoFlow/TodoFlowGraph';
import DemoBar from './features/todoFlow/DemoBar';
import { testTodos } from './features/todoFlow/testData';
import { buildDemoTodos, baseDemoTodos } from './features/todoFlow/demoScenario';
import type { TodoItem } from './features/todoFlow/types';

function readHashSeed(): number | null {
  const m = /seed=(\d+)/.exec(window.location.hash);
  return m ? parseInt(m[1], 10) : null;
}

// Debug-Demo: `#demo=cross` lädt ein festes, eindeutig benanntes Szenario
// (Alpha..Echo + lange Kante Alpha->Echo, die durch die Mittelspalte läuft).
// `#debug` (oder im Hash enthalten) zeigt auf jeder Karte die Node-ID als Tag.
export function readHashDemo(): TodoItem[] | null {
  if (!/demo=cross/.test(window.location.hash)) return null;
  return [
    { id: 'alpha', title: 'Alpha — Start', done: false, deps: [] },
    { id: 'bravo', title: 'Bravo (braucht Alpha)', done: false, deps: ['alpha'] },
    { id: 'charlie', title: 'Charlie (braucht Bravo)', done: false, deps: ['bravo'] },
    { id: 'delta', title: 'Delta (braucht Alpha)', done: false, deps: ['alpha'] },
    { id: 'echo', title: 'Echo (braucht Alpha, lange Kante)', done: false, deps: ['alpha'] },
  ];
}

export function isDebugHash(): boolean {
  return /debug/.test(window.location.hash);
}

export default function App() {
  const [todos, setTodos] = useState<TodoItem[]>(() => {
    // Priorität: Demo-Hash (#demo=...) > Test-Szenario (localStorage) > Seed-Hash > Testdaten
    const demo = readHashDemo();
    if (demo) return demo;
    try {
      const raw = window.localStorage.getItem('todo-flow:test-todos');
      if (raw) return JSON.parse(raw) as TodoItem[];
    } catch {
      // ignorieren
    }
    const seed = readHashSeed();
    if (seed != null) return buildDemoTodos(seed);
    return testTodos;
  });
  const [seed, setSeed] = useState<number | null>(readHashSeed);
  const [v2, setV2] = useState(false);
  const [dragging, setDragging] = useState(false);
  // B2: Explizite Band-Liste (erlaubt auch leere Bänder; die Todos tragen
  // den Band-Namen im Feld `band`).
  const [bands, setBands] = useState<string[]>([]);

  const assignBand = (todoId: string, band: string | null) => {
    setTodos((ts) => ts.map((t) => (t.id === todoId ? { ...t, band: band ?? undefined } : t)));
  };
  const createBand = (name: string) => {
    setBands((bs) => (bs.includes(name) ? bs : [...bs, name]));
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
      __v2Pending?: boolean;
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
          setTodos(t);
        }
        if (w.__v2Pending !== undefined) {
          const v = w.__v2Pending;
          w.__v2Pending = undefined;
          setV2(v);
        }
      }, 100);
    };
    w.__setTodos = (t: TodoItem[]) => {
      w.__setNonce = (w.__setNonce ?? 0) + 1;
      w.__pendingTodos = t;
      ensureIv();
    };
    w.__setV2 = (v: boolean) => {
      w.__v2Pending = v;
      ensureIv();
    };
    return () => { if (iv != null) clearInterval(iv); };
  }, []);

  const applySeed = (s: number) => {
    setSeed(s);
    setTodos(buildDemoTodos(s));
    window.location.hash = `seed=${s}`;
  };

  const edgeCount = todos.reduce((s, t) => s + t.deps.length, 0);

  return (
    <div className="app">
      <header className="app-header">
        <h1>Todo Flow — Flowchart-Logik</h1>
        <p>Kette A→B→C, Verzweigung A→D, isoliert: E</p>
      </header>
      <DemoBar
        dragging={dragging}
        seed={seed}
        todoCount={todos.length}
        edgeCount={edgeCount}
        v2={v2}
        onToggleV2={() => setV2((v) => !v)}
        onRandom={() => applySeed(Math.floor(Math.random() * 1_000_000_000))}
        onLoadSeed={applySeed}
        onReset={() => {
          setSeed(null);
          setTodos(baseDemoTodos());
          window.location.hash = '';
        }}
      />
      <main className="app-main">
        <TodoFlowGraph todos={todos} draggable={v2} onDraggingChange={setDragging} bands={bands} onAssignBand={assignBand} onCreateBand={createBand} />
      </main>
    </div>
  );
}
