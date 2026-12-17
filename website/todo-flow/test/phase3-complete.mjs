// Gesamt-Test Phase 3 (3a+3b+3c+3d).
// Kombiniert:
//   3a: Parallele Worker (N Chromium-Instanzen)
//   3b: Ressourcen-Analyse + Auto-Empfehlung + --max-workers
//   3c: Optimierte Helfer (MutationObserver, checker.mjs)
//   3d: JSON-Report mit Zeitmessung
//
// Usage:
//   node test/phase3-complete.mjs [workerCount] [seedsPerWorker] [--json]
//   z.B. node test/phase3-complete.mjs 0 10 --json  (Auto-Worker, JSON-Report)
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SET_AND_WAIT_SRC } from './wait-helper.mjs';
import { CHECK_SRC } from './checker.mjs';
import { generateTestData } from './generators.mjs';
import { TestReport } from './report.mjs';
import { getSystemStats, recommendWorkers, formatStats } from './resources.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_PORT = 5420; // eigener Port-Bereich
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

// Ein Worker: eigener vite preview + Chromium + TestReport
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

    const configs = [
      { todoCount: 10, bandPercentage: 0.3, bandCount: 2, label: 'klein' },
      { todoCount: 30, bandPercentage: 0.6, bandCount: 5, label: 'mittel' },
      { todoCount: 60, bandPercentage: 0.8, bandCount: 10, label: 'groß' },
    ];

    for (let i = 0; i < seeds.length; i++) {
      const seed = seeds[i];
      const cfg = configs[i % configs.length];
      const todos = generateTestData({ ...cfg, seed });
      const expectNodes = todos.length;
      const expectEdges = todos.reduce((s, t) => s + t.deps.length, 0);

      const t0 = Date.now();
      const layoutMs = await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${expectNodes}, ${expectEdges})`);
      const violations = await exec('return (window.__violations || []).map(v => v.rule + ": " + v.detail)');
      const geo = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes, expectEdges })})`);
      const durationMs = Date.now() - t0;

      const hasIssues = violations.length > 0 || geo.failures.length > 0;
      report.addResult({
        browser: `chromium-${label}`,
        name: `${cfg.label}-seed${seed}`,
        ok: !hasIssues,
        durationMs,
        failures: [...violations, ...geo.failures],
        metrics: { layoutMs: Math.round(layoutMs), nodes: expectNodes, edges: expectEdges },
        category: 'layout',
      });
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
  const seedsPerWorker = parseInt(args[1] && !args[1].startsWith('--') ? args[1] : '10', 10);
  const jsonOutput = args.includes('--json');
  const maxWorkersFlag = args.find((a) => a.startsWith('--max-workers='));
  const maxWorkers = maxWorkersFlag ? parseInt(maxWorkersFlag.split('=')[1], 10) : undefined;

  // 3b: Ressourcen-Analyse vor Start
  const stats = getSystemStats();
  console.log(`=== Phase 3 Gesamt-Test (3a+3b+3c+3d) ===`);
  console.log(`  System: ${formatStats(stats)}`);

  // Worker-Anzahl bestimmen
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

  console.log(`  Seeds pro Worker: ${seedsPerWorker}, Total: ${workerCount * seedsPerWorker}`);
  console.log(`  Ports: ${BASE_PORT}..${BASE_PORT + workerCount - 1}\n`);

  const t0 = Date.now();
  const jobs = [];
  for (let w = 0; w < workerCount; w++) {
    const port = BASE_PORT + w;
    const seeds = [];
    for (let s = 0; s < seedsPerWorker; s++) {
      seeds.push(4000 + w * seedsPerWorker + s);
    }
    jobs.push(runWorker(w, port, seeds, jsonOutput));
  }

  const workerResults = await Promise.all(jobs);
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  // 3d: Kombinierten Report erstellen
  const combinedReport = new TestReport();
  combinedReport.startTime = t0; // Startzeitpunkt des Hauptprozesses
  for (const wr of workerResults) {
    combinedReport.results.push(...wr.report.results);
  }

  const statsAfter = getSystemStats();

  if (jsonOutput) {
    const output = {
      phase: '3',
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
