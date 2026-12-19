// Kombinierte Verifikation von Agent A (Node-UI) und Agent B (Graph-Logic)
// auf dem gemergten Stand: A-Features, B-Kernfeatures und A×B-Wechselwirkungen.
// Usage: node test/verify-ab.mjs
import { startStaticServer } from './static-server.mjs';
import path from 'node:path';
import { SET_AND_WAIT_SRC } from './shared.mjs';

const ROOT = path.resolve('.');
const PORT = 5412;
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

  // ---- A1: Handle-Hitbox ~18px CSS, sichtbarer Punkt bleibt 6px ----
  // getBoundingClientRect ist zoom-abhaengig; computed style zeigt die CSS-Groesse.
  const hit = JSON.parse(await exec(`return JSON.stringify((() => {
    const h = document.querySelector('.react-flow__node[data-id="a"] .react-flow__handle-right');
    const r = h.getBoundingClientRect();
    const cs = getComputedStyle(h);
    const after = getComputedStyle(h, '::after');
    return { cssW: cs.width, cssH: cs.height, rectW: r.width, dot: after.width };
  })())`));
  const zoom = hit.rectW / 18; // effektiver Zoom aus gerenderter Hitbox
  check('A1: Hitbox 18px CSS, Punkt 6px', hit.cssW === '18px' && hit.cssH === '18px' && hit.dot === '6px',
    `css=${hit.cssW}x${hit.cssH}, punkt=${hit.dot}, rect=${hit.rectW.toFixed(1)} (zoom~${zoom.toFixed(2)})`);

  // ---- A2: Button-Group oben rechts: Selektions-Kreis links, × ganz rechts ----
  const btns = JSON.parse(await exec(`return JSON.stringify((() => {
    const n = document.querySelector('.react-flow__node[data-id="a"]');
    const sel = n.querySelector('.todo-node-select');
    const del = n.querySelector('.todo-node-delete');
    if (!sel || !del) return { sel: !!sel, del: !!del };
    const rs = sel.getBoundingClientRect(); const rd = del.getBoundingClientRect();
    return { sel: true, del: true, selX: rs.x, delX: rd.x };
  })())`));
  check('A2: Buttons vorhanden, Selektion links von Loeschen', btns.sel && btns.del && btns.selX < btns.delX,
    `sel=${btns.sel}, del=${btns.del}, selX=${btns.selX?.toFixed(0)}, delX=${btns.delX?.toFixed(0)}`);

  // ---- X5 (B A4): Rechtsclick-Kontextmenü (Tag-Editor) unverändert ----
  const aBox = await (await page.$('.react-flow__node[data-id="a"]')).boundingBox();
  await page.mouse.click(aBox.x + aBox.width / 2, aBox.y + aBox.height / 2, { button: 'right' });
  await sleep(400);
  const menuOpen = await exec(`return (() => { const m = document.querySelector('.todo-flow-menu'); return m ? m.textContent.includes('Tags') : false; })()`);
  await page.mouse.click(700, 450);
  await sleep(300);
  const menuClosed = await exec(`return !document.querySelector('.todo-flow-menu')`);
  check('X5: Rechtsclick oeffnet Tag-Editor, Klick schliesst', menuOpen && menuClosed, `open=${menuOpen}, closed=${menuClosed}`);

  // ---- X1 (A×B): Selektions-Kreis (A) selektiert via onToggleSelect (B),
  //       Selektion-abbrechen-Button (B) leert ----
  await exec(`return (() => { document.querySelector('.react-flow__node[data-id="a"] .todo-node-select')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
  await sleep(400);
  const selX1 = await selectedIds();
  await exec(`return (() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Selektion aufheben')); if (b) { b.click(); return 'clicked'; } return 'not-found'; })()`);
  await sleep(400);
  const selX1b = await selectedIds();
  check('X1: Kreis-Button selektiert, Abbrechen-Button leert', selX1.includes('a') && selX1b.length === 0,
    `nachKreis=${JSON.stringify(selX1)}, nachAbbruch=${JSON.stringify(selX1b)}`);

  // ---- X3 (A×B): Whole-Node-Drop startet 6px CSS NEBEN der Handle-Mitte
  //       (vertikal, damit der horizontale Kantenpfad nicht abfaengt) —
  //       ausserhalb der alten 6px-Hitbox (±3px), innerhalb der neuen 18px
  //       (±9px). Verbindung a->e muss trotzdem entstehen + moved-Klasse. ----
  const aHandle = await page.$('.react-flow__node[data-id="a"] .react-flow__handle-right');
  const aHb = await aHandle.boundingBox();
  const cx = aHb.x + aHb.width / 2;
  const cy = aHb.y + aHb.height / 2 + 6 * zoom; // 6px CSS versetzt (zoom-korrigiert)
  const eBox = await (await page.$('.react-flow__node[data-id="e"]')).boundingBox();
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 1, cy + 1);
  for (let i = 1; i <= 8; i++) await page.mouse.move(cx + ((eBox.x + eBox.width / 2 - cx) * i) / 8, cy + ((eBox.y + eBox.height / 2 - cy) * i) / 8);
  await page.mouse.up();
  await sleep(700);
  const edgeX3 = await exec(`return !!document.querySelector('.react-flow__edge[data-id="a->e"], .react-flow__edge[data-id="e->a"]')`);
  const movedX3 = await movedIds();
  check('X3: Drop aus 6px-versetzter Hitbox erzeugt Kante + moved', edgeX3 && movedX3.includes('a'),
    `edge=${edgeX3}, moved=${JSON.stringify(movedX3)}`);

  // ---- A3 + X4 (A×B): moved-Farbe ungleich Selektions-Farbe UND Standard ----
  // Node a ist moved (aus X3), Node b wird per Kreis-Button selektiert,
  // Node c bleibt unbehandelt (Standard-Rand). moved muss sich von BEIDEN
  // unterscheiden — sonst waere der Hinweis nur formal per Klasse vorhanden. ----
  await exec(`return (() => { document.querySelector('.react-flow__node[data-id="b"] .todo-node-select')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
  await sleep(400);
  const colors = JSON.parse(await exec(`return JSON.stringify((() => {
    const movedNode = document.querySelector('.react-flow__node.moved .todo-node');
    const selNode = document.querySelector('.react-flow__node.selected .todo-node');
    const plainNode = document.querySelector('.react-flow__node[data-id="c"] .todo-node');
    return {
      moved: movedNode ? getComputedStyle(movedNode).borderColor : null,
      selected: selNode ? getComputedStyle(selNode).borderColor : null,
      plain: plainNode ? getComputedStyle(plainNode).borderColor : null,
    };
  })())`));
  check('A3/X4: moved-Farbe != Selektion und != Standard', !!colors.moved && !!colors.selected && !!colors.plain && colors.moved !== colors.selected && colors.moved !== colors.plain,
    `moved=${colors.moved}, selected=${colors.selected}, plain=${colors.plain}`);

  // ---- X2 (A×B): ×-Loeschen (A) + Undo-Shortcut (B) + Redo-Button (B) ----
  await loadBase();
  const n0 = await nodeCount();
  await exec(`return (() => { document.querySelector('.react-flow__node[data-id="e"] .todo-node-delete')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
  await sleep(500);
  const n1 = await nodeCount();
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await sleep(500);
  const n2 = await nodeCount();
  await exec(`return (() => { document.querySelector('button[title^="Redo"]')?.click(); return 1; })()`);
  await sleep(500);
  const n3 = await nodeCount();
  check('X2: Loeschen (A) + Strg+Z Undo + Redo-Button (B)', n0 === 5 && n1 === 4 && n2 === 5 && n3 === 4,
    `nodes: ${n0} -> loeschen ${n1} -> undo ${n2} -> redo ${n3}`);

  // ---- X6: Tag ueber Mehrfachselektion auf alle selektierten Notes ----
  await loadBase();
  const nodeTags = async (id) => JSON.parse(await exec(`return JSON.stringify((() => {
    const n = document.querySelector('.react-flow__node[data-id="${id}"] .todo-node');
    return n ? [...n.querySelectorAll('.todo-node-tag')].map((t) => t.textContent) : [];
  })())`));
  // a und b per Kreis-Button selektieren
  for (const id of ['a', 'b']) {
    await exec(`return (() => { document.querySelector('.react-flow__node[data-id="${id}"] .todo-node-select')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 1; })()`);
    await sleep(250);
  }
  const selX6 = await selectedIds();
  // Tag per Button hinzufuegen
  await page.type('.todo-sel-tag-input', 'Übung');
  await exec(`return (() => { document.querySelector('.todo-sel-tag-add-btn')?.click(); return 1; })()`);
  await sleep(500);
  const tagsA = await nodeTags('a');
  const tagsB = await nodeTags('b');
  const tagsC = await nodeTags('c');
  const inputCleared = await exec(`return document.querySelector('.todo-sel-tag-input')?.value === ''`);
  // Zweiter Tag per Enter-Taste
  await page.type('.todo-sel-tag-input', 'Klausur');
  await page.keyboard.press('Enter');
  await sleep(500);
  const tagsA2 = await nodeTags('a');
  const tagsB2 = await nodeTags('b');
  check('X6: Tag via Mehrfachselektion auf a+b (Button + Enter), nicht auf c',
    selX6.includes('a') && selX6.includes('b') && selX6.length === 2
    && tagsA.includes('Übung') && tagsB.includes('Übung') && !tagsC.includes('Übung')
    && inputCleared && tagsA2.includes('Klausur') && tagsB2.includes('Klausur'),
    `sel=${JSON.stringify(selX6)}, a=[${tagsA2}], b=[${tagsB2}], c=[${tagsC}], cleared=${inputCleared}`);
  // Selektion aufheben -> Tag-Leiste verschwindet
  await exec(`return (() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Selektion aufheben')); if (b) { b.click(); return 'clicked'; } return 'not-found'; })()`);
  await sleep(300);
  const barGone = await exec(`return !document.querySelector('.todo-sel-tag-input')`);
  check('X6b: Tag-Leiste nur bei aktiver Selektion sichtbar', barGone, `gone=${barGone}`);
} finally {
  await browser.close();
  srv.close();
}
const failed = results.filter((r) => !r.pass);
console.log(`\n=== A+B Kombiniert: ${results.length - failed.length}/${results.length} bestanden ===`);
process.exitCode = failed.length ? 1 : 0;
