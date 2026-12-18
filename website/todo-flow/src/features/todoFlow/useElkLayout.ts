import { useEffect, useMemo, useState } from 'react';
import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkNode } from 'elkjs';
import { MarkerType, type Edge, type Node } from '@xyflow/react';
import type { FlowPoint, TodoItem } from './types';
import { NODE_HEIGHT, NODE_WIDTH } from './types';
import { useDependencyGraph } from './useDependencyGraph';
import { computeBands } from './bands';
import { getTheme, markerColor } from './theme';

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

export interface BlackboxInfo {
  // React-Flow-Node-ID der Blackbox (== Band-ID, "band:<...>")
  id: string;
  bandId: string;
  // Band-Titel (Tag-Union bzw. "Band")
  title: string;
  tags: string[];
  // Anzahl der in der Blackbox buendelten Karten (Middle-Member)
  count: number;
  // Sichtbare Boundary-Karten des collapsed Bands (Start/End)
  visibleMembers: string[];
  x: number;
  y: number;
}

export interface CollapsedInfo {
  id: string;
  // Sichtbare Boundary-Karten (Start/End) des collapsed Bands
  visibleMembers: string[];
  // Blackbox-Node-ID, falls Middle-Karten vorhanden
  blackboxId?: string;
}

export interface LayoutResult {
  nodes: Node[];
  edges: Edge[];
  bands: BandBox[];
  blackboxes: BlackboxInfo[];
  collapsed: CollapsedInfo[];
  ready: boolean;
}

