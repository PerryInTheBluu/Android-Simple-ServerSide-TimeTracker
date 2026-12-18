// Verifikation der Fixes: Mehrfachverschieben selektierter Boxen (M1/M2)
// und Band-Collapse-Regel (C1/C2: nur Baender mit Middle-Node ein/ausklappbar).
// Usage: node test/verify-fixes.mjs
import { startStaticServer } from './static-server.mjs';
import path from 'node:path';
import { SET_AND_WAIT_SRC } from './shared.mjs';

const ROOT = path.resolve('.');
const PORT = 5413;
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
  results.push({ name, pass });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${name} — ${detail}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BASE_TODOS = [
  { id: 'a', title: 'A', deps: [], tags: [] },
  { id: 'b', title: 'B', deps: ['a'], tags: [] },
  { id: 'c', title: 'C', deps: ['b'], tags: [] },
  { id: 'd', title: 'D', deps: ['a'], tags: [] },
  { id: 'e', title: 'E', deps: [], tags: [] },
];
// Singles ohne Abhaengigkeiten — freier Canvas fuer Mehrfachverschieben-Tests
// (keine Band-Parent-Relativen Positionierung).
const SINGLE_TODOS = [
  { id: 'a', title: 'A', deps: [], tags: [] },
  { id: 'b', title: 'B', deps: [], tags: [] },
  { id: 'c', title: 'C', deps: [], tags: [] },
  { id: 'd', title: 'D', deps: [], tags: [] },
  { id: 'e', title: 'E', deps: [], tags: [] },
];
const BAND_TODOS = [
  { id: 'a', title: 'A', deps: [], tags: [] },
  { id: 'b', title: 'B', deps: ['a'], tags: [] },
  { id: 'c', title: 'C', deps: ['b'], tags: [] },
  { id: 'x', title: 'X', deps: [], tags: [] },
  { id: 'y', title: 'Y', deps: ['x'], tags: [] },
];

async function loadTodos(todos, edgeCount) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate('localStorage.clear()');
  await page.goto(BASE + '#debug', { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  await exec(`window.__setV2(true); return 1`);
  await sleep(400);
  await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, 5, ${edgeCount})`);
  await sleep(500);
}

const rects = async () => JSON.parse(await exec(`return JSON.stringify((() => {
  const out = {};
  for (const el of document.querySelectorAll('.react-flow__node[data-id]')) {
    const id = el.dataset.id;
    if (id.startsWith('band:')) continue;
    const r = el.getBoundingClientRect();
    out[id] = { x: r.left, y: r.top, w: r.width, h: r.height };
  }
  return out;
})())`));
const selectedIds = async () => JSON.parse(await exec(`return JSON.stringify([...document.querySelectorAll('.react-flow__node.selected')].map((el) => el.dataset.id))`));
const intersects = (a, b, margin = 0) =>
  a.x < b.x + b.w + margin && a.x + a.w + margin > b.x && a.y < b.y + b.h + margin && a.y + a.h + margin > b.y;
const shift = (r, dx, dy) => ({ ...r, x: r.x + dx, y: r.y + dy });

async function selectViaButtons(ids) {
  for (const id of ids) {
    await exec(`return (() => { document.querySelector('.react-flow__node[data-id="${id}"] .todo-node-select')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
    await sleep(250);
  }
}

async function dragNode(id, dx, dy, midCheck) {
  const r = (await rects())[id];
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 1, cy + 1);
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(cx + (dx * i) / 10, cy + (dy * i) / 10);
    if (midCheck && i === 5) await midCheck();
  }
  await page.mouse.up();
  await sleep(700);
}

