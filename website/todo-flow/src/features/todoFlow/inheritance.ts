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
// Ungültige Kalenderdaten (z. B. 99.99.2026 oder 31.02.2026) geben null zurück.
export function parseDeadline(str: string): string | null {
  if (!str) return null;
  const s = str.trim();
  let day: number;
  let month: number;
  let year: number;
  let m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) {
    day = Number(m[1]);
    month = Number(m[2]);
    year = Number(m[3]);
  } else {
    m = s.match(/^(\d{1,2})\.(\d{1,2})$/);
    if (!m) return null;
    day = Number(m[1]);
    month = Number(m[2]);
    year = new Date().getFullYear();
  }
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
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
