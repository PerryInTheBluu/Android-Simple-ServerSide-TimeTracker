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
        // #debug schaltet __debugState (pts-Dump fuer Failure-Diagnose) ein;
        // localStorage leeren damit keine Overlays aus Vorlaeufen leaken.
        await page.evaluate('localStorage.clear()').catch(() => {});
        await page.goto(BASE + '#debug', { waitUntil: 'networkidle0', timeout: 60000 });
        await page.waitForSelector('.react-flow__node', { timeout: 30000 });
        await exec(`window.__setV2(true); return 1`);
        await new Promise((r) => setTimeout(r, 400));
        const todos = buildDemoTodos(seed);
        const edges = todos.reduce((s, t) => s + t.deps.length, 0);
        await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${DEMO_TODO_COUNT}, ${edges})`);
        // ---------- Hilfsfunktionen pro Seed ----------
        const seedFailures = [];
        // Durchgehender Regel-Check: CHECK_SRC (Geometrie) + Rules-Engine
        // (window.__violations). Laeuft nach JEDER Aktion, nicht nur am Ende.
        const checkRules = async (label) => {
          await new Promise((r) => setTimeout(r, 500));
          const c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ skipNodeOverlap: true, skipIsolated: true })})`);
          const viols = JSON.parse(await exec('return JSON.stringify(window.__violations || [])'));
          const all = [...c.failures, ...viols.map((v) => v.rule + ': ' + v.detail)];
          if (all.length > 0) {
            // Diagnose-Dump: data.pts (was die Rules-Engine prueft) + Nodes.
            const dump = JSON.parse(await exec('return JSON.stringify((window.__debugState ? window.__debugState() : { edges: [], nodes: [] }))'));
            seedFailures.push({
              label,
              failures: all,
              edges: dump.edges.map((e) => ({ id: e.id, pts: e.pts })),
              nodes: dump.nodes,
            });
          }
        };
        // Absolute Flow-Boxen aller Nicht-Band-Nodes (fuer blocked()-Checks).
        const flowBoxes = async () => JSON.parse(await exec(`return JSON.stringify((() => {
          const vp = window.__getViewport();
          const rf = document.querySelector('.react-flow').getBoundingClientRect();
          return [...document.querySelectorAll('.react-flow__node:not(.react-flow__node-band)')].map((el) => {
            const r = el.getBoundingClientRect();
            return { id: el.dataset.id, x: (r.left - rf.left - vp.x) / vp.zoom, y: (r.top - rf.top - vp.y) / vp.zoom, w: r.width / vp.zoom, h: r.height / vp.zoom };
          });
        })())`));
        // Maus-Drag eines Nodes (Todo, Band am Label, Blackbox am Titel).
        const dragNode = async (id, fx, fy, handleSel) => {
          const h = await page.$(`.react-flow__node[data-id="${id}"]`);
          if (!h) return false;
          const target = handleSel ? (await h.$(handleSel)) : h;
          const bb = await (target || h).boundingBox();
          if (!bb) return false;
          await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
          await page.mouse.down();
          // Dummy-Move: React Flow verliert sonst das erste Move-Delta.
          await page.mouse.move(bb.x + bb.width / 2 + 1, bb.y + bb.height / 2 + 1);
          for (let i = 1; i <= 6; i++) await page.mouse.move(bb.x + bb.width / 2 + (fx * i) / 6, bb.y + bb.height / 2 + (fy * i) / 6);
          await page.mouse.up();
          return true;
        };
        // Todo-Drag mit Ziel-frei-Check (vermeidet unloesbare Szenarien:
        // Handle waere dann in einer fremden Box).
        const dragTodo = async (id, dx, dy) => {
          const boxes = await flowBoxes();
          const vp = await exec('return (window.__getViewport ? window.__getViewport() : { zoom: 1 })');
          const zoom = vp && vp.zoom ? vp.zoom : 1;
          const me = boxes.find((b) => b.id === id);
          if (!me) return;
          const blocked = (nx, ny) => boxes.some((o) => o.id !== id &&
            nx < o.x + o.w - 2 && o.x < nx + me.w - 2 && ny < o.y + o.h - 2 && o.y < ny + me.h - 2);
          let fx = dx, fy = dy;
          if (blocked(me.x + fx / zoom, me.y + fy / zoom)) { fx /= 2; fy /= 2; }
          if (blocked(me.x + fx / zoom, me.y + fy / zoom)) return;
          await dragNode(id, fx, fy);
        };
        // Zufaelliges Band auf/zu klappen (Blackbox <-> expandierter Band).
        const toggleRandomBand = async (phase) => {
          const bands = JSON.parse(await exec(`return JSON.stringify([...document.querySelectorAll('.react-flow__node[data-id^="band:"]')].map((el) => ({ id: el.dataset.id, blackbox: el.classList.contains('react-flow__node-blackbox') })))`));
          if (bands.length === 0) return;
          const b = bands[(seed + (phase === 'nachher' ? 1 : 0)) % bands.length];
          const sel = b.blackbox ? '.todo-blackbox-expand' : '.todo-band-collapse';
          // dispatchEvent statt echtem Maus-Klick: der Button kann von angrenzenden
          // Divs bedeckt sein (puppeteer click wuerde mit Coverage-Fehler abbrechen).
          const clicked = await exec(`return (() => {
            const btn = document.querySelector('.react-flow__node[data-id="${b.id}"] ${sel}');
            if (!btn) return 'no-btn';
            btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            return 'ok';
          })()`);
          if (clicked !== 'ok') return;
          await checkRules(`band-${b.blackbox ? 'expand' : 'collapse'}:${b.id} ${phase}`);
        };

        // Phase 1: zufaelliges Band auf/zu klappen (vor dem Verschieben).
        await toggleRandomBand('vorher');

        // Phase 2: Verschieben — der Seed waehlt den Modus.
        const mode = seed % 3;
        if (mode === 0) {
          // Einzelne Todos dragged (3 zufaellige).
          const ids = todos.map((t) => t.id);
          for (let k = 0; k < 3; k++) {
            const id = ids[(seed * 7 + k * 13) % ids.length];
            const dx = (k % 2 === 0 ? -1 : 1) * (60 + ((seed * 31 + k * 17) % 120));
            const dy = (k % 3 - 1) * (40 + ((seed * 13 + k * 29) % 100));
            await dragTodo(id, dx, dy);
            await new Promise((r) => setTimeout(r, 250));
          }
          await checkRules('todo-drags');
        } else if (mode === 1) {
          // Baender dragged: expandierter Band am Label ODER Blackbox am Titel.
          const bands = JSON.parse(await exec(`return JSON.stringify([...document.querySelectorAll('.react-flow__node[data-id^="band:"]')].map((el) => ({ id: el.dataset.id, blackbox: el.classList.contains('react-flow__node-blackbox') })))`));
          if (bands.length > 0) {
            const b = bands[seed % bands.length];
            const dx = (seed % 2 === 0 ? 1 : -1) * (60 + (seed * 17) % 100);
            const dy = ((seed % 3) - 1) * (40 + (seed * 13) % 80);
            const ok = await dragNode(b.id, dx, dy, b.blackbox ? '.todo-blackbox-title' : '.todo-band-label');
            if (!ok) seedFailures.push({ label: `band-drag:${b.id}`, failures: ['Drag-Start nicht gefunden'] });
            await checkRules(`band-drag:${b.id}`);
          }
        } else {
          // Selektions-Rechteck (Shift+Drag) an zufaelligem Ort mit
          // zufaelliger Groesse, dann alle ausgewahlten Boxen an einen
          // zufaelligen Ort dragged (gleiches Delta = Selektion als Ganzes).
          const pane = JSON.parse(await exec(`return JSON.stringify((() => { const r = document.querySelector('.react-flow__pane').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })())`));
          const boxes = await flowBoxes();
          const vp = await exec('return (window.__getViewport ? window.__getViewport() : { zoom: 1, x: 0, y: 0 })');
          const zoom = vp && vp.zoom ? vp.zoom : 1;
          const rfBox = JSON.parse(await exec(`return JSON.stringify((() => { const r = document.querySelector('.react-flow').getBoundingClientRect(); return { x: r.left, y: r.top }; })())`));
          // Startpunkt auf leerem Canvas finden (kein Node darunter).
          let start = null;
          for (let attempt = 0; attempt < 20 && !start; attempt++) {
            const cx = pane.x + 40 + ((seed * 97 + attempt * 53) % Math.max(1, pane.w - 200));
            const cy = pane.y + 40 + ((seed * 61 + attempt * 37) % Math.max(1, pane.h - 200));
            const fx = (cx - rfBox.x - (vp.x || 0)) / zoom, fy = (cy - rfBox.y - (vp.y || 0)) / zoom;
            const hit = boxes.some((b) => fx > b.x - 4 && fx < b.x + b.w + 4 && fy > b.y - 4 && fy < b.y + b.h + 4);
            if (!hit) start = { x: cx, y: cy };
          }
          if (start) {
            const rw = 120 + (seed * 29) % 280, rh = 80 + (seed * 23) % 200;
            await page.keyboard.down('Shift');
            await page.mouse.move(start.x, start.y);
            await page.mouse.down();
            for (let i = 1; i <= 6; i++) await page.mouse.move(start.x + (rw * i) / 6, start.y + (rh * i) / 6);
            await page.mouse.up();
            await page.keyboard.up('Shift');
            await new Promise((r) => setTimeout(r, 300));
            const selected = JSON.parse(await exec(`return JSON.stringify([...document.querySelectorAll('.react-flow__node.selected')].map((el) => el.dataset.id).filter((id) => id && !id.startsWith('band:')))`));
            if (selected.length >= 1) {
              const dx = (seed % 2 === 0 ? 1 : -1) * (50 + (seed * 19) % 90);
              const dy = ((seed % 3) - 1) * (30 + (seed * 11) % 70);
              for (const id of selected) await dragTodo(id, dx, dy);
              await checkRules(`selection-drag:${selected.length}`);
            } else {
              await checkRules('selection-rect-empty');
            }
          }
        }

        // Phase 3: zufaelliges Band auf/zu klappen (nach dem Verschieben).
        await toggleRandomBand('nachher');
        await checkRules('final');

        if (seedFailures.length > 0) {
          failures.push({ seed, failures: seedFailures });
          console.log(`  seed=${seed} FEHLER: ${JSON.stringify(seedFailures.map((f) => ({ label: f.label, failures: f.failures })))}`);
        }
      }
      console.log(`\nFUZZ-DRAG ERGEBNIS: ${N - failures.length}/${N} Seeds clean`);
      if (failures.length) { console.log('Verstoßende Keys:'); failures.forEach((f) => console.log(`  #seed=${f.seed} — ${JSON.stringify(f.failures)}`)); process.exitCode = 1; }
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
