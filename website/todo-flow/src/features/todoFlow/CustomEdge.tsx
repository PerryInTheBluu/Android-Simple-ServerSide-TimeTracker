import { BaseEdge, EdgeLabelRenderer, type Edge, type EdgeProps } from '@xyflow/react';
import type { FlowPoint, TodoEdgeData } from './types';
import { HOP_RADIUS, type Hop } from './hops';

type TodoEdge = Edge<TodoEdgeData, 'todoEdge'>;

// Baut den SVG-Pfad der Kante.
// - Hat ELK Wegpunkte geliefert UND liegt keine manuelle Verschiebung vor
//   (data.live), wird die Kante exakt entlang der ELK-Punkte gezeichnet:
//   ELK legt Start-/Endpunkt exakt auf den Boxrand und verteilt sie bei
//   vielen Kanten entlang der Seite — dadurch clippen Pfeile nie in Boxen
//   hinein und überlagern sich nicht.
// - Sobald ein Todo manuell verschoben wurde (data.live), folgen die Kanten
//   live den Handle-Positionen (orthogonaler Smoothstep-Pfad) — die ELK-Punkte
//   wären sonst veraltet. Clipping am Boxrand bleibt über die Handles garantiert.
// - Zyklische Kanten (kein ELK-Pfad) bekommen denselben Live-Fallback.
function buildPath(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  points: FlowPoint[] | undefined,
  live: boolean,
  bendX?: number,
  hops?: Hop[],
): string {
  let pts: FlowPoint[];
  if (!live && points && points.length >= 2) {
    pts = points;
  } else {
    // Live-/Fallback-Pfad: exakt ab den Handle-Koordinaten (kein Border-Radius,
    // damit Start/Ende garantiert am Boxrand anliegen). bendX (vom Layout-Hook
    // pro Source-Gruppe versetzt) verhindert gemeinsame Segmente.
    const mx = bendX ?? (sourceX + targetX) / 2;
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
    if (segHops.length === 0) {
      d += ` L${p1.x},${p1.y}`;
    } else {
      let cur = p0;
      for (const h of segHops) {
        // Teilstück cur -> Hop: bis E1, dann Arc bis E2, cur = E2
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const len = segLen || 1;
        const ux = dx / len;
        const uy = dy / len;
        const e1 = { x: h.x - HOP_RADIUS * ux, y: h.y - HOP_RADIUS * uy };
        const e2 = { x: h.x + HOP_RADIUS * ux, y: h.y + HOP_RADIUS * uy };
        d += ` L${e1.x.toFixed(2)},${e1.y.toFixed(2)} A${HOP_RADIUS} ${HOP_RADIUS} 0 0 1 ${e2.x.toFixed(2)},${e2.y.toFixed(2)}`;
        cur = e2;
      }
      d += ` L${p1.x},${p1.y}`;
      void cur;
    }
  }
  return d;
}

// Die Kante selbst: ein orthogonaler Polyline-Pfad mit Pfeilspitze (markerEnd).
// Zyklische Kanten werden rot gestrichelt + Label "Zyklus".
function CustomEdge(props: EdgeProps<TodoEdge>) {
  const { id, sourceX, sourceY, targetX, targetY, data, markerEnd, selected } = props;
  const cyclic = data?.cyclic ?? false;
  const path = buildPath(sourceX, sourceY, targetX, targetY, data?.points, data?.live ?? false, data?.bendX as number | undefined, data?.hops);

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={{
          stroke: cyclic ? '#e5484d' : selected ? '#8ab661' : '#9a9a9a',
          strokeWidth: selected ? 3 : 2,
          strokeDasharray: cyclic ? '6 4' : undefined,
        }}
      />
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
    </>
  );
}

export default CustomEdge;
