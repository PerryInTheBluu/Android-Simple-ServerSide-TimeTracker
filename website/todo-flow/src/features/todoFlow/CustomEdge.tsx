import { BaseEdge, EdgeLabelRenderer, type Edge, type EdgeProps } from '@xyflow/react';
import type { FlowPoint, TodoEdgeData } from './types';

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
): string {
  if (!live && points && points.length >= 2) {
    return 'M' + points.map((p) => `${p.x},${p.y}`).join(' L');
  }
  // Live-/Fallback-Pfad: exakt ab den Handle-Koordinaten (kein Border-Radius,
  // damit Start/Ende garantiert am Boxrand anliegen). bendX (vom Layout-Hook
  // pro Source-Gruppe versetzt) verhindert gemeinsame Segmente.
  const mx = bendX ?? (sourceX + targetX) / 2;
  return `M${sourceX},${sourceY} L${mx},${sourceY} L${mx},${targetY} L${targetX},${targetY}`;
}

// Die Kante selbst: ein orthogonaler Polyline-Pfad mit Pfeilspitze (markerEnd).
// Zyklische Kanten werden rot gestrichelt + Label "Zyklus".
function CustomEdge(props: EdgeProps<TodoEdge>) {
  const { id, sourceX, sourceY, targetX, targetY, data, markerEnd, selected } = props;
  const cyclic = data?.cyclic ?? false;
  const path = buildPath(sourceX, sourceY, targetX, targetY, data?.points, data?.live ?? false, data?.bendX as number | undefined);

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
