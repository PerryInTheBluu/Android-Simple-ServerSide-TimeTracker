// Verifikation: Right-to-Left-Pfeile (Start rechts vom Ziel) muessen
// obstacle-frei routet werden, und Pfeile duerfen keine Boxen kreuzen.
// Usage: node test/verify-arrows.mjs
import { startStaticServer } from './static-server.mjs';
import path from 'node:path';
import { SET_AND_WAIT_SRC } from './shared.mjs';

const ROOT = path.resolve('.');
const PORT = 5416;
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

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${name} — ${detail}`);
};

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

async function zoomOut(steps = 2) {
  await page.mouse.move(700, 450);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel({ deltaY: 500 });
    await sleep(350);
  }
  await sleep(400);
}

const rectOf = async (id) => JSON.parse(await exec(`return JSON.stringify((() => {
  const el = document.querySelector('.react-flow__node[data-id="${id}"]');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
})())`));

async function dragNodeTo(id, targetCx, targetCy) {
  const r = await rectOf(id);
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 1, cy + 1);
  for (let i = 1; i <= 10; i++) await page.mouse.move(cx + ((targetCx - cx) * i) / 10, cy + ((targetCy - cy) * i) / 10);
  await page.mouse.up();
  await sleep(700);
}

async function connectWholeNode(sourceId, targetId) {
  const handle = await page.$(`.react-flow__node[data-id="${sourceId}"] .react-flow__handle-right`);
  const hb = await handle.boundingBox();
  const t = await rectOf(targetId);
  const sx = hb.x + hb.width / 2, sy = hb.y + hb.height / 2;
  const tx = t.x + t.w / 2, ty = t.y + t.h / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + 1, sy + 1);
  for (let i = 1; i <= 8; i++) await page.mouse.move(sx + ((tx - sx) * i) / 8, sy + ((ty - sy) * i) / 8);
  await page.mouse.up();
  await sleep(700);
}

const edgeInfo = async (edgeId) => JSON.parse(await exec(`return JSON.stringify((() => {
  const g = document.querySelector('.react-flow__edge[data-id="${edgeId}"]');
  if (!g) return null;
  const p = g.querySelector('.todo-edge-path');
  return { d: p?.getAttribute('d') ?? null };
})())`));
const violations = async () => JSON.parse(await exec(`return JSON.stringify(window.__violations ?? [])`));

try {
  // ---- RTL: a+e Singles, a wird RECHTS von e gezogen, dann a->e ----
  await loadTodos([
    { id: 'a', title: 'A', deps: [], tags: [] },
    { id: 'e', title: 'E', deps: [], tags: [] },
  ], 0);
  await zoomOut(2);
  const eR = await rectOf('e');
  const aR = await rectOf('a');
  // a vollstaendig rechts von e (mit Luft), innerhalb des Viewports
  const targetCx = eR.x + eR.w + aR.w / 2 + 60;
  await dragNodeTo('a', targetCx, eR.y + eR.h / 2);
  const aAfter = await rectOf('a');
  const eAfter = await rectOf('e');
  const isRTL = aAfter.x > eAfter.x;
  await connectWholeNode('a', 'e');
  const infoRTL = await edgeInfo('a->e');
  const vRTL = await violations();
  await page.screenshot({ path: '/tmp/rtl-repro.png' });
  check('RTL: a->e bei a rechts von e erstellt, Pfad gueltig, keine Violations',
    isRTL && !!infoRTL?.d && !infoRTL.d.includes('NaN') && vRTL.length === 0,
    `RTL=${isRTL}, edge=${!!infoRTL?.d}, nan=${infoRTL?.d?.includes('NaN')}, violations=${JSON.stringify(vRTL)}`);

  // ---- THROUGH: BASE, a rechts von d ziehen -> a->b/a->d sind RTL ----
  await loadTodos(BASE_TODOS, 3);
  await zoomOut(2);
  const dR = await rectOf('d');
  const aR2 = await rectOf('a');
  await dragNodeTo('a', dR.x + dR.w + aR2.w / 2 + 60, dR.y + dR.h / 2);
  const aT = await rectOf('a');
  const dT = await rectOf('d');
  const isRTL2 = aT.x > dT.x;
  const vT = await violations();
  const infoAB = await edgeInfo('a->b');
  const infoAD = await edgeInfo('a->d');
  await page.screenshot({ path: '/tmp/through-repro.png' });
  check('THROUGH: RTL nach Verschieben — keine Box-Kreuzungen (Violations leer)',
    isRTL2 && vT.length === 0 && !!infoAB?.d && !!infoAD?.d,
    `RTL=${isRTL2}, violations=${JSON.stringify(vT)}`);
} finally {
  await browser.close();
  srv.close();
}
const failed = results.filter((r) => !r.pass);
console.log(`\n=== Arrow-Verifikation: ${results.length - failed.length}/${results.length} bestanden ===`);
process.exitCode = failed.length ? 1 : 0;
