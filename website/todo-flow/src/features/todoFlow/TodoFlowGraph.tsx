import { useEffect, useMemo, useRef, useState } from 'react';
import { Background, Controls, MiniMap, ReactFlow, type Node } from '@xyflow/react';
import type { FlowPoint, TodoEdgeData, TodoItem } from './types';
import { NODE_HEIGHT, NODE_WIDTH } from './types';
import { useElkLayout } from './useElkLayout';
import { computeHops } from './hops';
import CustomNode from './CustomNode';
import CustomEdge from './CustomEdge';
import BandNode, { bandColor } from './BandNode';

// nodeTypes/edgeTypes gehören bewusst auf Modulebene, damit React Flow sie
// nicht bei jedem Rendern als "neu" interpretiert.
const nodeTypes = { todo: CustomNode, band: BandNode };
const edgeTypes = { todoEdge: CustomEdge };

interface ManualPos {
  [id: string]: { x: number; y: number };
}

// B2: Kontextmenü-Zustand — todoId null = Menü auf leerem Canvas (Pane).
interface MenuState {
  x: number;
  y: number;
  todoId: string | null;
  newBand: boolean;
}

// Das komplette Diagramm: nimmt Todos entgegen, berechnet das Layout
// (useElkLayout) und rendert alles mit React Flow (Zoom + Pan inklusive).
// draggable=true (Demo v2): Todos lassen sich per Click+Drag verschieben.
// Manuell verschobene Positionen werden gemerkt und überleben Re-Layouts;
// Kanten an verschobenen Todos routen live über die Handle-Positionen.
// "Auto-Layout" löscht alle manuellen Positionen.
export default function TodoFlowGraph({ todos, draggable = false, onDraggingChange, bands = [], onAssignBand, onCreateBand }: { todos: TodoItem[]; draggable?: boolean; onDraggingChange?: (d: boolean) => void; bands?: string[]; onAssignBand?: (todoId: string, band: string | null) => void; onCreateBand?: (name: string) => void }) {
  const { nodes: layoutNodes, edges: layoutEdges, bands: layoutBands, ready } = useElkLayout(todos);
  const [manualPos, setManualPos] = useState<ManualPos>({});
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [menuBandInput, setMenuBandInput] = useState('');

  // B2: Alle Band-Namen = explizite Liste + in Todos vergebene (Union).
  const allBands = useMemo(() => {
    const s = new Set<string>(bands);
    for (const t of todos) if (t.band) s.add(t.band);
    return [...s];
  }, [bands, todos]);

  // Verwaiste manuelle Positionen (Todo gelöscht) verwerfen.
  const activeIds = useMemo(() => new Set(todos.map((t) => t.id)), [todos]);
  const effectiveManual = useMemo(() => {
    const out: ManualPos = {};
    for (const id of Object.keys(manualPos)) if (activeIds.has(id)) out[id] = manualPos[id];
    return out;
  }, [manualPos, activeIds]);

  // A1 (Performance): Während des Drags NICHT in den State schreiben.
  // onNodeDrag feuert bei jedem Mousemove; jedes setManualPos würde
  // effectiveManual -> nodes -> edges neu berechnen und den ganzen Graphen
  // (inkl. aller SVG-Kanten) re-rendern -> Flackern. React Flow bewegt den
  // Node intern ohnehin sichtbar; erst onNodeDragStop schreibt die finale
  // Position einmalig in den State (ein einzelnes Re-Render nach Drag-Ende).
  const onNodeDragStart = () => onDraggingChange?.(true);
  const onNodeDragStop = (_event: MouseEvent | TouchEvent, node: Node) => {
    setManualPos((m) => ({ ...m, [node.id]: { x: node.position.x, y: node.position.y } }));
    onDraggingChange?.(false);
  };

  // A3: Hover-Highlight — nur direkte Nachbarn (Vorschlag aus dem Todo):
  // ueber einer Todo leuchten alle direkten Prereqs gruen, alle direkten
  // Dependents rot. Pfeile bleiben unveraendert.
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const prereqIds = useMemo(() => {
    if (!hoveredId) return new Set<string>();
    const t = todos.find((x) => x.id === hoveredId);
    return new Set(t?.deps ?? []);
  }, [hoveredId, todos]);
  const dependentIds = useMemo(() => {
    if (!hoveredId) return new Set<string>();
    return new Set(todos.filter((t) => t.deps.includes(hoveredId)).map((t) => t.id));
  }, [hoveredId, todos]);

  const nodes: Node[] = useMemo(() => {
    const outCount: Record<string, number> = {};
    const inCount: Record<string, number> = {};
    for (const e of layoutEdges) {
      outCount[e.source] = (outCount[e.source] ?? 0) + 1;
      inCount[e.target] = (inCount[e.target] ?? 0) + 1;
    }
    // B2: Band-Nodes zuerst in den Array (niedriger zIndex), damit die
    // Todo-Child-Nodes darüber gerendert werden.
    const bandNodes: Node[] = layoutBands.map((b) => ({
      id: b.id,
      type: 'band',
      position: { x: b.x, y: b.y },
      width: b.width,
      height: b.height,
      zIndex: 0,
      draggable: false,
      selectable: false,
      data: { name: b.name, color: bandColor(b.name), count: todos.filter((t) => t.band === b.name).length },
    }));
    const todoNodes: Node[] = layoutNodes.map((n) => ({
      ...n,
      position: effectiveManual[n.id] ?? n.position,
      zIndex: 1,
      draggable,
      data: { ...n.data, inCount: inCount[n.id] ?? 0, outCount: outCount[n.id] ?? 0 },
    }));
    return [...bandNodes, ...todoNodes];
  }, [layoutNodes, layoutBands, effectiveManual, draggable, layoutEdges, todos]);

  // A3: Highlight als DOM-Klassen per useEffect — absichtlich NICHT ueber
  // nodes-data, denn jedes Re-Render des nodes-Arrays wuerde einen laufenden
  // Drag abbrechen (siehe A1).
  useEffect(() => {
    const root = graphRootRef.current;
    if (!root) return;
    const els = root.querySelectorAll('.react-flow__node');
    for (const el of els) {
      const id = el.getAttribute('data-id');
      el.classList.remove('hl-self', 'hl-prereq', 'hl-dependent');
      if (!hoveredId || id === null) continue;
      if (id === hoveredId) el.classList.add('hl-self');
      else if (prereqIds.has(id)) el.classList.add('hl-prereq');
      else if (dependentIds.has(id)) el.classList.add('hl-dependent');
    }
  }, [hoveredId, prereqIds, dependentIds, layoutNodes]);

  const edges = useMemo(() => {
    // Live-Kanten (an manuell verschobenen Todos) bekommen pro Source-Gruppe
    // versetzte Bend-X-Offsets, damit sie sich nicht eine Strecke teilen.
    const posOf = (id: string) => effectiveManual[id] ?? layoutNodes.find((n) => n.id === id)?.position ?? { x: 0, y: 0 };
    const liveBySource = new Map<string, typeof layoutEdges>();
    for (const e of layoutEdges) {
      if (effectiveManual[e.source] || effectiveManual[e.target]) {
        const arr = liveBySource.get(e.source) ?? [];
        arr.push(e);
        liveBySource.set(e.source, arr);
      }
    }
    const bendX = new Map<string, number>();
    for (const [src, arr] of liveBySource) {
      const srcX = posOf(src).x + 180; // rechter Handle
      arr.forEach((e, i) => {
        const tgtX = posOf(e.target).x;
        const base = (srcX + tgtX) / 2;
        bendX.set(e.id, base + (i - (arr.length - 1) / 2) * 28);
      });
    }
    // Jedem Edge einen eigenen Handle zuweisen (in-/out-Index pro Knoten)
    const outIdx: Record<string, number> = {};
    const inIdx: Record<string, number> = {};
    const mapped = layoutEdges.map((e) => {
      const oi = outIdx[e.source] = (outIdx[e.source] ?? -1) + 1;
      const ii = inIdx[e.target] = (inIdx[e.target] ?? -1) + 1;
      const live = Boolean(effectiveManual[e.source] || effectiveManual[e.target]);
      return {
        ...e,
        sourceHandle: `out-${oi}`,
        targetHandle: `in-${ii}`,
        data: {
          ...e.data,
          live,
          bendX: bendX.get(e.id),
        },
      };
    });

    // A2: effektive Punkte pro Kante bestimmen (ELK-Polyline oder Live-Pfad
    // ueber die echten Handle-Positionen) und X-Kreuzungen erkennen.
    const outCountOf: Record<string, number> = {};
    const inCountOf: Record<string, number> = {};
    for (const e of layoutEdges) {
      outCountOf[e.source] = (outCountOf[e.source] ?? 0) + 1;
      inCountOf[e.target] = (inCountOf[e.target] ?? 0) + 1;
    }
    const edgePts = new Map<string, { pts: FlowPoint[]; cyclic: boolean }>();
    for (const e of mapped) {
      const ed = e.data as TodoEdgeData;
      const live = Boolean(ed.live);
      const pts: FlowPoint[] =
        !live && Array.isArray(ed.points) && (ed.points as FlowPoint[]).length >= 2
          ? (ed.points as FlowPoint[])
          : (() => {
              const oi = Number(String(e.sourceHandle).replace('out-', ''));
              const ii = Number(String(e.targetHandle).replace('in-', ''));
              const sp = posOf(e.source);
              const tp = posOf(e.target);
              const sx = sp.x + NODE_WIDTH;
              const sy = sp.y + ((oi + 1) / ((outCountOf[e.source] ?? 1) + 1)) * NODE_HEIGHT;
              const tx = tp.x;
              const ty = tp.y + ((ii + 1) / ((inCountOf[e.target] ?? 1) + 1)) * NODE_HEIGHT;
              const mx = (ed.bendX as number) ?? (sx + tx) / 2;
              return [
                { x: sx, y: sy },
                { x: mx, y: sy },
                { x: mx, y: ty },
                { x: tx, y: ty },
              ];
            })();
      edgePts.set(e.id, { pts, cyclic: Boolean(ed.cyclic) });
    }
    const hops = computeHops(edgePts);

    return mapped.map((e) => ({
      ...e,
      data: { ...e.data, hops: hops.get(e.id) ?? [] },
    }));
  }, [layoutEdges, effectiveManual, layoutNodes]);

  const graphRootRef = useRef<HTMLDivElement>(null);

  // B2: Kontextmenü — Rechtsklick auf Todo: Band zuweisen/entfernen;
  // Rechtsklick auf leerem Canvas: neues Band anlegen.
  const openNodeMenu = (event: React.MouseEvent, node: Node) => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, todoId: node.id, newBand: false });
    setMenuBandInput('');
  };
  const openPaneMenu = (event: MouseEvent | React.MouseEvent) => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, todoId: null, newBand: false });
    setMenuBandInput('');
  };
  const closeMenu = () => { setMenu(null); setMenuBandInput(''); };
  const submitNewBand = () => {
    const name = menuBandInput.trim();
    if (!name || !menu) return;
    onCreateBand?.(name);
    if (menu.todoId) onAssignBand?.(menu.todoId, name);
    closeMenu();
  };

  const menuTodoBand = menu?.todoId ? todos.find((t) => t.id === menu.todoId)?.band ?? null : null;

  return (
    <div className="todo-flow-graph" ref={graphRootRef}>
      {!ready && <div className="todo-flow-loading">Layout wird berechnet…</div>}
      {menu && (
        <div
          className="todo-flow-menu"
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {menu.todoId ? (
            <>
              <div className="todo-flow-menu-title">Band zuweisen</div>
              {allBands.length === 0 && <div className="todo-flow-menu-title">Noch keine Bänder</div>}
              {allBands.map((b) => (
                <button
                  key={b}
                  className={`todo-flow-menu-item${menuTodoBand === b ? ' active' : ''}`}
                  onClick={() => { onAssignBand?.(menu.todoId!, b); closeMenu(); }}
                >
                  {b}
                </button>
              ))}
              {menuTodoBand && (
                <button
                  className="todo-flow-menu-item"
                  onClick={() => { onAssignBand?.(menu.todoId!, null); closeMenu(); }}
                >
                  Band entfernen
                </button>
              )}
              <button
                className="todo-flow-menu-item"
                onClick={() => setMenu({ ...menu, newBand: true })}
              >
                Neues Band…
              </button>
            </>
          ) : null}
          {menu.todoId && menu.newBand && (
            <>
              <div className="todo-flow-menu-title">Neues Band</div>
              <input
                className="todo-flow-menu-input"
                autoFocus
                placeholder="Band-Name"
                value={menuBandInput}
                onChange={(e) => setMenuBandInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') submitNewBand(); if (e.key === 'Escape') closeMenu(); }}
              />
              <button className="todo-flow-menu-item" onClick={submitNewBand}>Anlegen</button>
            </>
          )}
          {!menu.todoId && (
            <>
              <div className="todo-flow-menu-title">Band</div>
              <input
                className="todo-flow-menu-input"
                autoFocus
                placeholder="Neues Band-Name"
                value={menuBandInput}
                onChange={(e) => setMenuBandInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') submitNewBand(); if (e.key === 'Escape') closeMenu(); }}
              />
              <button className="todo-flow-menu-item" onClick={submitNewBand}>Neues Band anlegen</button>
            </>
          )}
        </div>
      )}
      {draggable && Object.keys(effectiveManual).length > 0 && (
        <button className="demo-btn auto-layout-btn" onClick={() => setManualPos({})}>
          Auto-Layout ({Object.keys(effectiveManual).length} manuell verschoben)
        </button>
      )}
      <ReactFlow
        // B2: Wechselt die Band-Struktur (parentId der Nodes), remountet die
        // Flow-Komponente — sonst bleibt bei Removed-Parent eine Ghost-Node
        // im DOM hängen.
        key={layoutBands.map((b) => b.name).join('|')}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodeDragStart={draggable ? onNodeDragStart : undefined}
        onNodeDragStop={draggable ? onNodeDragStop : undefined}
        onNodeMouseEnter={(_e, node) => setHoveredId(node.id)}
        onNodeMouseLeave={() => setHoveredId(null)}
        onNodeContextMenu={openNodeMenu}
        onPaneContextMenu={openPaneMenu}
        onPaneClick={closeMenu}
        onNodeClick={closeMenu}
        fitView
        nodesDraggable={draggable}
        nodesConnectable={false}
        panOnScroll
        zoomOnScroll
        minZoom={0.2}
        maxZoom={2}
      >
        <Background gap={24} size={1} />
        <Controls />
        <MiniMap pannable zoomable />
      </ReactFlow>
    </div>
  );
}
