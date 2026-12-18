import type { TodoItem } from './types';

// Persistenz (Roadmap Punkt 8): Todos (inkl. deps, Tags, done) und die
// Graph-Overlays (manuell hinzugefuegte/entfernte deps, geloeschte Todos,
// manuelle Positionen) ueberleben einen Reload ueber localStorage.
//
// Todos liegen im bereits etablierten Key 'todo-flow:test-todos' (der
// Firefox-Test-Runner seeded Szenarien darueber + Reload). Die Overlays
// leben in TodoFlowGraph und bekommen einen eigenen Key.

export const TODOS_KEY = 'todo-flow:test-todos';
export const OVERLAYS_KEY = 'todo-flow:overlays';

// Demo- (#demo=...) und Seed-Hash (#seed=...) sind Vorschau-/Debug-Modi:
// Dort findet weder Lesen noch Schreiben statt, damit eine Demo den
// Arbeitstand nicht ueberschreibt.
export function persistenceEnabled(): boolean {
  const h = window.location.hash;
  return !/demo=/.test(h) && !/seed=/.test(h);
}

export function loadTodos(): TodoItem[] | null {
  if (!persistenceEnabled()) return null;
  try {
    const raw = window.localStorage.getItem(TODOS_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TodoItem[]) : null;
  } catch {
    return null;
  }
}

export function saveTodos(todos: TodoItem[]): void {
  if (!persistenceEnabled()) return;
  try {
    window.localStorage.setItem(TODOS_KEY, JSON.stringify(todos));
  } catch {
    // localStorage nicht verfuegbar (privater Modus, Quota) -> ignorieren
  }
}

export interface PersistedOverlays {
  addedDeps: string[];
  removedDeps: string[];
  deletedIds: string[];
  manualPos: Record<string, { x: number; y: number }>;
  collapsedIds: string[];
}

export function loadOverlays(): PersistedOverlays | null {
  if (!persistenceEnabled()) return null;
  try {
    const raw = window.localStorage.getItem(OVERLAYS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<PersistedOverlays> | null;
    if (typeof p !== 'object' || p === null) return null;
    return {
      addedDeps: Array.isArray(p.addedDeps) ? p.addedDeps : [],
      removedDeps: Array.isArray(p.removedDeps) ? p.removedDeps : [],
      deletedIds: Array.isArray(p.deletedIds) ? p.deletedIds : [],
      manualPos: typeof p.manualPos === 'object' && p.manualPos !== null ? p.manualPos : {},
      collapsedIds: Array.isArray(p.collapsedIds) ? p.collapsedIds : [],
    };
  } catch {
    return null;
  }
}

export function saveOverlays(o: PersistedOverlays): void {
  if (!persistenceEnabled()) return;
  try {
    window.localStorage.setItem(OVERLAYS_KEY, JSON.stringify(o));
  } catch {
    // ignorieren
  }
}