// Kern des Moduls: nimmt die Todo-Liste, berechnet mit ELK (layered,
// Richtung rechts, orthogonales Routing) die Positionen aller Boxen
// UND die Wegpunkte aller Pfeile, und gibt fertige React-Flow-Nodes/Edges zurück.
//
// Einklappen (collapsedIds): Ein Band wird zu einer "Blackbox" mit Band-Titel.
// Start-Karten (nur ausgehende Pfeile) und End-Karten (nur eingehende) bleiben
// als eigene Boxen sichtbar; alle Middle-Karten (in UND out) fließen in die
// Blackbox. Kanten werden auf die sichtbaren Endpunkte remappt:
//   start -> middle  becomes start -> blackbox
//   middle -> end    becomes blackbox -> end
//   start -> end     bleibt DIREKTE Kante (Grenzfall: direkte Abhängigkeit)
// Kanten innerhalb der Blackbox (middle -> middle) entfallen.
//
// WICHTIG: zyklische Kanten werden an ELK nicht übergeben (ELK erwartet
// einen kreisfreien Graphen). Sie bekommen keinen Wegpunkt und werden in
// CustomEdge über einen Fallback-Pfad gezeichnet.
export function useElkLayout(todos: TodoItem[], collapsedIds: ReadonlySet<string> = new Set()): LayoutResult {
  // Defensiv: doppelte Todo-ids auf den ersten Eintrag reduzieren.
  const uniqueTodos = useMemo(() => {
    const seen = new Set<string>();
    return todos.filter((t) => !seen.has(t.id) && seen.add(t.id));
  }, [todos]);
  const depEdges = useDependencyGraph(uniqueTodos);
  const [result, setResult] = useState<LayoutResult>({ nodes: [], edges: [], bands: [], blackboxes: [], collapsed: [], ready: false });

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

    // --- Einklappen: Start/End/Middle-Klassifikation pro collapsed Band ---
    // Start = kein eingehender Pfeil, End = kein ausgehender, Middle = beides.
    const inIds = new Set<string>(), outIds = new Set<string>();
    for (const e of depEdges) { outIds.add(e.source); inIds.add(e.target); }
    const collapsedBand = new Map<string, { start: string[]; end: string[]; middle: string[] }>();
    const hiddenTodo = new Set<string>(); // Middle-Member (fließen in Blackbox)
    const blackboxOfTodo = new Map<string, string>(); // todoId -> blackbox node id
    for (const b of bands) {
      if (!collapsedIds.has(b.id)) continue;
      const start = b.members.filter((id) => !inIds.has(id));
      const end = b.members.filter((id) => inIds.has(id) && !outIds.has(id));
      const middle = b.members.filter((id) => inIds.has(id) && outIds.has(id));
      collapsedBand.set(b.id, { start, end, middle });
      for (const id of middle) {
        hiddenTodo.add(id);
        blackboxOfTodo.set(id, b.id);
      }
    }
    // Kanten-Endpunkte auf sichtbare Nodes remappen (Blackbox ersetzt Middle).
    const mapEnd = (id: string) => blackboxOfTodo.get(id) ?? id;
    const remapEdge = (e: { id: string; source: string; target: string }) => ({
      ...e,
      source: mapEnd(e.source),
      target: mapEnd(e.target),
    });
    const remapped = depEdges.map(remapEdge).filter((e) => e.source !== e.target);
    const remappedAcyclic = acyclic.map(remapEdge).filter((e) => e.source !== e.target);
    // Eindeutige Kanten-IDs: remappte Paare können kollidieren (z. B. zwei
    // Middle-Karten mit gleicher Quelle) -> Suffix #2, #3, ...
    const usedEdgeIds = new Set<string>();
    const edgeIdOf = new Map<string, string>(); // original id -> finale id
    for (const e of remapped) {
      let id = `${e.source}->${e.target}`;
      let n = 2;
      while (usedEdgeIds.has(id)) id = `${e.source}->${e.target}#${n++}`;
      usedEdgeIds.add(id);
      edgeIdOf.set(e.id, id);
    }

    // ELK-Compound-Graph —expandierte Bands sind Container-Knoten. Einklappbare
    // Bands liefern ihre Start/End-Karten als freie Root-Nodes plus eine
    // Blackbox-Node (Middle-Member sind unsichtbar).
    const byId = new Map(uniqueTodos.map((t) => [t.id, t]));
    const free = uniqueTodos.filter((t) => !bandOfTodo.has(t.id) && !hiddenTodo.has(t.id));
    const childNode = (t: (typeof uniqueTodos)[number]) => ({
      id: t.id,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    });
    const graphChildren: ElkNode[] = [];
    for (const b of bands) {
      if (collapsedIds.has(b.id)) {
        const cb = collapsedBand.get(b.id)!;
        for (const id of [...cb.start, ...cb.end]) graphChildren.push(childNode(byId.get(id)!));
        if (cb.middle.length > 0) {
          graphChildren.push({ id: b.id, width: NODE_WIDTH, height: NODE_HEIGHT });
        }
      } else {
        graphChildren.push({
          id: b.id,
          // Platz oben für das Band-Label (Tags), rundherum für den Rahmen.
          layoutOptions: { 'elk.padding': '[top=36,left=18,bottom=18,right=18]' },
          children: b.members.map((id) => childNode(byId.get(id)!)),
        });
      }
    }
    for (const t of free) graphChildren.push(childNode(t));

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
      children: graphChildren,
      edges: remappedAcyclic.map((e) => ({
        id: edgeIdOf.get(e.id)!,
        sources: [e.source],
        targets: [e.target],
      })),
    };

    elk
      .layout(graph)
      .then((g) => {
        if (cancelled) return;

        // Container-Positionen/-Größen der expandierten Bänder und der
        // Blackboxen auslesen; Todo-Positionen sind relativ zum jeweiligen
        // Band-Container (React Flow erwartet bei parentId child-relativ).
        const bandMeta = new Map(bands.map((b) => [b.id, b]));
        const bandBoxes: BandBox[] = [];
        const blackboxes: BlackboxInfo[] = [];
        const pos = new Map<string, { x: number; y: number }>();
        const parentOf = new Map<string, string>();
        for (const c of g.children ?? []) {
          if (c.id.startsWith('band:')) {
            const meta = bandMeta.get(c.id);
            if (collapsedIds.has(c.id)) {
              // Blackbox (kein Container, keine Children)
              if ((c.children ?? []).length === 0) {
                const cb = collapsedBand.get(c.id)!;
                blackboxes.push({
                  id: c.id,
                  bandId: c.id,
                  title: meta?.name ?? c.id.slice('band:'.length),
                  tags: meta?.tags ?? [],
                  count: cb.middle.length,
                  visibleMembers: [...cb.start, ...cb.end],
                  x: c.x ?? 0,
                  y: c.y ?? 0,
                });
                pos.set(c.id, { x: c.x ?? 0, y: c.y ?? 0 });
              }
              continue;
            }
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
        const nodes: Node[] = uniqueTodos
          .filter((t) => !hiddenTodo.has(t.id))
          .map((t) => ({
            id: t.id,
            type: 'todo',
            position: pos.get(t.id) ?? { x: 0, y: 0 },
            // Einklappbare Bands haben keine Container — ihre Start/End-Karten
            // sind Root-Nodes.
            parentId: collapsedIds.has(bandOfTodo.get(t.id) ?? '')
              ? undefined
              : bandOfTodo.get(t.id),
            data: { title: t.title, done: t.done, tags: t.tags },
            draggable: false, // Positionen kommen vom Layout, nicht von Hand
          }));

        // Wegpunkte der Pfeile. ELK liefert pro Kante "sections" — bei
        // Kanten innerhalb eines Band-Containers sind die Koordinaten relativ
        // zum Container, nur Kanten über Band-Grenzen hinweg (oder zu freien
        // Todos/Blackboxen) liegen im Root-Koordinatensystem. React Flow
        // erwartet absolute Koordinaten -> Offset des gemeinsamen Parent-
        // Containers addieren. Die Prüfung nutzt die ORIGINAL-Endpunkte
        // (aus der originalen Kanten-id), nicht die remappten.
        const bandPos = new Map(bandBoxes.map((b) => [b.id, { x: b.x, y: b.y }]));
        const pointsByEdge = new Map<string, FlowPoint[]>();
        for (const e of g.edges ?? []) {
          const originalId = [...edgeIdOf.entries()].find(([, fin]) => fin === e.id)?.[0] ?? e.id;
          const [src, tgt] = originalId.split('->');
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

        const edges: Edge[] = remapped.map((e) => ({
          id: edgeIdOf.get(e.id)!,
          source: e.source,
          target: e.target,
          type: 'todoEdge',
          data: {
            points: pointsByEdge.get(edgeIdOf.get(e.id)!) ?? [],
            cyclic: depEdges.find((d) => d.id === e.id)?.cyclic ?? false,
          },
          markerEnd: (() => {
            const cyclic = depEdges.find((d) => d.id === e.id)?.cyclic ?? false;
            return {
              type: MarkerType.ArrowClosed,
              color: markerColor(getTheme(), cyclic),
              width: cyclic ? 18 : 20,
              height: cyclic ? 18 : 20,
            };
          })(),
        }));

        const collapsed: CollapsedInfo[] = bands
          .filter((b) => collapsedIds.has(b.id))
          .map((b) => {
            const cb = collapsedBand.get(b.id)!;
            return {
              id: b.id,
              visibleMembers: [...cb.start, ...cb.end],
              blackboxId: cb.middle.length > 0 ? b.id : undefined,
            };
          });
        setResult({ nodes, edges, bands: bandBoxes, blackboxes, collapsed, ready: true });
        // Test-Hook: Layout-Nonce erhoehen, damit SET_AND_WAIT auf ein FRISCHES
        // Layout warten kann — nicht auf Zaehler-Gleichstand des alten Graphen
        // (Race: Checker traf sonst das kurze Edge-Flacker-Fenster).
        const w = window as unknown as { __layoutNonce?: number };
        w.__layoutNonce = (w.__layoutNonce ?? 0) + 1;
      })
      .catch((err) => {
        console.error('ELK layout failed:', err);
      });

    return () => {
      cancelled = true;
    };
  }, [uniqueTodos, depEdges, bands, bandOfTodo, collapsedIds]);

  return result;
}
