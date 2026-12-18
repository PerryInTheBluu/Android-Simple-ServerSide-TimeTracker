// Repro-/Fuzz-Runner für Demo-Szenarien (Szenario-Key = Seed).
//   node test/repro.mjs <seed>     — ein Szenario laden, alle Checks + Geometrie-Dump
//   node test/repro.mjs fuzz <N>   — N Seeds (1..N) live durchprüfen (Chromium)
// Importiert denselben Generator wie die App (src/.../demoScenario.js), daher
// ist jeder Seed 1:1 reproduzierbar.
import { spawn } from 'node:child_process';
import { startStaticServer } from './static-server.mjs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECK_SRC, SET_AND_WAIT_SRC } from './shared.mjs';
import { buildDemoTodos, DEMO_TODO_COUNT } from '../src/features/todoFlow/demoScenario.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5401;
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
  const arg = process.argv[2] || 'fuzz';
  const arg2 = process.argv[3];
  const srv = await startStaticServer(PORT, path.join(ROOT, 'dist'));
  const preview = { kill: () => srv.close() };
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
    const exec = (script) =>
      script.startsWith('return ')
        ? page.evaluate(`(async () => { return (${script.slice(7)}); })()`)
        : page.evaluate(`(async () => { ${script} })()`);

    if (arg === 'fuzzdrag') {
      // N Seeds: Demo laden, v2 an, 3 zufällige Nodes per Maus ziehen, dann Checks
      // (manuelle Kollisionen erlaubt -> skipNodeOverlap, aber Kanten müssen am Rand clippen)
      // Pro Seed ein Reload: manuelle Positionen duerfen NICHT ueber Szenarios
      // hinweg geleakt werden (jeder Seed ist ein unabhaengiges Szenario).
      const N = parseInt(arg2 || '30', 10);
      const seed0 = parseInt(process.argv[4] || '1', 10); // optionaler Start-Seed: fuzzdrag <N> [seed0]
      const failures = [];
      for (let seed = seed0; seed < seed0 + N; seed++) {
        await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
        await page.waitForSelector('.react-flow__node', { timeout: 30000 });
        await exec(`window.__setV2(true); return 1`);
        await new Promise((r) => setTimeout(r, 400));
        const todos = buildDemoTodos(seed);
        const edges = todos.reduce((s, t) => s + t.deps.length, 0);
        await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${DEMO_TODO_COUNT}, ${edges})`);
        const ids = todos.map((t) => t.id);
        for (let k = 0; k < 3; k++) {
          const id = ids[(seed * 7 + k * 13) % ids.length];
          const h = await page.$(`.react-flow__node[data-id="${id}"]`);
          if (!h) continue;
          const bb = await h.boundingBox();
          const dx = (k % 2 === 0 ? -1 : 1) * (60 + ((seed * 31 + k * 17) % 120));
          const dy = (k % 3 - 1) * (40 + ((seed * 13 + k * 29) % 100));
          // Ziel muss frei sein (in FLOW-Koordinaten, viewport-unabhaengig):
          // Ein Drag AUF EINE ANDERE BOX waere ein unloesbarer Szenario-Fall
          // (Handle liegt dann in der fremden Box, jede Kante muss sie kreuzen).
          // Band-Container zaehlen nicht (umschliessen ihre Kinder absichtlich).
          // ABSOLUTE Flow-Koordinaten via getBoundingClientRect + Viewport +
          // RF-Container-Offset: style.transform ist bei Band-Kindern
          // child-relativ und waere fuer den blocked()-Check inkonsistent.
          const flowBoxes = await exec(`return (() => {
            const vp = window.__getViewport();
            const rf = document.querySelector('.react-flow').getBoundingClientRect();
            return [...document.querySelectorAll('.react-flow__node:not(.react-flow__node-band)')].map((el) => {
              const r = el.getBoundingClientRect();
              return { id: el.dataset.id, x: (r.left - rf.left - vp.x) / vp.zoom, y: (r.top - rf.top - vp.y) / vp.zoom, w: r.width / vp.zoom, h: r.height / vp.zoom };
            });
          })()`);
          const vp = await exec('return (window.__getViewport ? window.__getViewport() : { zoom: 1 })');
          const zoom = vp && vp.zoom ? vp.zoom : 1;
          const me = flowBoxes.find((b) => b.id === id);
          if (!me) continue;
          const blocked = (nx, ny) => flowBoxes.some((o) => o.id !== id &&
            nx < o.x + o.w - 2 && o.x < nx + me.w - 2 && ny < o.y + o.h - 2 && o.y < ny + me.h - 2);
          let fx = dx, fy = dy;
          if (blocked(me.x + fx / zoom, me.y + fy / zoom)) { fx /= 2; fy /= 2; }
          if (blocked(me.x + fx / zoom, me.y + fy / zoom)) continue;
          await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
          await page.mouse.down();
          // Dummy-Move: React Flow verliert sonst das erste Move-Delta
          // (Drag kommt nur ~5/6 der Distanz an) — der blocked()-Check
          // prueft das Ziel, die Node muss dort auch landen.
          await page.mouse.move(bb.x + bb.width / 2 + 1, bb.y + bb.height / 2 + 1);
          for (let i = 1; i <= 6; i++) await page.mouse.move(bb.x + bb.width / 2 + (fx * i) / 6, bb.y + bb.height / 2 + (fy * i) / 6);
          await page.mouse.up();
          await new Promise((r) => setTimeout(r, 250));
        }
        await new Promise((r) => setTimeout(r, 350));
        const c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: DEMO_TODO_COUNT, expectEdges: edges, skipNodeOverlap: true, skipIsolated: true })})`);
        if (c.failures.length > 0) {
          failures.push({ seed, failures: c.failures });
          console.log(`  seed=${seed} FEHLER: ${c.failures.slice(0, 2).join('; ')}`);
        }
      }
      console.log(`\nFUZZ-DRAG ERGEBNIS: ${N - failures.length}/${N} Seeds clean`);
      if (failures.length) { console.log('Verstoßende Keys:'); failures.forEach((f) => console.log(`  #seed=${f.seed} — ${f.failures[0]}`)); process.exitCode = 1; }
    } else if (arg === 'fuzz') {
      const N = parseInt(arg2 || '200', 10);
      await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
      await page.waitForSelector('.react-flow__node', { timeout: 30000 });
      const failures = [];
      let t0 = Date.now();
      for (let seed = 1; seed <= N; seed++) {
        const todos = buildDemoTodos(seed);
        const edges = todos.reduce((s, t) => s + t.deps.length, 0);
        try {
          await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${DEMO_TODO_COUNT}, ${edges})`);
        } catch (e) {
          // Runner-Robustheit: ein haengender Seed bricht den Lauf nicht ab,
          // sondern wird mit Diagnose als Failure vermerkt.
          const diag = await exec(`return JSON.stringify({
            nodes: document.querySelectorAll(".react-flow__node:not([data-id^='band:'])").length,
            edges: document.querySelectorAll('.react-flow__edge').length,
            layoutNonce: window.__layoutNonce || 0,
            setNonce: window.__setNonce || 0,
            overlays: localStorage.getItem('todo-flow:overlays'),
          })`).catch(() => '{}');
          console.log(`  seed=${seed} WAIT-TIMEOUT: ${e.message} | diag=${diag}`);
          failures.push({ seed, failures: ['wait-timeout: ' + e.message] });
          continue;
        }
        const c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: DEMO_TODO_COUNT, expectEdges: edges })})`);
        if (c.failures.length > 0) {
          failures.push({ seed, failures: c.failures, metrics: c.metrics });
          console.log(`  seed=${seed} FEHLER: ${c.failures.slice(0, 3).join('; ')}`);
        }
        if (seed % 25 === 0) console.log(`  … ${seed}/${N} Seeds geprüft (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
      }
      console.log(`\nFUZZ ERGEBNIS: ${N - failures.length}/${N} Seeds clean`);
      if (failures.length) {
        console.log('Verstoßende Keys (zum Melden):');
        failures.forEach((f) => console.log(`  #seed=${f.seed} — ${f.failures[0]}`));
        process.exitCode = 1;
      }
    } else {
      const seed = parseInt(arg, 10);
      if (Number.isNaN(seed)) throw new Error('Usage: node test/repro.mjs <seed> | fuzz <N>');
      const todos = buildDemoTodos(seed);
      console.log(`Szenario-Key: #seed=${seed} — ${todos.length} Todos, ${todos.reduce((s, t) => s + t.deps.length, 0)} Kanten`);
      console.log('deps:', JSON.stringify(Object.fromEntries(todos.map((t) => [t.id, t.deps]))));
      await page.goto(`${BASE}#seed=${seed}`, { waitUntil: 'networkidle0', timeout: 60000 });
      await page.waitForSelector('.react-flow__node', { timeout: 30000 });
      const edges = todos.reduce((s, t) => s + t.deps.length, 0);
      await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${DEMO_TODO_COUNT}, ${edges})`);
      const c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: DEMO_TODO_COUNT, expectEdges: edges })})`);
      console.log(`Checks: ${c.failures.length === 0 ? ' ALLE BESTANDEN' : 'FEHLER'}`);
      c.failures.forEach((f) => console.log('  - ' + f));
      console.log('metrics:', JSON.stringify(c.metrics));
      // Geometrie-Dump für die Analyse, wo genau etwas bricht
      const dump = await exec(`return (function () {
        const nodes = [...document.querySelectorAll('.react-flow__node')].map(el => {
          const m = /translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)/.exec(el.style.transform || '');
          return { id: el.dataset.id, x: +m[1], y: +m[2], w: el.offsetWidth, h: el.offsetHeight };
        });
        const edges = [...document.querySelectorAll('.react-flow__edge')].map(el => {
          const p = el.querySelector('path.react-flow__edge-path');
          return { id: el.dataset.id, d: p.getAttribute('d') };
        });
        return { nodes, edges };
      })()`);
      console.log('nodes:', JSON.stringify(dump.nodes));
      console.log('edges:');
      dump.edges.forEach((e) => console.log('  ' + e.id + ': ' + e.d));
      if (c.failures.length) process.exitCode = 1;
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
