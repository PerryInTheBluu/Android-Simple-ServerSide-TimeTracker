import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Background, Controls, ReactFlow, useReactFlow, MarkerType, type Connection, type Node, type NodeChange, type NodePositionChange } from '@xyflow/react';
import type { FlowPoint, TodoEdgeData, TodoItem } from './types';
import { NODE_HEIGHT, NODE_WIDTH } from './types';
import { useElkLayout } from './useElkLayout';
import { computeHops } from './hops';
import { checkRules, type EngineState, type RuleViolation } from './rules';
import CustomNode from './CustomNode';
import CustomEdge from './CustomEdge';
import BandNode, { bandColor } from './BandNode';
import BlackboxNode from './BlackboxNode';
import { computeBands } from './bands';
import { routeLive, pathHitsObstacles, collinearOverlap, type RouteBox } from './liveRoute';
import { AvoidRouterEngine, isAvoidLoaded, type AvoidBox, type AvoidEdge } from './avoidRouter';
import { layoutTags, desiredTagAnchors } from './tagLayout';
import { useTheme, markerColor } from './theme';
import { loadOverlays, saveOverlays } from './persistence';
import { effectiveTags, effectiveDeadline, kindOf } from './inheritance';

// nodeTypes/edgeTypes gehören bewusst auf Modulebene, damit React Flow sie
// nicht bei jedem Rendern als "neu" interpretiert.
const nodeTypes = { todo: CustomNode, band: BandNode, blackbox: BlackboxNode };
const edgeTypes = { todoEdge: CustomEdge };

interface ManualPos {
  [id: string]: { x: number; y: number };
}

// Ein Band ist nur ein/ausklappbar, wenn es mindestens einen Middle-Node
// hat (Pfeile rein UND raus). Bands nur mit Start/End-Karten (z. B. genau
// zwei verbundene Notes) sind nicht ein/ausklappbar.
function computeCollapsibleBandIds(todos: TodoItem[]): Set<string> {
  const byId = new Map(todos.map((t) => [t.id, t]));
  const out = new Set<string>();
  for (const b of computeBands(todos)) {
    const hasMiddle = b.members.some((id) => {
      const hasIn = (byId.get(id)?.deps.length ?? 0) > 0;
      const hasOut = todos.some((o) => o.deps.includes(id));
      return hasIn && hasOut;
    });
    if (hasMiddle) out.add(b.id);
  }
  return out;
}

// Kontextmenü-Zustand — Rechtsklick auf eine Todo-Box öffnet den Tag-Editor.
interface MenuState {
  x: number;
  y: number;
  todoId: string;
}

// Fit-View per Hotkey 'f' + initial nach Layout fitten.
function FitViewHotkey({ ready }: { ready: boolean }) {
  const { fitView, getViewport } = useReactFlow();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        fitView({ padding: 0.15 });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fitView]);
  useEffect(() => {
    if (ready && /debug/.test(window.location.hash)) fitView({ padding: 0.15 });
  }, [ready, fitView]);
  useEffect(() => {
    (window as unknown as { __getViewport?: () => unknown }).__getViewport = () => getViewport();
  }, [getViewport]);
  return null;
}

// Gruppen-Focus: Beim Wechsel der aktiven Gruppe (Alle / Singles / Band)
// fitet die View auf die Nodes dieser Gruppe. Bewusst NICHT nodeIds als
// Dependency: die ändern sich bei jedem Drag-Stop (manuelle Positionen) und
// würden die View nach jedem Ziehen neu fitten (desorientierend).
function GroupFocus({ activeGroup, nodeIds, ready }: { activeGroup: string | null; nodeIds: string[]; ready: boolean }) {
  const { fitView } = useReactFlow();
  const nodeIdsRef = useRef(nodeIds);
  nodeIdsRef.current = nodeIds;
  useEffect(() => {
    if (!ready) return;
    if (activeGroup === null) fitView({ padding: 0.15, duration: 300 });
    else {
      const ids = nodeIdsRef.current;
      if (ids.length > 0) fitView({ nodes: ids.map((id) => ({ id })), padding: 0.2, duration: 300 });
    }
  }, [activeGroup, ready, fitView]);
  return null;
}

