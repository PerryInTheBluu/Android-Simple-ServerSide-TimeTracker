// Adapter auf libavoid-js (echte libavoid, C++ -> WebAssembly, LGPL-2.1).
// Loest obstacle-router ab: moveShape ist dort unzuverlaessig, Stern-Graphen
// skalieren exponentiell und enge Spalten caused Center-Fallback.
//
// Mapping:
// - Jede Box (Todo, Blackbox) wird libavoid-Shape (Obstacle).
// - Dockbare Boxen bekommen PRO Connector-Ende einen eigenen Pin mit
//   eigener classId: out-i -> rechter Pin (ConnDirRight), in-i -> linker Pin
//   (ConnDirLeft). Eigene classId erzwingt das Docking am exakten Handle —
//   geteilte Pin-Klassen verhindern das Docking (Befund bei beiden Engines).
// - Die Handle-Fraktion (i+1)/(count+1) ist deckungsgleich mit CustomNode.
// - Parallele Kanten werden durch Nudging auseinandergezogen
//   (idealNudgingDistance + segmentPenalty > 0).
//
// Laden: ensureAvoidLoaded() muss vor der ersten Route aufgerufen werden
// (WASM ist asynchron). In Node laedt load() die wasm-Datei selbst,
// im Browser wird die URL uebergeben (public/libavoid.wasm).
//
// AvoidRouterEngine haelt den Router am Leben:
// - setGraph(): Struktur Gleich -> inkrementelles moveShape nur fuer geaenderte
//   Boxen; Struktur geaendert -> kompletter Neuaufbau (alter Router delete()).
// - updatePositions(): inkrementelles Re-Routing per moveShape (Drag).
import { AvoidLib } from 'libavoid-js';
import type { Avoid, Router, ShapeRef, ConnRef } from 'libavoid-js';
import type { FlowPoint } from './types';

export interface AvoidBox {
  id: string;
  x: number; y: number; w: number; h: number;
  /** Todo/Blackbox: kann Kanten andocken (Handles). Band-Umriss: nur Obstacle. */
  dockable: boolean;
  inCount?: number;
  outCount?: number;
}

export interface AvoidEdge {
  id: string;
  source: string;
  target: string;
  /** Index des out-Händles der Source (out-i). */
  sourceHandle: number;
  /** Index des in-Händles des Targets (in-i). */
  targetHandle: number;
}

export interface AvoidRouterOptions {
  buffer?: number;
  nudging?: number;
}

let avoid: Avoid | undefined;
let loadPromise: Promise<void> | null = null;

export function isAvoidLoaded(): boolean {
  return avoid !== undefined;
}

/** Laedt das WASM-Modul (einmalig). url nur noetig im Browser. */
export function ensureAvoidLoaded(url?: string): Promise<void> {
  if (avoid) return Promise.resolve();
  if (!loadPromise) {
    loadPromise = AvoidLib.load(url).then(() => {
      avoid = AvoidLib.getInstance();
    });
  }
  return loadPromise;
}

function graphSignature(boxes: AvoidBox[], edges: AvoidEdge[]): string {
  // Nur Struktur, NICHT Positionen — Positionsaenderungen (Drag) duerfen
  // den Router nicht neu aufbauen.
  return JSON.stringify({
    boxes: boxes.map((b) => [b.id, b.dockable, b.inCount ?? 1, b.outCount ?? 1]),
    edges: edges.map((e) => [e.id, e.source, e.target, e.sourceHandle, e.targetHandle]),
  });
}

interface BuiltGraph {
  router: Router;
  shapeById: Map<string, ShapeRef>;
  conns: Map<string, ConnRef>;
  signature: string;
}

