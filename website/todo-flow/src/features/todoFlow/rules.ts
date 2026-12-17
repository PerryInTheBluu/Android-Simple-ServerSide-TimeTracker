// Rules-Engine: prüft bei jeder Zustandsänderung die invarianten Regeln des
// Graphen und liefert eine Liste von Violations. Regeln sind erweiterbar.
import type { FlowPoint } from './types';
import { NODE_WIDTH, NODE_HEIGHT } from './types';

export interface RuleViolation {
  rule: string;
  detail: string;
}

export interface EngineNode {
  id: string;
  x: number;
  y: number;
  w?: number;
  h?: number;
  tags?: string[];
  // Debug-Tag-Position (absolut, deoverlapt aus tagLayout.ts)
  tagPos?: FlowPoint;
}

export interface EngineBand {
  id: string;
  members: string[];
}

export interface EngineEdge {
  id: string;
  source: string;
  target: string;
  cyclic?: boolean;
  pts: FlowPoint[];
  hops?: { x: number; y: number }[];
  // Debug-Tag-Position (absolut, deoverlapt aus tagLayout.ts)
  tagPos?: FlowPoint;
}

export interface EngineState {
  nodes: EngineNode[];
  edges: EngineEdge[];
  bands?: EngineBand[];
}

// --- Geometrie-Helfer ---
function segIntersectsRect(
  x1: number, y1: number, x2: number, y2: number,
  r: { x1: number; y1: number; x2: number; y2: number },
): boolean {
  const dx = x2 - x1, dy = y2 - y1;
  let t0 = 0, t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - r.x1, r.x2 - x1, y1 - r.y1, r.y2 - y1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) { if (q[i] < 0) return false; }
    else {
      const t = q[i] / p[i];
      if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
      else { if (t < t0) return false; if (t < t1) t1 = t; }
    }
  }
  return true;
}

function segsCross(
  a1: FlowPoint, a2: FlowPoint, b1: FlowPoint, b2: FlowPoint,
): { x: number; y: number } | null {
  const d = (p1: FlowPoint, p2: FlowPoint, p3: FlowPoint) =>
    (p2.x - p1.x) * (p3.y - p1.y) - (p2.y - p1.y) * (p3.x - p1.x);
  const d1 = d(b1, b2, a1), d2 = d(b1, b2, a2), d3 = d(a1, a2, b1), d4 = d(a1, a2, b2);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    // Fix Roadmap Punkt 2: Schnittpunkt mit korrektem Parameter t berechnen.
    // Bisher: t = d3/(d3-d4) — nur in symmetrischen Faellen richtig, sonst
    // falsche Koordinate (False-Violations von hop-bei-kreuzung).
    // Korrekt: t = cross(b1-a1, db) / cross(da, db)
    const dax = a2.x - a1.x, day = a2.y - a1.y;
    const dbx = b2.x - b1.x, dby = b2.y - b1.y;
    const denom = dax * dby - day * dbx;
    const t = ((b1.x - a1.x) * dby - (b1.y - a1.y) * dbx) / denom;
    return { x: a1.x + t * dax, y: a1.y + t * day };
  }
  return null;
}

// Segment ∩ Rechteck als t-Intervall [t0,t1] auf dem Segment (0=start, 1=ende).
function segRectInterval(
  x1: number, y1: number, x2: number, y2: number,
  r: { x1: number; y1: number; x2: number; y2: number },
): [number, number] | null {
  const dx = x2 - x1, dy = y2 - y1;
  let t0 = 0, t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - r.x1, r.x2 - x1, y1 - r.y1, r.y2 - y1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) { if (q[i] < 0) return null; }
    else {
      const t = q[i] / p[i];
      if (p[i] < 0) { if (t > t1) return null; if (t > t0) t0 = t; }
      else { if (t < t0) return null; if (t < t1) t1 = t; }
    }
  }
  return [t0, t1];
}

// --- Regeln ---

// „nur Pfeil": jede Kante muss ein gerichteter Pfeil out->in sein — kein
// Self-Loop, beide Enden müssen existieren, und der Pfad braucht Punkte.
function ruleNurPfeil(s: EngineState): RuleViolation[] {
  const out: RuleViolation[] = [];
  const ids = new Set(s.nodes.map((n) => n.id));
  for (const e of s.edges) {
    if (e.source === e.target) out.push({ rule: 'nur-pfeil', detail: `${e.id}: Self-Loop` });
    if (!ids.has(e.source) || !ids.has(e.target)) out.push({ rule: 'nur-pfeil', detail: `${e.id}: Ende fehlt` });
    if (!e.pts || e.pts.length < 2) out.push({ rule: 'nur-pfeil', detail: `${e.id}: kein Pfeilpfad` });
  }
  return out;
}

