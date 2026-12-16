// Demo-Szenario-Generator — bewusst Plain JS (kein TS), damit sowohl die App
// (über allowJs) als auch der Node-Testrunner (test/repro.mjs) EXAKT dieselbe
// Logik importieren. So ist jeder Seed (Szenario-Key) 1:1 reproduzierbar.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const DEMO_TODO_COUNT = 20;

const TITLES = [
  'Konzept schreiben', 'Recherche', 'Entwurf', 'Review Runde 1', 'Feedback einarbeiten',
  'Prototyp bauen', 'Testdaten sammeln', 'Unit-Tests', 'Integration', 'Bugfixing',
  'Dokumentation', 'Release Notes', 'Deployment Staging', 'Monitoring einrichten', 'Retro',
  'Design-Abstimmung', 'API definieren', 'Datenbank-Schema', 'Migration', 'Release',
];

// Fixe Basis: 20 Todos ohne deps.
export function baseDemoTodos() {
  return TITLES.map((title, i) => ({
    id: `t${String(i + 1).padStart(2, '0')}`,
    title,
    done: i < 2,
    deps: [],
  }));
}

// Baut die Demo-Todos für einen Seed. deps zeigen nur auf frühere Todos
// (Index < i) — dadurch ist das Szenario garantiert ein DAG (kreisfrei),
// Self-Deps und Dubletten gibt es nicht.
export function buildDemoTodos(seed) {
  const rnd = mulberry32(seed);
  const todos = baseDemoTodos();
  for (let i = 1; i < todos.length; i++) {
    const maxDeps = Math.min(3, i);
    const k = Math.floor(rnd() * (maxDeps + 1));
    const deps = new Set();
    while (deps.size < k) {
      deps.add(todos[Math.floor(rnd() * i)].id);
    }
    todos[i] = { ...todos[i], deps: [...deps] };
  }
  return todos;
}