function buildGraph(boxes: AvoidBox[], edges: AvoidEdge[], options: AvoidRouterOptions): BuiltGraph {
  const A = avoid;
  if (!A) throw new Error('avoidRouter: libavoid-js nicht geladen (ensureAvoidLoaded() abwarten)');
  const router = new A.Router(A.RouterFlag.OrthogonalRouting);
  // Buffer 4: ELK-Compound-Layouts (Baender) erzeugen Spaltenabstaende von
  // ~20px; groesserer Buffer klemmt den Korridor zu.
  router.setRoutingParameter(A.RoutingParameter.shapeBufferDistance, options.buffer ?? 4);
  router.setRoutingParameter(A.RoutingParameter.idealNudgingDistance, options.nudging ?? 10);
  router.setRoutingParameter(A.RoutingParameter.segmentPenalty, 10);

  const shapeById = new Map<string, ShapeRef>();
  for (const b of boxes) {
    shapeById.set(b.id, router.addShape({ x: b.x, y: b.y, width: b.w, height: b.h }));
  }

  const boxById = new Map(boxes.map((b) => [b.id, b]));
  const conns = new Map<string, ConnRef>();
  let nextClass = 1;
  for (const e of edges) {
    const sBox = boxById.get(e.source);
    const tBox = boxById.get(e.target);
    if (!sBox?.dockable || !tBox?.dockable) continue;
    const sShape = shapeById.get(e.source)!;
    const tShape = shapeById.get(e.target)!;
    const sClass = nextClass++;
    sShape.addPin({
      classId: sClass,
      x: 1,
      y: (e.sourceHandle + 1) / (Math.max(1, sBox.outCount ?? 1) + 1),
      directions: A.ConnDirFlag.ConnDirRight,
    });
    const tClass = nextClass++;
    tShape.addPin({
      classId: tClass,
      x: 0,
      y: (e.targetHandle + 1) / (Math.max(1, tBox.inCount ?? 1) + 1),
      directions: A.ConnDirFlag.ConnDirLeft,
    });
    conns.set(e.id, router.addConnector(
      { shape: sShape, pin: sClass },
      { shape: tShape, pin: tClass },
    ));
  }
  router.processTransaction();
  return { router, shapeById, conns, signature: graphSignature(boxes, edges) };
}

function readRoutes(conns: Map<string, ConnRef>): Map<string, FlowPoint[]> {
  const result = new Map<string, FlowPoint[]>();
  for (const [id, conn] of conns) {
    result.set(id, conn.displayRoute().map((p) => ({ x: p.x, y: p.y })));
  }
  return result;
}

export function routeAllAvoid(
  boxes: AvoidBox[],
  edges: AvoidEdge[],
  options: AvoidRouterOptions = {},
): Map<string, FlowPoint[]> {
  const built = buildGraph(boxes, edges, options);
  const routes = readRoutes(built.conns);
  built.router.delete();
  return routes;
}

/**
 * Zustandbehafteter Router fuer die Integration: haelt Router, Shapes und
 * Connectoren ueber Aufrufe hinweg. Struktur-Aenderungen bauen neu auf,
 * reine Positionsaenderungen (Drag) laufen inkrementell ueber moveShape.
 */
export class AvoidRouterEngine {
  private options: AvoidRouterOptions;
  private built: BuiltGraph | null = null;
  private boxes: AvoidBox[] = [];

  constructor(options: AvoidRouterOptions = {}) {
    this.options = options;
  }

  setGraph(boxes: AvoidBox[], edges: AvoidEdge[]): Map<string, FlowPoint[]> {
    const signature = graphSignature(boxes, edges);
    if (!this.built || this.built.signature !== signature) {
      if (this.built) this.built.router.delete();
      this.built = buildGraph(boxes, edges, this.options);
    } else {
      this.applyPositions(boxes);
      this.built.router.processTransaction();
    }
    this.boxes = boxes;
    return readRoutes(this.built.conns);
  }

  /** Nur Positionsaenderungen (Drag): inkrementelles Re-Routing per moveShape. */
  updatePositions(boxes: AvoidBox[]): Map<string, FlowPoint[]> {
    if (!this.built) throw new Error('AvoidRouterEngine: setGraph() muss zuerst aufgerufen werden');
    this.applyPositions(boxes);
    this.built.router.processTransaction();
    this.boxes = boxes;
    return readRoutes(this.built.conns);
  }

  private applyPositions(boxes: AvoidBox[]): void {
    if (!this.built) return;
    const prev = new Map(this.boxes.map((b) => [b.id, b]));
    for (const b of boxes) {
      const p = prev.get(b.id);
      if (!p) continue;
      if (p.x === b.x && p.y === b.y && p.w === b.w && p.h === b.h) continue;
      const shape = this.built.shapeById.get(b.id);
      if (!shape) continue;
      this.built.router.moveShape(shape, { x: b.x, y: b.y, width: b.w, height: b.h });
    }
  }
}
