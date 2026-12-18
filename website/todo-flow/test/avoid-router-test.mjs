// Phase 1/3/Switch: avoidRouter-Adapter (libavoid-js) — pts-Vertrag und
// Docking-Regeln verifizieren. Laeuft direkt in Node (Type-Stripping,
// libavoid-js laedt die wasm-Datei selbst); kein Bundling noetig.
import { routeAllAvoid, AvoidRouterEngine, ensureAvoidLoaded } from '../src/features/todoFlow/avoidRouter.ts';

await ensureAvoidLoaded();

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`);
};

const W = 180, H = 72;
const box = (id, x, y, extra = {}) => ({ id, x, y, w: W, h: H, dockable: true, inCount: 1, outCount: 1, ...extra });
const edge = (id, source, target, sourceHandle = 0, targetHandle = 0) => ({ id, source, target, sourceHandle, targetHandle });

function segHitsRect(x1, y1, x2, y2, r) {
  const EPS = 1.5;
  const rr = { x1: r.x + EPS, y1: r.y + EPS, x2: r.x + r.w - EPS, y2: r.y + r.h - EPS };
  const dx = x2 - x1, dy = y2 - y1;
  let t0 = 0, t1 = 1;
  const p = [-dx, dx, -dy, dy], q = [x1 - rr.x1, rr.x2 - x1, y1 - rr.y1, rr.y2 - y1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) { if (q[i] < 0) return false; }
    else {
      const t = q[i] / p[i];
      if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
      else { if (t < t0) return false; if (t < t1) t1 = t; }
    }
  }
  return false;
}
function crosses(pts, b) {
  for (let i = 0; i < pts.length - 1; i++) if (segHitsRect(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, b)) return true;
  return false;
}
const handleOut = (b, i, count) => ({ x: b.x + b.w, y: b.y + ((i + 1) / (count + 1)) * b.h });
const handleIn = (b, i, count) => ({ x: b.x, y: b.y + ((i + 1) / (count + 1)) * b.h });
const eq = (a, b) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;

// Dichter Graph (6 Boxen, 8 Kanten) mit EXCLUSIVEN Handles pro Kante — so
// vergibt es die App auch (jede Kante own out-/in-Index). Co-located Pins
// (gleicher Index + Count auf derselben Box) verhindert libavoid das Docking.
function denseGraph() {
  const positions = [[0, 0], [300, 0], [600, 0], [0, 200], [300, 200], [600, 200]];
  const pairs = [[0, 1], [1, 2], [0, 3], [1, 4], [2, 5], [3, 4], [4, 5], [0, 4]];
  const outC = {}, inC = {};
  const edges = pairs.map(([i, j]) => {
    const s = `n${i}`, t = `n${j}`;
    return {
      id: `n${i}->n${j}`, source: s, target: t,
      sourceHandle: outC[s] = (outC[s] ?? -1) + 1,
      targetHandle: inC[t] = (inC[t] ?? -1) + 1,
    };
  });
  const boxes = positions.map((p, i) => box(`n${i}`, p[0], p[1], {
    outCount: Math.max(1, (outC[`n${i}`] ?? -1) + 1),
    inCount: Math.max(1, (inC[`n${i}`] ?? -1) + 1),
  }));
  return { boxes, edges };
}

// T1: einfach + Docking exakt + Richtungen
{
  const boxes = [box('a', 0, 0), box('b', 500, 0)];
  const routes = routeAllAvoid(boxes, [edge('a->b', 'a', 'b')]);
  const pts = routes.get('a->b');
  const s = handleOut(boxes[0], 0, 1), t = handleIn(boxes[1], 0, 1);
  const firstHorizontalRight = pts[1].y === pts[0].y && pts[1].x >= pts[0].x;
  const lastHorizontalFromLeft = pts[pts.length - 1].y === pts[pts.length - 2].y && pts[pts.length - 1].x >= pts[pts.length - 2].x;
  check('T1 einfach: Docking exakt + Richtungen + keine Kreuzung',
    pts.length >= 2 && eq(pts[0], s) && eq(pts[pts.length - 1], t)
    && firstHorizontalRight && lastHorizontalFromLeft
    && !crosses(pts, boxes[0]) && !crosses(pts, boxes[1]),
    JSON.stringify(pts));
}
// T2: RTL
{
  const boxes = [box('a', 700, 0), box('b', 0, 0)];
  const routes = routeAllAvoid(boxes, [edge('a->b', 'a', 'b')]);
  const pts = routes.get('a->b');
  const s = handleOut(boxes[0], 0, 1), t = handleIn(boxes[1], 0, 1);
  const firstHorizontalRight = pts[1].y === pts[0].y && pts[1].x >= pts[0].x;
  const lastHorizontalFromLeft = pts[pts.length - 1].y === pts[pts.length - 2].y && pts[pts.length - 1].x >= pts[pts.length - 2].x;
  check('T2 RTL: Loop um Boxen, Docking exakt, Richtungen',
    pts.length >= 2 && eq(pts[0], s) && eq(pts[pts.length - 1], t)
    && firstHorizontalRight && lastHorizontalFromLeft
    && !crosses(pts, boxes[0]) && !crosses(pts, boxes[1]),
    JSON.stringify(pts));
}
// T3: Hindernis (auch dockable Box ohne Kante ist Obstacle)
{
  const boxes = [box('a', 0, 0), box('b', 700, 0), box('x', 300, -20)];
  const routes = routeAllAvoid(boxes, [edge('a->b', 'a', 'b')]);
  const pts = routes.get('a->b');
  check('T3 Hindernis umfahren', pts.length >= 2 && !crosses(pts, boxes[2]), JSON.stringify(pts));
}
// T4: dichter Graph (6 Boxen, 8 Kanten)
{
  const { boxes, edges } = denseGraph();
  const routes = routeAllAvoid(boxes, edges);
  let allClear = true;
  const bad = [];
  for (const e of edges) {
    const pts = routes.get(e.id);
    let badEdge = !pts || pts.length < 2;
    for (const b of boxes) if (pts && crosses(pts, b)) badEdge = true;
    if (badEdge) { allClear = false; bad.push(e.id); }
  }
  check('T4 dichter Graph: alle 8 Kanten kreuzungsfrei', allClear, bad.join(','));
}
// T5: mehrere Haendel pro Seite — exakte Handle-Positionen
{
  const boxes = [
    box('a', 0, 0, { outCount: 2 }),
    box('b', 500, 0, { inCount: 2 }),
    box('c', 500, 300),
    box('d', 0, 300),
  ];
  const edges = [
    edge('a->b', 'a', 'b', 0, 0),
    edge('a->c', 'a', 'c', 1, 0),
    edge('d->b', 'd', 'b', 0, 1),
  ];
  const routes = routeAllAvoid(boxes, edges);
  const p1 = routes.get('a->b'), p2 = routes.get('a->c'), p3 = routes.get('d->b');
  const s1 = handleOut(boxes[0], 0, 2), s2 = handleOut(boxes[0], 1, 2);
  const t3 = handleIn(boxes[1], 1, 2);
  check('T5 Haendel exakt: out-0/out-1 und in-1',
    eq(p1[0], s1) && eq(p2[0], s2) && eq(p3[p3.length - 1], t3),
    `a->b start=${JSON.stringify(p1[0])} erwartet=${JSON.stringify(s1)}; a->c start=${JSON.stringify(p2[0])} erwartet=${JSON.stringify(s2)}; d->b end=${JSON.stringify(p3[p3.length - 1])} erwartet=${JSON.stringify(t3)}`);
}
// T6: Band-Umriss (nicht dockable) ist nur Obstacle
{
  const boxes = [box('a', 0, 0), box('b', 700, 0), { id: 'band:a', x: 250, y: -30, w: 300, h: 140, dockable: false }];
  const routes = routeAllAvoid(boxes, [edge('a->b', 'a', 'b')]);
  const pts = routes.get('a->b');
  check('T6 Band-Umriss umfahren', pts.length >= 2 && !crosses(pts, boxes[2]), JSON.stringify(pts));
}

// T7: Engine setGraph liefert identische Routen wie routeAllAvoid
{
  const { boxes, edges } = denseGraph();
  const direct = routeAllAvoid(boxes, edges);
  const engine = new AvoidRouterEngine();
  const viaEngine = engine.setGraph(boxes, edges);
  let equal = direct.size === viaEngine.size;
  for (const [id, pts] of direct) {
    const other = viaEngine.get(id);
    if (!other || other.length !== pts.length) { equal = false; break; }
    for (let i = 0; i < pts.length; i++) if (!eq(pts[i], other[i])) { equal = false; break; }
  }
  check('T7 Engine setGraph == routeAllAvoid (identische Routen)', equal);
}
// T8: updatePositions (Drag) — inkrementell, Docking am neuen Handle, kreuzungsfrei
{
  let { boxes, edges } = denseGraph();
  const engine = new AvoidRouterEngine();
  engine.setGraph(boxes, edges);
  // Box n4 dragged um (60, 40)
  boxes = boxes.map((b) => b.id === 'n4' ? { ...b, x: b.x + 60, y: b.y + 40 } : b);
  const routes = engine.updatePositions(boxes);
  let allClear = true;
  let dockingOk = true;
  for (const e of edges) {
    const pts = routes.get(e.id);
    if (!pts || pts.length < 2) { allClear = false; continue; }
    for (const b of boxes) if (crosses(pts, b)) allClear = false;
    if (e.source === 'n4') {
      const n4box = boxes.find((b) => b.id === 'n4');
      const s = handleOut(n4box, e.sourceHandle, n4box.outCount);
      if (!eq(pts[0], s)) dockingOk = false;
    }
    if (e.target === 'n4') {
      const n4box = boxes.find((b) => b.id === 'n4');
      const t = handleIn(n4box, e.targetHandle, n4box.inCount);
      if (!eq(pts[pts.length - 1], t)) dockingOk = false;
    }
  }
  // Referenz: frischer Full-Rebuild mit denselben Positionen muss matchen
  const direct = routeAllAvoid(boxes, edges);
  let matchesFull = true;
  for (const [id, pts] of direct) {
    const other = routes.get(id);
    if (!other || other.length !== pts.length) { matchesFull = false; break; }
    for (let i = 0; i < pts.length; i++) if (!eq(pts[i], other[i])) { matchesFull = false; break; }
  }
  const dbg = [];
  for (const e of edges) {
    if (e.source !== 'n4' && e.target !== 'n4') continue;
    const pts = routes.get(e.id);
    dbg.push(`${e.id}: start=${JSON.stringify(pts[0])} end=${JSON.stringify(pts[pts.length - 1])}`);
  }
  const n4 = boxes.find((b) => b.id === 'n4');
  check('T8 updatePositions: kreuzungsfrei + Docking am neuen Handle + == Full-Rebuild',
    allClear && dockingOk && matchesFull, `clear=${allClear}, docking=${dockingOk}, fullMatch=${matchesFull}; n4=${JSON.stringify(n4)}; ${dbg.join(' | ')}`);
}

const failed = results.filter((r) => !r.pass);
console.log(`\n=== Phase-1-Adapter: ${results.length - failed.length}/${results.length} bestanden ===`);
process.exitCode = failed.length ? 1 : 0;
