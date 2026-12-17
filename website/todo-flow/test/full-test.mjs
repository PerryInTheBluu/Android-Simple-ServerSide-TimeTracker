// Gesamttest: Alle Phasen (1, 2, 3a-d) kombiniert.
// Testet den kompletten Pipeline:
//   Phase 1: Generator (generators.mjs) — Daten-Generierung
//   Phase 2: Mutationen (mutations.mjs) — Daten-Änderungen
//   Phase 3a: Parallele Worker — N Chromium-Instanzen
//   Phase 3b: Ressourcen-Analyse — Auto-Empfehlung + Report
//   Phase 3c: Optimierte Helfer — MutationObserver + checker.mjs
//   Phase 3d: JSON-Report — Zeitmessung + Filter
//
// Usage:
//   node test/full-test.mjs [workerCount] [seedsPerWorker] [--json]
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SET_AND_WAIT_SRC } from './wait-helper.mjs';
import { CHECK_SRC } from './checker.mjs';
import { generateTestData, validateTestData } from './generators.mjs';
import { addTodo, addTodos, removeTodo, compressBand, expandBand, groupSingles, validateMutation } from './mutations.mjs';
import { TestReport } from './report.mjs';
import { getSystemStats, recommendWorkers, formatStats } from './resources.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_PORT = 5430;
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

// Findet ein Band (Komponente >= 2)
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

// Findet Single-Notes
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

// Ein Worker: Testet Phase 1+2 (Generator + Mutation) + Phase 3c (Helfer) + Phase 3d (Report)
async function runWorker(workerId, port, seeds, jsonOutput) {
  const label = `W${workerId}`;
  const base = `http://127.0.0.1:${port}/`;
  const report = new TestReport();

  const preview = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], {
    cwd: ROOT, env: cleanEnv, stdio: 'ignore',
  });
  await waitPort(port);

  const puppeteer = (await import('puppeteer-core')).default;
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/chromium',
    headless: true,
    env: cleanEnv,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1400,900'],
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.goto(base, { waitUntil: 'networkidle0', timeout: 60000 });
    await page.waitForSelector('.react-flow__node', { timeout: 30000 });

    const exec = (script) =>
      script.startsWith('return ')
        ? page.evaluate(`(async () => { return (${script.slice(7)}); })()`)
        : page.evaluate(`(async () => { ${script} })()`);

    // Hilfsfunktion: Todos laden + Rules-Check
    async function loadAndCheck(name, todos, category) {
      const t0 = Date.now();
      const n = todos.length;
      const e = todos.reduce((s, t) => s + t.deps.length, 0);
      await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${n}, ${e})`);
      await new Promise(r => setTimeout(r, 200));
      const violations = await exec('return (window.__violations || []).map(v => v.rule + ": " + v.detail)');
      const geo = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: n, expectEdges: e })})`);
      const durationMs = Date.now() - t0;
      const hasIssues = violations.length > 0 || geo.failures.length > 0;
      report.addResult({
        browser: `chromium-${label}`,
        name,
        ok: !hasIssues,
        durationMs,
        failures: [...violations, ...geo.failures],
        metrics: { nodes: n, edges: e },
        category,
      });
      return !hasIssues;
    }

    for (let i = 0; i < seeds.length; i++) {
      const seed = seeds[i];

      // Phase 1: Generator
      const cfg = i % 3 === 0
        ? { todoCount: 10, bandPercentage: 0.3, bandCount: 2 }
        : i % 3 === 1
          ? { todoCount: 30, bandPercentage: 0.6, bandCount: 5 }
          : { todoCount: 60, bandPercentage: 0.8, bandCount: 10 };
      let todos = generateTestData({ ...cfg, seed });

      // Phase 1 Validierung (Daten-Integrität)
      const genValid = validateTestData(todos);
      report.addResult({
        browser: `chromium-${label}`,
        name: `gen-seed${seed}`,
        ok: genValid.valid,
        durationMs: 1,
        failures: genValid.errors,
        category: 'generator',
      });

      // Phase 2: Mutations-Sequenz
      const mutations = [
        { name: 'addTodo', fn: (t) => addTodo(t, `f${seed}_new`) },
        { name: 'addTodos', fn: (t) => addTodos(t, 3, `f${seed}_m`) },
        { name: 'removeTodo', fn: (t) => { const v = t.find((x) => x.deps.length > 0) || t[0]; return v ? removeTodo(t, v.id) : t; } },
        { name: 'compressBand', fn: (t) => { const b = findBand(t); return b ? compressBand(t, b, b[0]) : t; } },
        { name: 'expandBand', fn: (t) => { const v = t.find((x) => x.deps.length > 0) || t[0]; return v ? expandBand(t, v.id) : t; } },
        { name: 'groupSingles', fn: (t) => { const s = findSingles(t); return s.length >= 2 ? groupSingles(t, s.slice(0, 2)) : t; } },
      ];

      for (const mut of mutations) {
        const before = todos.length;
        todos = mut.fn(todos);

        // Daten-Validierung nach Mutation
        const mutValid = validateMutation(todos);
        report.addResult({
          browser: `chromium-${label}`,
          name: `${mut.name}-seed${seed}-data`,
          ok: mutValid.valid,
          durationMs: 1,
          failures: mutValid.errors,
          category: 'mutation-data',
        });

        // App-Load + Rules-Check (Phase 3c Helfer)
        await loadAndCheck(`${mut.name}-seed${seed}-app`, todos, 'mutation-app');
      }
    }

    return { workerId, port, report };
  } finally {
    await browser.close();
    preview.kill('SIGTERM');
  }
}

