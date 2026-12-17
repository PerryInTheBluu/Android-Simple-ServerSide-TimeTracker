// Test-Daten-Generator für Todo-Flow.
// Erzeugt konfigurierbare, reproduzierbare Test-Szenarien:
//   - 1-100 Todos
//   - 30-90% der Todos in 1-15 Bändern (Zusammenhangskomponenten >= 2)
//   - Jede Todo hat max. 1 eingehende dep (Ketten-Struktur)
//   - Tags werden Band-Mitgliedern zugewiesen
//   - Reproduzierbar via Seed (mulberry32 PRNG)
//
// Usage:
//   import { generateTestData } from './generators.mjs';
//   const todos = generateTestData({ todoCount: 50, bandPercentage: 0.6, bandCount: 5, seed: 42 });

// --- PRNG (mulberry32, identisch zu shared.mjs) ---
function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Tag-Pool für Bänder ---
const TAG_POOL = [
  'Backend', 'Frontend', 'Design', 'Database', 'API',
  'Testing', 'DevOps', 'Security', 'UI', 'UX',
  'Refactoring', 'Documentation', 'Performance', 'Bugfix',
];

/**
 * Generiert ein Test-Szenario mit Todos, deps und Tags.
 *
 * @param {object} opts
 * @param {number} opts.todoCount     Anzahl Todos (1-100, Default: 50)
 * @param {number} opts.bandPercentage Anteil der Todos in Bändern, 0-1 (Default: 0.6 = 60%)
 * @param {number} opts.bandCount     Max. Anzahl Bänder (1-15, Default: 5)
 * @param {number} opts.seed          PRNG-Seed für Reproduzierbarkeit (Default: 42)
 * @returns {Array<{id:string,title:string,done:boolean,deps:string[],tags?:string[]}>}
 */
export function generateTestData(opts = {}) {
  const {
    todoCount = 50,
    bandPercentage = 0.6,
    bandCount = 5,
    seed = 42,
  } = opts;

  // Validierung
  const n = Math.max(1, Math.min(100, todoCount));
  const bandPct = Math.max(0, Math.min(1, bandPercentage));
  const maxBands = Math.max(1, Math.min(15, bandCount));
  const rnd = mulberry32(seed);

  // 1. Todos generieren
  const todos = [];
  for (let i = 0; i < n; i++) {
    todos.push({
      id: `t${String(i).padStart(3, '0')}`,
      title: `Todo ${i}`,
      done: rnd() < 0.3, // 30% erledigt
      deps: [],
    });
  }

  // 2. Band-Mitglieder bestimmen
  const bandMemberCount = Math.round(n * bandPct);
  // Ein Band braucht >= 2 Mitglieder → max. floor(bandMemberCount / 2) Bänder
  const effectiveMaxBands = Math.max(1, Math.min(maxBands, Math.floor(bandMemberCount / 2)));
  // Zufällige Band-Anzahl zwischen 1 und effectiveMaxBands
  const numBands = bandMemberCount >= 2
    ? 1 + Math.floor(rnd() * effectiveMaxBands)
    : 0;

  if (numBands === 0 || bandMemberCount < 2) {
    // Keine Bänder: alle Singles, keine deps, keine Tags
    return todos;
  }

  // 3. Band-Mitglieder zufällig auswählen
  const indices = [...Array(n).keys()];
  // Fisher-Yates Shuffle
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  const bandMemberIndices = indices.slice(0, bandMemberCount).sort((a, b) => a - b);
  const singleIndices = indices.slice(bandMemberCount).sort((a, b) => a - b);

  // 4. Band-Mitglieder auf numBands Bänder aufteilen
  // Jeder Band braucht >= 2 Mitglieder
  const bands = [];
  const membersPerBand = Math.floor(bandMemberCount / numBands);
  const remainder = bandMemberCount % numBands;
  let offset = 0;
  for (let b = 0; b < numBands; b++) {
    const size = membersPerBand + (b < remainder ? 1 : 0);
    if (size >= 2) {
      bands.push(bandMemberIndices.slice(offset, offset + size));
      offset += size;
    }
  }
  // Falls durch Rundung Mitglieder übrig bleiben, zum letzten Band hinzufügen
  while (offset < bandMemberIndices.length && bands.length > 0) {
    bands[bands.length - 1].push(bandMemberIndices[offset]);
    offset++;
  }

  // 5. Innerhalb jedes Bands: Kette bilden (jedes Todo hat dep auf vorheriges)
  for (const band of bands) {
    for (let i = 1; i < band.length; i++) {
      const prevId = todos[band[i - 1]].id;
      todos[band[i]].deps = [prevId];
    }
  }

  // 6. Tags: Jedem Band 1-3 zufällige Tags zuweisen, an zufällige Mitglieder
  const usedTags = new Set();
  for (const band of bands) {
    const numTags = 1 + Math.floor(rnd() * 3); // 1-3 Tags pro Band
    const bandTags = [];
    while (bandTags.length < numTags) {
      const tag = TAG_POOL[Math.floor(rnd() * TAG_POOL.length)];
      if (!bandTags.includes(tag)) bandTags.push(tag);
    }
    // Tags an zufällige Mitglieder des Bands verteilen
    for (const tag of bandTags) {
      const memberIdx = band[Math.floor(rnd() * band.length)];
      const todo = todos[memberIdx];
      if (!todo.tags) todo.tags = [];
      if (!todo.tags.includes(tag)) todo.tags.push(tag);
    }
  }

  return todos;
}

