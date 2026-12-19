// Random-Move-Test mit AVOID-faehigen Small-Graphen (libavoid-Einbindung).
// Anders als repro.mjs fuzzdrag (Demo: 20 Todos, >16 Kanten -> Guard aus) erzeugt
// dieses Skript Graphen mit <=16 Kanten und Grad <=12, damit avoidRouter.ts
// (libavoid-js) aktiv ist. Prueft nach JEDER Aktion Geometrie + Rules-Engine.
//
// Usage: node test/fuzzdrag-avoid.mjs [N] [seed0]
import { startStaticServer } from './static-server.mjs';
import path from 'node:path';
import { CHECK_SRC, SET_AND_WAIT_SRC } from './shared.mjs';

const ROOT = path.resolve('.');
const PORT = 5418;
const BASE = `http://127.0.0.1:${PORT}/`;
const cleanEnv = { ...process.env };
delete cleanEnv.LD_LIBRARY_PATH;

function mulberry32(seed) {
  let t = seed;
  return function () {
    t += 0x6d2b79f5;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// Small-DAG: 6-10 Todos, <=16 Kanten, Grad <=12 (n<=10) -> Avoid-Guard aktiv.
function makeSmallTodos(seed) {
  const rnd = mulberry32(seed);
  const n = 6 + Math.floor(rnd() * 5);
  const todos = Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `T${i}`, done: false, deps: [] }));
  let edges = 0;
  for (let i = 1; i < n; i++) {
    const maxDeps = Math.min(2, i, 16 - edges);
    const k = Math.floor(rnd() * (maxDeps + 1));
    const deps = new Set();
    let guard = 0;
    while (deps.size < k && guard++ < 20) deps.add(todos[Math.floor(rnd() * i)].id);
    if (deps.size > 0 && edges + deps.size <= 16) {
      todos[i] = { ...todos[i], deps: [...deps] };
      edges += deps.size;
    }
  }
  return { todos, edges };
}

const srv = await startStaticServer(PORT, path.join(ROOT, 'dist'));
const puppeteer = (await import('puppeteer-core')).default;
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/chromium', headless: true, env: cleanEnv,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1400,900'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
// Persistierten App-State vor JEDEM Dokument-Load loeschen. Ein clear() auf
// der alten Seite reicht nicht: Persistenz-Timer schreiben den State zwischen
// clear() und Navigation erneut (sequenzabhaengige Fehlschlaege).
await page.evaluateOnNewDocument(() => { try { localStorage.clear(); } catch { /* about:blank */ } });
const exec = (script) => script.startsWith('return ')
  ? page.evaluate(`(async () => { return (${script.slice(7)}); })()`)
  : page.evaluate(`(async () => { ${script} })()`);

const N = parseInt(process.argv[2] || '40', 10);
const seed0 = process.env.DEBUG_SEED ? parseInt(process.env.DEBUG_SEED, 10) : parseInt(process.argv[3] || '1', 10);
const debugSeed = process.env.DEBUG_SEED ? seed0 : null;
const dumpSeed = process.env.DUMP_SEED ? parseInt(process.env.DUMP_SEED, 10) : null;
const runN = debugSeed !== null ? 1 : N;
let clean = 0;
let avoidActiveChecks = 0;
let totalChecks = 0;
let seedsWithAvoid = 0;

