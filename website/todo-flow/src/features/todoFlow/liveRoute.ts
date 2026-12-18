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
  return segHitsRect(x1, y1, x2, y2, r);
}

// Exakte Box: Randberuehrung zaehlt als Treffer (keine EPS-Verkleinerung).
// Fuer Source/Ziel-Boxen: Randlaeufe sind verboten, nur Strichstart und
// Pfeilspitze (horizontale Segmente) sind Ausnahmen.
function segHitsBoxExact(x1: number, y1: number, x2: number, y2: number, b: RouteBox): boolean {
  return segHitsRect(x1, y1, x2, y2, b);
}

function segHitsRect(x1: number, y1: number, x2: number, y2: number, r: RouteBox): boolean {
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
// EXAKTE Geometrie (Rand = Treffer), konsistent mit der Rules-Engine:
// needsLiveInitial muss JEDEN Box-Kontakt erkennen, sonst bleibt eine Kante
// auf ELK-Punkten die eine moved Box am Rand berUEHRt — Rules-Engine meldet
// dann Violation, weil sie exakt prueft.
export function pathHitsObstacles(pts: FlowPoint[], obstacles: RouteBox[]): boolean {
  for (let i = 0; i < pts.length - 1; i++) {
    for (const b of obstacles) {
      if (segHitsBoxExact(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, b)) return true;
    }
  }
  return false;
}

// Laenge der kollinearen Ueberlappung zweier Segmente (0, wenn nicht kollinear).
export function collinearOverlap(a: FlowPoint, b: FlowPoint, c: FlowPoint, d: FlowPoint): number {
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
  sBox?: RouteBox; // Source-Box (exakt): Randlaeufe verboten, außer Start-Segment
  tBox?: RouteBox; // Ziel-Box (exakt): Randlaeufe verboten, außer Ziel-Segment
}

// Richtung: 0=Start, 1=right, 2=left, 3=up, 4=down (SVG y-down)
const DIRS: [number, number][] = [[0, 0], [1, 0], [-1, 0], [0, -1], [0, 1]];

export function routeLive({ s, t, obstacles, taken, sBox, tBox }: LiveRouteInput): FlowPoint[] {
  // Tracks: Start/Ziel sowie Luecken vor/hinter jeder Hindernis-Box.
  // zusaetzlich links UND rechts vom Source und links/rights vom Target:
  // - s.x + GAP: Escape-Track RECHTS vom Source — noetig fuer Right-to-Left,
  //   weil der Strichstart nur horizontal nach rechts erlaubt ist und ohne
  //   diesen Track Dijkstra sofort stirbt (kein Track rechts des Starts).
  // - t.x - GAP: Ziel-Approach-Track (goalX).
  // - t.x - NODE_WIDTH - GAP: Anflug-Track LINKS vom Target — noetig, wenn
  //   das Target die leftmost-Box ist: ohne Track links davon kann Dijkstra
  //   den Goal (horizontal von links, dir=1) nie erreichen.
  const xsSet = new Set<number>([s.x, t.x, s.x - GAP, s.x + GAP, t.x - GAP, t.x - NODE_WIDTH - GAP, t.x + NODE_WIDTH + GAP]);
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

  const six = xIndex.get(s.x)!, siy = yIndex.get(s.y)!;
  const tixT = xIndex.get(t.x)!; // Target-x-Track (fuer Ziel-Segment-Erkennung)
  const tiy = yIndex.get(t.y)!;
  // Source/Ziel-Boxen mit EXAKTER Geometrie (Rand = Treffer): Randlaeufe
  // entlang Source/Ziel sind verboten. Einzige Ausnahmen:
  //  - Start-Segment: horizontal von s nach rechts (Strichstart)
  //  - Ziel-Segment: horizontal in t.x muendend (Pfeilspitze)
  const blockedByEndBox = (x1: number, y1: number, x2: number, y2: number, ix: number, iy: number, horizontal: boolean): boolean => {
    if (sBox && !(horizontal && ix === six && iy === siy) && segHitsBoxExact(x1, y1, x2, y2, sBox)) return true;
    if (tBox && !(horizontal && ix + 1 === tixT && iy === tiy) && segHitsBoxExact(x1, y1, x2, y2, tBox)) return true;
    return false;
  };

  // Segment-Freigabe und Taken-Penalty pro Graph-Kante vorrechnen.
  const clearH: boolean[][] = [], penH: number[][] = [];
  const clearV: boolean[][] = [], penV: number[][] = [];
  for (let ix = 0; ix < nx; ix++) {
    clearH[ix] = []; penH[ix] = []; clearV[ix] = []; penV[ix] = [];
    for (let iy = 0; iy < ny; iy++) {
      const a = { x: xs[ix], y: ys[iy] };
      if (ix + 1 < nx) {
        const b = { x: xs[ix + 1], y: ys[iy] };
        // Exakte Geometrie für ALLE Boxen: die Regeln verbieten jeden
        // Box-Kontakt außer punktuell am Strichstart/Pfeilspitze — auch
        // seitliches Anliegen an normalen Boxen ist ein Verstoß.
        clearH[ix][iy] = obstacles.every((o) => !segHitsBoxExact(a.x, a.y, b.x, b.y, o))
          && !blockedByEndBox(a.x, a.y, b.x, b.y, ix, iy, true);
        penH[ix][iy] = overlapsTaken(a, b, taken) ? TAKEN_PENALTY : 0;
      }
      if (iy + 1 < ny) {
        const b = { x: xs[ix], y: ys[iy + 1] };
        clearV[ix][iy] = obstacles.every((o) => !segHitsBoxExact(a.x, a.y, b.x, b.y, o))
          && !blockedByEndBox(a.x, a.y, b.x, b.y, ix, iy, false);
        penV[ix][iy] = overlapsTaken(a, b, taken) ? TAKEN_PENALTY : 0;
      }
    }
  }

  // Target-Approach: Der linke Handle wird horizontal VON LINKS angeflogen.
  // Goal-Zelle ist einen GAP links vom Target (dort liegt ein Track, weil
  // die Target-Box in obstacles ist). Sonst wuerde Dijkstra auf x=t.x
  // vertikal ENTLANG DES BOXRANDS zum Handle-Y laufen.
  const goalX = t.x - GAP;
  const tix = xIndex.get(goalX) ?? tixT;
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
    // Goal nur bei horizontaler Ankunft VON LINKS akzeptieren (dir=1).
    // Sonst darf Dijkstra auf x=t.x vertikal ENTLANG DES TARGET-RANDS
    // laufen (für routeLive "clear" wegen EPS-Verkleinerung, aber
    // Regelverletzung) — taken-Penalty auf dem goalX-Track verschärft das.
    if (ix === tix && iy === tiy && dir === 1) { goal = id; break; }
    for (let nd = 1; nd <= 4; nd++) {
      // Strichstart: nur horizontal nach RECHTS verlassen (rechter Handle).
      // Sonst wuerde Segment 0 die Source-Box von links/oben/unten beruehren.
      // Source/Ziel-Boxen sind beim Aufruf zusaetzlich in obstacles — damit
      // ist auch jede Rueckkehr durch sie blockiert.
      if (dir === 0 && nd !== 1) continue;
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
    // Fallback ueber ALLEN Hindernissen hinweg routten — Source/Ziel-Boxen
    // mit einbeziehen, sonst kreuzt die Ober-Kante genau diese Boxen.
    const minY = Math.min(s.y, t.y, sBox?.y1 ?? Infinity, tBox?.y1 ?? Infinity, ...obstacles.map((b) => b.y1));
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
  // Letztes Segment horizontal in den linken Handle (Target-Approach).
  const lastRaw = raw[raw.length - 1];
  if (lastRaw.x !== t.x || lastRaw.y !== t.y) raw.push({ x: t.x, y: t.y });
  const pts: FlowPoint[] = [raw[0]];
  for (let i = 1; i < raw.length - 1; i++) {
    const a = pts[pts.length - 1], b = raw[i], c = raw[i + 1];
    const colinear = (b.x - a.x) * (c.y - b.y) === (b.y - a.y) * (c.x - b.x);
    if (!colinear) pts.push(b);
  }
  pts.push(raw[raw.length - 1]);
  return pts;
}