// Kante darf keine fremde Karte durchschneiden (eigene End-Boxen ausgenommen,
// dort clippt sie am Rand).
function ruleKeineKanteDurchKarte(s: EngineState): RuleViolation[] {
  const out: RuleViolation[] = [];
  const boxes = s.nodes.map((n) => ({ id: n.id, x1: n.x, y1: n.y, x2: n.x + (n.w ?? NODE_WIDTH), y2: n.y + (n.h ?? NODE_HEIGHT) }));
  for (const e of s.edges) {
    if (e.cyclic) continue;
    for (let i = 0; i < e.pts.length - 1; i++) {
      for (const b of boxes) {
        if (b.id === e.source || b.id === e.target) continue;
        if (segIntersectsRect(e.pts[i].x, e.pts[i].y, e.pts[i + 1].x, e.pts[i + 1].y, b)) {
          out.push({ rule: 'keine-kante-durch-karte', detail: `${e.id} Segment ${i} schneidet ${b.id}` });
        }
      }
    }
  }
  return out;
}

// Kreuzung zweier Kanten braucht einen Hop (ausgenommen zyklische Kanten).
function ruleHopBeiKreuzung(s: EngineState): RuleViolation[] {
  const out: RuleViolation[] = [];
  const active = s.edges.filter((e) => !e.cyclic);
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i], b = active[j];
      for (let si = 0; si < a.pts.length - 1; si++) {
        for (let sj = 0; sj < b.pts.length - 1; sj++) {
          const c = segsCross(a.pts[si], a.pts[si + 1], b.pts[sj], b.pts[sj + 1]);
          if (!c) continue;
          const hasHop = [...(a.hops ?? []), ...(b.hops ?? [])].some((h) => Math.hypot(h.x - c.x, h.y - c.y) < 10);
          if (!hasHop) out.push({ rule: 'hop-bei-kreuzung', detail: `${a.id} x ${b.id} bei ${Math.round(c.x)},${Math.round(c.y)}` });
        }
      }
    }
  }
  return out;
}

// „nur Strichstart und Pfeilspitze": Nur Anfang (Strichstart am Source) und
// Ende (Pfeilspitze am Target) eines Pfeils dürfen dessen Boxen berühren.
// Jeglicher weiterer Kontakt mit einer Box — punktuell, seitlich anliegend
// (kollinear) oder durchquerend — ist ein Verstoß.
function ruleNurStrichstartUndPfeilspitze(s: EngineState): RuleViolation[] {
  const out: RuleViolation[] = [];
  const EPS = 2.5; // px Toleranz am Boxrand (Handle-Mitte sitzt leicht außerhalb)
  const boxes = s.nodes.map((n) => ({ id: n.id, x1: n.x, y1: n.y, x2: n.x + (n.w ?? NODE_WIDTH), y2: n.y + (n.h ?? NODE_HEIGHT) }));
  for (const e of s.edges) {
    if (e.cyclic) continue;
    const last = e.pts.length - 1;
    for (let i = 0; i < last; i++) {
      const a = e.pts[i], b = e.pts[i + 1];
      for (const bx of boxes) {
        const iv = segRectInterval(a.x, a.y, b.x, b.y, bx);
        if (!iv) continue;
        const [t0, t1] = iv;
        const segLen = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
        const dist0 = t0 * segLen; // px vom Segmentanfang
        const dist1 = (1 - t1) * segLen; // px vom Segmentende
        const lenPx = (t1 - t0) * segLen; // Kontaktlänge in px
        // Erlaubt: punktueller Kontakt (<= EPS px) am Strichstart (erstes Segment,
        // Source-Box) oder an der Pfeilspitze (letztes Segment, Target-Box).
        const isStartTouch = bx.id === e.source && i === 0 && dist0 <= EPS && lenPx <= EPS;
        const isEndTouch = bx.id === e.target && i === last - 1 && dist1 <= EPS && lenPx <= EPS;
        if (isStartTouch || isEndTouch) continue;
        const kind = t1 - t0 > 1e-6 ? 'liegt an / durchquert' : 'berührt punktuell';
        out.push({ rule: 'nur-strichstart-und-pfeilspitze', detail: `${e.id} Segment ${i} ${kind} Box ${bx.id}` });
      }
    }
  }
  return out;
}

