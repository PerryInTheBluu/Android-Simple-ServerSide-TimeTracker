// Integrationstest: Phase 1 (Generator) + Phase 2 (Mutationen) zusammen.
// Pipeline: generateTestData → Mutation → App-Load → Rules-Check
//
// Für mehrere Seeds:
//   1. Generator erzeugt Basis-Szenario
//   2. Sequenz von Mutationen wird angewendet
//   3. Nach jeder Mutation: validateMutation (Daten) + App-Load + __violations (Rules)
//
// Usage: node test/integration.e2e.mjs [anzahlSeeds]
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SET_AND_WAIT_SRC } from './shared.mjs';
import { generateTestData } from './generators.mjs';
import {
  addTodo, addTodos, removeTodo, removeTodos,
  compressBand, expandBand, groupSingles,
  validateMutation,
} from './mutations.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5405; // eigener Port
const BASE = `http://127.0.0.1:${PORT}/`;
const cleanEnv = { ...process.env };
delete cleanEnv.LD_LIBRARY_PATH;

async function waitPort(port, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ok = await new Promise((res) => {
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => { s.end(); res(true); });
      s.once('error', () => res(false));
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`port ${port} nicht erreichbar`);
}

// Findet ein Band (Komponente >= 2) in todos
function findBand(todos) {
  const parent = new Map();
  const find = (x) => { let r = parent.get(x) ?? x; if (r === x) return x; r = find(r); parent.set(x, r); return r; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const t of todos) {
    if (!parent.has(t.id)) parent.set(t.id, t.id);
    for (const d of t.deps) { if (!parent.has(d)) parent.set(d, d); union(t.id, d); }
  }
  const comps = new Map();
  for (const t of todos) { const r = find(t.id); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(t.id); }
  return [...comps.values()].find((c) => c.length >= 2) || null;
}

// Findet Single-Notes (Komponente == 1)
function findSingles(todos) {
  const parent = new Map();
  const find = (x) => { let r = parent.get(x) ?? x; if (r === x) return x; r = find(r); parent.set(x, r); return r; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const t of todos) {
    if (!parent.has(t.id)) parent.set(t.id, t.id);
    for (const d of t.deps) { if (!parent.has(d)) parent.set(d, d); union(t.id, d); }
  }
  const comps = new Map();
  for (const t of todos) { const r = find(t.id); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(t.id); }
  return [...comps.values()].filter((c) => c.length === 1).map((c) => c[0]);
}

async function main() {
  const N = parseInt(process.argv[2] || '3', 10);
  console.log(`=== Integrationstest: Generator + Mutationen (${N} Seeds) ===\n`);

  const preview = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT, env: cleanEnv, stdio: 'ignore',
  });
  await waitPort(PORT);

  const puppeteer = (await import('puppeteer-core')).default;
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/chromium',
    headless: true,
    env: cleanEnv,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1400,900'],
  });

  let passed = 0, failed = 0;
  const failures = [];

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
    await page.waitForSelector('.react-flow__node', { timeout: 30000 });

    const exec = (script) =>
      script.startsWith('return ')
        ? page.evaluate(`(async () => { return (${script.slice(7)}); })()`)
        : page.evaluate(`(async () => { ${script} })()`);

    // Lädt Todos in App + prüft Rules
    const loadAndCheckRules = async (todos, label) => {
      const expectNodes = todos.length;
      const expectEdges = todos.reduce((s, t) => s + t.deps.length, 0);
      await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${expectNodes}, ${expectEdges})`);
      const violations = await exec('return (window.__violations || []).map(v => v.rule + ": " + v.detail)');
      return { ok: violations.length === 0, violations };
    };

    const report = (name, ok, detail = '') => {
      if (ok) { passed++; console.log(`  [PASS] ${name}`); }
      else { failed++; console.log(`  [FAIL] ${name}${detail ? ' — ' + detail : ''}`); failures.push({ name, detail }); }
    };

    for (let seedIdx = 0; seedIdx < N; seedIdx++) {
      const seed = 2000 + seedIdx;
      console.log(`\n--- Seed ${seed} ---`);

      // Phase 1: Generator
      let todos = generateTestData({ todoCount: 15, bandPercentage: 0.6, bandCount: 2, seed });
      const genValid = validateMutation(todos);
      report(`Seed ${seed}: Generator valide`, genValid.valid, genValid.errors.join('; '));

      // Basis in App laden
      const baseRules = await loadAndCheckRules(todos, 'base');
      report(`Seed ${seed}: Basis-Layout regelfest`, baseRules.ok, baseRules.violations.slice(0, 2).join('; '));

      // Phase 2: Mutations-Sequenz
      const mutations = [
        { name: 'addTodo', fn: (t) => addTodo(t, `s${seed}_new`, 'Neu') },
        { name: 'addTodos', fn: (t) => addTodos(t, 3, `s${seed}_m`) },
        { name: 'removeTodo', fn: (t) => {
          const victim = t.find((x) => x.deps.length > 0) || t[0];
          return victim ? removeTodo(t, victim.id) : t;
        }},
        { name: 'removeTodos', fn: (t) => removeTodos(t, t.slice(0, 2).map((x) => x.id)) },
        { name: 'compressBand', fn: (t) => {
          const band = findBand(t);
          return band ? compressBand(t, band, band[0]) : t;
        }},
        { name: 'expandBand', fn: (t) => {
          const victim = t.find((x) => x.deps.length > 0) || t[0];
          return victim ? expandBand(t, victim.id) : t;
        }},
        { name: 'groupSingles', fn: (t) => {
          const singles = findSingles(t);
          return singles.length >= 2 ? groupSingles(t, singles.slice(0, 2)) : t;
        }},
      ];

      for (const mut of mutations) {
        const before = todos.length;
        todos = mut.fn(todos);
        const after = todos.length;

        // Daten-Integrität prüfen
        const dataValid = validateMutation(todos);
        report(`Seed ${seed} ${mut.name}: Daten valide (${before}→${after})`,
          dataValid.valid, dataValid.errors.slice(0, 2).join('; '));

        // App-Load + Rules-Check
        const rules = await loadAndCheckRules(todos, mut.name);
        report(`Seed ${seed} ${mut.name}: Rules regelfest`,
          rules.ok, rules.violations.slice(0, 2).join('; '));
      }
    }

    console.log(`\n==== ERGEBNIS: ${passed}/${passed + failed} PASS ====`);
    if (failures.length > 0) {
      console.log('\nFehlgeschlagen:');
      failures.forEach((f) => console.log(`  ${f.name}: ${f.detail}`));
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
    preview.kill('SIGTERM');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
