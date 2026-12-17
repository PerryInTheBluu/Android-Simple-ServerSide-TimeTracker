// Layout-Repro-Test: Reproduziert bekannte ELK-Layout-Probleme.
// Jeder TestCase dokumentiert:
//   - Graph-Struktur die ELK herausfordert
//   - Erwartete Violations (für Layout-Optimierung)
//   - Seed für Reproduzierbarkeit
//
// Usage:
//   node test/layout-repro.mjs [category]
//   Kategorien: dag, star, bipartite, convergence, chain, extreme, all (Default: all)
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SET_AND_WAIT_SRC } from './wait-helper.mjs';
import { CHECK_SRC } from './checker.mjs';
import { TestReport } from './report.mjs';
import {
  makeRandomDag, makeStar, makeCompleteBipartite, makeChain,
  EDGE_CASES, CONVERGENCE_CASES,
} from './shared.mjs';
import { generateTestData } from './generators.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5440;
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

// --- TestCase-Definitionen ---

// Kategorie: Dichte DAGs (viele Kanten, viele Kreuzungen)
const DAG_CASES = [
  { name: 'dag-50-80', todos: makeRandomDag(50, 80, 42), desc: '50 Nodes, ~130 Kanten' },
  { name: 'dag-30-60', todos: makeRandomDag(30, 60, 43), desc: '30 Nodes, ~90 Kanten' },
  { name: 'dag-20-40', todos: makeRandomDag(20, 40, 44), desc: '20 Nodes, ~60 Kanten' },
];

// Kategorie: Stern (1 Quelle -> viele Ziele)
const STAR_CASES = [
  { name: 'star-10', todos: makeStar(10), desc: '1 Quelle -> 10 Ziele' },
  { name: 'star-20', todos: makeStar(20), desc: '1 Quelle -> 20 Ziele' },
  { name: 'star-40', todos: makeStar(40), desc: '1 Quelle -> 40 Ziele' },
];

// Kategorie: Bipartit (viele Kreuzungen)
const BIPARTITE_CASES = [
  { name: 'bip-3', todos: makeCompleteBipartite(3), desc: 'K3,3 (9 Kanten)' },
  { name: 'bip-5', todos: makeCompleteBipartite(5), desc: 'K5,5 (25 Kanten)' },
  { name: 'bip-7', todos: makeCompleteBipartite(7), desc: 'K7,7 (49 Kanten)' },
];

// Kategorie: Ketten mit Quer-deps (Generator)
const CHAIN_CASES = [
  { name: 'chain-20-q', todos: generateTestData({ todoCount: 20, bandPercentage: 0.9, bandCount: 2, seed: 6001 }), desc: '20 Todos, 90% Bands, 2 Bänder' },
  { name: 'chain-40-q', todos: generateTestData({ todoCount: 40, bandPercentage: 0.9, bandCount: 3, seed: 6002 }), desc: '40 Todos, 90% Bands, 3 Bänder' },
  { name: 'chain-60-q', todos: generateTestData({ todoCount: 60, bandPercentage: 0.9, bandCount: 5, seed: 6003 }), desc: '60 Todos, 90% Bands, 5 Bänder' },
];

// Kategorie: Extreme Größen (ELK-Stresstest)
const EXTREME_CASES = [
  { name: 'extreme-100', todos: generateTestData({ todoCount: 100, bandPercentage: 0.9, bandCount: 15, seed: 7001 }), desc: '100 Todos, 90% Bands, 15 Bänder' },
  { name: 'extreme-150', todos: generateTestData({ todoCount: 150, bandPercentage: 0.8, bandCount: 10, seed: 7002 }), desc: '150 Todos, 80% Bands, 10 Bänder' },
];

// Kategorie: Konvergenz (aus shared.mjs)
const CONVERGENCE = CONVERGENCE_CASES.map((c) => ({
  name: c.name.split(':')[0].toLowerCase().replace(/\s+/g, '-'),
  todos: c.todos,
  desc: c.name,
}));

// Alle Edge-Cases aus shared.mjs
const EDGE_CASE_LIST = EDGE_CASES.map((c) => ({
  name: c.name.split(' ')[0].toLowerCase(),
  todos: c.todos,
  desc: c.name,
  expectNodes: c.expectNodes,
  expectEdges: c.expectEdges,
  cyclicEdgeIds: c.cyclicEdgeIds,
}));