// Das komplette Diagramm: nimmt Todos entgegen, berechnet das Layout
// (useElkLayout) und rendert alles mit React Flow (Zoom + Pan inklusive).
// draggable=true (dauerhaft): Todos lassen sich per Click+Drag verschieben.
// Manuell verschobene Positionen werden gemerkt und überleben Re-Layouts;
// Kanten an verschobenen Todos routen live über die Handle-Positionen.
// "Auto-Layout" löscht alle manuellen Positionen.
export default function TodoFlowGraph({
  todos,
  draggable = true,
  onDraggingChange,
  onSetTags,
  controlsRef,
  onHistoryChange,
  searchQuery = '',
}: {
  todos: TodoItem[];
  draggable?: boolean;
  onDraggingChange?: (d: boolean) => void;
  onSetTags?: (todoId: string, tags: string[]) => void;
  controlsRef?: { current: { undo: () => void; redo: () => void } | null };
  onHistoryChange?: (state: { canUndo: boolean; canRedo: boolean }) => void;
  searchQuery?: string;
}) {
  // Debug-Modus (`#debug` im Hash): ID-Tags an jeder Box und Kante, Action-Log,
  // Fit-View-Hotkey 'f'. Ausgewertet über window.__actions / window.__debugState.
  const debug = /debug/.test(window.location.hash);
  const debugIds = debug;
  const theme = useTheme();
  const [actionTick, setActionTick] = useState(0);
  const logAction = useCallback((action: string, detail?: Record<string, unknown>) => {
    if (!debug) return;
    const arr = ((window as unknown as { __actions?: unknown[] }).__actions ??= []);
    arr.push({ t: new Date().toISOString(), action, ...detail });
    if (arr.length > 200) arr.shift();
    setActionTick((t) => t + 1);
  }, [debug]);
  // Ist-Zustand für externe Inspektion (z.B. Headless-Browser an laufendem Dev-Server)
  // UND serverseitig: im Debug-Modus State debounced an POST /__debug/state
  // (browser-unabhängig, z.B. daily Firefox -> ich lese GET /__debug/state per curl).
  useEffect(() => {
    if (!debug) return;
    let timer: number | undefined;
    const report = () => {
      const w = window as unknown as { __debugState?: () => unknown };
      if (!w.__debugState) return;
      try {
        fetch('/__debug/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(w.__debugState()),
        }).catch(() => {});
      } catch { /* ignorieren */ }
    };
    timer = window.setTimeout(report, 150);
    return () => window.clearTimeout(timer);
  });
  useEffect(() => {
    if (!debug) return;
    (window as unknown as { __debugState?: () => unknown }).__debugState = () => ({
      hash: window.location.hash,
      todos: todosForLayout,
      nodes: nodes.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y, tags: ((n.data as { tags?: string[] }).tags ?? []) })),
      bands: layoutBands.map((b) => ({ id: b.id, members: b.members, tags: b.tags })),
      blackboxes: blackboxes.map((b) => ({ id: b.id, title: b.title, count: b.count })),
      collapsed: collapsed.map((c) => ({ id: c.id, visibleMembers: c.visibleMembers, blackboxId: c.blackboxId })),
      edges: edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        cyclic: Boolean((e.data as { cyclic?: boolean }).cyclic),
        pts: ((e.data as { pts?: { x: number; y: number }[] }).pts ?? []),
        hops: ((e.data as { hops?: { x: number; y: number; r?: number }[] }).hops ?? []),
      })),
      manualPos: effectiveManual,
      deletedIds: [...deletedIds],
      addedDeps,
      removedDeps: [...removedDeps],
      selected: [...selectedActive],
      violations,
      actions: ((window as unknown as { __actions?: unknown[] }).__actions ?? []).slice(-30),
      viewport: (window as unknown as { __getViewport?: () => unknown }).__getViewport?.(),
    });
  });
  // C1: Dep-Overlay — manuell hinzugefügte/ entfernte Kanten liegen lokal im
  // Graph (added/removed als "source->target") und werden über die Todos gelegt,
  // bevor das Layout berechnet wird. Zyklus-Kanten werden vom Layout wie
  // gehabt als cyclic markiert (rot gestrichelt + Label).
  // Roadmap Punkt 8: Overlays werden bei vorhandenem Persistenz-Stand geladen.
  const [addedDeps, setAddedDeps] = useState<string[]>(() => loadOverlays()?.addedDeps ?? []);
  const [removedDeps, setRemovedDeps] = useState<ReadonlySet<string>>(() => new Set(loadOverlays()?.removedDeps ?? []));
  // C2: lokal gelöschte Todos — Kanten fallen automatisch weg, da das Layout
  // nur noch die sichtbaren Todos kennt.
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(() => new Set(loadOverlays()?.deletedIds ?? []));
  const deleteTodos = useCallback((ids: Iterable<string>) => {
    logAction('delete', { ids: [...ids] });
    setDeletedIds((s) => {
      const n = new Set(s);
      for (const id of ids) n.add(id);
      return n;
    });
    // Aufgabe 6: History nach dem Löschen aufzeichnen.
    setTimeout(() => historyPushRef.current?.(), 0);
  }, [logAction]);
  const todosForLayout = useMemo(() => {
    const out = todos
      .filter((t) => !deletedIds.has(t.id))
      .map((t) => ({ ...t, deps: t.deps.filter((d) => !removedDeps.has(`${d}->${t.id}`)) }));
    for (const key of addedDeps) {
      const [src, tgt] = key.split('->');
      const t = out.find((x) => x.id === tgt);
      if (t && src !== tgt && !t.deps.includes(src)) t.deps = [...t.deps, src];
    }
    return out;
  }, [todos, addedDeps, removedDeps, deletedIds]);
  // Baender nur mit Middle-Node (Pfeile rein+raus) sind ein/ausklappbar.
  const collapsibleBandIds = useMemo(() => computeCollapsibleBandIds(todosForLayout), [todosForLayout]);
  // Einklappbare Baender: Band-ID -> eingeklappt (Blackbox + Start/End-Karten)
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set(loadOverlays()?.collapsedIds ?? []));
  // Nicht-kollapsierbare Baender werden nie eingeklappt — auch nicht aus
  // persistiertem State oder History.
  const effectiveCollapsedIds = useMemo(
    () => new Set([...collapsedIds].filter((id) => collapsibleBandIds.has(id))),
    [collapsedIds, collapsibleBandIds],
  );
  const toggleCollapse = useCallback((bandId: string) => {
    if (!collapsedIds.has(bandId) && !collapsibleBandIds.has(bandId)) return;
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(bandId)) next.delete(bandId);
      else next.add(bandId);
      logAction(next.has(bandId) ? 'band-collapse' : 'band-expand', { id: bandId });
      return next;
    });
    // Collapse/Expand rechnet das Layout neu — manuelle Positionen des Bands
    // und seiner Mitglieder waeren dann inkonsistent und werden verworfen.
    setManualPos((m) => {
      const band = computeBands(todosForLayout).find((b) => b.id === bandId);
      const drop = new Set([bandId, ...(band?.members ?? [])]);
      const next = { ...m };
      for (const k of Object.keys(next)) if (drop.has(k)) delete next[k];
      return next;
    });
    // Aufgabe 6: History nach dem Collapse/Expand aufzeichnen.
    setTimeout(() => historyPushRef.current?.(), 0);
  }, [logAction, todosForLayout, collapsedIds, collapsibleBandIds]);
  // Gruppen-Leiste: Alle / Singles (grupppiert) / ein Button pro Band.
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  const allBandsInfo = useMemo(() => computeBands(todosForLayout), [todosForLayout]);
  const bandOfTodoAll = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of allBandsInfo) for (const id of b.members) m.set(id, b.id);
    return m;
  }, [allBandsInfo]);
  const singles = useMemo(
    () => todosForLayout.filter((t) => !bandOfTodoAll.has(t.id)).map((t) => t.id),
    [todosForLayout, bandOfTodoAll],
  );
  const { nodes: layoutNodes, edges: layoutEdges, bands: layoutBands, blackboxes, collapsed, ready } = useElkLayout(todosForLayout, effectiveCollapsedIds);
  const [manualPos, setManualPos] = useState<ManualPos>(() => loadOverlays()?.manualPos ?? {});
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [menuTagInput, setMenuTagInput] = useState('');
  const [selTagInput, setSelTagInput] = useState('');
  // Stand-Badge: welcher Commit wird vom Dev-Server geliefert
  // (Endpoint /__stand.json, live aus git). Nur bei vite dev/preview
  // verfuegbar — Tests (static-server) liefern keinen Endpoint,
  // Fetch-Fehler werden still ignoriert (kein Badge, kein Idle-Loop).
  const [stand, setStand] = useState<{ branch: string; commit: string; dirty: boolean; cwd: string } | null>(null);

  // Aufgabe 1: movedIds — nach Whole-Node-Drop-Verbindung markierte Nodes.
  const [movedIds, setMovedIds] = useState<ReadonlySet<string>>(new Set());
  // Aufgabe 2/3: Selektion (verschoben, damit pushHistory sie nutzen kann).
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  // Aufgabe 5: Toast-Nachrichten.
  const [toasts, setToasts] = useState<{ id: number; msg: string }[]>([]);
  const toastIdRef = useRef(0);
  const showToast = useCallback((msg: string) => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev, { id, msg }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 3000);
  }, []);
  // Aufgabe 6: Undo/Redo — History der Zustandsänderungen.
  interface HistoryState {
    addedDeps: string[];
    removedDeps: ReadonlySet<string>;
    deletedIds: ReadonlySet<string>;
    manualPos: ManualPos;
    collapsedIds: ReadonlySet<string>;
    selectedIds: ReadonlySet<string>;
    movedIds: ReadonlySet<string>;
  }
  const [history, setHistory] = useState<HistoryState[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const isUndoRedoRef = useRef(false);
  // Ref für pushHistory, damit früher deklarierte Callbacks (deleteTodos) es aufrufen können.
  const historyPushRef = useRef<(() => void) | null>(null);
  // Aufgabe 6: History bei expliziten Aktionen aufzeichnen.
  const pushHistory = useCallback(() => {
    if (isUndoRedoRef.current) return;
    const snapshot: HistoryState = {
      addedDeps: [...addedDeps],
      removedDeps: new Set(removedDeps),
      deletedIds: new Set(deletedIds),
      manualPos: { ...manualPos },
      collapsedIds: new Set(collapsedIds),
      selectedIds: new Set(selectedIds),
      movedIds: new Set(movedIds),
    };
    setHistory((prev) => {
      const next = prev.slice(0, historyIndex + 1);
      next.push(snapshot);
      if (next.length > 50) next.shift();
      return next;
    });
    setHistoryIndex((prev) => Math.min(prev + 1, 49));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addedDeps, removedDeps, deletedIds, manualPos, collapsedIds, selectedIds, movedIds, historyIndex]);
  // Ref nach pushHistory-Definition initialisieren.
  useEffect(() => { historyPushRef.current = pushHistory; }, [pushHistory]);
  // UX (B-Fix): Initialen History-Snapshot pushen, damit undo() nach der
  // ERSTEN Aktion zum Zustand VOR der Aktion zurueckkehren kann
  // (ohne initialen Snapshot bricht undo bei historyIndex<=0 ab).
  const initialHistoryRef = useRef(false);
  useEffect(() => {
    if (initialHistoryRef.current) return;
    initialHistoryRef.current = true;
    historyPushRef.current?.();
  }, []);
  // Aufgabe 6: Undo/Redo-Funktionen.
  const undo = useCallback(() => {
    if (historyIndex <= 0) return;
    isUndoRedoRef.current = true;
    const prev = history[historyIndex - 1];
    setAddedDeps(prev.addedDeps);
    setRemovedDeps(prev.removedDeps);
    setDeletedIds(prev.deletedIds);
    setManualPos(prev.manualPos);
    setCollapsedIds(prev.collapsedIds);
    setSelectedIds(prev.selectedIds);
    setMovedIds(prev.movedIds);
    setHistoryIndex((i) => i - 1);
    setTimeout(() => { isUndoRedoRef.current = false; }, 0);
    logAction('undo', { index: historyIndex - 1 });
  }, [history, historyIndex, logAction]);

  const redo = useCallback(() => {
    if (historyIndex >= history.length - 1) return;
    isUndoRedoRef.current = true;
    const next = history[historyIndex + 1];
    setAddedDeps(next.addedDeps);
    setRemovedDeps(next.removedDeps);
    setDeletedIds(next.deletedIds);
    setManualPos(next.manualPos);
    setCollapsedIds(next.collapsedIds);
    setSelectedIds(next.selectedIds);
    setMovedIds(next.movedIds);
    setHistoryIndex((i) => i + 1);
    setTimeout(() => { isUndoRedoRef.current = false; }, 0);
    logAction('redo', { index: historyIndex + 1 });
  }, [history, historyIndex, logAction]);

  // Titelleisten-Buttons: Undo/Redo per Ref, Disabled-State per Callback.
  useEffect(() => {
    if (controlsRef) controlsRef.current = { undo, redo };
    return () => { if (controlsRef) controlsRef.current = null; };
  }, [controlsRef, undo, redo]);
  useEffect(() => {
    onHistoryChange?.({
      canUndo: historyIndex > 0,
      canRedo: historyIndex >= 0 && historyIndex < history.length - 1,
    });
  }, [historyIndex, history.length, onHistoryChange]);

  // Roadmap Punkt 8: Overlays bei jeder Aenderung persistieren (Reload-safet).
  // Das Speichern läuft auch nach __resetOverlays und schreibt den leeren Stand.
  useEffect(() => {
    saveOverlays({
      addedDeps,
      removedDeps: [...removedDeps],
      deletedIds: [...deletedIds],
      manualPos,
      collapsedIds: [...collapsedIds],
    });
  }, [addedDeps, removedDeps, deletedIds, manualPos, collapsedIds]);

  // Test-Hook der App (__setTodos) und DemoBar-Reset rufen diesen Hook auf,
  // um einen definierten Stand mit leeren Overlays zu erzwingen.
  useEffect(() => {
    const w = window as unknown as { __resetOverlays?: () => void };
    w.__resetOverlays = () => {
      setAddedDeps([]);
      setRemovedDeps(new Set());
      setDeletedIds(new Set());
      setManualPos({});
      setCollapsedIds(new Set());
    };
    return () => { delete w.__resetOverlays; };
  }, []);

  // Verwaiste manuelle Positionen (Todo gelöscht) verwerfen.
  const activeIds = useMemo(() => new Set(todosForLayout.map((t) => t.id)), [todosForLayout]);
  const effectiveManual = useMemo(() => {
    const out: ManualPos = {};
    for (const id of Object.keys(manualPos)) if (activeIds.has(id)) out[id] = manualPos[id];
    return out;
  }, [manualPos, activeIds]);
  // Live-Positionen waehrend des Drags (RF Controlled-Flow): ueberschreiben
  // effectiveManual nur waehrend eines aktiven Drags. Am Drag-Stop werden
  // sie in manualPos geschrieben und livePositions geleert.
  const [livePositions, setLivePositions] = useState<Record<string, { x: number; y: number }>>({});
  const posWithLive = useMemo(
    () => ({ ...effectiveManual, ...livePositions }),
    [effectiveManual, livePositions],
  );

  // A1 (Performance): Während des Drags NICHT in den State schreiben.
  // onNodeDrag feuert bei jedem Mousemove; jedes setManualPos würde
  // effectiveManual -> nodes -> edges neu berechnen und den ganzen Graphen
  // (inkl. aller SVG-Kanten) re-rendern -> Flackern. React Flow bewegt den
  // Node intern ohnehin sichtbar; erst onNodeDragStop schreibt die finale
  // Position einmalig in den State (ein einzelnes Re-Render nach Drag-Ende).
  // UX (B-Fix): Drag-Start-Position in Ref merken — node.position ist im
  // Drag-Stop bereits die NEUE Position und waere fuer Snap-back falsch.
  const dragStartPosRef = useRef<{ x: number; y: number } | null>(null);
  // Mehrfachverschieben: React Flow dragged bei Selektion nativ alle
  // selektierten Nodes (nodes-Array mit selected-Flag). Start-Positionen
  // aller gezogenen Nodes merken fuer Delta/Snap-back.
  const dragMultiStartRef = useRef<Record<string, { x: number; y: number }> | null>(null);
  // React Flow cached die Drag-Handler: das nodes-Array aendert sich bei
  // Selektion nicht, also greifen Handler-Closures veraltete Werte.
  // Dynamische Werte daher ueber (stable) Refs lesen.
  const layoutNodesRef = useRef<Node[]>([]);
  const effectiveManualRef = useRef<ManualPos>({});
  // RF Controlled-Flow: Positions-Changes waehrend des Drags in livePositions
  // schreiben, damit nodes/edges (inkl. routeLive) bei jedem Mousemove
  // neu rendern — sonst ist der visuelle Drag binary (nur Start/End).
  // Selektions-/Remove-Changes ignores RF (elementsSelectable=false,
  // deleteKeyCode=null); Selektion kommt aus dem nodes-Prop (selectedActive).
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const posChanges = changes.filter((c): c is NodePositionChange => c.type === 'position');
    if (posChanges.length === 0) return;
    setLivePositions((prev) => {
      const next = { ...prev };
      for (const c of posChanges) if (c.position) next[c.id] = c.position;
      return next;
    });
  }, []);
  const onNodeDragStart = (_e?: unknown, node?: Node, draggedNodes?: Node[]) => {
    onDraggingChange?.(true);
    if (node) dragStartPosRef.current = { x: node.position.x, y: node.position.y };
    // RF nativ Multi-Drag: drittes Handler-Argument = alle gezogenen Nodes
    // (bei Selektion dragged RF alle selektierten Nodes mit).
    if (draggedNodes && draggedNodes.length > 1) {
      const start: Record<string, { x: number; y: number }> = {};
      for (const n of draggedNodes) start[n.id] = { x: n.position.x, y: n.position.y };
      dragMultiStartRef.current = start;
    } else {
      dragMultiStartRef.current = null;
    }
    logAction('drag-start', { id: node?.id, at: node ? { x: node.position.x, y: node.position.y } : undefined });
  };
  const onNodeDragStop = (_event: MouseEvent | TouchEvent, node: Node, draggedNodes?: Node[]) => {
    // Aufgabe 5: Snap-back bei Überlappung prüfen.
    const newPos = { x: node.position.x, y: node.position.y };
    const NODE_W = 180;
    const NODE_H = 72;

    // Mehrfachverschieben: alle gezogenen Nodes in manualPos schreiben.
    const multiStart = dragMultiStartRef.current;
    if (multiStart && draggedNodes && draggedNodes.length > 1) {
      const moving = new Set(draggedNodes.map((n) => n.id));
      const candidates: Record<string, { x: number; y: number }> = {};
      for (const n of draggedNodes) candidates[n.id] = { x: n.position.x, y: n.position.y };
      // Ueberlappung der Ziel-Positionen gegen alle NICHT bewegten Nodes.
      const stationary = layoutNodesRef.current.filter((n) => !moving.has(n.id));
      const multiOverlap = draggedNodes.some((n) => {
        const p = candidates[n.id];
        return stationary.some((other) => {
          const otherPos = effectiveManualRef.current[other.id] ?? other.position;
          return !(
            p.x + NODE_W <= otherPos.x ||
            p.x >= otherPos.x + NODE_W ||
            p.y + NODE_H <= otherPos.y ||
            p.y >= otherPos.y + NODE_H
          );
        });
      });
      if (multiOverlap) {
        // Alle auf ihre Start-Positionen zuruecksetzen + Toast.
        setManualPos((m) => {
          const next = { ...m };
          for (const id of Object.keys(multiStart)) next[id] = multiStart[id];
          return next;
        });
        showToast('Überlappung verhindert');
        logAction('drag-rejected-overlap-multi', { ids: [...moving] });
      } else {
        setManualPos((m) => {
          const next = { ...m };
          for (const id of Object.keys(candidates)) next[id] = candidates[id];
          return next;
        });
        logAction('drag-stop-multi', { ids: [...moving] });
        // Aufgabe 6: History nach dem Drag aufzeichnen.
        setTimeout(() => historyPushRef.current?.(), 0);
      }
      dragMultiStartRef.current = null;
      dragStartPosRef.current = null;
      setLivePositions({});
      onDraggingChange?.(false);
      return;
    }
    dragMultiStartRef.current = null;

    // Hole alle anderen Todo-Nodes mit ihren aktuellen Positionen.
    const otherNodes = layoutNodesRef.current.filter((n) => n.id !== node.id);
    const wouldOverlap = otherNodes.some((other) => {
      const otherPos = effectiveManualRef.current[other.id] ?? other.position;
      return !(
        newPos.x + NODE_W <= otherPos.x ||
        newPos.x >= otherPos.x + NODE_W ||
        newPos.y + NODE_H <= otherPos.y ||
        newPos.y >= otherPos.y + NODE_H
      );
    });
    
    if (wouldOverlap) {
      // Überlappung erkannt: Node auf Position VOR dem Drag zurücksetzen + Toast.
      const oldPos = dragStartPosRef.current ?? effectiveManualRef.current[node.id] ?? { x: node.position.x, y: node.position.y };
      setManualPos((m) => ({ ...m, [node.id]: oldPos }));
      showToast('Überlappung verhindert');
      logAction('drag-rejected-overlap', { id: node.id, attempted: newPos, reverted: oldPos });
    } else {
      setManualPos((m) => ({ ...m, [node.id]: newPos }));
      logAction('drag-stop', { id: node.id, to: newPos });
      // Aufgabe 6: History nach dem Drag aufzeichnen.
      setTimeout(() => historyPushRef.current?.(), 0);
    }
    dragStartPosRef.current = null;
    setLivePositions({});
    onDraggingChange?.(false);
  };

  // A3: Hover-Highlight — nur direkte Nachbarn (Vorschlag aus dem Todo):
  // ueber einer Todo leuchten alle direkten Prereqs gruen, alle direkten
  // Dependents rot. Pfeile bleiben unveraendert.
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const prereqIds = useMemo(() => {
    if (!hoveredId) return new Set<string>();
    const t = todosForLayout.find((x) => x.id === hoveredId);
    return new Set(t?.deps ?? []);
  }, [hoveredId, todosForLayout]);
  const dependentIds = useMemo(() => {
    if (!hoveredId) return new Set<string>();
    return new Set(todosForLayout.filter((t) => t.deps.includes(hoveredId)).map((t) => t.id));
  }, [hoveredId, todosForLayout]);

  // C1: Dep hinzufügen. key = "source->target" (gleiches Schema wie die
  // Edge-IDs im Layout).
  const addDep = useCallback((source: string, target: string) => {
    if (!source || !target || source === target) return;
    const key = `${source}->${target}`;
    logAction('connect', { key });
    setRemovedDeps((s) => {
      if (!s.has(key)) return s;
      const n = new Set(s);
      n.delete(key);
      return n;
    });
    setAddedDeps((arr) => (arr.includes(key) ? arr : [...arr, key]));
  }, [logAction]);
  const connectDoneRef = useRef(false);
  const onConnect = useCallback((c: Connection) => {
    connectDoneRef.current = true;
    if (c.source && c.target) addDep(c.source, c.target);
  }, [addDep]);

  // C1: Ganzer Node als Hitbox. Drag von einem Handle und Loslassen ÜBER EINER
  // BOX verbindet automatisch mit dem passenden Gegen-Handle:
  //   Start RECHTS (out)  -> Ziel LINKS (in):  source = Start-Node
  //   Start LINKS  (in)   -> Ziel RECHTS (out): source = Ziel-Node
  // D.h. man zieht den Pfeil "aus" einer Box heraus und zeigt damit auf die
  // andere Box — die Richtung ergibt sich aus der Start-Seite.
  const connectStartRef = useRef<{ nodeId: string; handleType: 'source' | 'target' } | null>(null);
  const onConnectStart = useCallback((_e: unknown, params: { nodeId?: string | null; handleType?: 'source' | 'target' | null }) => {
    connectDoneRef.current = false;
    connectStartRef.current = params.nodeId && params.handleType
      ? { nodeId: params.nodeId, handleType: params.handleType }
      : null;
  }, []);
  const onConnectEnd = useCallback((event: MouseEvent | TouchEvent) => {
    const start = connectStartRef.current;
    connectStartRef.current = null;
    if (!start || connectDoneRef.current) return; // Handle->Handle schon verbunden
    const e = event as MouseEvent;
    if (typeof e.clientX !== 'number') return;
    // elementsFromPoint: robust gegen Pfeile/Linien über der Box
    const nodeEl = document.elementsFromPoint(e.clientX, e.clientY)
      .map((el) => el.closest?.('.react-flow__node'))
      .find((n) => n != null) as HTMLElement | undefined;
    const targetId = nodeEl?.dataset.id;
    if (!targetId || targetId === start.nodeId) return;
    const source = start.handleType === 'source' ? start.nodeId : targetId;
    const target = start.handleType === 'source' ? targetId : start.nodeId;
    addDep(source, target);
    // Aufgabe 1: Nach Whole-Node-Drop-Verbindung die Start-Node als moved markieren.
    setMovedIds((prev) => new Set(prev).add(start.nodeId));
    logAction('connect-end-moved', { id: start.nodeId });
    // Aufgabe 6: History nach der Verbindung aufzeichnen.
    setTimeout(() => historyPushRef.current?.(), 0);
  }, [addDep, logAction]);

  // C1: Klick auf eine Kante entfernt die dep (Overlays beider Richtungen).
  const onEdgeClick = useCallback((_e: unknown, edge: { id: string; source: string; target: string }) => {
    const key = `${edge.source}->${edge.target}`;
    logAction('edge-click-remove', { key });
    setAddedDeps((arr) => arr.filter((k) => k !== key));
    setRemovedDeps((s) => new Set(s).add(key));
    // Aufgabe 6: History nach dem Entfernen aufzeichnen.
    setTimeout(() => historyPushRef.current?.(), 0);
  }, []);

  // B1: Rubber-Band-Mehrfachselektion — Shift+Drag auf leerem Canvas (Pane)
  // zieht ein Rechteck; alle Nodes, die es schneidet, werden selektiert.
  // Selektion wird als DOM-Klasse .selected appliziert (analog A3), damit der
  // nodes-Array waehrend des Ziehens nicht neu berechnet wird (siehe A1).
  const [selRect, setSelRect] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  // Selektion an lebende Todos koppeln (geloeschte Todos fallen heraus).
  const selectedActive = useMemo(() => {
    const out = new Set<string>();
    for (const id of selectedIds) if (activeIds.has(id)) out.add(id);
    return out;
  }, [selectedIds, activeIds]);

  // Refs fuer die RF-cached Drag-Handler aktuell halten (siehe oben).
  useEffect(() => { layoutNodesRef.current = layoutNodes; }, [layoutNodes]);
  useEffect(() => { effectiveManualRef.current = effectiveManual; }, [effectiveManual]);
  useEffect(() => {
    let cancelled = false;
    fetch('/__stand.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (!cancelled) setStand(d); })
      .catch(() => { /* static-server: kein Stand-Endpoint */ });
    return () => { cancelled = true; };
  }, []);

  // Aufgabe 2: Selektions-Checkbox-Logik — onToggleSelect toggelt selectedIds.
  const onToggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    logAction('toggle-select', { id });
  }, [logAction]);

  const baseNodes: Node[] = useMemo(() => {
    const outCount: Record<string, number> = {};
    const inCount: Record<string, number> = {};
    for (const e of layoutEdges) {
      outCount[e.source] = (outCount[e.source] ?? 0) + 1;
      inCount[e.target] = (inCount[e.target] ?? 0) + 1;
    }
    // C6/C7/B4: Todo-Lookup für Vererbungslogik und Kind-Berechnung.
    const todosById = new Map(todosForLayout.map((t) => [t.id, t]));
    // B2: Band-Nodes zuerst in den Array (niedriger zIndex), damit die
    // Todo-Child-Nodes darüber gerendert werden.
    const inGroup = (id: string): boolean => {
      if (!activeGroup) return false;
      if (activeGroup === 'singles') return singles.includes(id);
      const b = allBandsInfo.find((x) => x.id === activeGroup);
      return Boolean(b && (b.members.includes(id) || id === activeGroup));
    };
    const bandNodes: Node[] = layoutBands.map((b) => ({
      id: b.id,
      type: 'band',
      className: inGroup(b.id) ? 'group-focus' : undefined,
      position: posWithLive[b.id] ?? { x: b.x, y: b.y },
      width: b.width,
      height: b.height,
      zIndex: 0,
      // drag:band — Band per Drag am Titel (Label) verschieben; die
      // Child-Todos folgen als React-Flow-Children automatisch mit.
      draggable,
      dragHandle: '.todo-band-label',
      selectable: false,
      data: { name: b.name, color: bandColor(b.id, theme), count: b.members.length, tags: b.tags, onToggleCollapse: collapsibleBandIds.has(b.id) ? () => toggleCollapse(b.id) : undefined },
    }));
    const todoNodes: Node[] = layoutNodes.map((n) => {
      const todo = todosById.get(n.id);
      const et = todo ? effectiveTags(todo, todosById) : [];
      const ed = todo ? effectiveDeadline(todo, todosById) : null;
      const kind = todo ? kindOf(todo, todosForLayout) : 'graph';
      return {
        ...n,
        className: inGroup(n.id) ? 'group-focus' : undefined,
        position: posWithLive[n.id] ?? n.position,
        zIndex: 1,
        draggable,
        // RF-native Selektion: ermoeglicht Multi-Drag (RF dragged alle
        // selektierten Nodes mit) und Selektions-Anzeige im Store.
        selected: selectedActive.has(n.id),
        data: {
          ...n.data,
          inCount: inCount[n.id] ?? 0,
          outCount: outCount[n.id] ?? 0,
          onRequestDelete: draggable ? deleteTodos : undefined,
          showId: debugIds,
          // Aufgabe 2: Selektions-Checkbox-Logik (stabile Callback, keine neuen Dependencies).
          onToggleSelect: draggable ? onToggleSelect : undefined,
          // C6/C7/B4: Effektive Werte + Kind für Anzeige.
          effective_tags: et,
          effective_deadline: ed,
          kind,
        },
      };
    });
    const blackboxNodes: Node[] = blackboxes.map((b) => ({
      id: b.id,
      type: 'blackbox',
      className: inGroup(b.id) ? 'group-focus' : undefined,
      position: posWithLive[b.id] ?? { x: b.x, y: b.y },
      width: 180,
      height: 72,
      zIndex: 1,
      // drag:band — eingeklappte Baender (Blackboxen) ebenfalls verschiebbar.
      draggable,
      dragHandle: '.todo-blackbox',
      selectable: false,
      data: {
        title: b.title,
        tags: b.tags,
        count: b.count,
        inCount: inCount[b.id] ?? 0,
        outCount: outCount[b.id] ?? 0,
        onToggleExpand: () => toggleCollapse(b.bandId),
        showId: debugIds,
        onToggleSelect: draggable ? onToggleSelect : undefined,
      },
    }));
    return [...bandNodes, ...blackboxNodes, ...todoNodes];
  }, [layoutNodes, layoutBands, blackboxes, posWithLive, draggable, layoutEdges, deleteTodos, debugIds, toggleCollapse, activeGroup, singles, allBandsInfo, theme, onToggleSelect, collapsibleBandIds, selectedActive, todosForLayout]);

  // C2: Delete/Backspace löscht die selektierten Todos (B1-Rubber-Band);
  // nur im Edit-Modus und nie während der Eingabe in einem Textfeld.
  useEffect(() => {
    if (!draggable) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (selectedActive.size === 0) return;
      e.preventDefault();
      deleteTodos(selectedActive);
      setSelectedIds(new Set());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [draggable, selectedActive, deleteTodos]);

  // Aufgabe 6: Undo/Redo-Shortcuts: Strg+Z (Undo), Strg+Shift+Z (Redo).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (!e.ctrlKey && !e.metaKey) return;
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (e.key.toLowerCase() === 'z' && e.shiftKey) {
        e.preventDefault();
        redo();
      } else if (e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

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

  // B6: Suche — highlightet Todos, die zum Suchbegriff passen.
  // Per DOM-Klassen (kein Re-Render, dragged nicht beeinträchtigt).
  useEffect(() => {
    const root = graphRootRef.current;
    if (!root) return;
    const q = searchQuery.trim().toLowerCase();
    const els = root.querySelectorAll('.react-flow__node');
    let matchCount = 0;
    for (const el of els) {
      el.classList.remove('search-hit');
      const id = el.getAttribute('data-id');
      if (!q || id === null) continue;
      const todo = todosForLayout.find((t) => t.id === id);
      if (todo && todo.title.toLowerCase().includes(q)) {
        el.classList.add('search-hit');
        matchCount++;
      }
    }
    // Hook für App/DemoBar: Treffer-Anzahl zurückgeben.
    const w = window as unknown as { __searchTodos?: (q: string) => number };
    w.__searchTodos = (query: string) => {
      const queryLower = query.trim().toLowerCase();
      if (!queryLower) return 0;
      return todosForLayout.filter((t) => t.title.toLowerCase().includes(queryLower)).length;
    };
  }, [searchQuery, todosForLayout]);

  // B1: .selected-Klasse per DOM applizieren (kein nodes-Re-Render, siehe A1/A3).
  useEffect(() => {
    const root = graphRootRef.current;
    if (!root) return;
    for (const el of root.querySelectorAll('.react-flow__node')) {
      const id = el.getAttribute('data-id');
      el.classList.toggle('selected', id !== null && selectedActive.has(id));
    }
  }, [selectedActive, layoutNodes]);

  // Aufgabe 1: .moved-Klasse per DOM applizieren (kein nodes-Re-Render).
  useEffect(() => {
    const root = graphRootRef.current;
    if (!root) return;
    for (const el of root.querySelectorAll('.react-flow__node')) {
      const id = el.getAttribute('data-id');
      el.classList.toggle('moved', id !== null && movedIds.has(id));
    }
  }, [movedIds, layoutNodes]);

  // Aufgabe 1: Globaler Click-Handler leert movedIds beim nächsten Click/Button-Press.
  // UX (B-Fix): Registrierung per setTimeout verzögert, damit das click-Event
  // des Drops SELBST (mouseup nach onConnectEnd) movedIds nicht sofort leert.
  useEffect(() => {
    if (movedIds.size === 0) return;
    const clearMoved = () => setMovedIds(new Set());
    const t = setTimeout(() => {
      window.addEventListener('click', clearMoved, { once: true });
      window.addEventListener('pointerdown', clearMoved, { once: true });
    }, 100);
    return () => {
      clearTimeout(t);
      window.removeEventListener('click', clearMoved);
      window.removeEventListener('pointerdown', clearMoved);
    };
  }, [movedIds.size]);

  // B1: Pointer-Handler fuer das Rubber-Band. Shift+Pointerdown auf der Pane
  // startet das Rechteck; Move/Up laufen auf window (auch ausserhalb des
  // Canvas). Selektion in client-Koordinaten gegen Node-bounding-Boxes.
  useEffect(() => {
    const root = graphRootRef.current;
    if (!root) return;
    let rect: { x1: number; y1: number; x2: number; y2: number } | null = null;
    const idsFromRect = (r: { x1: number; y1: number; x2: number; y2: number }) => {
      const x1 = Math.min(r.x1, r.x2);
      const x2 = Math.max(r.x1, r.x2);
      const y1 = Math.min(r.y1, r.y2);
      const y2 = Math.max(r.y1, r.y2);
      const out = new Set<string>();
      for (const el of root.querySelectorAll('.react-flow__node')) {
        const b = el.getBoundingClientRect();
        if (b.left < x2 && b.right > x1 && b.top < y2 && b.bottom > y1) {
          const id = el.getAttribute('data-id');
          if (id) out.add(id);
        }
      }
      return out;
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element;
      if (t.closest('button')) return;
      if (!e.shiftKey) {
        // Plain click auf leerem Canvas raeumt die Selektion auf.
        // Klicks auf Nodes behalten die Selektion — sonst waere das
        // Ziehen einer selektierten Node (Mehrfachverschieben) unmöglich,
        // weil das Pointerdown die Selektion vor dem Drag loescht.
        if (t.closest('.react-flow__node')) return;
        setSelectedIds(new Set());
        return;
      }
      // Rubber-Band nur auf wirklich leerem Canvas (nicht auf einer Node).
      if (!t.closest('.react-flow__pane') || t.closest('.react-flow__node')) return;
      e.preventDefault();
      // Aufgabe 3: Beim Start eines NEUEN Selectwindows die Selection SOFORT leeren.
      setSelectedIds(new Set());
      rect = { x1: e.clientX, y1: e.clientY, x2: e.clientX, y2: e.clientY };
      setSelRect(rect);
      const onMove = (ev: PointerEvent) => {
        if (!rect) return;
        rect = { ...rect, x2: ev.clientX, y2: ev.clientY };
        setSelRect(rect);
        setSelectedIds(idsFromRect(rect));
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (rect) logAction('select', { ids: [...idsFromRect(rect)] });
        rect = null;
        setSelRect(null);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };
    root.addEventListener('pointerdown', onDown);
    return () => root.removeEventListener('pointerdown', onDown);
  }, [logAction]);

  // libavoid-WASM wird in main.tsx VOR dem React-Render geladen; isAvoidLoaded()
  // ist damit fuer die App-Lebenszeit stabil (kein spaetes State-Update).
  const [avoidEngine] = useState(() => new AvoidRouterEngine());

  const baseEdges = useMemo(() => {
    // Absolute Position eines Nodes. WICHTIG: Band-Kinder haben
    // State-Positionen relativ zum Band-Container (React Flow addiert den
    // Parent-Offset erst beim Rendern) — der Offset muss hier addiert werden,
    // analog zur Rules-Engine (violations) und tagLayout.ts. Sonst routen
    // Live-Kanten an Band-Kindern um den Band-Offset versetzt.
    const posOf = (id: string) => {
      const n = layoutNodes.find((nd) => nd.id === id);
      const parent = n?.parentId ? layoutBands.find((b) => b.id === n.parentId) : undefined;
      const p = posWithLive[id] ?? n?.position ?? blackboxes.find((b) => b.id === id) ?? { x: 0, y: 0 };
      // Manuell verschobener Band-Container: der Parent-Offset muss die
      // manuelle Position nutzen, sonst routet Live-Kanten an Band-Kindern
      // um den alten ELK-Offset versetzt.
      const parentPos = parent ? posWithLive[parent.id] ?? parent : undefined;
      return { x: p.x + (parentPos?.x ?? 0), y: p.y + (parentPos?.y ?? 0) };
    };
    // Jedem Edge einen eigenen Handle zuweisen (in-/out-Index pro Knoten)
    const outIdx: Record<string, number> = {};
    const inIdx: Record<string, number> = {};
    const mapped = layoutEdges.map((e) => {
      const oi = outIdx[e.source] = (outIdx[e.source] ?? -1) + 1;
      const ii = inIdx[e.target] = (inIdx[e.target] ?? -1) + 1;
      const cyclic = Boolean((e.data as TodoEdgeData).cyclic);
      return {
        ...e,
        sourceHandle: `out-${oi}`,
        targetHandle: `in-${ii}`,
        // Marker-Farben theme-faehig: XML-Attribute vertragen kein var(),
        // deshalb JS-Farben pro Theme. baseEdges mappt bei Theme-Wechsel neu,
        // ohne ELK neu rechnen zu muessen.
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: markerColor(theme, cyclic),
          width: cyclic ? 18 : 20,
          height: cyclic ? 18 : 20,
        },
      };
    });

    // Absolute Boxen aller sichtbaren Nodes (Todo + Blackbox) als Routing-,
    // bzw. Hindernis-Grundlage. Band-Container sind keine Hindernisse
    // (Kanten duerfen Band-Grenzen kreuzen).
    const allBoxes = new Map<string, RouteBox>();
    for (const n of layoutNodes) {
      const p = posOf(n.id);
      allBoxes.set(n.id, { x1: p.x, y1: p.y, x2: p.x + NODE_WIDTH, y2: p.y + NODE_HEIGHT });
    }
    for (const b of blackboxes) {
      const p = posWithLive[b.id] ?? b;
      allBoxes.set(b.id, { x1: p.x, y1: p.y, x2: p.x + NODE_WIDTH, y2: p.y + NODE_HEIGHT });
    }

    // Live-Routing: Wenn eine Kante live ist (Endpoint moved oder ELK-Pfad
    // kreuzt moved Box), werden ALLE Kanten mit derselben Source ODER dem
    // selben Target mitgeroutet ("Handle-Familie"). Grund: Live- und ELK-
    // Routen weisen Start-Handles unabhaengig zu — eine einzelne live Kante
    // kann sonst exakt auf dem ELK-Start einer Nicht-live-Kante am selben
    // Node landen (kollineare Ueberlappung, z. B. an Blackboxen).
    const movedBandIds = new Set(
      Object.keys(effectiveManual).filter((id) => id.startsWith('band:')),
    );
    const movedBoxes = [
      ...Object.keys(effectiveManual).map((id) => allBoxes.get(id)),
      ...layoutNodes
        .filter((n) => n.parentId && movedBandIds.has(n.parentId))
        .map((n) => allBoxes.get(n.id)),
    ].filter((b): b is RouteBox => Boolean(b));
    const isMovedAbs = (id: string): boolean => {
      if (posWithLive[id]) return true;
      const n = layoutNodes.find((nd) => nd.id === id);
      return Boolean(n?.parentId && movedBandIds.has(n.parentId));
    };
    const needsLiveInitial = (e: (typeof mapped)[number]): boolean => {
      if (isMovedAbs(e.source) || isMovedAbs(e.target)) return true;
      const pts = (e.data as TodoEdgeData).points as FlowPoint[] | undefined;
      if (!pts || pts.length < 2) return true; // zyklische Kanten: keine ELK-Punkte
      return movedBoxes.some((b) => pathHitsObstacles(pts, [b]));
    };
    const liveSources = new Set(mapped.filter(needsLiveInitial).map((e) => e.source));
    const liveTargets = new Set(mapped.filter(needsLiveInitial).map((e) => e.target));
    const needsLive = (e: (typeof mapped)[number]): boolean =>
      needsLiveInitial(e) || liveSources.has(e.source) || liveTargets.has(e.target);
    const liveEdges = mapped.filter(needsLive);
    const liveIds = new Set(liveEdges.map((e) => e.id));

    // Handle-Fraktionen (deckungsgleich mit CustomNode: top = (i+1)/(count+1)).
    const outCountOf: Record<string, number> = {};
    const inCountOf: Record<string, number> = {};
    for (const e of layoutEdges) {
      outCountOf[e.source] = (outCountOf[e.source] ?? 0) + 1;
      inCountOf[e.target] = (inCountOf[e.target] ?? 0) + 1;
    }
    // Effektive Punkte pro Kante — einzige Quelle der Wahrheit: CustomEdge
    // zeichnet data.pts exakt, Rules-Engine/Hops/Debug lesen dieselben Punkte.
    const edgePts = new Map<string, { pts: FlowPoint[]; cyclic: boolean }>();
    const taken: FlowPoint[][] = [];

    // Phase 3/Switch: Avoid-Routing (libavoid-js, echte libavoid als WASM)
    // fuer ALLE Kanten. Die Routen docken exakt an den Handles (out-i rechts
    // / in-i links, Fraktion (i+1)/(count+1) wie in CustomNode) und umfahren
    // alle Boxen. Pro Kante Fallback auf das bisherige Verhalten, falls der
    // Avoid-Router keine Route liefert (z. B. Router-Fehler): ELK-Punkte
    // bzw. routeLive.
    const avoidBoxes: AvoidBox[] = [...allBoxes.entries()].map(([id, b]) => ({
      id, x: b.x1, y: b.y1, w: b.x2 - b.x1, h: b.y2 - b.y1,
      dockable: true,
      inCount: inCountOf[id] ?? 1,
      outCount: outCountOf[id] ?? 1,
    }));
    const avoidEdges: AvoidEdge[] = mapped.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: Number(String(e.sourceHandle).replace('out-', '')),
      targetHandle: Number(String(e.targetHandle).replace('in-', '')),
    }));
    // Phase 3/Switch: Avoid-Routing (libavoid-js, echte libavoid als WASM)
    // fuer ALLE Kanten. Der Engine routet inkrementell per moveShape, wenn
    // nur Positionen wechseln; Struktur-Aenderungen bauen neu auf.
    // Guard-Messungen (libavoid-js): K4,4 (16 Kanten) 76 ms, Stern n=10
    // 38 ms — Enabled-Faelle bleiben schnell. K5,5 (25 Kanten) ~2,1 s und
    // Stern n=20 ~2,3 s / n=40 >45 s sind ausgeschlossen; groessere Graphen
    // behalten das bisherige Routing (Worker-Rollout ist Phase 2/4).
    const maxDegree = avoidBoxes.reduce((m, b) => Math.max(m, b.inCount ?? 1, b.outCount ?? 1), 0);
    const avoidEnabled = avoidEdges.length <= 16 && maxDegree <= 12;
    let avoidRoutes = new Map<string, FlowPoint[]>();
    let avoidOverlap = false;
    let avoidJunction = false;
    let avoidError = '';
    if (avoidEnabled && isAvoidLoaded()) {
      try {
        const routes = avoidEngine.setGraph(avoidBoxes, avoidEdges);
        // Ueberlappungs-Validierung: kollineare Ueberlappungen zwischen
        // Avoid-Routen sind Regelverstoesse (S2). Bei Verstoess komplett
        // auf das bisherige Routing fallen (pro Kante waere inkonsistent).
        const all = [...routes.values()];
        let overlap = false;
        outer: for (let i = 0; i < all.length; i++) {
          for (let j = i + 1; j < all.length; j++) {
            const A = all[i], B = all[j];
            for (let a = 0; a < A.length - 1; a++) {
              for (let b = 0; b < B.length - 1; b++) {
                if (collinearOverlap(A[a], A[a + 1], B[b], B[b + 1]) > 2) {
                  overlap = true;
                  break outer;
                }
              }
            }
          }
        }
        if (!overlap) {
          // T-Junctions ebenfalls verbieten: ein Wegpunkt einer Route liegt
          // auf dem Mittelstück einer anderen Route (ausser am Boxrand).
          // Proper Crossings sind okay (computeHops setzt dort einen Hop).
          const EPS = 1.5;
          const pointOnSeg = (p: FlowPoint, a: FlowPoint, b: FlowPoint): boolean => {
            const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
            if (Math.abs(cross) > EPS) return false;
            return Math.min(a.x, b.x) - EPS <= p.x && p.x <= Math.max(a.x, b.x) + EPS
              && Math.min(a.y, b.y) - EPS <= p.y && p.y <= Math.max(a.y, b.y) + EPS;
          };
          const onAnyBorder = (p: FlowPoint): boolean => [...allBoxes.values()].some((b) =>
            p.x >= b.x1 - EPS && p.x <= b.x2 + EPS && p.y >= b.y1 - EPS && p.y <= b.y2 + EPS &&
            (Math.abs(p.x - b.x1) < EPS || Math.abs(p.x - b.x2) < EPS ||
              Math.abs(p.y - b.y1) < EPS || Math.abs(p.y - b.y2) < EPS));
          let junction = false;
          outerJ: for (let i = 0; i < all.length; i++) {
            for (let j = 0; j < all.length; j++) {
              if (i === j) continue;
              const A = all[i], B = all[j];
              for (const p of A) {
                for (let b = 0; b < B.length - 1; b++) {
                  if (pointOnSeg(p, B[b], B[b + 1]) && !onAnyBorder(p)) {
                    junction = true;
                    break outerJ;
                  }
                }
              }
            }
          }
          avoidJunction = junction;
          if (!junction) avoidRoutes = routes;
          else avoidOverlap = true;
        } else avoidOverlap = true;
      } catch (err) {
        avoidError = String(err);
        console.error('Avoid-Routing fehlgeschlagen, Fallback auf ELK/routeLive', err);
      }
    }
    // Debug/Test-Hook: aktueller Routing-Stand (Guard, WASM, Route-Anzahl).
    (window as unknown as { __avoidRouting?: unknown }).__avoidRouting = {
      enabled: avoidEnabled,
      active: avoidEnabled && isAvoidLoaded() && avoidRoutes.size > 0,
      routes: avoidRoutes.size,
      edges: avoidEdges.length,
      maxDegree,
      overlap: avoidOverlap,
      junction: avoidJunction,
      error: avoidError,
    };
    // Validierung pro Kante: Der Avoid-Router fallbackt bei "Path not found"
    // auf Center-to-Center (verstoesst gegen Docking-Regel). Deshalb Endpunkte
    // gegen die exakten Handle-Positionen pruefen; bei Abweichung gilt das
    // bisherige Verhalten (ELK-Punkte bzw. routeLive) fuer diese Kante.
    const handlePts = new Map<string, { s: FlowPoint; t: FlowPoint }>();
    for (const e of mapped) {
      const oi = Number(String(e.sourceHandle).replace('out-', ''));
      const ii = Number(String(e.targetHandle).replace('in-', ''));
      const sp = posOf(e.source);
      const tp = posOf(e.target);
      handlePts.set(e.id, {
        s: { x: sp.x + NODE_WIDTH, y: sp.y + ((oi + 1) / ((outCountOf[e.source] ?? 1) + 1)) * NODE_HEIGHT },
        t: { x: tp.x, y: tp.y + ((ii + 1) / ((inCountOf[e.target] ?? 1) + 1)) * NODE_HEIGHT },
      });
    }
    const eqPt = (a: FlowPoint, b: FlowPoint) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;
    // Zusaetzliche Geometrie-Validierung: Avoid-Routen duerfen keine Box
    // beruehren oder durchqueren (ausser punktuell Strichstart/Pfeilspitze,
    // exakte Geometrie wie die Rules-Engine). Bei Verstoess Fallback auf
    // ELK/routeLive fuer diese Kante.
    const avoidRouteClear = (e: (typeof mapped)[number], pts: FlowPoint[]): boolean => {
      for (const [id, box] of allBoxes) {
        const isSource = id === e.source;
        const isTarget = id === e.target;
        if (!isSource && !isTarget) {
          if (pathHitsObstacles(pts, [box])) return false;
          continue;
        }
        if (isSource) {
          if (pts.length > 2 && pathHitsObstacles(pts.slice(1), [box])) return false;
          const a = pts[0], b = pts[1];
          const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          const a2 = { x: a.x + ((b.x - a.x) / len) * 0.5, y: a.y + ((b.y - a.y) / len) * 0.5 };
          if (pathHitsObstacles([a2, b], [box])) return false;
        }
        if (isTarget) {
          if (pts.length > 2 && pathHitsObstacles(pts.slice(0, -1), [box])) return false;
          const a = pts[pts.length - 2], b = pts[pts.length - 1];
          const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          const b2 = { x: b.x - ((b.x - a.x) / len) * 0.5, y: b.y - ((b.y - a.y) / len) * 0.5 };
          if (pathHitsObstacles([a, b2], [box])) return false;
        }
      }
      return true;
    };
    const validAvoid = (e: (typeof mapped)[number]): FlowPoint[] | undefined => {
      const pts = avoidRoutes.get(e.id);
      const h = handlePts.get(e.id);
      if (!pts || pts.length < 2 || !h) return undefined;
      if (!eqPt(pts[0], h.s) || !eqPt(pts[pts.length - 1], h.t)) return undefined;
      return avoidRouteClear(e, pts) ? pts : undefined;
    };

    // Pass 1: nicht betroffene Kanten behalten ihre ELK-Punkte (Taken-Basis
    // fuer die Ueberlappungsvermeidung der Live-Routen). Hat der
    // Avoid-Router geroutet, haben diese Kanten jetzt Avoid-Punkte.
    for (const e of mapped) {
      if (liveIds.has(e.id)) continue;
      const pts = validAvoid(e) ?? (e.data as TodoEdgeData).points as FlowPoint[];
      edgePts.set(e.id, { pts, cyclic: Boolean((e.data as TodoEdgeData).cyclic) });
      taken.push(pts);
    }
    // Pass 2: betroffene Kanten obstacle-aware routen (in mapped-Reihenfolge,
    // damit die Taken-Liste deterministisch waechst). Avoid-Route hat Vorrang.
    for (const e of liveEdges) {
      const avoid = validAvoid(e);
      if (avoid) {
        edgePts.set(e.id, { pts: avoid, cyclic: Boolean((e.data as TodoEdgeData).cyclic) });
        taken.push(avoid);
        continue;
      }
      const oi = Number(String(e.sourceHandle).replace('out-', ''));
      const ii = Number(String(e.targetHandle).replace('in-', ''));
      const sp = posOf(e.source);
      const tp = posOf(e.target);
      const s = { x: sp.x + NODE_WIDTH, y: sp.y + ((oi + 1) / ((outCountOf[e.source] ?? 1) + 1)) * NODE_HEIGHT };
      const t = { x: tp.x, y: tp.y + ((ii + 1) / ((inCountOf[e.target] ?? 1) + 1)) * NODE_HEIGHT };
      // Source/Ziel-Boxen werden separat als sBox/tBox uebergeben (exakte
      // Geometrie mit Ausnahmen fuer Strichstart/Pfeilspitze) und sind hier
      // ausgenommen, damit die Ausnahme nicht durch die Standardpruefung
      // blockiert wird.
      const obstacles = [...allBoxes.entries()]
        .filter(([id]) => id !== e.source && id !== e.target)
        .map(([, b]) => b);
      const pts = routeLive({
        s, t, obstacles, taken,
        sBox: allBoxes.get(e.source),
        tBox: allBoxes.get(e.target),
      });
      edgePts.set(e.id, { pts, cyclic: Boolean((e.data as TodoEdgeData).cyclic) });
      taken.push(pts);
    }
    const hops = computeHops(edgePts);

    // A4: Corner-Radius pro innerem Wegpunkt auf denBox-Abstand begrenzen.
    // Der gerundete Bogen liegt innerhalb Radius des Wegpunkts; ein Radius
    // kleiner als der Abstand zur naechsten Box kann diese daher nicht
    // schneiden (wichtig in schmalen Korridoren mit FINE-Tracks).
    const cornerRadiiFor = (pts: FlowPoint[]): number[] =>
      pts.map((p, i) => {
        if (i === 0 || i === pts.length - 1) return 8;
        let clearance = Infinity;
        for (const b of allBoxes.values()) {
          const dx = Math.max(b.x1 - p.x, 0, p.x - b.x2);
          const dy = Math.max(b.y1 - p.y, 0, p.y - b.y2);
          clearance = Math.min(clearance, Math.hypot(dx, dy));
        }
        return Math.max(0, Math.min(8, clearance - 0.5));
      });

    const withPts = mapped.map((e) => ({
      ...e,
      data: { ...e.data, hops: hops.get(e.id) ?? [], pts: edgePts.get(e.id)?.pts ?? [], showId: debug, cornerRadii: cornerRadiiFor(edgePts.get(e.id)?.pts ?? []) },
    }));
    return withPts;
  }, [layoutEdges, posWithLive, layoutNodes, layoutBands, blackboxes, debug, theme, avoidEngine]);

  // Sichtbare Nodes der aktiven Gruppe (fuer Fit-View)
  const groupNodeIds = useMemo(() => {
    const visible = new Set(baseNodes.map((n) => n.id));
    if (activeGroup === 'singles') return singles.filter((id) => visible.has(id));
    if (activeGroup) {
      const b = allBandsInfo.find((x) => x.id === activeGroup);
      if (!b) return [];
      return [...b.members.filter((id) => visible.has(id)), ...(visible.has(activeGroup) ? [activeGroup] : [])];
    }
    return baseNodes.map((n) => n.id);
  }, [baseNodes, activeGroup, singles, allBandsInfo]);

  // Debug-Tags: Wunschpositionen + Deoverlap. Renderer und Rules-Engine
  // verwenden dieselben finalen Positionen (data.tagPos).
  const tagPositions = useMemo(() => {
    const bandPositions = new Map(
      baseNodes.filter((n) => n.type === 'band').map((n) => [n.id, n.position]),
    );
    return layoutTags(desiredTagAnchors(baseNodes, baseEdges, bandPositions));
  }, [baseNodes, baseEdges]);
  const nodes = useMemo(
    () => baseNodes.map((n) => ({ ...n, data: { ...n.data, tagPos: tagPositions.get(`node:${n.id}`) } })),
    [baseNodes, tagPositions],
  );
  const edges = useMemo(
    () => baseEdges.map((e) => ({ ...e, data: { ...e.data, tagPos: tagPositions.get(`edge:${e.id}`) } })),
    [baseEdges, tagPositions],
  );

  // Rules-Engine: läuft bei jeder State-Änderung (durchgehend), meldet Violations
  // an window.__violations, __debugState und (im Debug-Modus) ans Debug-Panel.
  const violations: RuleViolation[] = useMemo(() => {
    const es: EngineState = {
      nodes: nodes
        .filter((n) => n.type !== 'band')
        .map((n) => {
          // Child-Positionen sind relativ zum Band-Container; die Rules-Engine
          // braucht absolute Koordinaten (Kanten-pts sind absolut).
          const parent = n.parentId
            ? nodes.find((p) => p.id === n.parentId)
            : undefined;
          return {
            id: n.id,
            x: n.position.x + (parent?.position.x ?? 0),
            y: n.position.y + (parent?.position.y ?? 0),
            tags: (n.data as { tags?: string[] }).tags ?? [],
            tagPos: (n.data as { tagPos?: { x: number; y: number } }).tagPos,
          };
        }),
      bands: [
        ...layoutBands.map((b) => ({ id: b.id, members: b.members })),
        ...collapsed.map((c) => ({
          id: c.id,
          members: [...c.visibleMembers, ...(c.blackboxId ? [c.blackboxId] : [])],
        })),
      ],
      edges: edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        cyclic: Boolean((e.data as { cyclic?: boolean }).cyclic),
        pts: ((e.data as { pts?: { x: number; y: number }[] }).pts ?? []) as { x: number; y: number }[],
        hops: ((e.data as { hops?: { x: number; y: number }[] }).hops ?? []) as { x: number; y: number }[],
        tagPos: (e.data as { tagPos?: { x: number; y: number } }).tagPos,
      })),
    };
    return checkRules(es);
  }, [nodes, edges, layoutBands, collapsed]);
  useEffect(() => {
    (window as unknown as { __violations?: RuleViolation[] }).__violations = violations;
  }, [violations]);

  const graphRootRef = useRef<HTMLDivElement>(null);

  // Kontextmenü — Rechtsklick auf Todo: Tag-Editor. Bänder werden nicht
  // manuell zugewiesen, sondern ergeben sich aus den Abhängigkeiten; das
  // Band der Notiz wird nur angezeigt.
  const openNodeMenu = (event: React.MouseEvent, node: Node) => {
    event.preventDefault();
    if (node.type === 'band') return;
    setMenu({ x: event.clientX, y: event.clientY, todoId: node.id });
    setMenuTagInput('');
  };
  const closeMenu = () => { setMenu(null); setMenuTagInput(''); };
  const menuTodo = menu ? todos.find((t) => t.id === menu.todoId) : undefined;
  const menuTodoTags = menuTodo?.tags ?? [];
  const menuBand = menuTodo ? layoutBands.find((b) => b.members.includes(menuTodo.id)) : undefined;
  const addMenuTag = () => {
    const tag = menuTagInput.trim();
    if (!tag || !menu) return;
    if (!menuTodoTags.includes(tag)) {
      logAction('tag-add', { id: menu.todoId, tag });
      onSetTags?.(menu.todoId, [...menuTodoTags, tag]);
    }
    setMenuTagInput('');
  };
  const removeMenuTag = (tag: string) => {
    if (!menu) return;
    logAction('tag-remove', { id: menu.todoId, tag });
    onSetTags?.(menu.todoId, menuTodoTags.filter((t) => t !== tag));
  };
  // Tag fuer alle selektierten Notes hinzufuegen (Mehrfachselektion).
  const addTagToSelection = () => {
    const tag = selTagInput.trim();
    if (!tag || selectedActive.size === 0) return;
    for (const id of selectedActive) {
      const tags = todos.find((t) => t.id === id)?.tags ?? [];
      if (!tags.includes(tag)) {
        logAction('tag-add', { id, tag });
        onSetTags?.(id, [...tags, tag]);
      }
    }
    setSelTagInput('');
  };

  return (
    <div className="todo-flow-graph" ref={graphRootRef}>
      {stand && (
        <div
          className="todo-stand-badge"
          title={`${stand.branch} @ ${stand.commit}${stand.dirty ? ' (uncommitted!)' : ''} — Server: ${stand.cwd}`}
        >
          {stand.commit}{stand.dirty ? ' ●' : ''}
        </div>
      )}
      <div className="todo-group-bar">
        <button
          className={`todo-group-btn${activeGroup === null ? ' active' : ''}`}
          onClick={() => setActiveGroup(null)}
        >
          Alle ({todosForLayout.length})
        </button>
        <button
          className={`todo-group-btn${activeGroup === 'singles' ? ' active' : ''}`}
          onClick={() => setActiveGroup('singles')}
        >
          Singles ({singles.length})
        </button>
        {allBandsInfo.map((b) => (
          <button
            key={b.id}
            className={`todo-group-btn${activeGroup === b.id ? ' active' : ''}`}
            onClick={() => setActiveGroup(b.id)}
          >
            {b.name} ({b.members.length})
          </button>
        ))}
      </div>
      {!ready && <div className="todo-flow-loading">Layout wird berechnet…</div>}
      {menu && (
        <div
          className="todo-flow-menu"
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="todo-flow-menu-title">Tags — {menu.todoId}</div>
          {menuBand
            ? <div className="todo-flow-menu-hint">Band: {menuBand.name} ({menuBand.members.length} Boxen, aus Abhängigkeiten abgeleitet)</div>
            : <div className="todo-flow-menu-hint">Kein Band — erst Abhängigkeiten ergeben ein Band (ab 2 Boxen).</div>}
          {menuTodoTags.length > 0 && (
            <div className="todo-flow-menu-tags">
              {menuTodoTags.map((t) => (
                <button key={t} className="todo-node-tag" onClick={() => removeMenuTag(t)} title="Tag entfernen">
                  {t} ×
                </button>
              ))}
            </div>
          )}
          <input
            className="todo-flow-menu-input"
            autoFocus
            placeholder="Tag hinzufügen (z. B. Übung, Vorlesung, Klausur)"
            value={menuTagInput}
            onChange={(e) => setMenuTagInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') addMenuTag(); if (e.key === 'Escape') closeMenu(); }}
          />
          <button className="todo-flow-menu-item" onClick={addMenuTag}>Tag hinzufügen</button>
        </div>
      )}
      {draggable && Object.keys(effectiveManual).length > 0 && (
        <button className="demo-btn auto-layout-btn" onClick={() => setManualPos({})}>
          Auto-Layout ({Object.keys(effectiveManual).length} manuell verschoben)
        </button>
      )}
      {/* Auswahl-Aktionen: Tag fuer alle selektierten Notes + Selektion aufheben.
          Nur sichtbar bei aktiver Selektion. */}
      {draggable && selectedActive.size > 0 && (
        <div style={{ position: 'absolute', top: 80, right: 16, zIndex: 100, display: 'flex', gap: 4, alignItems: 'center' }}>
          <input
            className="todo-flow-menu-input todo-sel-tag-input"
            placeholder="Tag für Auswahl hinzufügen"
            value={selTagInput}
            onChange={(e) => setSelTagInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') addTagToSelection(); }}
          />
          <button className="demo-btn todo-sel-tag-add-btn" onClick={addTagToSelection}>
            Tag hinzufügen
          </button>
          <button
            className="demo-btn todo-clear-selection-btn"
            onClick={() => setSelectedIds(new Set())}
          >
            Selektion aufheben ({selectedActive.size})
          </button>
        </div>
      )}
      {/* Aufgabe 5: Toast-Nachrichten. */}
      {toasts.length > 0 && (
        <div style={{ position: 'absolute', bottom: 16, left: '50%', transform: 'translateX(-50%)', zIndex: 1000, display: 'flex', flexDirection: 'column', gap: 4 }}>
          {toasts.map((t) => (
            <div
              key={t.id}
              style={{
                background: 'rgba(33, 33, 33, 0.95)',
                color: '#fff',
                padding: '8px 16px',
                borderRadius: 4,
                fontSize: 14,
                boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
              }}
            >
              {t.msg}
            </div>
          ))}
        </div>
      )}
      {selRect && (
        <div
          className="todo-selection-rect"
          style={{
            left: Math.min(selRect.x1, selRect.x2),
            top: Math.min(selRect.y1, selRect.y2),
            width: Math.abs(selRect.x2 - selRect.x1),
            height: Math.abs(selRect.y2 - selRect.y1),
          }}
        />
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
        deleteKeyCode={null}
        elementsSelectable={false}
        onNodesChange={draggable ? onNodesChange : undefined}
        onNodeDragStart={draggable ? onNodeDragStart : undefined}
        onNodeDragStop={draggable ? onNodeDragStop : undefined}
        onConnect={draggable ? onConnect : undefined}
        onConnectStart={draggable ? onConnectStart : undefined}
        onConnectEnd={draggable ? onConnectEnd : undefined}
        onEdgeClick={draggable ? onEdgeClick : undefined}
        onNodeMouseEnter={(_e, node) => setHoveredId(node.id)}
        onNodeMouseLeave={() => setHoveredId(null)}
        onNodeContextMenu={openNodeMenu}
        onPaneClick={closeMenu}
        onNodeClick={closeMenu}
        fitView
        nodesDraggable={draggable}
        nodesConnectable={draggable}
        zoomOnScroll
        minZoom={0.2}
        maxZoom={2}
      >
        <Background gap={24} size={1} color={theme === 'light' ? '#c8c8c8' : '#eee'} />
        <Controls />
        <FitViewHotkey ready={ready} />
        <GroupFocus activeGroup={activeGroup} nodeIds={groupNodeIds} ready={ready} />
      </ReactFlow>
      {debug && (
        <div className="todo-debug-panel">
          <div className="todo-debug-title">DEBUG — f = fit view · window.__debugState() / __actions</div>
          <div className="todo-debug-state">
            nodes={nodes.length} edges={edges.length} sel={selectedActive.size} del={deletedIds.size} violations={violations.length}
          </div>
          {violations.length > 0 && (
            <div className="todo-debug-violations">
              {violations.slice(0, 6).map((v, i) => (
                <div key={i} className="todo-debug-violation">! [{v.rule}] {v.detail}</div>
              ))}
            </div>
          )}
          <div className="todo-debug-actions">
            {(((window as unknown as { __actions?: { t: string; action: string }[] }).__actions ?? []).slice(-8).map((a, i) => (
              <div key={i} className="todo-debug-action">{a.t.slice(11, 19)} {a.action}</div>
            )))}
            {actionTick < 0 && null}
          </div>
        </div>
      )}
    </div>
  );
}
