// Paralleler Fuzz-Runner (Phase 3a).
// Startet N Chromium-Instanzen parallel, jede mit eigenem vite preview auf
// eigenem Port (--bypass-lock). Fuzz-Seeds werden auf die Instanzen verteilt.
//
// Usage:
//   node test/parallel.mjs <workerCount> <seedsPerWorker>
//   z.B. node test/parallel.mjs 4 50  → 4 Worker × 50 Seeds = 200 Seeds total
//
// Ports: 5410, 5411, 5412, ... (eigener Bereich, kein Konflikt mit 5399/5401)
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECK_SRC, SET_AND_WAIT_SRC } from './shared.mjs';
import { generateTestData } from './generators.mjs';
import { getSystemStats, recommendWorkers, formatStats } from './resources.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_PORT = 5410;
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

// Ein Worker: eigener vite preview + Chromium-Instanz
async function runWorker(workerId, port, seeds) {
  const label = `W${workerId}`;
  const base = `http://127.0.0.1:${port}/`;

  // Eigener vite preview mit --bypass-lock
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

  let passed = 0, failed = 0;
  const failures = [];

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.goto(base, { waitUntil: 'networkidle0', timeout: 60000 });
    await page.waitForSelector('.react-flow__node', { timeout: 30000 });

    const exec = (script) =>
      script.startsWith('return ')
        ? page.evaluate(`(async () => { return (${script.slice(7)}); })()`)
        : page.evaluate(`(async () => { ${script} })()`);

    const t0 = Date.now();
    for (const seed of seeds) {
      // Generator: kleine bis mittlere Graphen (layout-fähig)
      const cfg = seed % 3 === 0
        ? { todoCount: 10, bandPercentage: 0.3, bandCount: 2 }
        : seed % 3 === 1
          ? { todoCount: 20, bandPercentage: 0.5, bandCount: 3 }
          : { todoCount: 30, bandPercentage: 0.6, bandCount: 4 };
      const todos = generateTestData({ ...cfg, seed });
      const expectNodes = todos.length;
      const expectEdges = todos.reduce((s, t) => s + t.deps.length, 0);

      try {
        await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${expectNodes}, ${expectEdges})`);
        const c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes, expectEdges })})`);
        const violations = await exec('return (window.__violations || []).map(v => v.rule + ": " + v.detail)');

        // Geometrie-Checks sind strenger — Layout-Probleme zählen als Fail
        // Rules-Violations auch, aber wir tracken beides separat
        if (c.failures.length === 0 && violations.length === 0) {
          passed++;
        } else {
          failed++;
          failures.push({ seed, geo: c.failures.slice(0, 2), rules: violations.slice(0, 2) });
        }
      } catch (e) {
        failed++;
        failures.push({ seed, error: e.message });
      }
    }

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`  [${label}] Port ${port}: ${passed}/${passed + failed} PASS (${elapsed}s)`);
    if (failures.length > 0) {
      console.log(`  [${label}] Fehler:`);
      failures.slice(0, 3).forEach((f) => {
        console.log(`    seed=${f.seed}: ${f.error || [...(f.geo || []), ...(f.rules || [])].join('; ')}`);
      });
    }
    return { workerId, passed, failed, failures };
  } finally {
    await browser.close();
    preview.kill('SIGTERM');
  }
}

async function main() {
  // Phase 3b: Ressourcen-Analyse + adaptive Worker-Empfehlung
  const args = process.argv.slice(2);
  let workerCount = parseInt(args[0] || '0', 10); // 0 = auto
  const seedsPerWorker = parseInt(args[1] || '25', 10);
  const maxWorkersFlag = args.find((a) => a.startsWith('--max-workers='));
  const maxWorkers = maxWorkersFlag
    ? parseInt(maxWorkersFlag.split('=')[1], 10)
    : undefined;

  // System-Stats vor dem Start
  const stats = getSystemStats();
  console.log(`=== Paralleler Fuzz-Runner (Phase 3a+b) ===`);
  console.log(`  System: ${formatStats(stats)}`);

  // Worker-Anzahl bestimmen
  if (workerCount === 0) {
    const rec = recommendWorkers({ maxWorkers: maxWorkers ?? stats.cpuCount });
    workerCount = rec.recommended;
    console.log(`  Auto-Empfehlung: ${workerCount} Worker — ${rec.reason}`);
  } else {
    console.log(`  Worker: ${workerCount} (manuell gesetzt)`);
  }
  if (maxWorkers && workerCount > maxWorkers) {
    console.log(`  Warnung: workerCount (${workerCount}) > --max-workers (${maxWorkers}), reduziere`);
    workerCount = maxWorkers;
  }

  const totalSeeds = workerCount * seedsPerWorker;
  console.log(`  Seeds pro Worker: ${seedsPerWorker}, Total: ${totalSeeds}`);
  console.log(`  Ports: ${BASE_PORT}..${BASE_PORT + workerCount - 1}\n`);

  const t0 = Date.now();
  const jobs = [];
  for (let w = 0; w < workerCount; w++) {
    const port = BASE_PORT + w;
    const seeds = [];
    for (let s = 0; s < seedsPerWorker; s++) {
      seeds.push(1000 + w * seedsPerWorker + s); // eindeutige Seeds pro Worker
    }
    jobs.push(runWorker(w, port, seeds));
  }

  const results = await Promise.all(jobs);
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  const totalPassed = results.reduce((s, r) => s + r.passed, 0);
  const totalFailed = results.reduce((s, r) => s + r.failed, 0);

  // Ressourcen nach dem Lauf
  const statsAfter = getSystemStats();

  console.log(`\n==== GESAMTERGEBNIS: ${totalPassed}/${totalPassed + totalFailed} PASS (${elapsed}s) ====`);
  console.log(`  Sequentialer Vergleich: ~${(elapsed * workerCount).toFixed(0)}s wäre sequentiell gewesen`);
  console.log(`  Speedup: ~${(elapsed * workerCount / elapsed).toFixed(1)}x`);
  console.log(`\n  System nach Test: ${formatStats(statsAfter)}`);

  if (totalFailed > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