// Debug-Tags (Node-ID unten rechts, Kanten-ID neben der Pfeilspitze) dürfen
// sich nicht überdecken: Mindestabstand der Tag-Anker.
function ruleKeineTagUeberdeckung(s: EngineState): RuleViolation[] {
  const out: RuleViolation[] = [];
  const MIN_DIST = 26;
  const anchors: { kind: string; id: string; x: number; y: number }[] = [];
  for (const n of s.nodes) {
    const p = n.tagPos ?? { x: n.x + (n.w ?? NODE_WIDTH) - 22, y: n.y + (n.h ?? NODE_HEIGHT) - 8 };
    anchors.push({ kind: 'node-tag', id: n.id, x: p.x, y: p.y });
  }
  for (const e of s.edges) {
    const pts = e.pts;
    if (!pts || pts.length < 2) continue;
    const tip = pts[pts.length - 1];
    // Finale deoverlapt position aus tagLayout.ts — identisch zum Renderer.
    const p = e.tagPos ?? { x: tip.x - 24, y: tip.y };
    anchors.push({ kind: 'edge-tag', id: e.id, x: p.x, y: p.y });
  }
  for (let i = 0; i < anchors.length; i++) {
    for (let j = i + 1; j < anchors.length; j++) {
      const d = Math.hypot(anchors[i].x - anchors[j].x, anchors[i].y - anchors[j].y);
      if (d < MIN_DIST) {
        out.push({ rule: 'keine-tag-ueberdeckung', detail: `${anchors[i].kind}#${anchors[i].id} ueberlappt ${anchors[j].kind}#${anchors[j].id} (${Math.round(d)}px)` });
      }
    }
  }
  return out;
}

// „Band = zwei oder mehr Boxen, die voneinander abhängen": Jede
// Zusammenhangskomponente (aus den Kanten, ungerichtet) mit >= 2 Mitgliedern
// muss als Band vorhanden sein, und jedes Band braucht >= 2 Mitglieder.
// Single-Notes dürfen in keinem Band liegen.
function ruleBandAbZweiAbhaengigen(s: EngineState): RuleViolation[] {
  const out: RuleViolation[] = [];
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = parent.get(x) ?? x;
    if (r === x) return x;
    r = find(r);
    parent.set(x, r);
    return r;
  };
  for (const n of s.nodes) if (!parent.has(n.id)) parent.set(n.id, n.id);
  for (const e of s.edges) {
    if (!parent.has(e.source)) parent.set(e.source, e.source);
    if (!parent.has(e.target)) parent.set(e.target, e.target);
    const ra = find(e.source), rb = find(e.target);
    if (ra !== rb) parent.set(ra, rb);
  }
  const comps = new Map<string, string[]>();
  for (const n of s.nodes) {
    const r = find(n.id);
    const arr = comps.get(r) ?? [];
    arr.push(n.id);
    comps.set(r, arr);
  }
  const bandMembers = new Set((s.bands ?? []).flatMap((b) => b.members));
  for (const members of comps.values()) {
    if (members.length < 2) {
      if (bandMembers.has(members[0])) {
        out.push({ rule: 'band-ab-zwei-abhaengigen', detail: `Single-Note ${members[0]} liegt in einem Band` });
      }
      continue;
    }
    const band = (s.bands ?? []).find((b) => b.members.includes(members[0]) && b.members.length === members.length);
    if (!band) {
      out.push({ rule: 'band-ab-zwei-abhaengigen', detail: `Komponente [${members.join(', ')}] (${members.length} Boxen) hat kein Band` });
    }
  }
  for (const b of s.bands ?? []) {
    if (b.members.length < 2) {
      out.push({ rule: 'band-ab-zwei-abhaengigen', detail: `${b.id}: Band mit < 2 Mitgliedern` });
    }
  }
  return out;
}

// „Tags nur in Bändern": Ein Tag gehört zu einem Band. Eine Notiz mit Tags,
// die in keinem Band liegt (Single-Note), verstößt dagegen.
function ruleTagsNurInBaendern(s: EngineState): RuleViolation[] {
  const out: RuleViolation[] = [];
  const bandMembers = new Set((s.bands ?? []).flatMap((b) => b.members));
  for (const n of s.nodes) {
    if ((n.tags ?? []).length > 0 && !bandMembers.has(n.id)) {
      out.push({ rule: 'tags-nur-in-baendern', detail: `${n.id} hat Tags [${(n.tags ?? []).join(', ')}], ist aber kein Band-Mitglied` });
    }
  }
  return out;
}

export const ALL_RULES = [ruleNurPfeil, ruleNurStrichstartUndPfeilspitze, ruleKeineKanteDurchKarte, ruleHopBeiKreuzung, ruleKeineTagUeberdeckung, ruleBandAbZweiAbhaengigen, ruleTagsNurInBaendern];

export function checkRules(s: EngineState): RuleViolation[] {
  return ALL_RULES.flatMap((r) => r(s));
}
