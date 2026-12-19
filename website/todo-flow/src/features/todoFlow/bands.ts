// Bänder sind abgeleitet, nicht zugewiesen: Ein Band ist eine
// Zusammenhangskomponente von zwei oder mehr Boxen, die über Abhängigkeiten
// (deps, ungerichtet betrachtet) verbunden sind. Einzelne Notizen ohne
// Abhängigkeiten sind kein Band.
//
// Wird eine Abhängigkeit zwischen einer Single-Note und einem Band
// hinzugefügt, wird die Single-Note automatisch Teil des Bands — sie behält
// dabei alle anderen Daten (Titel, done, tags), weil Mitgliedschaft nur
// aus den deps abgeleitet wird und nie etwas überschreibt.
//
// Tags leben am Band: Jede Notiz trägt ihre tags; das Band zeigt die Union
// der Tags seiner Notizen (ein Tag kann also ein oder mehrere Notizen haben).
export interface BandInfo {
  // Stabile Band-ID für React Flow: "band:" + kleinstes Mitglieds-id.
  id: string;
  // Anzeigetitel: Union der Band-Tags, Fallback "Band".
  name: string;
  members: string[];
  tags: string[];
}

interface BandSeed {
  id: string;
  deps: string[];
  tags?: string[];
}

export function computeBands(todos: BandSeed[]): BandInfo[] {
  // Union-Find über die ungerichteten deps-Kanten.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = parent.get(x) ?? x;
    if (r === x) return x;
    r = find(r);
    parent.set(x, r);
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const t of todos) {
    if (!parent.has(t.id)) parent.set(t.id, t.id);
    for (const d of t.deps) {
      if (!parent.has(d)) parent.set(d, d);
      union(t.id, d);
    }
  }
  const groups = new Map<string, string[]>();
  for (const t of todos) {
    const r = find(t.id);
    const arr = groups.get(r) ?? [];
    arr.push(t.id);
    groups.set(r, arr);
  }
  const byId = new Map(todos.map((t) => [t.id, t]));
  const bands: BandInfo[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue; // Single-Note = kein Band
    const sorted = [...members].sort();
    const tags: string[] = [];
    for (const m of sorted) {
      for (const tag of byId.get(m)?.tags ?? []) {
        if (!tags.includes(tag)) tags.push(tag);
      }
    }
    bands.push({
      id: `band:${sorted[0]}`,
      name: tags.length > 0 ? tags.join(' · ') : 'Band',
      members: sorted,
      tags,
    });
  }
  // Deterministische Reihenfolge (kleinste Mitglieder-id zuerst).
  bands.sort((a, b) => a.id.localeCompare(b.id));
  return bands;
}