try {
  // ---- M1: Mehrfachverschieben — selektierte a+b werden gemeinsam bewegt ----
  await loadTodos(SINGLE_TODOS, 0);
  await selectViaButtons(['a', 'b']);
  const selM1 = await selectedIds();
  const before = await rects();
  const stationary = ['c', 'd', 'e'].map((id) => before[id]);
  // Delta suchen: verschobene a+b ueberlappen c/d/e nicht und bleiben im Viewport.
  const candidates = [[300, 0], [0, 300], [-300, 0], [0, -300], [300, 300], [-300, 300], [300, -300], [-300, -300], [500, 0], [0, 500]];
  let delta = null;
  for (const [dx, dy] of candidates) {
    const sa = shift(before.a, dx, dy);
    const sb = shift(before.b, dx, dy);
    const inView = (r) => r.x >= 10 && r.y >= 10 && r.x + r.w <= 1390 && r.y + r.h <= 890;
    if (!inView(sa) || !inView(sb)) continue;
    if (stationary.some((s) => intersects(sa, s, 30) || intersects(sb, s, 30))) continue;
    delta = { dx, dy };
    break;
  }
  if (!delta) throw new Error('M1: kein freies Delta gefunden');
  let midOk = null;
  let midPos = null;
  await dragNode('a', delta.dx, delta.dy, async () => {
    await sleep(150); // React-Render abwarten
    const mid = (await rects()).b;
    midPos = { x: Math.round(mid.x), y: Math.round(mid.y) };
    midOk = Math.abs(mid.x - (before.b.x + delta.dx / 2)) < 30 && Math.abs(mid.y - (before.b.y + delta.dy / 2)) < 30;
  });
  const after = await rects();
  const movedA = Math.abs(after.a.x - (before.a.x + delta.dx)) < 6 && Math.abs(after.a.y - (before.a.y + delta.dy)) < 6;
  const movedB = Math.abs(after.b.x - (before.b.x + delta.dx)) < 6 && Math.abs(after.b.y - (before.b.y + delta.dy)) < 6;
  const othersStill = ['c', 'd', 'e'].every((id) => Math.abs(after[id].x - before[id].x) < 3 && Math.abs(after[id].y - before[id].y) < 3);
  check('M1: selektierte a+b gemeinsam verschoben (fluessig mitten im Drag)',
    selM1.includes('a') && selM1.includes('b') && movedA && movedB && othersStill && midOk === true,
    `sel=${JSON.stringify(selM1)}, delta=${JSON.stringify(delta)}, a=${movedA}, b=${movedB}, andere=${othersStill}, mittenImDrag=${midOk}, midB=${JSON.stringify(midPos)}, erwartetB=(${Math.round(before.b.x + delta.dx / 2)},${Math.round(before.b.y + delta.dy / 2)})`);

  // ---- M2: Mehrfachverschieben mit Ueberlappung — alles snappt zurueck + Toast ----
  await loadTodos(SINGLE_TODOS, 0);
  await selectViaButtons(['a', 'b']);
  const before2 = await rects();
  // a genau auf c ziehen -> Ueberlappung erzwingen
  const dx2 = before2.c.x + before2.c.w / 2 - (before2.a.x + before2.a.w / 2);
  const dy2 = before2.c.y + before2.c.h / 2 - (before2.a.y + before2.a.h / 2);
  await dragNode('a', dx2, dy2);
  const after2 = await rects();
  const backA = Math.abs(after2.a.x - before2.a.x) < 5 && Math.abs(after2.a.y - before2.a.y) < 5;
  const backB = Math.abs(after2.b.x - before2.b.x) < 5 && Math.abs(after2.b.y - before2.b.y) < 5;
  const toast2 = await exec(`return (() => { const els = [...document.querySelectorAll('div')].filter((d) => d.textContent.includes('Überlappung')); return els.length > 0; })()`);
  check('M2: Ueberlappung beim Mehrfachverschieben — beide snapten zurueck + Toast',
    backA && backB && toast2, `aZurueck=${backA}, bZurueck=${backB}, toast=${toast2}`);

  // ---- C1: Band mit Middle-Node (a->b->c) ist ein/ausklappbar ----
  await loadTodos(BAND_TODOS, 3);
  const collapseBtn = await exec(`return !!document.querySelector('.react-flow__node[data-id="band:a"] .todo-band-collapse')`);
  await exec(`return (() => { document.querySelector('.react-flow__node[data-id="band:a"] .todo-band-collapse')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
  await sleep(900);
  const collapsedState = JSON.parse(await exec(`return JSON.stringify({
    blackbox: !!document.querySelector('.react-flow__node[data-id="band:a"].react-flow__node-blackbox'),
    bHidden: !document.querySelector('.react-flow__node[data-id="b"]'),
  })`));
  // Wieder ausklappen
  await exec(`return (() => { document.querySelector('.react-flow__node[data-id="band:a"] .todo-blackbox-expand')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
  await sleep(900);
  const expandedState = await exec(`return !!document.querySelector('.react-flow__node[data-id="b"]') && !document.querySelector('.react-flow__node[data-id="band:a"].react-flow__node-blackbox')`);
  check('C1: Band mit Middle-Node einklappbar (Blackbox) und ausklappbar',
    collapseBtn && collapsedState.blackbox && collapsedState.bHidden && expandedState,
    `btn=${collapseBtn}, blackbox=${collapsedState.blackbox}, bHidden=${collapsedState.bHidden}, expanded=${expandedState}`);

  // ---- C2: Band ohne Middle-Node (x->y, nur Start+End) NICHT ein/ausklappbar ----
  const noCollapseBtn = await exec(`return !document.querySelector('.react-flow__node[data-id="band:x"] .todo-band-collapse')`);
  const noBlackbox = await exec(`return !document.querySelector('.react-flow__node[data-id="band:x"].react-flow__node-blackbox')`);
  const xyVisible = await exec(`return !!document.querySelector('.react-flow__node[data-id="x"]') && !!document.querySelector('.react-flow__node[data-id="y"]')`);
  check('C2: Band ohne Middle-Node hat keinen Collapse-Button und bleibt ausgeklappt',
    noCollapseBtn && noBlackbox && xyVisible, `keinBtn=${noCollapseBtn}, keinBlackbox=${noBlackbox}, x+y=${xyVisible}`);
} finally {
  await browser.close();
  srv.close();
}
const failed = results.filter((r) => !r.pass);
console.log(`\n=== Fix-Verifikation: ${results.length - failed.length}/${results.length} bestanden ===`);
process.exitCode = failed.length ? 1 : 0;
