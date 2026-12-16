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

export default function App() {
  const [todos, setTodos] = useState<TodoItem[]>(() => {
    // Priorität: Test-Szenario (localStorage) > Demo-Seed (URL-Hash) > Testdaten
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
    w.__setTodos = (t: TodoItem[]) => {
      w.__setNonce = (w.__setNonce ?? 0) + 1;
      w.__pendingTodos = t;
    };
    w.__setV2 = (v: boolean) => {
      w.__v2Pending = v;
    };
    const iv = setInterval(() => {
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
    return () => clearInterval(iv);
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
        <TodoFlowGraph todos={todos} draggable={v2} />
      </main>
    </div>
  );
}
