// E2E-Test für den Test-Daten-Generator.
// Lädt generierte Szenarien in die echte App (vite preview) und prüft:
//   - Layout rendert korrekt (CHECK_SRC)
//   - Rules-Engine meldet keine Violations (window.__violations)
//   - Band-Struktur stimmt (metrics.bands)
//
// Usage: node test/generators.e2e.mjs [anzahlSzenarien]
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECK_SRC, SET_AND_WAIT_SRC } from './shared.mjs';
import { generateTestData } from './generators.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5403; // eigener Port, kein Konflikt mit 5399/5401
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

async function main() {
  const N = parseInt(process.argv[2] || '10', 10);
  console.log(`=== Generator E2E-Test: ${N} Szenarien ===\n`);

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

    // Verschiedene Szenarien: kleine, mittlere, große Graphen mit unterschiedlich vielen Bändern
    const configs = [
      { todoCount: 10, bandPercentage: 0.3, bandCount: 2, label: 'klein' },
      { todoCount: 30, bandPercentage: 0.6, bandCount: 5, label: 'mittel' },
      { todoCount: 60, bandPercentage: 0.8, bandCount: 10, label: 'groß' },
      { todoCount: 100, bandPercentage: 0.9, bandCount: 15, label: 'max' },
    ];

    for (let i = 0; i < N; i++) {
      const cfg = configs[i % configs.length];
      const seed = 1000 + i;
      const todos = generateTestData({ ...cfg, seed });
      const expectNodes = todos.length;
      const expectEdges = todos.reduce((s, t) => s + t.deps.length, 0);

      process.stdout.write(`  [${i + 1}/${N}] ${cfg.label} (${expectNodes} Todos, ${expectEdges} Kanten, seed=${seed}) ... `);

      try {
        // Todos in die App laden
        await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${expectNodes}, ${expectEdges})`);

        // Geometrie-Check
        const c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes, expectEdges })})`);

        // Rules-Engine Violations
        const violations = await exec('return (window.__violations || []).map(v => v.rule + ": " + v.detail)');

        const geoOk = c.failures.length === 0;
        const rulesOk = violations.length === 0;

        if (geoOk && rulesOk) {
          console.log(`PASS (bands=${c.metrics.bands}, crossings=${c.metrics.crossings})`);
          passed++;
        } else {
          console.log(`FAIL`);
          if (!geoOk) console.log(`    Geometrie: ${c.failures.slice(0, 3).join('; ')}`);
          if (!rulesOk) console.log(`    Rules: ${violations.slice(0, 3).join('; ')}`);
          failed++;
          failures.push({ i, cfg: cfg.label, seed, geoFailures: c.failures, violations });
        }
      } catch (e) {
        console.log(`ERROR: ${e.message}`);
        failed++;
        failures.push({ i, cfg: cfg.label, seed, error: e.message });
      }
    }

    console.log(`\n==== ERGEBNIS: ${passed}/${passed + failed} PASS ====`);
    if (failures.length > 0) {
      console.log('\nFehlgeschlagene Szenarien:');
      failures.forEach((f) => {
        console.log(`  #${f.i} (${f.cfg}, seed=${f.seed}):`);
        if (f.error) console.log(`    ${f.error}`);
        if (f.geoFailures?.length) console.log(`    Geometrie: ${f.geoFailures.slice(0, 2).join('; ')}`);
        if (f.violations?.length) console.log(`    Rules: ${f.violations.slice(0, 2).join('; ')}`);
      });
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