try {
  for (let seed = seed0; seed < seed0 + runN; seed++) {
    console.log(`seed=${seed} start`);
    let seedHadAvoid = false;
    await page.evaluate('localStorage.clear()').catch(() => {});
    // Echter Reload noetig: goto mit nur Hash-Aenderung waere Same-Document-
    // Navigation und wuerde Manual-Positionen/Router-State aus frueheren Seeds
    // weiterreichen (sequenzabhaengige Fehlschlaege).
    await page.goto('about:blank');
    await page.goto(BASE + '#debug', { waitUntil: 'networkidle0', timeout: 60000 });
    await page.waitForSelector('.react-flow__node', { timeout: 30000 });
    await exec(`window.__setV2(true); return 1`);
    await new Promise((r) => setTimeout(r, 400));
    const { todos, edges } = makeSmallTodos(seed);
    await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${todos.length}, ${edges})`);

    const seedFailures = [];
    const routing = JSON.parse(await exec('return JSON.stringify(window.__avoidRouting || null)'));
    if (!routing || !routing.active) {
      // Erwarteter Fallback: libavoid hat geroutet, aber die Routen verletzen
      // Overlap-/Junction-Regeln (overlap) oder der Router Fehler (error).
      // Dann ist ELK/routeLive der korrekte Stand — kein Testfehler. Ein
      // inaktiver Router ohne solchen Grund ist dagegen ein Befund.
      const expectedFallback = routing && routing.enabled && (routing.overlap || routing.error);
      if (!expectedFallback) {
        seedFailures.push({ label: 'avoid-nicht-aktiv', failures: [JSON.stringify(routing)] });
      }
    }

    const checkRules = async (label) => {
      // Auf stabilen App-Stand warten statt fixer 500ms: nach Drops kann
      // asynchrones ELK/Avoid-Routing noch laufen; unter Last waeren feste
      // Wartezeiten sequenzabhaengig flaky. 3 identische States (300ms) genuegen.
      const sig = async () => await exec('return JSON.stringify(window.__debugState ? window.__debugState() : null)');
      let prev = await sig();
      let stable = 0;
      for (let i = 0; i < 50 && stable < 3; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const cur = await sig();
        if (cur === prev) stable++; else stable = 0;
        prev = cur;
      }
      totalChecks++;
      const routingNow = JSON.parse(await exec('return JSON.stringify(window.__avoidRouting || null)'));
      if (routingNow && routingNow.active) { avoidActiveChecks++; seedHadAvoid = true; }
      const c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ skipNodeOverlap: true, skipIsolated: true })})`);
      const viols = JSON.parse(await exec('return JSON.stringify(window.__violations || [])'));
      const all = [...c.failures, ...viols.map((v) => v.rule + ': ' + v.detail)];
      if (all.length > 0 || seed === dumpSeed) {
        if (all.length > 0) seedFailures.push({ label, routing: routingNow, failures: all.slice(0, 6) });
        if (debugSeed !== null || seed === dumpSeed) {
          const dump = await exec('return JSON.stringify(window.__debugState ? window.__debugState() : null)');
          const domBoxes = await flowBoxes();
          console.log(`DEBUG seed=${seed} label=${label}\nrouting=${JSON.stringify(routingNow)}\ndump=${dump}\ndomBoxes=${JSON.stringify(domBoxes)}\nviolations=${JSON.stringify(viols)}`);
          const full = await page.evaluate(() => ({
            nodes: (window.__debugState?.() ?? {}).nodes,
            dom: [...document.querySelectorAll('.react-flow__node')].map((n) => {
              const r = n.getBoundingClientRect();
              return { id: n.getAttribute('data-id'), transform: n.style.transform, x: r.x, y: r.y };
            }),
          }));
          console.log(`full=${JSON.stringify(full)}`);        }
      }
    };

    const flowBoxes = async () => JSON.parse(await exec(`return JSON.stringify((() => {
      const vp = window.__getViewport();
      const rf = document.querySelector('.react-flow').getBoundingClientRect();
      return [...document.querySelectorAll('.react-flow__node:not(.react-flow__node-band)')].map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.dataset.id, x: (r.left - rf.left - vp.x) / vp.zoom, y: (r.top - rf.top - vp.y) / vp.zoom, w: r.width / vp.zoom, h: r.height / vp.zoom };
      });
    })())`));

    const dragNode = async (id, fx, fy, handleSel) => {
      const h = await page.$(`.react-flow__node[data-id="${id}"]`);
      if (!h) return false;
      const target = handleSel ? (await h.$(handleSel)) : h;
      const bb = await (target || h).boundingBox();
      if (!bb) return false;
      await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
      await page.mouse.down();
      await page.mouse.move(bb.x + bb.width / 2 + 1, bb.y + bb.height / 2 + 1);
      for (let i = 1; i <= 6; i++) await page.mouse.move(bb.x + bb.width / 2 + (fx * i) / 6, bb.y + bb.height / 2 + (fy * i) / 6);
      await page.mouse.up();
      return true;
    };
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

    await checkRules('initial');
    const mode = seed % 3;
    if (mode === 0) {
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
      const bands = JSON.parse(await exec(`return JSON.stringify([...document.querySelectorAll('.react-flow__node[data-id^="band:"]')].map((el) => ({ id: el.dataset.id, blackbox: el.classList.contains('react-flow__node-blackbox') })))`));
      if (bands.length > 0) {
        const b = bands[seed % bands.length];
        const dx = (seed % 2 === 0 ? 1 : -1) * (60 + (seed * 17) % 100);
        const dy = ((seed % 3) - 1) * (40 + (seed * 13) % 80);
        const ok = await dragNode(b.id, dx, dy, b.blackbox ? '.todo-blackbox-title' : '.todo-band-label');
        if (!ok) seedFailures.push({ label: `band-drag:${b.id}`, failures: ['Drag-Start nicht gefunden'] });
        await checkRules(`band-drag:${b.id}`);
      } else {
        await dragTodo(todos[0].id, 80, 40);
        await checkRules('todo-drag-fallback');
      }
    } else {
      const pane = JSON.parse(await exec(`return JSON.stringify((() => { const r = document.querySelector('.react-flow__pane').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })())`));
      const boxes = await flowBoxes();
      const vp = await exec('return (window.__getViewport ? window.__getViewport() : { zoom: 1, x: 0, y: 0 })');
      const zoom = vp && vp.zoom ? vp.zoom : 1;
      const rfBox = JSON.parse(await exec(`return JSON.stringify((() => { const r = document.querySelector('.react-flow').getBoundingClientRect(); return { x: r.left, y: r.top }; })())`));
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

    if (seedFailures.length === 0) clean++;
    if (seedHadAvoid) seedsWithAvoid++;
    if (seedFailures.length > 0) console.log(`seed=${seed} FEHLER: ${JSON.stringify(seedFailures).slice(0, 900)}`);
  }
} finally {
  await browser.close();
  srv.close();
}
console.log(`\nFUZZ-DRAG-AVOID ERGEBNIS: ${clean}/${runN} Seeds clean (Avoid-faehige Small-Graphen)`);
console.log(`Avoid aktiv in ${avoidActiveChecks}/${totalChecks} Checks, ${seedsWithAvoid}/${runN} Seeds mit Avoid waehrend Moves`);
process.exitCode = clean === N ? 0 : 1;
