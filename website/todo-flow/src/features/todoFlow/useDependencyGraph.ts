import { useMemo } from 'react';
import type { DependencyEdge, TodoItem } from './types';

// Baut aus der Todo-Liste die Liste der Abhängigkeits-Kanten.
// deps, die auf unbekannte ids zeigen, werden ignoriert (defensive Logik).
// Danach: Zyklusprüfung per Tiefensuche (DFS mit Farb-Markierung).
// Kanten, die einen Kreis schließen ("back edges"), werden als cyclic
// markiert — nur die sind nötig, um jeden Zyklus zu brechen, danach
// ist der Graph garantiert kreisfrei und ELK-kompatibel.
export function useDependencyGraph(todos: TodoItem[]): DependencyEdge[] {
  return useMemo(() => {
    const ids = new Set(todos.map((t) => t.id));

    const all: DependencyEdge[] = [];
    const seenEdge = new Set<string>();
    for (const t of todos) {
      for (const dep of t.deps) {
        // Self-Deps, unbekannte ids und doppelte deps ignorieren
        const id = `${dep}->${t.id}`;
        if (ids.has(dep) && dep !== t.id && !seenEdge.has(id)) {
          seenEdge.add(id);
          all.push({ id, source: dep, target: t.id, cyclic: false });
        }
      }
    }

    // Adjazenzliste für die DFS
    const adj = new Map<string, string[]>();
    for (const e of all) {
      const arr = adj.get(e.source) ?? [];
      arr.push(e.target);
      adj.set(e.source, arr);
    }

    const WHITE = 0; // unbesucht
    const GRAY = 1; //  in Bearbeitung (auf dem Stack)
    const BLACK = 2; // fertig
    const color = new Map<string, number>();
    for (const t of todos) color.set(t.id, WHITE);

    const cyclicIds = new Set<string>();

    const dfs = (u: string) => {
      color.set(u, GRAY);
      for (const v of adj.get(u) ?? []) {
        const cv = color.get(v);
        if (cv === GRAY) {
          // Kante u -> v zeigt auf einen Knoten auf dem Stack: Zyklus!
          const e = all.find((x) => x.source === u && x.target === v);
          if (e) cyclicIds.add(e.id);
        } else if (cv === WHITE) {
          dfs(v);
        }
      }
      color.set(u, BLACK);
    };

    for (const t of todos) {
      if (color.get(t.id) === WHITE) dfs(t.id);
    }

    return all.map((e) => ({ ...e, cyclic: cyclicIds.has(e.id) }));
  }, [todos]);
}
