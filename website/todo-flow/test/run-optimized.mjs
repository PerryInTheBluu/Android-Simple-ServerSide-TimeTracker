// Optimierter Test-Runner (Phase 3c+d).
// Nutzt wait-helper.mjs (MutationObserver), checker.mjs, report.mjs (JSON-Report).
// Misst Layout-Zeit pro Test, gibt Violations für Layout-Optimierung aus.
//
// Usage:
//   node test/run-optimized.mjs <anzahlSzenarien> [--json] [--failures-only]
//   z.B. node test/run-optimized.mjs 10 --json
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SET_AND_WAIT_SRC } from './wait-helper.mjs';
import { CHECK_SRC } from './checker.mjs';
import { generateTestData } from './generators.mjs';
import { TestReport } from './report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5406;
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
  const args = process.argv.slice(2);
  const N = parseInt(args.find((a) => !a.startsWith('--')) || '10', 10);
  const jsonOutput = args.includes('--json');
  const failuresOnly = args.includes('--failures-only');

  const report = new TestReport();
  console.log(`=== Optimierter Runner (Phase 3c+d): ${N} Szenarien ===\n`);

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

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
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

    for (let i = 0; i < N; i++) {
      const cfg = configs[i % configs.length];
      const seed = 3000 + i;
      const todos = generateTestData({ ...cfg, seed });
      const expectNodes = todos.length;
      const expectEdges = todos.reduce((s, t) => s + t.deps.length, 0);

      const t0 = Date.now();
      const layoutMs = await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${expectNodes}, ${expectEdges})`);
      const violations = await exec('return (window.__violations || []).map(v => v.rule + ": " + v.detail)');
      const geo = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes, expectEdges })})`);
      const durationMs = Date.now() - t0;

      const hasIssues = violations.length > 0 || geo.failures.length > 0;
      const allFailures = [...violations, ...geo.failures];

      report.addResult({
        browser: 'chromium',
        name: `${cfg.label}-seed${seed}`,
        ok: !hasIssues,
        durationMs,
        failures: allFailures,
        metrics: { layoutMs: Math.round(layoutMs), nodes: expectNodes, edges: expectEdges },
        category: 'layout',
      });

      if (!jsonOutput) {
        const status = hasIssues ? 'LAYOUT-FAIL' : 'OK';
        console.log(`  [${i + 1}/${N}] ${cfg.label} (${expectNodes} Todos) ... ${status} (${durationMs}ms)`);
      }
    }

    // Report-Ausgabe
    if (jsonOutput) {
      console.log(JSON.stringify(report.toJSON(), null, 2));
    } else {
      console.log(report.toConsole());
      if (failuresOnly) {
        const fails = report.failures();
        if (fails.length > 0) {
          console.log('\nFehlgeschlagene Tests:');
          fails.forEach((f) => {
            console.log(`  ${f.name}:`);
            f.failures.slice(0, 2).forEach((x) => console.log(`    ${x}`));
          });
        }
      }
      // Langsame Tests
      const slow = report.slowTests(1000);
      if (slow.length > 0) {
        console.log('\nLangsame Tests (>1000ms):');
        slow.forEach((r) => console.log(`  ${r.name}: ${r.durationMs}ms`));
      }
    }

    const s = report.summary();
    if (s.failed > 0) process.exitCode = 1;
  } finally {
    await browser.close();
    preview.kill('SIGTERM');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