/**
 * Generiert mehrere Test-Szenarien mit verschiedenen Seeds.
 * @param {object} opts - gleiche Parameter wie generateTestData
 * @param {number} opts.count - Anzahl Szenarien (Default: 10)
 * @returns {Array<{seed:number, todos:Array}>}
 */
export function generateTestSuite(opts = {}) {
  const { count = 10, ...rest } = opts;
  const suite = [];
  for (let i = 0; i < count; i++) {
    const seed = (rest.seed ?? 42) + i;
    suite.push({ seed, todos: generateTestData({ ...rest, seed }) });
  }
  return suite;
}

/**
 * Validiert ein generiertes Szenario gegen die Band-Regeln.
 * @param {Array} todos
 * @returns {{valid:boolean, errors:string[]}}
 */
export function validateTestData(todos) {
  const errors = [];
  const ids = new Set(todos.map((t) => t.id));

  // Union-Find für Zusammenhangskomponenten
  const parent = new Map();
  const find = (x) => {
    let r = parent.get(x) ?? x;
    if (r === x) return x;
    r = find(r);
    parent.set(x, r);
    return r;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  for (const t of todos) {
    if (!parent.has(t.id)) parent.set(t.id, t.id);
    for (const d of t.deps) {
      if (!ids.has(d)) {
        errors.push(`Todo ${t.id} hat ungültige dep ${d}`);
        continue;
      }
      if (!parent.has(d)) parent.set(d, d);
      union(t.id, d);
    }
  }

  const groups = new Map();
  for (const t of todos) {
    const r = find(t.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(t.id);
  }

  // Jedes Tag muss in einem Band (Komponente >= 2) liegen
  for (const t of todos) {
    if (t.tags && t.tags.length > 0) {
      const comp = groups.get(find(t.id));
      if (comp.length < 2) {
        errors.push(`Todo ${t.id} hat Tags [${t.tags.join(',')}] aber ist Single-Note (Regel: tags-nur-in-baendern)`);
      }
    }
  }

  // Max. 1 dep pro Todo (Ketten-Struktur)
  for (const t of todos) {
    if (t.deps.length > 1) {
      errors.push(`Todo ${t.id} hat ${t.deps.length} deps (erwartet max. 1)`);
    }
  }

  return { valid: errors.length === 0, errors };
}
