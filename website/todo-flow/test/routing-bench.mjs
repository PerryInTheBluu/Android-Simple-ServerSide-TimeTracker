// Benchmark libavoid-js: Stern/K5,5/Kette/Grid — Full-Rebuild und inkrementell.
import { routeAllAvoid, AvoidRouterEngine, ensureAvoidLoaded } from '../src/features/todoFlow/avoidRouter.ts';
await ensureAvoidLoaded();

function star(n) {
  const boxes = [
    { id: 's', x: 0, y: 0, w: 180, h: 72, dockable: true, inCount: 1, outCount: n },
    ...Array.from({ length: n }, (_, i) => ({ id: `t${i}`, x: 500, y: i * 100, w: 180, h: 72, dockable: true, inCount: 1, outCount: 1 })),
  ];
  const edges = Array.from({ length: n }, (_, i) => ({ id: `s->t${i}`, source: 's', target: `t${i}`, sourceHandle: i, targetHandle: 0 }));
  return { boxes, edges };
}
function bipartite(k) {
  const boxes = [];
  for (let i = 0; i < k; i++) boxes.push({ id: `l${i}`, x: 0, y: i * 120, w: 180, h: 72, dockable: true, inCount: 1, outCount: k });
  for (let j = 0; j < k; j++) boxes.push({ id: `r${j}`, x: 500, y: j * 120, w: 180, h: 72, dockable: true, inCount: k, outCount: 1 });
  const edges = [];
  for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) edges.push({ id: `l${i}->r${j}`, source: `l${i}`, target: `r${j}`, sourceHandle: j, targetHandle: i });
  return { boxes, edges };
}
function chain(n) {
  const boxes = Array.from({ length: n }, (_, i) => ({ id: `n${i}`, x: i * 260, y: 0, w: 180, h: 72, dockable: true, inCount: 1, outCount: 1 }));
  const edges = Array.from({ length: n - 1 }, (_, i) => ({ id: `e${i}`, source: `n${i}`, target: `n${i + 1}`, sourceHandle: 0, targetHandle: 0 }));
  return { boxes, edges };
}
function grid(cols, rows) {
  const boxes = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) boxes.push({ id: `n${r}_${c}`, x: c * 260, y: r * 160, w: 180, h: 72, dockable: true, inCount: 2, outCount: 2 });
  const edges = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols - 1; c++) edges.push({ id: `h${r}_${c}`, source: `n${r}_${c}`, target: `n${r}_${c + 1}`, sourceHandle: 0, targetHandle: 0 });
  for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols; c++) edges.push({ id: `v${r}_${c}`, source: `n${r}_${c}`, target: `n${r + 1}_${c}`, sourceHandle: 1, targetHandle: 1 });
  return { boxes, edges };
}
const only = process.env.ONLY;
// Langsame Szenarien (Stern n>=20, K5,5) nur auf expliziten ONLY-Wunsch.
const isSlow = (name) => /n=(20|40)|K5,5/.test(name);
for (const [name, g] of [
  ['Stern n=5', star(5)], ['Stern n=10', star(10)], ['Stern n=20', star(20)], ['Stern n=40', star(40)],
  ['K3,3', bipartite(3)], ['K4,4', bipartite(4)], ['K5,5', bipartite(5)], ['Chain 100', chain(100)], ['Grid 10x10', grid(10, 10)],
].filter(([name]) => (only ? name.includes(only) : !isSlow(name)))) {
  console.log(`starte ${name} ...`);
  routeAllAvoid(g.boxes, g.edges); // warmup
  const t0 = performance.now();
  routeAllAvoid(g.boxes, g.edges);
  const full = performance.now() - t0;
  const engine = new AvoidRouterEngine();
  engine.setGraph(g.boxes, g.edges);
  const moved = g.boxes.map((b, i) => i === 1 ? { ...b, x: b.x + 30, y: b.y + 20 } : b);
  const t1 = performance.now();
  engine.updatePositions(moved);
  const inc = performance.now() - t1;
  console.log(`${name} (${g.boxes.length} Boxen, ${g.edges.length} Kanten): Full ${full.toFixed(0)} ms | inkrementell 1 Move ${inc.toFixed(0)} ms`);
}

// In-Star: n Quellen -> ein Ziel (zusaetzlich zu star() oben)
function inStar(n) {
  const boxes = [
    { id: 't', x: 500, y: 0, w: 180, h: 72, dockable: true, inCount: n, outCount: 1 },
    ...Array.from({ length: n }, (_, i) => ({ id: `s${i}`, x: 0, y: i * 100, w: 180, h: 72, dockable: true, inCount: 1, outCount: 1 })),
  ];
  const edges = Array.from({ length: n }, (_, i) => ({ id: `s${i}->t`, source: `s${i}`, target: 't', sourceHandle: 0, targetHandle: i }));
  return { boxes, edges };
}
for (const [name, g] of [['InStar n=5', inStar(5)], ['InStar n=10', inStar(10)], ['InStar n=20', inStar(20)]]
  .filter(([name]) => (only ? name.includes(only) : !isSlow(name)))) {
  console.log(`starte ${name} ...`);
  const t0 = performance.now();
  routeAllAvoid(g.boxes, g.edges);
  console.log(`${name}: Full ${(performance.now() - t0).toFixed(0)} ms`);
}
