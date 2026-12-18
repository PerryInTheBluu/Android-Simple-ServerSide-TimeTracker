import type { Node } from '@xyflow/react';

// Ein Todo, so wie es aus der Todo-Logik kommt (später: API/Store).
// deps = ids der Todos, die ERLEDIGT sein müssen, bevor dieses dran ist.
export interface TodoItem {
  id: string;
  title: string;
  done: boolean;
  deps: string[];
  // Tags gehören zum Band (siehe computeBands): eine Notiz trägt ihre Tags,
  // das Band zeigt die Union der Tags seiner Notizen. Eine einzelne Notiz
  // ohne Abhängigkeiten ist kein Band — Tags darauf sind ein Regelverstoß.
  tags?: string[];
  // C6: Deadline als ISO-String "jjjj-mm-tt". Leer = erbt von Prerequisite.
  deadline?: string | null;
  // C6/C7: Vom Backend/Vererbungslogik berechnete effektive Werte.
  effective_deadline?: string | null;
  effective_tags?: string[];
}

// Eine gerichtete Abhängigkeit: source muss vor target erledigt sein.
// cyclic = true bedeutet: diese Kante schließt einen Kreis und wird
// NICHT an das automatische Layout übergeben (ELK braucht DAGs).
export interface DependencyEdge {
  id: string;
  source: string;
  target: string;
  cyclic: boolean;
}

// Feste Box-Größe für das Layout. Dadurch kann ELK exakt rechnen,
// und React Flow clippt die Pfeile exakt an den Boxrändern.
export const NODE_WIDTH = 180;
export const NODE_HEIGHT = 72;

// Daten, die eine Todo-Node an ihren Custom-Node übergeben bekommt.
export interface TodoNodeData {
  title: string;
  done: boolean;
  tags?: string[];
  // C6/C7: Effektive (vererbte) Werte zur Anzeige.
  effective_deadline?: string | null;
  effective_tags?: string[];
  // C6: Eigene Deadline (für Edit-Modal).
  deadline?: string | null;
  // B4: Kind-Typ für Start/Single-Markierung.
  kind?: 'single' | 'start' | 'graph';
  // Anzahl Handles links/rechts — je eine pro Kante, damit sich Kanten
  // auch an den Boxrändern nicht denselben Punkt teilen müssen.
  inCount?: number;
  outCount?: number;
  // A3: Hover-Highlight — 'self' = gehoverte Box, 'prereq' = direktes
  // Prerequisite (muss zuerst erledigt sein), 'dependent' = direkt abhaengig
  highlight?: 'self' | 'prereq' | 'dependent';
  // Debug: finale Tag-Position (absolut, aus tagLayout.ts deoverlapt)
  tagPos?: FlowPoint;
  [key: string]: unknown;
}

// Der konkrete React-Flow-Node-Typ für Todos.
export type TodoNode = Node<TodoNodeData, 'todo'>;

// Ein Punkt auf einer Kante (kommt von ELK, Welt-Koordinaten).
export interface FlowPoint {
  x: number;
  y: number;
}

// Daten, die eine Kante an ihren Custom-Edge übergeben bekommt.
// Ein Hop (Halbkreis-Bogen an einer Kreuzung). r ist adaptiv: der Radius
// wird an die verfuegbare Segmentlaenge angepasst, die Position bleibt
// exakt auf der Kreuzung.
export interface Hop {
  x: number;
  y: number;
  r: number;
}

export interface TodoEdgeData {
  points?: FlowPoint[];
  // Finale Route (ELK-Polyline oder obstacle-aware Live-Route) — einzige
  // Quelle der Wahrheit fuer Drawing, Rules-Engine, Hops und Debug.
  pts?: FlowPoint[];
  cyclic?: boolean;
  // A2: Kreuzungspunkte auf dieser Kante, an denen ein Halbkreis-Bogen
  // ("Hubel") gezeichnet wird, damit klar ist, dass sich die Linien nicht berühren
  hops?: Hop[];
  // A4: Pro innerem Wegpunkt maximaler Corner-Radius (abstandsabhaengig zu
  // Boxen, damit gerundete Ecken in schmale Korridore keine Box schneiden).
  cornerRadii?: number[];
  // Debug: finale Tag-Position (absolut, aus tagLayout.ts deoverlapt)
  tagPos?: FlowPoint;
  [key: string]: unknown;
}
