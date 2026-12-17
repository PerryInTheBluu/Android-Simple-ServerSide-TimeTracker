import { useEffect, useMemo, useState } from 'react';
import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkNode } from 'elkjs';
import { MarkerType, type Edge, type Node } from '@xyflow/react';
import type { FlowPoint, TodoItem } from './types';
import { NODE_HEIGHT, NODE_WIDTH } from './types';
import { useDependencyGraph } from './useDependencyGraph';
import { computeBands } from './bands';

// Eine ELK-Instanz wiederverwenden (teuer zu erzeugen).
const elk = new ELK();

export interface BandBox {
  // React-Flow-Node-ID des Bands ("band:<kleinste Mitglieds-id>")
  id: string;
  // Anzeigetitel (Union der Band-Tags bzw. "Band")
  name: string;
  members: string[];
  tags: string[];
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutResult {
  nodes: Node[];
  edges: Edge[];
  bands: BandBox[];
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
  const [result, setResult] = useState<LayoutResult>({ nodes: [], edges: [], bands: [], ready: false });

  // Bänder werden aus den Abhängigkeiten abgeleitet (Zusammenhangskomponenten
  // mit >= 2 Mitgliedern) — eine manuelle Band-Zuweisung gibt es nicht.
  const bands = useMemo(() => computeBands(uniqueTodos), [uniqueTodos]);
  const bandOfTodo = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of bands) for (const id of b.members) m.set(id, b.id);
    return m;
  }, [bands]);

  useEffect(() => {
    let cancelled = false;

    const acyclic = depEdges.filter((e) => !e.cyclic);

    // ELK-Compound-Graph — jedes abgeleitete Band ist ein Container-Knoten,
    // seine Todos liegen als Children darin. Dadurch wächst die Band-Box
    // automatisch mit und ELK garantiert, dass sich Band-Boxen nicht überlappen.
    const byId = new Map(uniqueTodos.map((t) => [t.id, t]));
    const free = uniqueTodos.filter((t) => !bandOfTodo.has(t.id));
    const childNode = (t: (typeof uniqueTodos)[number]) => ({
      id: t.id,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    });

    const graph: ElkNode = {
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': 'RIGHT',
        // Hierarchie: Kinder werden IM Container platziert (compound layout).
        'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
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
      children: [
        ...bands.map((b) => ({
          id: b.id,
          // Platz oben für das Band-Label (Tags), rundherum für den Rahmen.
          layoutOptions: { 'elk.padding': '[top=36,left=18,bottom=18,right=18]' },
          children: b.members.map((id) => childNode(byId.get(id)!)),
        })),
        ...free.map(childNode),
      ],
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

        // Container-Positionen/-Größen der Bänder auslesen; Todo-Positionen
        // sind relativ zum jeweiligen Band-Container (React Flow erwartet bei
        // parentId genau das: child position relativ zum parent).
        const bandMeta = new Map(bands.map((b) => [b.id, b]));
        const bandBoxes: BandBox[] = [];
        const pos = new Map<string, { x: number; y: number }>();
        const parentOf = new Map<string, string>();
        for (const c of g.children ?? []) {
          if (c.id.startsWith('band:')) {
            const meta = bandMeta.get(c.id);
            bandBoxes.push({
              id: c.id,
              name: meta?.name ?? c.id.slice('band:'.length),
              members: meta?.members ?? [],
              tags: meta?.tags ?? [],
              x: c.x ?? 0,
              y: c.y ?? 0,
              width: c.width ?? 240,
              height: c.height ?? 160,
            });
            for (const cc of c.children ?? []) {
              pos.set(cc.id, { x: cc.x ?? 0, y: cc.y ?? 0 });
              parentOf.set(cc.id, c.id);
            }
          } else {
            pos.set(c.id, { x: c.x ?? 0, y: c.y ?? 0 });
          }
        }
        const nodes: Node[] = uniqueTodos.map((t) => ({
          id: t.id,
          type: 'todo',
          position: pos.get(t.id) ?? { x: 0, y: 0 },
          parentId: bandOfTodo.get(t.id),
          data: { title: t.title, done: t.done, tags: t.tags },
          draggable: false, // Positionen kommen vom Layout, nicht von Hand
        }));

        // B2: Wegpunkte der Pfeile. ELK liefert pro Kante "sections" — bei
        // Kanten innerhalb eines Band-Containers sind die Koordinaten relativ
        // zum Container, nur Kanten über Band-Grenzen hinweg (oder zu freien
        // Todos) liegen im Root-Koordinatensystem. React Flow erwartet
        // absolute Koordinaten -> Offset des gemeinsamen Parent-Containers
        // addieren.
        const bandPos = new Map(bandBoxes.map((b) => [b.id, { x: b.x, y: b.y }]));
        const pointsByEdge = new Map<string, FlowPoint[]>();
        for (const e of g.edges ?? []) {
          const [src, tgt] = e.id.split('->');
          const ps = parentOf.get(src);
          const pt = parentOf.get(tgt);
          const offset = ps && ps === pt ? bandPos.get(ps) ?? { x: 0, y: 0 } : { x: 0, y: 0 };
          const pts: FlowPoint[] = [];
          for (const s of e.sections ?? []) {
            pts.push(
              { x: s.startPoint.x + offset.x, y: s.startPoint.y + offset.y },
              ...(s.bendPoints ?? []).map((b) => ({ x: b.x + offset.x, y: b.y + offset.y })),
              { x: s.endPoint.x + offset.x, y: s.endPoint.y + offset.y },
            );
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

        setResult({ nodes, edges, bands: bandBoxes, ready: true });
      })
      .catch((err) => {
        console.error('ELK layout failed:', err);
      });

    return () => {
      cancelled = true;
    };
  }, [uniqueTodos, depEdges, bands, bandOfTodo]);

  return result;
}
