import { EdgeLabelRenderer, type Edge, type EdgeProps } from '@xyflow/react';
import type { FlowPoint, TodoEdgeData } from './types';
import type { Hop } from './hops';

type TodoEdge = Edge<TodoEdgeData, 'todoEdge'>;

// A4: Radius der gerundeten Ecken an inneren Wegpunkten (Bends).
const CORNER_RADIUS = 8;

// C4: Abmessungen der selbst gezeichneten Pfeilspitze.
const ARROW_SIZE = 11;
const ARROW_ANGLE = Math.PI / 6;

// Baut den SVG-Pfad der Kante.
// Einzige Quelle der Wahrheit sind data.pts (von TodoFlowGraph.baseEdges):
// ELK-Polyline im ruhigen Zustand, obstacle-aware Live-Route (liveRoute.ts)
// sobald Nodes manuell verschoben wurden. Hops, Rules-Engine, Tag-Layout und
// Debug lesen dieselben Punkte — gezeichnete Kante und gepruefte Geometrie
// kann nicht auseinanderauslaufen. Nur wenn gar keine Punkte vorliegen
// ( defensiveness), wird ein einfacher Z-Pfad von den Handle-Koordinaten
// gebaut. Start-/Endpunkt liegen exakt auf dem Boxrand (Handle-Positionen).
function buildPath(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  points: FlowPoint[] | undefined,
  hops?: Hop[],
): { d: string; endX: number; endY: number; angle: number } {
  let pts: FlowPoint[];
  if (points && points.length >= 2) {
    pts = points;
  } else {
    // Defensive: kein data.pts vorhanden -> einfacher Z-Pfad von den Handles.
    const mx = (sourceX + targetX) / 2;
    pts = [
      { x: sourceX, y: sourceY },
      { x: mx, y: sourceY },
      { x: mx, y: targetY },
      { x: targetX, y: targetY },
    ];
  }
  // Polyline segmentweise aufbauen; Segmente mit Kreuzungspunkten bekommen
  // Halbkreis-Boegen. Mehrere Hops auf einem Segment werden entlang des
  // Segments sortiert und alle gezeichnet.
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const segLen = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const onSeg = (h: Hop) => {
      const cross = (p1.x - p0.x) * (h.y - p0.y) - (p1.y - p0.y) * (h.x - p0.x);
      if (Math.abs(cross) > 1) return false;
      return (
        Math.min(p0.x, p1.x) - 1 <= h.x && h.x <= Math.max(p0.x, p1.x) + 1 &&
        Math.min(p0.y, p1.y) - 1 <= h.y && h.y <= Math.max(p0.y, p1.y) + 1
      );
    };
    const segHops = (hops ?? []).filter(onSeg).sort((a, b) => {
      const ta = segLen ? ((a.x - p0.x) * (p1.x - p0.x) + (a.y - p0.y) * (p1.y - p0.y)) / (segLen * segLen) : 0;
      const tb = segLen ? ((b.x - p0.x) * (p1.x - p0.x) + (b.y - p0.y) * (p1.y - p0.y)) / (segLen * segLen) : 0;
      return ta - tb;
    });
    // A4: innere Ecke an p1 runden (Radius ~8, gekuerzt auf halbe Segmentlaengen).
    // Erster/letzter Punkt bleiben exakt -> Clipping am Boxrand unberuehrt.
    let corner: { e1: FlowPoint; e2: FlowPoint; r: number; sweep: number } | null = null;
    // Fix Roadmap Punkt 2: Segmente mit Hops bekommen KEINEN Corner-Arc —
    // Hops haben Vorrang (Korrektheit vor Aesthetik), der Pfad laeuft dort
    // gerade durch den Bend.
    if (i < pts.length - 2 && segHops.length === 0) {
      const p2 = pts[i + 2];
      const nextLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const r = Math.min(CORNER_RADIUS, segLen / 2, nextLen / 2);
      if (r > 0.5) {
        const ux = (p1.x - p0.x) / (segLen || 1);
        const uy = (p1.y - p0.y) / (segLen || 1);
        const vx = (p2.x - p1.x) / (nextLen || 1);
        const vy = (p2.y - p1.y) / (nextLen || 1);
        // SVG y-down: sweep=1 bei cross>0 waelbt den Bogen nach aussen
        const cross = ux * vy - uy * vx;
        corner = {
          e1: { x: p1.x - r * ux, y: p1.y - r * uy },
          e2: { x: p1.x + r * vx, y: p1.y + r * vy },
          r,
          sweep: cross > 0 ? 1 : 0,
        };
      }
    }
    const endCmd = corner
      ? ` L${corner.e1.x.toFixed(2)},${corner.e1.y.toFixed(2)} A${corner.r} ${corner.r} 0 0 ${corner.sweep} ${corner.e2.x.toFixed(2)},${corner.e2.y.toFixed(2)}`
      : ` L${p1.x},${p1.y}`;
    if (segHops.length === 0) {
      d += endCmd;
    } else {
      for (const h of segHops) {
        // Teilstück -> Hop: bis E1, dann Halbkreis-Arc bis E2.
        // Radius adaptiv aus den Hop-Daten (h.r), Position exakt an Kreuzung.
        const ux = (p1.x - p0.x) / (segLen || 1);
        const uy = (p1.y - p0.y) / (segLen || 1);
        const e1 = { x: h.x - h.r * ux, y: h.y - h.r * uy };
        const e2 = { x: h.x + h.r * ux, y: h.y + h.r * uy };
        d += ` L${e1.x.toFixed(2)},${e1.y.toFixed(2)} A${h.r} ${h.r} 0 0 1 ${e2.x.toFixed(2)},${e2.y.toFixed(2)}`;
      }
      d += endCmd;
    }
  }
  // C4: Endpunkt + Richtung des letzten Segments fuer die Pfeilspitze.
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2] ?? last;
  const angle = Math.atan2(last.y - prev.y, last.x - prev.x);
  return { d, endX: last.x, endY: last.y, angle };
}

