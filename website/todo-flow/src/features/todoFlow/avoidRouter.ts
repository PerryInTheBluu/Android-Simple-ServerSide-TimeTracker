// Adapter von obstacle-router (TypeScript-Portierung von libavoid) auf den
// pts-Vertrag des Todo-Flow: liefert pro Kante eine orthogonale Polyline
// (FlowPoint[]), deren erster/letzter Punkt exakt auf den Handle-Positionen
// liegt — wie bisher routeLive. Rules-Engine, Hops, Tag-Layout und Debug
// lesen dieselben Punkte und koennen den Router daher austauschen.
//
// Mapping:
// - Jede Box (Todo, Blackbox, Band-Umriss) wird libavoid-Shape (Obstacle).
// - Dockbare Boxen (Todo/Blackbox) bekommen PRO Connector-Ende einen eigenen
//   Pin mit eigener classId: out-i -> rechter Pin (ConnDirRight), in-i ->
//   linker Pin (ConnDirLeft). Eigene classId erzwingt das Docking am exakten
//   Handle — geteilte Pin-Klassen verhindern das Docking (Phase-2-Befund).
// - Parallele Kanten werden durch Nudging automatisch auseinandergezogen
//   (idealNudgingDistance + segmentPenalty > 0), der taken-Mechanismus von
//   routeLive entfaellt.
//
// AvoidRouterEngine haelt Graph und Optionen über Aufrufe hinweg:
// - setGraph(): strukturelle Aenderungen (neue/geloeschte Boxen/Kanten).
// - updatePositions(): Positionsaenderungen (Drag).
//
// BEIDE Methoden bauen den Router komplett neu auf (Full-Rebuild).
// Grund (Phase-2-Befund): moveShape von obstacle-router ist unzuverlaessig —
// die Shape bleibt stehen und die Route wird Center-to-Center geroutet.
// Full-Rebuild ist fuer typische Todo-Flow-Graphen (<50 Nodes) mit
// ~30 ms ausreichend flüssig; inkrementelles Routing ist Phase 2.
import {
  Router, Rectangle, ShapeRef, ConnRef, ConnEnd, ShapeConnectionPin, Point,
  OrthogonalRouting, ConnDirRight, ConnDirLeft,
  shapeBufferDistance, idealNudgingDistance, segmentPenalty,
  AStarPath, ConnectorCrossings, generateStaticOrthogonalVisGraph,
  improveOrthogonalRoutes, vertexVisibility,
} from 'obstacle-router';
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

let nextClassId = 1;

interface BuiltGraph {
  router: Router;
  conns: Map<string, { edge: AvoidEdge; conn: ConnRef }>;
}

function buildGraph(boxes: AvoidBox[], edges: AvoidEdge[], options: AvoidRouterOptions): BuiltGraph {
  const router = new Router(OrthogonalRouting);
  // Late-bound Orthogonal-Helper muessen auf den Router verdrahtet werden
  // (README von obstacle-router; tree-shakeable, vermeidet Zirkelabhaengigkeiten).
  const r = router as any;
  r._generateStaticOrthogonalVisGraph = generateStaticOrthogonalVisGraph;
  r._improveOrthogonalRoutes = improveOrthogonalRoutes;
  r._ConnectorCrossings = ConnectorCrossings;
  r._AStarPath = AStarPath;
  r._vertexVisibility = vertexVisibility;
  // Buffer 4 statt libavoid-Default 10: ELK-Compound-Layouts (Bänder) erzeugen
  // Spaltenabstaende von ~20px; bei Buffer 10 ist der Korridor zugeklemmt,
  // der Router findet keinen Pfad und fallbackt Center-to-Center.
  router.setRoutingParameter(shapeBufferDistance, options.buffer ?? 4);
  router.setRoutingParameter(idealNudgingDistance, options.nudging ?? 10);
  router.setRoutingParameter(segmentPenalty, 10); // muss > 0 sein für Nudging

  const shapeById = new Map<string, ShapeRef>();
  for (const b of boxes) {
    const rect = new Rectangle(new Point(b.x, b.y), new Point(b.x + b.w, b.y + b.h));
    shapeById.set(b.id, new ShapeRef(router as any, rect));
  }

  const boxById = new Map(boxes.map((b) => [b.id, b]));
  const conns = new Map<string, { edge: AvoidEdge; conn: ConnRef }>();
  for (const e of edges) {
    const sBox = boxById.get(e.source);
    const tBox = boxById.get(e.target);
    if (!sBox?.dockable || !tBox?.dockable) continue;
    const sShape = shapeById.get(e.source)!;
    const tShape = shapeById.get(e.target)!;
    // Eigene Pin-classId PRO Connector-Ende: geteilte Klassen verhindern
    // das Docking (Phase-2-Befund, ebenso bei libavoid-js: "Path not found",
    // Center-to-Center-Route). Die Handle-Fraktion (i+1)/(count+1) ist
    // deckungsgleich mit CustomNode.
    const sClass = nextClassId++;
    ShapeConnectionPin.createForShape(
      sShape as any, sClass, 1,
      (e.sourceHandle + 1) / (Math.max(1, sBox.outCount ?? 1) + 1),
      true, 0, ConnDirRight,
    );
    const tClass = nextClassId++;
    ShapeConnectionPin.createForShape(
      tShape as any, tClass, 0,
      (e.targetHandle + 1) / (Math.max(1, tBox.inCount ?? 1) + 1),
      true, 0, ConnDirLeft,
    );
    const conn = new ConnRef(
      router,
      ConnEnd.fromShapePin(sShape as any, sClass),
      ConnEnd.fromShapePin(tShape as any, tClass),
    );
    conns.set(e.id, { edge: e, conn });
  }

  return { router, conns };
}

function readRoutes(conns: Map<string, { edge: AvoidEdge; conn: ConnRef }>): Map<string, FlowPoint[]> {
  const result = new Map<string, FlowPoint[]>();
  for (const [id, { conn }] of conns) {
    const route = conn.displayRoute();
    const pts: FlowPoint[] = [];
    for (let i = 0; i < route.size(); i++) {
      const p = route.at(i);
      pts.push({ x: p.x, y: p.y });
    }
    result.set(id, pts);
  }
  return result;
}

export function routeAllAvoid(
  boxes: AvoidBox[],
  edges: AvoidEdge[],
  options: AvoidRouterOptions = {},
): Map<string, FlowPoint[]> {
  const built = buildGraph(boxes, edges, options);
  built.router.processTransaction();
  return readRoutes(built.conns);
}

/**
 * Zustandbehafteter Router für die Integration: haelt Graph und Optionen
 * über Aufrufe hinweg. Beide Methoden routten per Full-Rebuild (siehe
 * Header-Kommentar: moveShape von obstacle-router ist unzuverlaessig).
 */
export class AvoidRouterEngine {
  private edges: AvoidEdge[] = [];

  constructor(private options: AvoidRouterOptions = {}) {}

  setGraph(boxes: AvoidBox[], edges: AvoidEdge[]): Map<string, FlowPoint[]> {
    this.edges = edges;
    return routeAllAvoid(boxes, edges, this.options);
  }

  /** Positionsaenderung (Drag): Full-Rebuild mit den neuen Box-Positionen. */
  updatePositions(boxes: AvoidBox[]): Map<string, FlowPoint[]> {
    return routeAllAvoid(boxes, this.edges, this.options);
  }
}