const CATEGORIES = {
  dag: DAG_CASES,
  star: STAR_CASES,
  bipartite: BIPARTITE_CASES,
  chain: CHAIN_CASES,
  extreme: EXTREME_CASES,
  convergence: CONVERGENCE,
  edge: EDGE_CASE_LIST,
};

async function main() {
  const categoryArg = process.argv[2] || 'all';
  const categories = categoryArg === 'all' ? Object.keys(CATEGORIES) : [categoryArg];

  console.log(`=== Layout-Repro-Test ===`);
  console.log(`  Kategorien: ${categories.join(', ')}\n`);

  const preview = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock'], {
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

  const report = new TestReport();

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
    await page.waitForSelector('.react-flow__node', { timeout: 30000 });

    const exec = (script) =>
      script.startsWith('return ')
        ? page.evaluate(`(async () => { return (${script.slice(7)}); })()`)
        : page.evaluate(`(async () => { ${script} })()`);

    for (const cat of categories) {
      const cases = CATEGORIES[cat];
      if (!cases) { console.log(`  Unbekannte Kategorie: ${cat}`); continue; }
      console.log(`\n--- Kategorie: ${cat} (${cases.length} Cases) ---`);

      for (const tc of cases) {
        const todos = tc.todos;
        // expectNodes/expectEdges aus dem Fall verwenden (defensive Faelle wie
        // E3/E13 haben sanitize-Zahlen, nicht die rohen dep-Zahlen).
        const n = tc.expectNodes ?? todos.length;
        const e = tc.expectEdges ?? todos.reduce((s, t) => s + t.deps.length, 0);

        process.stdout.write(`  ${tc.name} (${tc.desc}) ... `);

        const t0 = Date.now();
        try {
          await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${n}, ${e})`);
          await new Promise(r => setTimeout(r, 300));
          const violations = await exec('return (window.__violations || []).map(v => v.rule + ": " + v.detail)');
          const geo = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: n, expectEdges: e })})`);
          const durationMs = Date.now() - t0;

          // Zyklen werden als zyklisch markiert — diese Violations sind erwartet
          const cyclicIds = tc.cyclicEdgeIds || [];
          const filteredViolations = violations.filter((v) =>
            !cyclicIds.some((id) => v.includes(id))
          );
          const filteredGeo = geo.failures.filter((f) =>
            !cyclicIds.some((id) => f.includes(id))
          );

          const hasIssues = filteredViolations.length > 0 || filteredGeo.length > 0;
          const allFailures = [...filteredViolations, ...filteredGeo];

          report.addResult({
            browser: 'chromium',
            name: `${cat}/${tc.name}`,
            ok: !hasIssues,
            durationMs,
            failures: allFailures,
            metrics: { nodes: n, edges: e, desc: tc.desc },
            category: `layout-${cat}`,
          });

          if (hasIssues) {
            console.log(`LAYOUT-FAIL (${durationMs}ms)`);
            allFailures.slice(0, 2).forEach((f) => console.log(`    ${f}`));
          } else {
            console.log(`OK (${durationMs}ms)`);
          }
        } catch (e) {
          console.log(`ERROR: ${e.message}`);
          report.addResult({
            browser: 'chromium',
            name: `${cat}/${tc.name}`,
            ok: false,
            durationMs: Date.now() - t0,
            failures: [e.message],
            category: `layout-${cat}`,
          });
        }
      }
    }

    console.log('\n' + report.toConsole());

    // Layout-Reproduktionen für Layout-Optimierung
    const layoutFails = report.filter({ category: (c) => c.startsWith('layout-') });
    const fails = layoutFails.failures();
    if (fails.length > 0) {
      console.log('\n=== Layout-Reproduktionen (für Layout-Optimierung) ===');
      fails.forEach((f) => {
        console.log(`\n  ${f.name} (${f.metrics.desc || ''}):`);
        console.log(`    Nodes: ${f.metrics.nodes}, Edges: ${f.metrics.edges}`);
        f.failures.slice(0, 3).forEach((x) => console.log(`    ${x}`));
      });
    }

    if (report.summary().failed > 0) process.exitCode = 1;
  } finally {
    await browser.close();
    preview.kill('SIGTERM');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
