// Adapter von obstacle-router (TypeScript-Portierung von libavoid) auf den
// pts-Vertrag des Todo-Flow: liefert pro Kante eine orthogonale Polyline
// (FlowPoint[]), deren erster/letzter Punkt exakt auf den Handle-Positionen
// liegt — wie bisher routeLive. Rules-Engine, Hops, Tag-Layout und Debug
// lesen dieselben Punkte und koennen den Router daher austauschen.
//
// Mapping:
// - Jede Box (Todo, Blackbox, Band-Umriss) wird libavoid-Shape (Obstacle).
// - Dockbare Boxen (Todo/Blackbox) bekommen pro Handle einen eigenen Pin mit
//   eigener classId: out-i -> rechter Pin (ConnDirRight), in-i -> linker Pin
//   (ConnDirLeft). Eigene classId erzwingt das Docking am exakten Handle —
//   unabhaengig davon, wie viele Kanten eine Box hat.
// - Parallele Kanten werden durch Nudging automatisch auseinandergezogen
//   (idealNudgingDistance + segmentPenalty > 0), der taken-Mechanismus von
//   routeLive entfaellt.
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

let nextClassId = 1;

export function routeAllAvoid(
  boxes: AvoidBox[],
  edges: AvoidEdge[],
  options: { buffer?: number; nudging?: number } = {},
): Map<string, FlowPoint[]> {
  const router = new Router(OrthogonalRouting);
  // Late-bound Orthogonal-Helper muessen auf den Router verdrahtet werden
  // (README von obstacle-router; tree-shakeable, vermeidet Zirkelabhaengigkeiten).
  const r = router as any;
  r._generateStaticOrthogonalVisGraph = generateStaticOrthogonalVisGraph;
  r._improveOrthogonalRoutes = improveOrthogonalRoutes;
  r._ConnectorCrossings = ConnectorCrossings;
  r._AStarPath = AStarPath;
  r._vertexVisibility = vertexVisibility;
  router.setRoutingParameter(shapeBufferDistance, options.buffer ?? 10);
  router.setRoutingParameter(idealNudgingDistance, options.nudging ?? 10);
  router.setRoutingParameter(segmentPenalty, 10); // muss > 0 sein für Nudging

  const shapeById = new Map<string, ShapeRef>();
  const outClassByBox = new Map<string, number[]>();
  const inClassByBox = new Map<string, number[]>();

  for (const b of boxes) {
    const rect = new Rectangle(new Point(b.x, b.y), new Point(b.x + b.w, b.y + b.h));
    const shape = new ShapeRef(router as any, rect);
    shapeById.set(b.id, shape);
    if (!b.dockable) continue;
    const outCount = Math.max(1, b.outCount ?? 1);
    const inCount = Math.max(1, b.inCount ?? 1);
    const outClasses: number[] = [];
    const inClasses: number[] = [];
    for (let i = 0; i < outCount; i++) {
      const classId = nextClassId++;
      ShapeConnectionPin.createForShape(shape as any, classId, 1, (i + 1) / (outCount + 1), true, 0, ConnDirRight);
      outClasses.push(classId);
    }
    for (let i = 0; i < inCount; i++) {
      const classId = nextClassId++;
      ShapeConnectionPin.createForShape(shape as any, classId, 0, (i + 1) / (inCount + 1), true, 0, ConnDirLeft);
      inClasses.push(classId);
    }
    outClassByBox.set(b.id, outClasses);
    inClassByBox.set(b.id, inClasses);
  }

  const boxById = new Map(boxes.map((b) => [b.id, b]));
  const conns: { edge: AvoidEdge; conn: ConnRef }[] = [];
  for (const e of edges) {
    const sBox = boxById.get(e.source);
    const tBox = boxById.get(e.target);
    if (!sBox || !tBox) continue;
    const sShape = shapeById.get(e.source)!;
    const tShape = shapeById.get(e.target)!;
    const sClass = outClassByBox.get(e.source)?.[e.sourceHandle];
    const tClass = inClassByBox.get(e.target)?.[e.targetHandle];
    if (sClass === undefined || tClass === undefined) continue;
    const conn = new ConnRef(
      router,
      ConnEnd.fromShapePin(sShape as any, sClass),
      ConnEnd.fromShapePin(tShape as any, tClass),
    );
    conns.push({ edge: e, conn });
  }

  router.processTransaction();

  const result = new Map<string, FlowPoint[]>();
  for (const { edge: e, conn } of conns) {
    const route = conn.displayRoute();
    const pts: FlowPoint[] = [];
    for (let i = 0; i < route.size(); i++) {
      const p = route.at(i);
      pts.push({ x: p.x, y: p.y });
    }
    result.set(e.id, pts);
  }
  return result;
}
