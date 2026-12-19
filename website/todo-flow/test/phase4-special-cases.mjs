// Phase 4: libavoid-Sonderfaelle als eigener Integrationstest-Fokus.
// Bander (Drag + Containment), Blackbox (Einklappen/Drag/Ausklappen),
// RTL nach Child-Drag und Zyklen (gestrichelte Rueckkante).
// Jeder Scenario verlangt actives Avoid-Routing; geometrische Rules werden
// nach JEDER Aktion geprueft. Zyklische Rueckkanten sind ausgenommen, wie in
// layout-repro (sie sind sichtbar markierter Fehlerzustand).
import { startStaticServer } from './static-server.mjs';
import path from 'node:path';
import { CHECK_SRC, SET_AND_WAIT_SRC } from './shared.mjs';

const ROOT = path.resolve('.');
const PORT = 5419;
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
await page.evaluateOnNewDocument(() => { try { localStorage.clear(); } catch { /* about:blank */ } });
const exec = (script) => script.startsWith('return ')
  ? page.evaluate(`(async () => { return (${script.slice(7)}); })()`)
  : page.evaluate(`(async () => { ${script} })()`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function report(name, pass, detail = '') {
  results.push({ name, pass });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function settle() {
  const sig = async () => await exec('return JSON.stringify(window.__debugState ? window.__debugState() : null)');
  let prev = await sig();
  let stable = 0;
  for (let i = 0; i < 50 && stable < 3; i++) {
    await sleep(100);
    const cur = await sig();
    if (cur === prev) stable++; else stable = 0;
    prev = cur;
  }
}

async function load(todos, edges) {
  await page.goto('about:blank');
  await page.goto(BASE + '#debug', { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  await exec('window.__setV2(true); return 1');
  await sleep(400);
  await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${todos.length}, ${edges})`);
  await settle();
}

async function check(label, opts = {}, cyclicIds = []) {
  await settle();
  const routing = JSON.parse(await exec('return JSON.stringify(window.__avoidRouting || null)'));
  const c = await exec(`return (${CHECK_SRC})(${JSON.stringify(opts)})`);
  const viols = JSON.parse(await exec('return JSON.stringify(window.__violations || [])'));
  const cyclic = new Set(cyclicIds);
  const isCyclic = (text) => [...cyclic].some((id) => text.includes(id));
  const failures = [
    ...c.failures.filter((f) => !isCyclic(f)),
    ...viols.filter((v) => !isCyclic(v.rule + ': ' + v.detail)).map((v) => v.rule + ': ' + v.detail),
  ];
  const active = Boolean(routing?.enabled && routing?.active);
  report(label, active && failures.length === 0,
    `routing=${JSON.stringify(routing)} failures=${JSON.stringify(failures.slice(0, 4))}`);
  return { routing, failures };
}

async function dragNode(id, fx, fy, handleSel) {
  const h = await page.$(`.react-flow__node[data-id="${id}"]`);
  if (!h) return false;
  const target = handleSel ? (await h.$(handleSel)) : h;
  const bb = await (target || h).boundingBox();
  if (!bb) return false;
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await page.mouse.down();
  await page.mouse.move(bb.x + bb.width / 2 + 1, bb.y + bb.height / 2 + 1);
  for (let i = 1; i <= 6; i++) {
    await page.mouse.move(bb.x + bb.width / 2 + (fx * i) / 6, bb.y + bb.height / 2 + (fy * i) / 6);
  }
  await page.mouse.up();
  return true;
}

const click = async (selector) => await exec(`return (() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return 'missing';
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  return 'ok';
})()`);

const BAND_TODOS = [
  { id: 'a1', title: 'A1', deps: [], tags: [] },
  { id: 'a2', title: 'A2', deps: ['a1'], tags: [] },
  { id: 'a3', title: 'A3', deps: ['a2'], tags: [] },
  { id: 'b1', title: 'B1', deps: [], tags: [] },
  { id: 'b2', title: 'B2', deps: ['b1'], tags: [] },
  { id: 'x', title: 'X', deps: [], tags: [] },
];
const BASE_TODOS = [
  { id: 'a', title: 'A', deps: [], tags: [] },
  { id: 'b', title: 'B', deps: ['a'], tags: [] },
  { id: 'c', title: 'C', deps: ['b'], tags: [] },
  { id: 'd', title: 'D', deps: ['a'], tags: [] },
  { id: 'e', title: 'E', deps: [], tags: [] },
];

try {
  // 1) Band-Drag: Container und Kinder bleiben konsistent, Avoid bleibt aktiv.
  await load(BAND_TODOS, 3);
  const bandDragOk = await dragNode('band:a1', 80, 40, '.todo-band-label');
  report('P4 band-drag: Drag-Start', bandDragOk);
  await check('P4 band-drag: Routing + Containment', {
    skipIsolated: true,
    expectBands: [
      { name: 'a1', members: ['a1', 'a2', 'a3'] },
      { name: 'b1', members: ['b1', 'b2'] },
    ],
  });

  // 2) Blackbox: Einklappen remappt Kanten, Blackbox ist routbar und dragbar.
  await load(BASE_TODOS, 3);
  const collapse = await click('.react-flow__node[data-id="band:a"] .todo-band-collapse');
  await sleep(500);
  const colState = JSON.parse(await exec(`return JSON.stringify({
    bHidden: !document.querySelector('.react-flow__node[data-id="b"]'),
    blackbox: !!document.querySelector('.react-flow__node[data-id="band:a"].react-flow__node-blackbox'),
    edgeIds: Array.from(document.querySelectorAll('.react-flow__edge')).map((e) => e.dataset.id).sort(),
  })`));
  const wantEdges = JSON.stringify(['a->band:a', 'a->d', 'band:a->c']);
  report('P4 blackbox-einklappen: Remapping',
    collapse === 'ok' && colState.bHidden && colState.blackbox && JSON.stringify(colState.edgeIds) === wantEdges,
    `state=${JSON.stringify(colState)}`);
  await check('P4 blackbox-einklappen: Routing', { expectNodes: 5, expectEdges: 3, skipIsolated: true });
  const blackboxDragOk = await dragNode('band:a', 80, 40, '.todo-blackbox-title');
  report('P4 blackbox-drag: Drag-Start', blackboxDragOk);
  await check('P4 blackbox-drag: Routing', { expectNodes: 5, expectEdges: 3, skipIsolated: true });
  const expand = await click('.react-flow__node[data-id="band:a"] .todo-blackbox-expand');
  await sleep(500);
  const expState = JSON.parse(await exec(`return JSON.stringify({
    bVisible: !!document.querySelector('.react-flow__node[data-id="b"]'),
    blackboxGone: !document.querySelector('.react-flow__node-blackbox'),
  })`));
  report('P4 blackbox-ausklappen: Zustand', expand === 'ok' && expState.bVisible && expState.blackboxGone,
    `state=${JSON.stringify(expState)}`);
  await check('P4 blackbox-ausklappen: Routing', { expectNodes: 5, expectEdges: 3, skipIsolated: true });

  // 3) RTL: End-Karte d liegt legal (20px Abstand, ohne Ueberlappung) links
  // von Source a; a->d muss als Loop routen. Das Ziel wird aus den Flow-
  // Koordinaten berechnet, damit Snap-back nicht durch ein falsches Delta
  // ausgeloest wird.
  await load(BASE_TODOS, 3);
  const rtlGeom = JSON.parse(await exec(`return JSON.stringify((() => {
    const vp = window.__getViewport();
    const rf = document.querySelector('.react-flow').getBoundingClientRect();
    const box = (id) => {
      const el = document.querySelector('.react-flow__node[data-id="' + id + '"]');
      const r = el.getBoundingClientRect();
      return { x: (r.left - rf.left - vp.x) / vp.zoom, y: (r.top - rf.top - vp.y) / vp.zoom, w: r.width / vp.zoom };
    };
    return { a: box('a'), d: box('d'), zoom: vp.zoom };
  })())`));
  const targetX = rtlGeom.a.x - rtlGeom.d.w - 20;
  const targetY = rtlGeom.a.y;
  const rtlDragOk = await dragNode('d', (targetX - rtlGeom.d.x) * rtlGeom.zoom, (targetY - rtlGeom.d.y) * rtlGeom.zoom);
  report('P4 rtl: Drag-Start', rtlDragOk);
  const rtlState = JSON.parse(await exec(`return JSON.stringify((() => {
    const pos = (id) => {
      const el = document.querySelector('.react-flow__node[data-id="' + id + '"]');
      if (!el) return null;
      const m = /translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)/.exec(el.style.transform || '');
      return m ? { x: parseFloat(m[1]) + el.offsetWidth / 2, y: parseFloat(m[2]) + el.offsetHeight / 2 } : null;
    };
    return { a: pos('a'), d: pos('d') };
  })())`));
  const isRtl = rtlState.a && rtlState.d && rtlState.d.x < rtlState.a.x;
  report('P4 rtl: Ziel links von Source', isRtl, `state=${JSON.stringify(rtlState)}`);
  await check('P4 rtl: Routing', { skipNodeOverlap: true, skipIsolated: true });
  const dump = JSON.parse(await exec('return JSON.stringify(window.__debugState ? window.__debugState() : { edges: [] })'));
  const badDirection = dump.edges.filter((e) => !e.cyclic && e.pts && e.pts.length >= 2).filter((e) => {
    const p = e.pts;
    const first = p[1], last = p[p.length - 1], prev = p[p.length - 2];
    return !(Math.abs(first.y - p[0].y) < 0.5 && first.x >= p[0].x
      && Math.abs(last.y - prev.y) < 0.5 && last.x >= prev.x);
  }).map((e) => e.id);
  report('P4 rtl: Strichstart/Pfeilspitze horizontal', badDirection.length === 0, `bad=${JSON.stringify(badDirection)}`);

  // 4) Zyklus: Rueckkante c->a ist gestrichelt markiert; übrige Geometrie clean.
  await load([
    { id: 'a', title: 'A', deps: ['c'], tags: [] },
    { id: 'b', title: 'B', deps: ['a'], tags: [] },
    { id: 'c', title: 'C', deps: ['b'], tags: [] },
  ], 3);
  const cycleState = JSON.parse(await exec(`return JSON.stringify({
    dashed: (document.querySelector('.react-flow__edge[data-id="c->a"] path.react-flow__edge-path')?.getAttribute('style') || '').includes('dasharray'),
    labels: document.querySelectorAll('.todo-edge-label').length,
  })`));
  report('P4 zyklus: Rueckkante markiert', cycleState.dashed && cycleState.labels === 1, `state=${JSON.stringify(cycleState)}`);
  await check('P4 zyklus: Routing (Rueckkante ausgenommen)', {
    expectNodes: 3, expectEdges: 3, skipIsolated: true,
  }, ['c->a']);
} finally {
  await browser.close();
  srv.close();
}

const failed = results.filter((r) => !r.pass).length;
console.log(`\n=== Phase 4: ${results.length - failed}/${results.length} PASS ===`);
process.exitCode = failed === 0 ? 0 : 1;
