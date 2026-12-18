// Obstacle-aware orthogonales Live-Routing fuer manuell verschobene Graphen.
// Einzige Quelle der Wahrheit fuer die gezeichneten Kanten-Pfade (data.pts):
// CustomEdge, Rules-Engine, Hops, Tag-Layout und Debug lesen alle dieselben
// Punkte — deshalb kann ein Live-Pfad nicht mehr am gezeichneten Weg
// vorbei-hoppen oder am Test-Checker vorbei kreuzuen.
//
// Routing: orthogonaler Sichtgraph über "Tracks" (horizontale/vertikale
// Linien durch Start/Ziel sowie an den Lücken aller Hindernis-Boxen).
// Dijkstra mit Richtungs-Zustand (Bend-Penalty fuer wenige Ecken) und
// harter Penalty auf Segmenten, die sich kollinear mit bereits gerouteten
// Kanten überlappen (Korridor-Streuung statt fester Fan-Offsets).
import { NODE_WIDTH, type FlowPoint } from './types';

export interface RouteBox {
  x1: number; y1: number; x2: number; y2: number;
}

const EPS = 1.5; // wie der Test-Checker: Box um EPS verkleinern (Randberuehrung erlaubt)
const GAP = 12; // Track-Abstand zu Hindernis-Boxen
const OVERLAP_MAX = 2; // kollineare Ueberlappung mit anderen Kanten (px)
const TURN_PENALTY = 30; // Kostenzuschlag pro Biegung (in px)
const TAKEN_PENALTY = 100000; // hart: Ueberlappung mit fremder Kante vermeiden

// Liang-Barsky: Segment trifft die (um EPS verkleinerte) Box?
export function segHitsBox(x1: number, y1: number, x2: number, y2: number, b: RouteBox): boolean {
  const r = { x1: b.x1 + EPS, y1: b.y1 + EPS, x2: b.x2 - EPS, y2: b.y2 - EPS };
  const dx = x2 - x1, dy = y2 - y1;
  let t0 = 0, t1 = 1;
  const p = [-dx, dx, -dy, dy], q = [x1 - r.x1, r.x2 - x1, y1 - r.y1, r.y2 - y1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) { if (q[i] < 0) return false; }
    else {
      const t = q[i] / p[i];
      if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
      else { if (t < t0) return false; if (t < t1) t1 = t; }
    }
  }
  return true;
}

// Trifft irgendein Segment der Polyline eine Hindernis-Box?
export function pathHitsObstacles(pts: FlowPoint[], obstacles: RouteBox[]): boolean {
  for (let i = 0; i < pts.length - 1; i++) {
    for (const b of obstacles) {
      if (segHitsBox(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, b)) return true;
    }
  }
  return false;
}

// Laenge der kollinearen Ueberlappung zweier Segmente (0, wenn nicht kollinear).
function collinearOverlap(a: FlowPoint, b: FlowPoint, c: FlowPoint, d: FlowPoint): number {
  const horizA = Math.abs(a.y - b.y) < EPS, horizB = Math.abs(c.y - d.y) < EPS;
  const vertA = Math.abs(a.x - b.x) < EPS, vertB = Math.abs(c.x - d.x) < EPS;
  if (horizA && horizB && Math.abs(a.y - c.y) < EPS) {
    return Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x));
  }
  if (vertA && vertB && Math.abs(a.x - c.x) < EPS) {
    return Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
  }
  return 0;
}

// Trifft Segment a-b eine bereits geroutete Kante kollinear (>OVERLAP_MAX)?
function overlapsTaken(a: FlowPoint, b: FlowPoint, taken: FlowPoint[][]): boolean {
  for (const other of taken) {
    for (let j = 0; j < other.length - 1; j++) {
      if (collinearOverlap(a, b, other[j], other[j + 1]) > OVERLAP_MAX) return true;
    }
  }
  return false;
}

export interface LiveRouteInput {
  s: FlowPoint; // absoluter Start (rechter Handle der Source)
  t: FlowPoint; // absolutes Ziel (linker Handle des Targets)
  obstacles: RouteBox[]; // alle anderen Boxen (absolut), Source/Ziel ausgenommen
  taken: FlowPoint[][]; // pts bereits gerouteter Kanten (Ueberlappungsvermeidung)
}

// Richtung: 0=Start, 1=right, 2=left, 3=up, 4=down (SVG y-down)
const DIRS: [number, number][] = [[0, 0], [1, 0], [-1, 0], [0, -1], [0, 1]];

