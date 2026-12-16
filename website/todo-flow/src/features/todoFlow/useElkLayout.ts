import { useEffect, useMemo, useState } from 'react';
import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkNode } from 'elkjs';
import { MarkerType, type Edge, type Node } from '@xyflow/react';
import type { FlowPoint, TodoItem } from './types';
import { NODE_HEIGHT, NODE_WIDTH } from './types';
import { useDependencyGraph } from './useDependencyGraph';

// Eine ELK-Instanz wiederverwenden (teuer zu erzeugen).
const elk = new ELK();

export interface LayoutResult {
  nodes: Node[];
  edges: Edge[];
  ready: boolean;
}

// Kern des Moduls: nimmt die Todo-Liste, berechnet mit ELK (layered,
// Richtung rechts, orthogonales Routing) die Positionen aller Boxen
// UND die Wegpunkte aller Pfeile, und gibt fertige React-Flow-Nodes/Edges zurück.
//
// WICHTIG: zyklische Kanten werden an ELK nicht übergeben (ELK erwartet
// einen kreisfreien Graphen). Sie bekommen keinen Wegpunkt und werden in
// CustomEdge über einen Fallback-Pfad gezeichnet.
export function useElkLayout(todos: TodoItem[]): LayoutResult {
  // Defensiv: doppelte Todo-ids auf den ersten Eintrag reduzieren.
  const uniqueTodos = useMemo(() => {
    const seen = new Set<string>();
    return todos.filter((t) => !seen.has(t.id) && seen.add(t.id));
  }, [todos]);
  const depEdges = useDependencyGraph(uniqueTodos);
  const [result, setResult] = useState<LayoutResult>({ nodes: [], edges: [], ready: false });

  useEffect(() => {
    let cancelled = false;

    const acyclic = depEdges.filter((e) => !e.cyclic);

    const graph: ElkNode = {
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': 'RIGHT',
        // Horizontale/vertikale Abstände: genug Platz, damit orthogonale
        // Pfeile mit unterschiedlichen Bend-Offsets sich nicht überlagern.
        'elk.layered.spacing.nodeNodeBetweenLayers': '160',
        'elk.spacing.nodeNode': '48',
        'elk.spacing.edgeNode': '40',
        'elk.spacing.edgeEdge': '24',
        'elk.layered.spacing.edgeNodeBetweenLayers': '40',
        // Orthogonales Routing = nur horizontale/vertikale Segmente,
        // ELK verteilt die Biegungen automatisch auf verschiedene Spuren.
        'elk.edgeRouting': 'ORTHOGONAL',
        'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
        'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
        'elk.layered.cycleBreaking.strategy': 'DEPTH_FIRST',
      },
      children: uniqueTodos.map((t) => ({
        id: t.id,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      })),
      edges: acyclic.map((e) => ({
        id: e.id,
        sources: [e.source],
        targets: [e.target],
      })),
    };

    elk
      .layout(graph)
      .then((g) => {
        if (cancelled) return;

        // Box-Positionen zurück auf die Nodes mappen.
        const pos = new Map<string, { x: number; y: number }>();
        for (const c of g.children ?? []) {
          pos.set(c.id, { x: c.x ?? 0, y: c.y ?? 0 });
        }
        const nodes: Node[] = uniqueTodos.map((t) => ({
          id: t.id,
          type: 'todo',
          position: pos.get(t.id) ?? { x: 0, y: 0 },
          data: { title: t.title, done: t.done },
          draggable: false, // Positionen kommen vom Layout, nicht von Hand
        }));

        // Wegpunkte der Pfeile: ELK liefert pro Kante "sections",
        // jede Section hat startPoint, bendPoints[], endPoint.
        const pointsByEdge = new Map<string, FlowPoint[]>();
        for (const e of g.edges ?? []) {
          const pts: FlowPoint[] = [];
          for (const s of e.sections ?? []) {
            pts.push(s.startPoint, ...(s.bendPoints ?? []), s.endPoint);
          }
          pointsByEdge.set(e.id, pts);
        }

        const edges: Edge[] = depEdges.map((e) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          type: 'todoEdge',
          data: { points: pointsByEdge.get(e.id) ?? [], cyclic: e.cyclic },
          markerEnd: e.cyclic
            ? { type: MarkerType.ArrowClosed, color: '#e5484d', width: 18, height: 18 }
            : { type: MarkerType.ArrowClosed, color: '#9a9a9a', width: 20, height: 20 },
        }));

        setResult({ nodes, edges, ready: true });
      })
      .catch((err) => {
        console.error('ELK layout failed:', err);
      });

    return () => {
      cancelled = true;
    };
  }, [uniqueTodos, depEdges]);

  return result;
}