async function main() {
  const args = process.argv.slice(2);
  let workerCount = parseInt(args.find((a) => !a.startsWith('--')) || '0', 10);
  const seedsPerWorker = parseInt(args[1] && !args[1].startsWith('--') ? args[1] : '3', 10);
  const jsonOutput = args.includes('--json');
  const maxWorkersFlag = args.find((a) => a.startsWith('--max-workers='));
  const maxWorkers = maxWorkersFlag ? parseInt(maxWorkersFlag.split('=')[1], 10) : undefined;

  // Phase 3b: Ressourcen-Analyse
  const stats = getSystemStats();
  console.log(`=== Gesamt-Test: Alle Phasen (1, 2, 3a-d) ===`);
  console.log(`  System: ${formatStats(stats)}`);

  if (workerCount === 0) {
    const rec = recommendWorkers({ maxWorkers: maxWorkers ?? stats.cpuCount });
    workerCount = rec.recommended;
    console.log(`  Auto-Empfehlung: ${workerCount} Worker — ${rec.reason}`);
  } else {
    console.log(`  Worker: ${workerCount} (manuell)`);
  }
  if (maxWorkers && workerCount > maxWorkers) {
    console.log(`  Warnung: ${workerCount} > --max-workers (${maxWorkers}), reduziere`);
    workerCount = maxWorkers;
  }

  console.log(`  Seeds pro Worker: ${seedsPerWorker}\n`);

  const t0 = Date.now();
  const jobs = [];
  for (let w = 0; w < workerCount; w++) {
    const port = BASE_PORT + w;
    const seeds = [];
    for (let s = 0; s < seedsPerWorker; s++) {
      seeds.push(5000 + w * seedsPerWorker + s);
    }
    jobs.push(runWorker(w, port, seeds, jsonOutput));
  }

  const workerResults = await Promise.all(jobs);
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  // Kombinierten Report
  const combinedReport = new TestReport();
  combinedReport.startTime = t0;
  for (const wr of workerResults) {
    combinedReport.results.push(...wr.report.results);
  }

  const statsAfter = getSystemStats();

  if (jsonOutput) {
    const output = {
      phases: ['1', '2', '3a', '3b', '3c', '3d'],
      config: { workerCount, seedsPerWorker, maxWorkers, elapsed },
      system: { before: stats, after: statsAfter },
      report: combinedReport.toJSON(),
    };
    console.log(JSON.stringify(output, null, 2));
  } else {
    console.log(combinedReport.toConsole());
    console.log(`\n  Wall-Clock: ${elapsed}s`);
    console.log(`  Speedup: ~${(elapsed * workerCount / elapsed).toFixed(1)}x`);
    console.log(`  System nach Test: ${formatStats(statsAfter)}`);
  }

  const s = combinedReport.summary();
  if (s.failed > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
