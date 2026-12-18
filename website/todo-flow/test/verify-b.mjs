// Funktionale Verifikation von Agent B's neuen Features.
// Usage: node test/verify-b.mjs
import { startStaticServer } from './static-server.mjs';
import path from 'node:path';
import { SET_AND_WAIT_SRC } from './shared.mjs';

const ROOT = path.resolve('.');
const PORT = 5411;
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

async function loadBase() {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate('localStorage.clear()');
  await page.goto(BASE + '#debug', { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  await exec(`window.__setV2(true); return 1`);
  await sleep(400);
  await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(BASE_TODOS)}, 5, 3)`);
  await sleep(500);
}

const selectedIds = async () => JSON.parse(await exec(`return JSON.stringify([...document.querySelectorAll('.react-flow__node.selected')].map((el) => el.dataset.id))`));
const movedIds = async () => JSON.parse(await exec(`return JSON.stringify([...document.querySelectorAll('.react-flow__node.moved')].map((el) => el.dataset.id))`));
const nodeCount = async () => await exec(`return document.querySelectorAll('.react-flow__node:not([data-id^="band:"])').length`);

try {
  await loadBase();

  // ---- T1: Selektions-Button toggelt Selection ----
  const selectBtn = await page.$('.react-flow__node[data-id="a"] .todo-node-select');
  await page.hover('.react-flow__node[data-id="a"]');
  if (selectBtn) await selectBtn.click(); else await exec(`return (() => { document.querySelector('.react-flow__node[data-id="a"] .todo-node-select')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
  await sleep(400);
  const sel1 = await selectedIds();
  check('T1: Selektions-Button selektiert Node a', sel1.includes('a'), `selected=${JSON.stringify(sel1)}`);

  // ---- T2: Selektion-abbrechen-Button leert Selection ----
  const cancelBtn = await page.$(`button::-p-text(Selektion aufheben)`);
  const cancelVisible = await exec(`return (() => { const btns = [...document.querySelectorAll('button')]; const b = btns.find((x) => x.textContent.includes('Selektion aufheben')); if (b) { b.click(); return 'clicked'; } return 'not-found'; })()`);
  await sleep(400);
  const sel2 = await selectedIds();
  check('T2: Selektion-abbrechen-Button leert Selection', cancelVisible === 'clicked' && sel2.length === 0, `btn=${cancelVisible}, selected=${JSON.stringify(sel2)}`);

  // ---- T3: movedIds nach Whole-Node-Drop + Click-Reset ----
  // Whole-Node-Drop: vom out-Handle von a auf Box e ziehen -> a->e verbunden, a moved
  const aHandle = await page.$('.react-flow__node[data-id="a"] .react-flow__handle-right');
  const aHb = await aHandle.boundingBox();
  const eBox = await (await page.$('.react-flow__node[data-id="e"]')).boundingBox();
  await page.mouse.move(aHb.x + aHb.width / 2, aHb.y + aHb.height / 2);
  await page.mouse.down();
  await page.mouse.move(aHb.x + aHb.width / 2 + 1, aHb.y + aHb.height / 2 + 1);
  for (let i = 1; i <= 8; i++) await page.mouse.move(aHb.x + aHb.width / 2 + ((eBox.x + eBox.width / 2 - (aHb.x + aHb.width / 2)) * i) / 8, aHb.y + aHb.height / 2 + ((eBox.y + eBox.height / 2 - (aHb.y + aHb.height / 2)) * i) / 8);
  await page.mouse.up();
  await sleep(700);
  const edgeExists = await exec(`return !!document.querySelector('.react-flow__edge[data-id="a->e"], .react-flow__edge[data-id="e->a"]')`);
  const moved1 = await movedIds();
  check('T3a: moved-Klasse nach Drop-Verbindung', edgeExists && moved1.length > 0, `edge=${edgeExists}, moved=${JSON.stringify(moved1)}`);
  // Globaler Click leert movedIds
  await page.mouse.click(700, 450);
  await sleep(400);
  const moved2 = await movedIds();
  check('T3b: Click leert moved-Klasse', moved2.length === 0, `moved=${JSON.stringify(moved2)}`);

  // ---- T4: Snap-back + Toast bei Überlappung ----
  await loadBase();
  const bBox = await (await page.$('.react-flow__node[data-id="b"]')).boundingBox();
  const cBox = await (await page.$('.react-flow__node[data-id="c"]')).boundingBox();
  const bBefore = JSON.parse(await exec(`return JSON.stringify((() => { const r = document.querySelector('.react-flow__node[data-id="b"]').getBoundingClientRect(); return { x: r.left, y: r.top }; })())`));
  // Node b direkt ÜBER Node c dragged (Überlappung)
  await page.mouse.move(bBox.x + bBox.width / 2, bBox.y + bBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(bBox.x + bBox.width / 2 + 1, bBox.y + bBox.height / 2 + 1);
  for (let i = 1; i <= 8; i++) await page.mouse.move(bBox.x + bBox.width / 2 + ((cBox.x - bBox.x) * i) / 8, bBox.y + bBox.height / 2 + ((cBox.y - bBox.y) * i) / 8);
  await page.mouse.up();
  await sleep(700);
  const bAfter = JSON.parse(await exec(`return JSON.stringify((() => { const r = document.querySelector('.react-flow__node[data-id="b"]').getBoundingClientRect(); return { x: r.left, y: r.top }; })())`));
  const toastVisible = await exec(`return (() => { const els = [...document.querySelectorAll('div')].filter((d) => d.textContent.includes('Überlappung')); return els.length > 0; })()`);
  const snappedBack = Math.abs(bAfter.x - bBefore.x) < 5 && Math.abs(bAfter.y - bBefore.y) < 5;
  check('T4: Snap-back + Toast bei Überlappung', snappedBack && toastVisible, `snapBack=${snappedBack}, toast=${toastVisible}, b:(${bBefore.x.toFixed(0)},${bBefore.y.toFixed(0)})->(${bAfter.x.toFixed(0)},${bAfter.y.toFixed(0)})`);

  // ---- T5: Undo/Redo ----
  await loadBase();
  const n0 = await nodeCount();
  // Todo e löschen via ×-Button
  await exec(`return (() => { document.querySelector('.react-flow__node[data-id="e"] .todo-node-delete')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
  await sleep(500);
  const n1 = await nodeCount();
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await sleep(500);
  const n2 = await nodeCount();
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.press('z');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  await sleep(500);
  const n3 = await nodeCount();
  check('T5: Undo/Redo (Strg+Z / Strg+Shift+Z)', n0 === 5 && n1 === 4 && n2 === 5 && n3 === 4,
    `nodes: ${n0} -> löschen ${n1} -> undo ${n2} -> redo ${n3}`);
} finally {
  await browser.close();
  srv.close();
}
const failed = results.filter((r) => !r.pass);
console.log(`\n=== B-Features: ${results.length - failed.length}/${results.length} bestanden ===`);
process.exitCode = failed.length ? 1 : 0;