export function routeLive({ s, t, obstacles, taken }: LiveRouteInput): FlowPoint[] {
  // Tracks: Start/Ziel sowie Luecken vor/hinter jeder Hindernis-Box.
  // zusaetzlich links vom Source und rechts vom Target (Erlaubte approaches,
  // die Source/Ziel-Box selbst duerfen Kanten kreuzen — der Checker nimmt
  // Source/Ziel von den Kreuzungspruefungen aus).
  const xsSet = new Set<number>([s.x, t.x, s.x - GAP, t.x + NODE_WIDTH + GAP]);
  const ysSet = new Set<number>([s.y, t.y]);
  for (const b of obstacles) {
    xsSet.add(b.x1 - GAP);
    xsSet.add(b.x2 + GAP);
    ysSet.add(b.y1 - GAP);
    ysSet.add(b.y2 + GAP);
  }
  const xs = [...xsSet].sort((a, b) => a - b);
  const ys = [...ysSet].sort((a, b) => a - b);
  const nx = xs.length, ny = ys.length;
  const xIndex = new Map(xs.map((v, i) => [v, i]));
  const yIndex = new Map(ys.map((v, i) => [v, i]));

  // Segment-Freigabe und Taken-Penalty pro Graph-Kante vorrechnen.
  const clearH: boolean[][] = [], penH: number[][] = [];
  const clearV: boolean[][] = [], penV: number[][] = [];
  for (let ix = 0; ix < nx; ix++) {
    clearH[ix] = []; penH[ix] = []; clearV[ix] = []; penV[ix] = [];
    for (let iy = 0; iy < ny; iy++) {
      const a = { x: xs[ix], y: ys[iy] };
      if (ix + 1 < nx) {
        const b = { x: xs[ix + 1], y: ys[iy] };
        clearH[ix][iy] = obstacles.every((o) => !segHitsBox(a.x, a.y, b.x, b.y, o));
        penH[ix][iy] = overlapsTaken(a, b, taken) ? TAKEN_PENALTY : 0;
      }
      if (iy + 1 < ny) {
        const b = { x: xs[ix], y: ys[iy + 1] };
        clearV[ix][iy] = obstacles.every((o) => !segHitsBox(a.x, a.y, b.x, b.y, o));
        penV[ix][iy] = overlapsTaken(a, b, taken) ? TAKEN_PENALTY : 0;
      }
    }
  }

  const six = xIndex.get(s.x)!, siy = yIndex.get(s.y)!;
  const tix = xIndex.get(t.x)!, tiy = yIndex.get(t.y)!;
  // Zustand: ((ix * ny) + iy) * 5 + dir
  const stateId = (ix: number, iy: number, dir: number) => (ix * ny + iy) * 5 + dir;
  const dist = new Map<number, number>();
  const prev = new Map<number, number>();
  // Einfache Binary-Heap-PriorityQueue (key, priority)
  const heap: [number, number][] = [];
  const push = (id: number, prio: number) => {
    heap.push([id, prio]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][1] <= heap[i][1]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = (): [number, number] | undefined => {
    if (heap.length === 0) return undefined;
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][1] < heap[m][1]) m = l;
        if (r < heap.length && heap[r][1] < heap[m][1]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };

  const start = stateId(six, siy, 0);
  dist.set(start, 0);
  push(start, 0);
  let goal: number | undefined;
  while (heap.length > 0) {
    const [id, d] = pop()!;
    if (d > (dist.get(id) ?? Infinity)) continue;
    const dir = id % 5;
    const cell = (id - dir) / 5;
    const iy = cell % ny;
    const ix = (cell - iy) / ny;
    if (ix === tix && iy === tiy) { goal = id; break; }
    for (let nd = 1; nd <= 4; nd++) {
      const [dx, dy] = DIRS[nd];
      const nix = ix + dx, niy = iy + dy;
      if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) continue;
      let segClear = false, pen = 0, len = 0;
      if (dx === 1 && clearH[ix][iy]) { segClear = true; pen = penH[ix][iy]; len = xs[ix + 1] - xs[ix]; }
      else if (dx === -1 && clearH[nix][iy]) { segClear = true; pen = penH[nix][iy]; len = xs[ix] - xs[nix]; }
      else if (dy === 1 && clearV[ix][iy]) { segClear = true; pen = penV[ix][iy]; len = ys[iy + 1] - ys[iy]; }
      else if (dy === -1 && clearV[nix][niy]) { segClear = true; pen = penV[nix][niy]; len = ys[iy] - ys[niy]; }
      if (!segClear) continue;
      const turn = dir !== 0 && dir !== nd ? TURN_PENALTY : 0;
      const nd2 = stateId(nix, niy, nd);
      const ndist = d + len + turn + pen;
      if (ndist < (dist.get(nd2) ?? Infinity)) {
        dist.set(nd2, ndist);
        prev.set(nd2, id);
        push(nd2, ndist);
      }
    }
  }

  if (goal === undefined) {
    // Fallback (Best Effort, degenerierter Stand z. B. ueberlappte Nodes,
    // bei denen Start oder Ziel in einer fremden Box versunken ist):
    // Die naive S-Route nur verwenden, wenn sie kollisionsfrei ist — sonst
    // ueber ALLEN Hindernissen hinweg routten. So werden Box-Kreuzungen
    // im Fallback minimized statt guaranteed.
    if (t.x > s.x + 8) {
      const mx = Math.min(Math.max((s.x + t.x) / 2, s.x + 4), t.x - 4);
      const naive: FlowPoint[] = [s, { x: mx, y: s.y }, { x: mx, y: t.y }, t];
      if (!pathHitsObstacles(naive, obstacles)) return naive;
    }
    const minY = Math.min(s.y, t.y, ...obstacles.map((b) => b.y1));
    return [s, { x: s.x + 20, y: s.y }, { x: s.x + 20, y: minY - 24 }, { x: t.x - 20, y: minY - 24 }, { x: t.x - 20, y: t.y }, t];
  }

  // Pfad rekonstruieren und kollineare Punkte entfernen.
  const cells: [number, number][] = [];
  for (let id: number | undefined = goal; id !== undefined; id = prev.get(id)) {
    const dir = id % 5;
    const cell = (id - dir) / 5;
    const iy = cell % ny;
    const ix = (cell - iy) / ny;
    cells.unshift([ix, iy]);
  }
  const raw = cells.map(([ix, iy]) => ({ x: xs[ix], y: ys[iy] }));
  const pts: FlowPoint[] = [raw[0]];
  for (let i = 1; i < raw.length - 1; i++) {
    const a = pts[pts.length - 1], b = raw[i], c = raw[i + 1];
    const colinear = (b.x - a.x) * (c.y - b.y) === (b.y - a.y) * (c.x - b.x);
    if (!colinear) pts.push(b);
  }
  pts.push(raw[raw.length - 1]);
  return pts;
}
