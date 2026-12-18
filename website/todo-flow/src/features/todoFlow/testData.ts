import type { TodoItem } from './types';

// Test-Szenario aus dem Plan:
//   Kette A -> B -> C, Verzweigung A -> D, plus ein isoliertes Todo E.
// A ist erledigt, damit B und D "unlocked" sind.
export const testTodos: TodoItem[] = [
  { id: 'a', title: 'A — Konzept schreiben', done: true, deps: [] },
  { id: 'b', title: 'B — Entwurf (braucht A)', done: false, deps: ['a'] },
  { id: 'c', title: 'C — Review (braucht B)', done: false, deps: ['b'] },
  { id: 'd', title: 'D — Verzweigung (braucht A)', done: false, deps: ['a'] },
  { id: 'e', title: 'E — isoliert, keine deps', done: false, deps: [] },
];
