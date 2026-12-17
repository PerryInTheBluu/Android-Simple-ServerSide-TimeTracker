// Unit-Tests für den Test-Daten-Generator.
// Usage: node test/generators.test.mjs
import { generateTestData, generateTestSuite, validateTestData } from './generators.mjs';

let passed = 0;
let failed = 0;

function check(name, condition, detail = '') {
  if (condition) {
    passed++;
    console.log(`  [PASS] ${name}`);
  } else {
    failed++;
    console.log(`  [FAIL] ${name}${detail ? ' — ' + detail : ''}`);
  }
}

console.log('=== Generator Unit-Tests ===\n');

// T1: Grundlegende Parameter
{
  const todos = generateTestData({ todoCount: 50, seed: 1 });
  check('T1.1 Genau 50 Todos', todos.length === 50, `got ${todos.length}`);
  const ids = new Set(todos.map((t) => t.id));
  check('T1.2 Eindeutige IDs', ids.size === 50, `got ${ids.size}`);
}

// T2: Band-Anteil
{
  const todos = generateTestData({ todoCount: 100, bandPercentage: 0.8, seed: 2 });
  // Zählen wie viele Todos deps haben (Band-Mitglieder mit dep)
  const withDeps = todos.filter((t) => t.deps.length > 0).length;
  // Plus die erstenTodos der Ketten (die keine dep haben aber im Band sind)
  // Besser: Union-Find um Komponenten zu zählen
  const v = validateTestData(todos);
  check('T2.1 Valide Daten', v.valid, v.errors.join('; '));
  // Mind. 80 Todos sollten in Bändern sein (mit oder ohne dep)
  // Wir prüfen: Todos mit Tags ODER Todos die dep haben ODER Todos auf die eine dep zeigt
  const depTargets = new Set(todos.flatMap((t) => t.deps));
  const inBands = todos.filter((t) => t.deps.length > 0 || depTargets.has(t.id) || (t.tags && t.tags.length > 0));
  check('T2.2 ~80% in Bändern', inBands.length >= 70, `got ${inBands.length}/100`);
}

// T3: Max. 1 dep pro Todo
{
  const todos = generateTestData({ todoCount: 100, seed: 3 });
  const maxDeps = Math.max(...todos.map((t) => t.deps.length));
  check('T3.1 Max. 1 dep pro Todo', maxDeps <= 1, `got ${maxDeps}`);
}

// T4: Tags nur in Bändern
{
  const todos = generateTestData({ todoCount: 50, bandPercentage: 0.9, seed: 4 });
  const v = validateTestData(todos);
  check('T4.1 Tags-nur-in-Bändern Regel', v.valid, v.errors.join('; '));
  const taggedTodos = todos.filter((t) => t.tags && t.tags.length > 0);
  check('T4.2 Es gibt getaggte Todos', taggedTodos.length > 0, 'keine Tags gefunden');
}

// T5: Reproduzierbarkeit
{
  const a = generateTestData({ todoCount: 30, seed: 99 });
  const b = generateTestData({ todoCount: 30, seed: 99 });
  check('T5.1 Gleicher Seed → gleiche Daten', JSON.stringify(a) === JSON.stringify(b));
  const c = generateTestData({ todoCount: 30, seed: 100 });
  check('T5.2 Anderer Seed → andere Daten', JSON.stringify(a) !== JSON.stringify(c));
}

// T6: Edge-Cases
{
  const empty = generateTestData({ todoCount: 1, bandPercentage: 0, seed: 5 });
  check('T6.1 1 Todo, 0% Bands', empty.length === 1 && empty[0].deps.length === 0);

  const allBands = generateTestData({ todoCount: 10, bandPercentage: 1.0, bandCount: 1, seed: 6 });
  const v = validateTestData(allBands);
  check('T6.2 100% Bands valide', v.valid, v.errors.join('; '));
}

// T7: generateTestSuite
{
  const suite = generateTestSuite({ count: 5, todoCount: 20, seed: 10 });
  check('T7.1 5 Szenarien', suite.length === 5, `got ${suite.length}`);
  check('T7.2 Verschiedene Seeds', new Set(suite.map((s) => s.seed)).size === 5);
  const allValid = suite.every((s) => validateTestData(s.todos).valid);
  check('T7.3 Alle valide', allValid);
}

// T8: Band-Anzahl respects limit
{
  const todos = generateTestData({ todoCount: 100, bandPercentage: 0.9, bandCount: 3, seed: 7 });
  // Zähle Bänder via Union-Find
  const parent = new Map();
  const find = (x) => {
    let r = parent.get(x) ?? x;
    if (r === x) return x;
    r = find(r); parent.set(x, r); return r;
  };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const t of todos) {
    if (!parent.has(t.id)) parent.set(t.id, t.id);
    for (const d of t.deps) { if (!parent.has(d)) parent.set(d, d); union(t.id, d); }
  }
  const comps = new Map();
  for (const t of todos) { const r = find(t.id); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(t.id); }
  const bands = [...comps.values()].filter((c) => c.length >= 2);
  check('T8.1 Max. 3 Bänder', bands.length <= 3, `got ${bands.length}`);
}

console.log(`\n==== ERGEBNIS: ${passed}/${passed + failed} PASS ====`);
if (failed > 0) process.exit(1);
