// Gezielte Reproduktion: Drag von ZWEI selektierten Notes erzeugt Regelverstoesse.
// Usage: node test/repro-two-drag.mjs
import { startStaticServer } from './static-server.mjs';
import path from 'node:path';
import { CHECK_SRC, SET_AND_WAIT_SRC } from './shared.mjs';

const ROOT = path.resolve('.');
const PORT = 5417;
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BASE_TODOS = [
  { id: 'a', title: 'A', deps: [], tags: [] },
  { id: 'b', title: 'B', deps: ['a'], tags: [] },
  { id: 'c', title: 'C', deps: ['b'], tags: [] },
  { id: 'd', title: 'D', deps: ['a'], tags: [] },
  { id: 'e', title: 'E', deps: [], tags: [] },
];

async function loadTodos(todos, edges) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate('localStorage.clear()');
  await page.goto(BASE + '#debug', { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  await exec(`window.__setV2(true); return 1`);
  await sleep(400);
  await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${todos.length}, ${edges})`);
  await sleep(500);
}

const rectOf = async (id) => JSON.parse(await exec(`return JSON.stringify((() => {
  const el = document.querySelector('.react-flow__node[data-id="${id}"]');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
})())`));

async function dragBy(id, dx, dy) {
  const r = await rectOf(id);
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 1, cy + 1);
  for (let i = 1; i <= 8; i++) await page.mouse.move(cx + (dx * i) / 8, cy + (dy * i) / 8);
  await page.mouse.up();
  await sleep(600);
}

async function checkAll(label) {
  await sleep(500);
  const c = JSON.parse(await exec(`return JSON.stringify((${CHECK_SRC})(${JSON.stringify({ skipNodeOverlap: true, skipIsolated: true })}))`));
  const viols = JSON.parse(await exec('return JSON.stringify(window.__violations || [])'));
  const all = [...c.failures, ...viols.map((v) => v.rule + ': ' + v.detail)];
  if (all.length > 0) {
    console.log(`  [VERSTOSS] ${label}: ${JSON.stringify(all, null, 1)}`);
    const dump = JSON.parse(await exec(`return JSON.stringify((window.__debugState ? window.__debugState() : { edges: [], nodes: [] }))`));
    console.log('    edges:', JSON.stringify(dump.edges.map((e) => ({ id: e.id, pts: e.pts }))));
    console.log('    nodes:', JSON.stringify(dump.nodes));
    await page.screenshot({ path: `/tmp/two-drag-${label}.png` });
  } else {
    console.log(`  [ok] ${label}`);
  }
  return all.length;
}

try {
  // Szenario A: Band a->b->c + d + Single e. a+b selektieren, a dragged.
  await loadTodos(BASE_TODOS, 3);
  for (const id of ['a', 'b']) {
    await exec(`return (() => { document.querySelector('.react-flow__node[data-id="${id}"] .todo-node-select')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
    await sleep(250);
  }
  console.log('selektiert:', await exec(`return JSON.stringify([...document.querySelectorAll('.react-flow__node.selected')].map((el) => el.dataset.id))`));
  const deltas = [[120, 80], [-120, 80], [120, -80], [200, 0], [0, 150], [-200, -100], [300, 150], [-300, 150]];
  let failures = 0;
  for (const [dx, dy] of deltas) {
    await dragBy('a', dx, dy);
    failures += await checkAll(`delta-${dx},${dy}`);
  }
  console.log(`\nErgebnis Scenario A (Band-Kinder a+b): ${failures} Verstoesse`);

  // Scenario B: gemischte Selektion — Band-Kind b + Single e (relative vs absolute Koordinaten)
  await loadTodos(BASE_TODOS, 3);
  for (const id of ['b', 'e']) {
    await exec(`return (() => { document.querySelector('.react-flow__node[data-id="${id}"] .todo-node-select')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
    await sleep(250);
  }
  console.log('Scenario B selektiert:', await exec(`return JSON.stringify([...document.querySelectorAll('.react-flow__node.selected')].map((el) => el.dataset.id))`));
  let failuresB = 0;
  for (const [dx, dy] of deltas) {
    await dragBy('b', dx, dy);
    failuresB += await checkAll(`B-delta-${dx},${dy}`);
  }
  console.log(`Ergebnis Scenario B (b+e gemischt): ${failuresB} Verstoesse`);

  // Scenario C: Band-Kind b + Single e, Single e dragged (Multi bewegt beides)
  await loadTodos(BASE_TODOS, 3);
  for (const id of ['b', 'e']) {
    await exec(`return (() => { document.querySelector('.react-flow__node[data-id="${id}"] .todo-node-select')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
    await sleep(250);
  }
  let failuresC = 0;
  for (const [dx, dy] of deltas) {
    await dragBy('e', dx, dy);
    failuresC += await checkAll(`C-delta-${dx},${dy}`);
  }
  console.log(`Ergebnis Scenario C (e dragged, b mit): ${failuresC} Verstoesse`);
} finally {
  await browser.close();
  srv.close();
}
