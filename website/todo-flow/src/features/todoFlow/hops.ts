// A2: Kreuzungs-Erkennung ("Hubel"/Sprung an X-Kreuzungen).
// computeHops bekommt pro Kante die effektiv gezeichneten Punkte (ELK-Polyline
// oder Live-Fallback nach manuellem Drag) und liefert pro Kante die Punkte,
// an denen ein Halbkreis-Bogen gezeichnet werden muss.
//
// Regel: Kreuzt Segment von Kante A Segment von Kante B in einem echten
// X-Schnitt (proper intersection, beide Parameter strikt in (0,1)), bekommt
// die Kante mit der lexikographisch groesseren id einen Hop am Schnittpunkt.
// Endpunkt-Beruehrungen (T-Junctions) werden NICHT behandelt — die sind vom
// Checker verboten. Zyklische Kanten werden uebersprungen.
//
// WICHTIG (Fix Roadmap Punkt 2): Jeder echte Schnitt bekommt einen Hop EXAKT
// AUF der Kreuzung — kein Clamping der Position weg von der Kreuzung und kein
// Auslassen bei kurzen Segmenten. Der Radius ist adaptiv:
//   r = min(HOP_RADIUS, Abstand zum Segmentanfang, Abstand zum Segmentende)
// damit der Bogen immer auf dem Segment passt. So erfuellt die Rules-Engine
// (hop-bei-kreuzung, Toleranz 10 px) jede Kreuzung konstruktiv.

import type { FlowPoint, Hop } from './types';

export const HOP_RADIUS = 8;
// Minimaler Radius — darunter waere der Bogen kaum sichtbar. Die Rules-Engine
// akzeptiert Hops bis 10 px von der Kreuzung, also ist selbst ein winziger
// Bogen an der exakten Position gueltig.
const MIN_R = 1;

export type { Hop } from './types';

interface Seg {
  edge: string;
  cyclic: boolean;
  idx: number; // Segment-Index innerhalb der Kante
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface PositionedHop extends Hop {
  seg: number; // Segment-Index innerhalb der Kante (fuer Segment-lokales Merge)
  t: number; // Abstand vom Segmentanfang
}

// Proper intersection: liefert den Schnittpunkt, wenn beide Segmente sich
// in ihrem Inneren kreuzen (t,u strikt in (0,1)). Beruehrungen an Endpunkten
// liefern null.
function properIntersection(a: Seg, b: Seg): Hop | null {
  const d1x = a.x2 - a.x1;
  const d1y = a.y2 - a.y1;
  const d2x = b.x2 - b.x1;
  const d2y = b.y2 - b.y1;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-9) return null; // parallel/kollinear
  const t = ((b.x1 - a.x1) * d2y - (b.y1 - a.y1) * d2x) / denom;
  const u = ((b.x1 - a.x1) * d1y - (b.y1 - a.y1) * d1x) / denom;
  const EPS = 1e-6;
  if (t <= EPS || t >= 1 - EPS || u <= EPS || u >= 1 - EPS) return null;
  return { x: a.x1 + t * d1x, y: a.y1 + t * d1y, r: HOP_RADIUS };
}

// edgePts: Map edgeId -> effektive Punkte der gezeichneten Kante (mind. 2).
// Rueckgabe: Map edgeId -> Hops auf dieser Kante (Position exakt an Kreuzung,
// Radius adaptiv an die Segmentlaenge).
export function computeHops(
  edgePts: Map<string, { pts: FlowPoint[]; cyclic: boolean }>,
): Map<string, Hop[]> {
  const segs: Seg[] = [];
  for (const [id, e] of edgePts) {
    for (let i = 0; i < e.pts.length - 1; i++) {
      segs.push({ edge: id, cyclic: e.cyclic, idx: i, x1: e.pts[i].x, y1: e.pts[i].y, x2: e.pts[i + 1].x, y2: e.pts[i + 1].y });
    }
  }
  const positioned = new Map<string, PositionedHop[]>();
  const addHop = (edge: string, h: PositionedHop) => {
    const arr = positioned.get(edge) ?? [];
    // Duplikate (gleicher Schnittpunkt mehrfach) vermeiden
    if (!arr.some((q) => Math.abs(q.x - h.x) < 1 && Math.abs(q.y - h.y) < 1 && q.seg === h.seg)) arr.push(h);
    positioned.set(edge, arr);
  };
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const a = segs[i];
      const b = segs[j];
      if (a.edge === b.edge) continue;
      if (a.cyclic || b.cyclic) continue;
      const p = properIntersection(a, b);
      if (!p) continue;
      // deterministisch: groessere id bekommt den Hop
      const winner = a.edge > b.edge ? a : b;
      const segLen = Math.hypot(winner.x2 - winner.x1, winner.y2 - winner.y1);
      const ux = (winner.x2 - winner.x1) / segLen;
      const uy = (winner.y2 - winner.y1) / segLen;
      const tCross = (p.x - winner.x1) * ux + (p.y - winner.y1) * uy;
      // Adaptiver Radius: Bogen passt auf das Segment, Position bleibt exakt
      // auf der Kreuzung (kein Clamping weg von der Kreuzung!).
      const r = Math.max(MIN_R, Math.min(HOP_RADIUS, tCross, segLen - tCross));
      addHop(winner.edge, { x: p.x, y: p.y, r, seg: winner.idx, t: tCross });
    }
  }
  // Kollisionsaufloesung NUR innerhalb desselben Segments: Hops auf
  // verschiedenen Segmenten (z. B. um eine Ecke) duerfen nie mergeden — ihr
  // Mittelpunkt lying ausserhalb beider Segmente waere vom Renderer nicht
  // zeichbar. Innerhalb eines Segments: Erst Radien verkleinern, erst wenn
  // das nicht mehr reicht (Abstand < 4 px), zu einem Hop in der Mitte mergen
  // (Max. 2 px von beiden Kreuzungen entfernt -> Checker-Toleranzen eingehalten).
  const hops = new Map<string, Hop[]>();
  for (const [edge, arr] of positioned) {
    const bySeg = new Map<number, PositionedHop[]>();
    for (const h of arr) {
      const list = bySeg.get(h.seg) ?? [];
      list.push(h);
      bySeg.set(h.seg, list);
    }
    const result: Hop[] = [];
    for (const list of bySeg.values()) {
      list.sort((a, b) => a.t - b.t);
      for (let k = 0; k < list.length; k++) {
        const h = list[k];
        const next = list[k + 1];
        if (next) {
          const gap = next.t - h.t;
          if (gap < 4) {
            // Zu eng fuer zwei Boegen -> ein Hop in der Mitte (max. 2 px entfernt)
            const mid: PositionedHop = {
              x: (h.x + next.x) / 2,
              y: (h.y + next.y) / 2,
              r: Math.max(MIN_R, gap / 2 - 1),
              seg: h.seg,
              t: (h.t + next.t) / 2,
            };
            result.push(mid);
            k++; // next ueberspringen
            continue;
          }
          const maxR = Math.max(MIN_R, (gap - 2) / 2);
          h.r = Math.min(h.r, maxR);
          next.r = Math.min(next.r, maxR);
        }
        result.push({ x: h.x, y: h.y, r: h.r });
      }
    }
    hops.set(edge, result);
  }
  return hops;
}
