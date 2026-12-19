// Daten-Mutations-Funktionen für Todo-Flow Test-Szenarien.
// Reine Funktionen: nehmen todos-Array, geben neues todos-Array zurück.
// Keine Browser-Abhängigkeiten — unit-testbar.

// TODO hinzufügen (einzeln): neue Todo ohne deps
function addTodo(todos, id, title = 'Neu') {
  return [...todos, { id, title, done: false, deps: [] }];
}

// TODOS hinzufügen (mehrere): mit deps auf existierende Todos
function addTodos(todos, count, prefix = 'new') {
  const result = [...todos];
  const existingIds = todos.map((t) => t.id);
  for (let i = 0; i < count; i++) {
    const deps = i > 0 && existingIds.length > 0
      ? [existingIds[i % existingIds.length]]
      : [];
    result.push({ id: `${prefix}${i}`, title: `Neu ${i}`, done: false, deps });
  }
  return result;
}

// TODO löschen (einzeln): Todo + seine deps aus anderen Todos entfernen.
// Tags werden sanitisiert (Single-Notes verlieren Tags).
function removeTodo(todos, id) {
  const result = todos
    .filter((t) => t.id !== id)
    .map((t) => ({ ...t, deps: t.deps.filter((d) => d !== id) }));
  return sanitizeTags(result);
}

// TODOS löschen (mehrere)
// Tags werden sanitisiert (Single-Notes verlieren Tags).
function removeTodos(todos, ids) {
  const idSet = new Set(ids);
  const result = todos
    .filter((t) => !idSet.has(t.id))
    .map((t) => ({ ...t, deps: t.deps.filter((d) => !idSet.has(d)) }));
  return sanitizeTags(result);
}

// BAND komprimieren: Alle Mitglieder eines Bands zu EINEM Todo zusammenfassen.
// Deps der Mitglieder werden auf das Ziel-Todo umgeleitet.
// Tags werden sanitisiert (Ziel-Todo kann Single-Note werden).
function compressBand(todos, bandMemberIds, targetId) {
  const memberSet = new Set(bandMemberIds);
  const target = todos.find((t) => t.id === targetId);
  if (!target) return todos;
  // Deps aller Mitglieder sammeln (außer interne Band-deps)
  const externalDeps = new Set();
  for (const t of todos) {
    if (memberSet.has(t.id)) {
      for (const d of t.deps) if (!memberSet.has(d)) externalDeps.add(d);
    }
  }
  const result = todos
    .filter((t) => !memberSet.has(t.id) || t.id === targetId)
    .map((t) => {
      if (t.id === targetId) return { ...t, deps: [...externalDeps] };
      return { ...t, deps: t.deps.filter((d) => !memberSet.has(d) || d === targetId) };
    });
  return sanitizeTags(result);
}

// BAND aufklappen: Ein Todo wieder in eine Kette von 3 Todos aufsplitten.
function expandBand(todos, todoId) {
  const todo = todos.find((t) => t.id === todoId);
  if (!todo) return todos;
  const idx = todos.findIndex((t) => t.id === todoId);
  const [a, b, c] = [
    { id: `${todoId}_a`, title: `${todo.title} (A)`, done: todo.done, deps: todo.deps },
    { id: `${todoId}_b`, title: `${todo.title} (B)`, done: false, deps: [`${todoId}_a`] },
    { id: `${todoId}_c`, title: `${todo.title} (C)`, done: false, deps: [`${todoId}_b`] },
  ];
  // Deps auf das ursprüngliche Todo umleiten
  const result = todos.map((t) => {
    if (t.id === todoId) return null; // Original entfernen
    return { ...t, deps: t.deps.map((d) => (d === todoId ? `${todoId}_c` : d)) };
  }).filter(Boolean);
  result.splice(idx, 0, a, b, c);
  return result;
}

// SINGLE-NOTES gruppieren: Mehrere Singles per deps zu einem Band verbinden
function groupSingles(todos, singleIds) {
  if (singleIds.length < 2) return todos;
  const [first, ...rest] = singleIds;
  return todos.map((t) => {
    if (rest.includes(t.id)) return { ...t, deps: [first] };
    return t;
  });
}

// --- Tag-Sanitierung ---

// Entfernt Tags von Todos, die nach einer Mutation Single-Notes geworden sind
// (Regel: tags-nur-in-baendern). Gibt neues Array zurück.
function sanitizeTags(todos) {
  const parent = new Map();
  const find = (x) => { let r = parent.get(x) ?? x; if (r === x) return x; r = find(r); parent.set(x, r); return r; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const t of todos) {
    if (!parent.has(t.id)) parent.set(t.id, t.id);
    for (const d of t.deps) { if (!parent.has(d)) parent.set(d, d); union(t.id, d); }
  }
  const compSize = new Map();
  for (const t of todos) {
    const r = find(t.id);
    compSize.set(r, (compSize.get(r) ?? 0) + 1);
  }
  return todos.map((t) => {
    if (t.tags && t.tags.length > 0) {
      const r = find(t.id);
      if (compSize.get(r) < 2) {
        const { tags, ...rest } = t;
        return rest; // Tags entfernen
      }
    }
    return t;
  });
}

// --- Validierung ---

// Prüft Daten-Integrität: keine deps auf nicht existierende Todos,
// max. 1 dep pro Todo, Tags nur in Bändern.
export function validateMutation(todos) {
  const errors = [];
  const ids = new Set(todos.map((t) => t.id));

  // Eindeutige IDs
  if (ids.size !== todos.length) {
    errors.push('Doppelte Todo-IDs vorhanden');
  }

  for (const t of todos) {
    // deps müssen existieren
    for (const d of t.deps) {
      if (!ids.has(d)) errors.push(`Todo ${t.id}: dep ${d} existiert nicht`);
    }
    // Max. 1 dep (Ketten-Struktur)
    if (t.deps.length > 1) errors.push(`Todo ${t.id}: ${t.deps.length} deps (max. 1)`);
    // Keine Self-deps
    if (t.deps.includes(t.id)) errors.push(`Todo ${t.id}: Self-dep`);
  }

  // Tags nur in Bändern (Komponente >= 2)
  const parent = new Map();
  const find = (x) => { let r = parent.get(x) ?? x; if (r === x) return x; r = find(r); parent.set(x, r); return r; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const t of todos) {
    if (!parent.has(t.id)) parent.set(t.id, t.id);
    for (const d of t.deps) { if (!parent.has(d)) parent.set(d, d); union(t.id, d); }
  }
  const compSize = new Map();
  for (const t of todos) {
    const r = find(t.id);
    compSize.set(r, (compSize.get(r) ?? 0) + 1);
  }
  for (const t of todos) {
    if (t.tags && t.tags.length > 0) {
      const r = find(t.id);
      if (compSize.get(r) < 2) errors.push(`Todo ${t.id}: Tags aber Single-Note`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export { addTodo, addTodos, removeTodo, removeTodos, compressBand, expandBand, groupSingles };
