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

import type { FlowPoint } from './types';

export interface Hop {
  x: number;
  y: number;
}

export const HOP_RADIUS = 8;

interface Seg {
  edge: string;
  cyclic: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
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
  return { x: a.x1 + t * d1x, y: a.y1 + t * d1y };
}

// edgePts: Map edgeId -> effektive Punkte der gezeichneten Kante (mind. 2).
// Rueckgabe: Map edgeId -> Hops auf dieser Kante.
export function computeHops(
  edgePts: Map<string, { pts: FlowPoint[]; cyclic: boolean }>,
): Map<string, Hop[]> {
  const segs: Seg[] = [];
  for (const [id, e] of edgePts) {
    for (let i = 0; i < e.pts.length - 1; i++) {
      segs.push({ edge: id, cyclic: e.cyclic, x1: e.pts[i].x, y1: e.pts[i].y, x2: e.pts[i + 1].x, y2: e.pts[i + 1].y });
    }
  }
  const hops = new Map<string, Hop[]>();
  const addHop = (edge: string, p: Hop) => {
    const arr = hops.get(edge) ?? [];
    // Duplikate (gleicher Schnittpunkt mehrfach) vermeiden
    if (!arr.some((h) => Math.abs(h.x - p.x) < 1 && Math.abs(h.y - p.y) < 1)) arr.push(p);
    hops.set(edge, arr);
  };
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const a = segs[i];
      const b = segs[j];
      if (a.edge === b.edge) continue;
      if (a.cyclic || b.cyclic) continue;
      const p = properIntersection(a, b);
      if (!p) continue;
      // deterministisch: groessere id bekommt den Hop; Position wird auf dem
      // Segment auf [r+2, len-r-2] geclampt, damit der Bogen nie ueber einen
      // Bend hinausragt (jeder echte Schnitt bekommt so einen Hop — der Checker
      // muss nie wegen "zu nah am Ende" ausnehmen).
      const winner = a.edge > b.edge ? a : b;
      const segLen = Math.hypot(winner.x2 - winner.x1, winner.y2 - winner.y1);
      if (segLen < 2 * HOP_RADIUS + 4) continue; // Segment zu kurz fuer einen Bogen
      const ux = (winner.x2 - winner.x1) / segLen;
      const uy = (winner.y2 - winner.y1) / segLen;
      const t = Math.max(HOP_RADIUS + 2, Math.min(segLen - HOP_RADIUS - 2, (p.x - winner.x1) * ux + (p.y - winner.y1) * uy));
      addHop(winner.edge, { x: winner.x1 + t * ux, y: winner.y1 + t * uy });
    }
  }
  // Hops auf derselben Kante, die naeher als 2r+2 beieinander liegen, kollidieren
  // (ihre Boegen wuerden sich ueberlappen) -> zu einem Hop in der Mitte mergen.
  for (const [edge, arr] of hops) {
    arr.sort((a, b) => a.x - b.x || a.y - b.y);
    const merged: Hop[] = [];
    for (const h of arr) {
      const last = merged[merged.length - 1];
      if (last && Math.hypot(h.x - last.x, h.y - last.y) < 2 * HOP_RADIUS + 2) {
        last.x = (last.x + h.x) / 2;
        last.y = (last.y + h.y) / 2;
      } else {
        merged.push({ ...h });
      }
    }
    hops.set(edge, merged);
  }
  return hops;
}
