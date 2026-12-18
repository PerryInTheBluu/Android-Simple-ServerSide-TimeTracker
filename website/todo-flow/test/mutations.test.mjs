// Unit-Tests für Mutations-Funktionen (Daten-Integrität, ohne Browser).
// Usage: node test/mutations.test.mjs
import {
  addTodo, addTodos, removeTodo, removeTodos,
  compressBand, expandBand, groupSingles,
  validateMutation,
} from './mutations.mjs';

let passed = 0, failed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  [PASS] ${name}`); }
  else { failed++; console.log(`  [FAIL] ${name}${detail ? ' — ' + detail : ''}`); }
}

console.log('=== Mutation Unit-Tests (Daten-Integrität) ===\n');

// Basis-Szenario: 2 Bänder + 2 Singles
const base = [
  { id: 'a1', title: 'A1', done: true, deps: [], tags: ['Backend'] },
  { id: 'a2', title: 'A2', done: false, deps: ['a1'], tags: ['Backend'] },
  { id: 'a3', title: 'A3', done: false, deps: ['a2'] },
  { id: 'b1', title: 'B1', done: false, deps: [], tags: ['Frontend'] },
  { id: 'b2', title: 'B2', done: false, deps: ['b1'], tags: ['Frontend'] },
  { id: 's1', title: 'Single 1', done: false, deps: [] },
  { id: 's2', title: 'Single 2', done: false, deps: [] },
];

// M1: Todo hinzufügen
{
  const result = addTodo(base, 'new1', 'Neu');
  const v = validateMutation(result);
  check('M1 Todo hinzufügen: valide', v.valid, v.errors.join('; '));
  check('M1 Todo hinzufügen: +1 Todo', result.length === base.length + 1);
  check('M1 Todo hinzufügen: neue Todo ohne deps', result.find((t) => t.id === 'new1')?.deps.length === 0);
}

// M2: Todos hinzufügen (mehrere)
{
  const result = addTodos(base, 3, 'm2_');
  const v = validateMutation(result);
  check('M2 Todos hinzufügen: valide', v.valid, v.errors.join('; '));
  check('M2 Todos hinzufügen: +3 Todos', result.length === base.length + 3);
}

// M3: Todo löschen (einzeln)
{
  const result = removeTodo(base, 'a2');
  const v = validateMutation(result);
  check('M3 Todo löschen: valide', v.valid, v.errors.join('; '));
  check('M3 Todo löschen: -1 Todo', result.length === base.length - 1);
  check('M3 Todo löschen: a3.dep auf a2 entfernt', result.find((t) => t.id === 'a3')?.deps.length === 0);
}

// M4: Todos löschen (mehrere)
{
  const result = removeTodos(base, ['a1', 'a2']);
  const v = validateMutation(result);
  check('M4 Todos löschen: valide', v.valid, v.errors.join('; '));
  check('M4 Todos löschen: -2 Todos', result.length === base.length - 2);
  check('M4 Todos löschen: a3.deps leer', result.find((t) => t.id === 'a3')?.deps.length === 0);
}

// M5: Band komprimieren (a1,a2,a3 → a1)
{
  const result = compressBand(base, ['a1', 'a2', 'a3'], 'a1');
  const v = validateMutation(result);
  check('M5 Band komprimieren: valide', v.valid, v.errors.join('; '));
  check('M5 Band komprimieren: 3→1 Todo', result.length === base.length - 2);
  check('M5 Band komprimieren: a1 bleibt', result.some((t) => t.id === 'a1'));
  check('M5 Band komprimieren: a2/a3 entfernt', !result.some((t) => t.id === 'a2') && !result.some((t) => t.id === 'a3'));
}

// M6: Band aufklappen (a1 → a1_a, a1_b, a1_c)
{
  const result = expandBand(base, 'a1');
  const v = validateMutation(result);
  check('M6 Band aufklappen: valide', v.valid, v.errors.join('; '));
  check('M6 Band aufklappen: +2 Todos', result.length === base.length + 2);
  check('M6 Band aufklappen: a1_a existiert', result.some((t) => t.id === 'a1_a'));
  check('M6 Band aufklappen: a1_b hängt an a1_a', result.find((t) => t.id === 'a1_b')?.deps[0] === 'a1_a');
  check('M6 Band aufklappen: a1_c hängt an a1_b', result.find((t) => t.id === 'a1_c')?.deps[0] === 'a1_b');
  // a2 dependete auf a1 → jetzt auf a1_c
  check('M6 Band aufklappen: a2.dep umgeleitet auf a1_c', result.find((t) => t.id === 'a2')?.deps[0] === 'a1_c');
}

// M7/M8: Band- und Single-Overview (nur Daten-Analyse)
{
  // Bänder identifizieren
  const parent = new Map();
  const find = (x) => { let r = parent.get(x) ?? x; if (r === x) return x; r = find(r); parent.set(x, r); return r; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const t of base) {
    if (!parent.has(t.id)) parent.set(t.id, t.id);
    for (const d of t.deps) { if (!parent.has(d)) parent.set(d, d); union(t.id, d); }
  }
  const comps = new Map();
  for (const t of base) { const r = find(t.id); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(t.id); }
  const bands = [...comps.values()].filter((c) => c.length >= 2);
  const singles = [...comps.values()].filter((c) => c.length === 1).map((c) => c[0]);
  check('M7 Band-Overview: 2 Bänder', bands.length === 2, `got ${bands.length}`);
  check('M8 Single-Overview: 2 Singles', singles.length === 2, `got ${singles.length}`);
}

// M9: Single-Notes gruppieren (s1 + s2)
{
  const result = groupSingles(base, ['s1', 's2']);
  const v = validateMutation(result);
  check('M9 Single-Notes gruppieren: valide', v.valid, v.errors.join('; '));
  check('M9 Single-Notes gruppieren: s2 hängt an s1', result.find((t) => t.id === 's2')?.deps[0] === 's1');
  // Jetzt ist {s1, s2} ein Band → Tags auf s1/s2 wären ok, aber sie haben keine Tags
}

console.log(`\n==== ERGEBNIS: ${passed}/${passed + failed} PASS ====`);
if (failed > 0) process.exit(1);
