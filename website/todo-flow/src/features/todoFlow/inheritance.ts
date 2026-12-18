import type { TodoItem } from './types';

// Client-seitige Vererbungslogik (analog zu todo_api.py im Demo-Backend).
// Ein Todo erbt effective_deadline und effective_tags von seinen
// Prerequisites, wenn es keine eigenen gesetzt hat.

// Rekursive Suche: Geht über deps zum nächsten Parent mit Wert.
function findInherited(
  todo: TodoItem,
  todosById: Map<string, TodoItem>,
  getValue: (t: TodoItem) => string | string[] | null | undefined,
  isEmpty: (v: string | string[] | null | undefined) => boolean,
  visited: Set<string> = new Set(),
): string | string[] | null | undefined {
  if (visited.has(todo.id)) return null; // Zyklus-Schutz
  visited.add(todo.id);

  const own = getValue(todo);
  if (!isEmpty(own)) return own;

  for (const depId of todo.deps) {
    const dep = todosById.get(depId);
    if (!dep) continue;
    const inherited = findInherited(dep, todosById, getValue, isEmpty, visited);
    if (!isEmpty(inherited)) return inherited;
  }
  return null;
}

// Effektive Tags: Eigene Tags, sonst von nächster Prerequisite geerbt.
export function effectiveTags(todo: TodoItem, todosById: Map<string, TodoItem>): string[] {
  const result = findInherited(
    todo,
    todosById,
    (t) => t.tags,
    (v) => !v || (Array.isArray(v) && v.length === 0),
  );
  return Array.isArray(result) ? result : [];
}

// Effektive Deadline: Eigene Deadline, sonst von nächster Prerequisite geerbt.
export function effectiveDeadline(todo: TodoItem, todosById: Map<string, TodoItem>): string | null {
  const result = findInherited(
    todo,
    todosById,
    (t) => t.deadline,
    (v) => !v,
  );
  return typeof result === 'string' ? result : null;
}

// Kind-Typ: 'single' (keine deps, keine dependents), 'start' (keine deps),
// 'graph' (hat deps). Analog zur Demo-Logik.
export function kindOf(todo: TodoItem, todos: TodoItem[]): 'single' | 'start' | 'graph' {
  const hasDeps = todo.deps.length > 0;
  const hasDependents = todos.some((t) => t.deps.includes(todo.id));
  if (!hasDeps && !hasDependents) return 'single';
  if (!hasDeps) return 'start';
  return 'graph';
}

// Deadline parsen: "tt.mm" oder "tt.mm.jjjj" -> ISO "jjjj-mm-tt".
export function parseDeadline(str: string): string | null {
  if (!str) return null;
  const s = str.trim();
  let m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\.(\d{1,2})$/);
  if (m) return `${new Date().getFullYear()}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

// ISO -> "tt.mm" für Anzeige.
export function formatDeadline(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}` : iso;
}

// ISO -> "tt.mm" für Input-Feld (ohne Jahr, wenn aktuelles Jahr).
export function toDeadlineInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const year = m[1];
  const currentYear = String(new Date().getFullYear());
  if (year === currentYear) return `${m[3]}.${m[2]}`;
  return `${m[3]}.${m[2]}.${year}`;
}
