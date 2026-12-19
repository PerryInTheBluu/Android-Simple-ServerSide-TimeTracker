// Verifiziert Mistral-Review-Behauptungen realitätsnah im Browser.
// Usage: node test/verify-review.mjs
import { startStaticServer } from './static-server.mjs';
import path from 'node:path';
import { SET_AND_WAIT_SRC } from './shared.mjs';
import { buildDemoTodos, DEMO_TODO_COUNT } from '../src/features/todoFlow/demoScenario.js';

const ROOT = path.resolve('.');
const PORT = 5410;
const BASE = `http://127.0.0.1:${PORT}/`;
const cleanEnv = { ...process.env };
delete cleanEnv.LD_LIBRARY_PATH;

const srv = await startStaticServer(PORT, path.join(ROOT, 'dist'));
const puppeteer = (await import('puppeteer-core')).default;
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/chromium', headless: true, env: cleanEnv,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1400,900'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
const exec = (script) => script.startsWith('return ')
  ? page.evaluate(`(async () => { return (${script.slice(7)}); })()`)
  : page.evaluate(`(async () => { ${script} })()`);

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${name} — ${detail}`);
};

async function dragNode(id, dx, dy, handleSel) {
  const h = await page.$(`.react-flow__node[data-id="${id}"]`);
  if (!h) return false;
  const target = handleSel ? (await h.$(handleSel)) : h;
  const bb = await (target || h).boundingBox();
  if (!bb) return false;
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await page.mouse.down();
  await page.mouse.move(bb.x + bb.width / 2 + 1, bb.y + bb.height / 2 + 1);
  for (let i = 1; i <= 6; i++) await page.mouse.move(bb.x + bb.width / 2 + (dx * i) / 6, bb.y + bb.height / 2 + (dy * i) / 6);
  await page.mouse.up();
  return true;
}

const edgePts = async () => JSON.parse(await exec(`return JSON.stringify([...document.querySelectorAll('.react-flow__edge')].map((el) => ({ id: el.dataset.id, d: el.querySelector('path.react-flow__edge-path')?.getAttribute('d') || '' })))`));
const violations = async () => JSON.parse(await exec('return JSON.stringify(window.__violations || [])'));
const layoutNonce = async () => await exec('return window.__layoutNonce || 0');

try {
  // #debug aktiviert Persistenz -> localStorage vor ERSTEM Load leeren,
  // sonst leaken Overlays aus Vorlaeufen in den Test.
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate('localStorage.clear()');
  await page.goto(BASE + '#debug', { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  await exec(`window.__setV2(true); return 1`);
  await new Promise((r) => setTimeout(r, 400));
  const todos = buildDemoTodos(18);
  const edges = todos.reduce((s, t) => s + t.deps.length, 0);
  await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${DEMO_TODO_COUNT}, ${edges})`);
  await new Promise((r) => setTimeout(r, 500));

  // ---------- Behauptung 2: "ELK berechnet bei jedem Drag neu" ----------
  const nonce0 = await layoutNonce();
  const violsBase = await violations();
  console.log(`    Baseline violations vor Drags: ${violsBase.length}`);
  const ids = todos.map((t) => t.id);
  const dragId = ids.find((id) => id !== 'band:' && !id.startsWith('band:')) || ids[0];
  const dragOk = await dragNode(dragId, 80, 40);
  console.log(`    Drag ${dragId} ok=${dragOk}`);
  await new Promise((r) => setTimeout(r, 700));
  const nonce1 = await layoutNonce();
  const manualAfter = JSON.parse(await exec('return JSON.stringify(window.__debugState ? window.__debugState().manualPos : {})'));
  console.log(`    manualPos nach Drag: ${JSON.stringify(manualAfter)}`);
  // Review behauptet ELK-Re-Layout bei Drag -> nonce waechst. Tatsaechlich
  // duerfen manualPos-Aenderungen KEIN ELK-Layout ausloesen.
  check('B2: ELK-Re-Layout bei Drag?', nonce1 === nonce0,
    `nonce ${nonce0} -> ${nonce1} (gleich = Review-FALSCH, waechsend = Review-RICHTIG)`);

  // ---------- Behauptung 3: "Bei Drag werden ALLE Kanten live geroutet" ----------
  // Frischer Zustand + blocked-checked Drag (Ziel frei), wie fuzzdrag.
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate('localStorage.clear()');
  await page.goto(BASE + '#debug', { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  await exec(`window.__setV2(true); return 1`);
  await new Promise((r) => setTimeout(r, 400));
  await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${DEMO_TODO_COUNT}, ${edges})`);
  await new Promise((r) => setTimeout(r, 500));
  const flowBoxes = JSON.parse(await exec(`return JSON.stringify((() => {
    const vp = window.__getViewport();
    const rf = document.querySelector('.react-flow').getBoundingClientRect();
    return [...document.querySelectorAll('.react-flow__node:not(.react-flow__node-band)')].map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.id, x: (r.left - rf.left - vp.x) / vp.zoom, y: (r.top - rf.top - vp.y) / vp.zoom, w: r.width / vp.zoom, h: r.height / vp.zoom };
    });
  })())`));
  const vp = await exec('return (window.__getViewport ? window.__getViewport() : { zoom: 1 })');
  const zoom = vp && vp.zoom ? vp.zoom : 1;
  const me = flowBoxes.find((b) => b.id === dragId);
  const blocked = (nx, ny) => flowBoxes.some((o) => o.id !== dragId &&
    nx < o.x + o.w - 2 && o.x < nx + me.w - 2 && ny < o.y + o.h - 2 && o.y < ny + me.h - 2);
  let fx = -60, fy = 30;
  if (blocked(me.x + fx / zoom, me.y + fy / zoom)) { fx /= 2; fy /= 2; }
  if (blocked(me.x + fx / zoom, me.y + fy / zoom)) { fx = 0; fy = 0; }
  const ptsBefore = await edgePts();
  const statePtsBefore = JSON.parse(await exec('return JSON.stringify(window.__debugState ? window.__debugState().edges.map((e) => ({ id: e.id, pts: e.pts })) : [])'));
  const dragOk2 = fx !== 0 ? await dragNode(dragId, fx, fy) : false;
  console.log(`    Drag 2 (blocked-checked) ok=${dragOk2}, delta=(${fx.toFixed(0)},${fy.toFixed(0)})`);
  await new Promise((r) => setTimeout(r, 700));
  const manualAfter2 = JSON.parse(await exec('return JSON.stringify(window.__debugState ? window.__debugState().manualPos : {})'));
  console.log(`    manualPos nach Drag 2: ${JSON.stringify(manualAfter2)}`);
  const ptsAfter = await edgePts();
  const statePtsAfter = JSON.parse(await exec('return JSON.stringify(window.__debugState ? window.__debugState().edges.map((e) => ({ id: e.id, pts: e.pts })) : [])'));
  const stateChanged = statePtsBefore.filter((b) => {
    const a = statePtsAfter.find((x) => x.id === b.id);
    return a && JSON.stringify(a.pts) !== JSON.stringify(b.pts);
  }).map((b) => b.id);
  const changed = ptsBefore.filter((b) => {
    const a = ptsAfter.find((x) => x.id === b.id);
    return a && a.d !== b.d;
  }).map((b) => b.id);
  const total = ptsBefore.length;
  console.log(`    DEBUG: statePts geaendert=${stateChanged.length}/${statePtsBefore.length}: ${JSON.stringify(stateChanged)} (DOM-d geaendert=${changed.length})`);
  // Review behauptet ALLE Kanten geaendert. Familien-Ansatz: nur wenige.
  check('B3: Alle Kanten geaendert bei Drag?', changed.length === total,
    `${changed.length}/${total} Kanten geaendert (alle = Review-RICHTIG, wenige = Familien-Ansatz)`);
  console.log(`    geaenderte Kanten: ${JSON.stringify(changed)}`);

  // ---------- Behauptung 1: "Race Condition in onNodeDragStop" ----------
  // Gemessen NACH dem sauberen blocked-checked Drag (B3): bei konsistenter
  // Devlet sind violations=0. Violations waeren Race-Symptom.
  const violsAfterDrag = await violations();
  check('B1: Race-Symptome nach sauberem Drag (Violations)', violsAfterDrag.length === 0,
    `violations=${violsAfterDrag.length} ${violsAfterDrag.length ? JSON.stringify(violsAfterDrag.slice(0, 2)) : '(konsistent)'}`);

  // ---------- Behauptung 4: "Band-Kinder falsche absolute Positionen nach Band-Drag" ----------
  // Base-Szenario mit Band laden
  await exec(`localStorage.clear()`);
  await page.goto(BASE + '#debug', { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  await exec(`window.__setV2(true); return 1`);
  await new Promise((r) => setTimeout(r, 400));
  const baseTodos = [
    { id: 'a', title: 'A', deps: [], tags: [] },
    { id: 'b', title: 'B', deps: ['a'], tags: [] },
    { id: 'c', title: 'C', deps: ['b'], tags: [] },
    { id: 'd', title: 'D', deps: ['a'], tags: [] },
    { id: 'e', title: 'E', deps: [], tags: [] },
  ];
  await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(baseTodos)}, 5, 3)`);
  await new Promise((r) => setTimeout(r, 500));
  // Absolute Position eines Band-Kindes vor Drag (gerendert, absolut)
  const childAbsBefore = JSON.parse(await exec(`return JSON.stringify((() => {
    const el = document.querySelector('.react-flow__node[data-id="b"]');
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top };
  })())`));
  const bandDragOk = await dragNode('band:a', 100, 60, '.todo-band-label');
  await new Promise((r) => setTimeout(r, 700));
  const childAbsAfter = JSON.parse(await exec(`return JSON.stringify((() => {
    const el = document.querySelector('.react-flow__node[data-id="b"]');
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top };
  })())`));
  const dx = childAbsAfter.x - childAbsBefore.x, dy = childAbsAfter.y - childAbsBefore.y;
  const violsBand = await violations();
  // Review behauptet Kinder werden NICHT mitverschoben / Regeln prüfen Falsches.
  // Erwartung korrekten Verhaltens: Kind bewegt sich um ~Drag-Delta, violations=0.
  check('B4: Band-Kind folgt Band-Drag + keine Violations?', bandDragOk && Math.abs(dx - 100) < 30 && Math.abs(dy - 60) < 30 && violsBand.length === 0,
    `kind-Delta=(${dx.toFixed(0)},${dy.toFixed(0)}) erwartet~(100,60), violations=${violsBand.length}`);

  // ---------- Behauptung 5: "Zyklische Kanten Fallback kreuzt Hindernisse" ----------
  // Zyklus per Whole-Node-Drop erzeugen: a auf c ziehen (c depends auf b depends auf a -> a->c waere Zyklus? a->c ist ok, c->a waere Zyklus)
  // Einfacher: Todos mit Zyklus direkt setzen
  const cycTodos = [
    { id: 'a', title: 'A', deps: ['c'], tags: [] },
    { id: 'b', title: 'B', deps: ['a'], tags: [] },
    { id: 'c', title: 'C', deps: ['b'], tags: [] },
  ];
  await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(cycTodos)}, 3, 3)`);
  await new Promise((r) => setTimeout(r, 700));
  const violsCyc = await violations();
  const cycThroughCard = violsCyc.filter((v) => v.rule === 'keine-kante-durch-karte');
  check('B5: Zyklus erzeugt Keine-Kante-durch-Karte Violations?', cycThroughCard.length === 0,
    `zyklen-violations=${JSON.stringify(violsCyc.map((v) => v.rule))}`);
} finally {
  await browser.close();
  srv.close();
}
const failed = results.filter((r) => !r.pass);
console.log(`\n=== ${results.length - failed.length}/${results.length} Verifikationen bestanden ===`);
process.exitCode = failed.length ? 1 : 0;