// C4: Pfeilspitze als eigenes Polygon — fill per CSS steuerbar (Hover/Theme).
// marker-end am Pfad bleibt als Attribut (Test-ifiant) zeigen auf eine nicht
// existente ID: die sichtbare Spitze ist das Polygon. (marker-end als CSS-
// Property crasht Chromium — daher nur fill/stroke per CSS wechseln.)
function arrowPoints(x: number, y: number, angle: number): string {
  const p1 = `${x.toFixed(2)},${y.toFixed(2)}`;
  const p2 = `${(x - ARROW_SIZE * Math.cos(angle - ARROW_ANGLE)).toFixed(2)},${(y - ARROW_SIZE * Math.sin(angle - ARROW_ANGLE)).toFixed(2)}`;
  const p3 = `${(x - ARROW_SIZE * Math.cos(angle + ARROW_ANGLE)).toFixed(2)},${(y - ARROW_SIZE * Math.sin(angle + ARROW_ANGLE)).toFixed(2)}`;
  return `${p1} ${p2} ${p3}`;
}

// Die Kante selbst: orthogonaler Polyline-Pfad + selbst gezeichnete
// Pfeilspitze. C4: sichtbarer Pfad traegt die Test-kompatible Klasse
// react-flow__edge-path und marker-end als Attribut; alle Farben laufen ueber
// CSS-Klassen (Variablen + :hover auf der <g>-Klasse) — kein Re-Render bei
// Hover. Zyklische Kanten gestrichelt (dasharray im style-Attribut).
//
// Hit-Pfad: Endpunkte um HIT_TRIM zurueckgestuft. Avoid-Routen docken exakt
// auf der Handle-Mitte; ohne Trimmen liegt der 24px-Hit-Stroke ueber dem
// Handle und faengt den Pointer-Down ab (Connection-Drag geht nicht).
// Der sichtbare Pfad ist pointer-events: none (index.css).
const HIT_TRIM = 14;
function hitPathD(pts: FlowPoint[]): string {
  if (pts.length < 2) return '';
  const out = pts.map((p) => ({ x: p.x, y: p.y }));
  const trim = (a: FlowPoint, b: FlowPoint, reverse: boolean) => {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const t = Math.min(HIT_TRIM, len / 2) / (len || 1);
    const p = reverse ? b : a;
    const q = reverse ? a : b;
    return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
  };
  out[0] = trim(out[0], out[1], false);
  out[out.length - 1] = trim(out[out.length - 1], out[out.length - 2], true);
  return out.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
}
function CustomEdge(props: EdgeProps<TodoEdge>) {
  const { sourceX, sourceY, targetX, targetY, data, selected } = props;
  const cyclic = data?.cyclic ?? false;
  const { d, endX, endY, angle } = buildPath(sourceX, sourceY, targetX, targetY, data?.pts as FlowPoint[] | undefined, data?.hops);
  const cls = `todo-edge${selected ? ' selected' : ''}${cyclic ? ' cyclic' : ''}`;
  const pts = (data?.pts as FlowPoint[] | undefined) ?? [];

  return (
    <>
      <g className={cls}>
        <path className="todo-edge-hit" d={pts.length >= 2 ? hitPathD(pts) : d} />
        <path
          className="react-flow__edge-path todo-edge-path"
          d={d}
          markerEnd="url(#todo-arrow-unused)"
          style={cyclic ? { strokeDasharray: '6 4' } : undefined}
        />
        <polygon className="todo-edge-arrow" points={arrowPoints(endX, endY, angle)} />
      </g>
      {cyclic && (
        <EdgeLabelRenderer>
          <div
            className="todo-edge-label"
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${(sourceX + targetX) / 2}px, ${(sourceY + targetY) / 2}px)`,
            }}
          >
            Zyklus
          </div>
        </EdgeLabelRenderer>
      )}
      {(data?.showId as boolean) && (() => {
        // Finale deoverlapt position aus tagLayout.ts (absolut).
        // Fallback: links neben der Pfeilspitze.
        const tagPos = data?.tagPos as FlowPoint | undefined;
        const tagX = tagPos?.x ?? endX - 24;
        const tagY = tagPos?.y ?? endY;
        return (
          <EdgeLabelRenderer>
            <div
              className="todo-edge-id"
              style={{
                position: 'absolute',
                transform: `translate(-50%, -50%) translate(${tagX}px, ${tagY}px)`,
              }}
            >
              {props.id}
            </div>
          </EdgeLabelRenderer>
        );
      })()}
    </>
  );
}

export default CustomEdge;
