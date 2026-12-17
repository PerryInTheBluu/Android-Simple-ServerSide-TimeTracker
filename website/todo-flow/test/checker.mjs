// Geometrie-Checker für Todo-Flow Tests (Phase 3c).
// CHECK_SRC als separates Modul — unabhängig von shared.mjs,
// das von parallelen Sessions geändert werden kann.
//
// Usage:
//   import { CHECK_SRC } from './checker.mjs';
//   const result = await page.evaluate(`return (${CHECK_SRC})({\})`);

export const CHECK_SRC = `function checkGraph(opts) {
  const EPS = 1.5;
  const allNodes = [...document.querySelectorAll('.react-flow__node')].map(el => {
    const m = /translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)/.exec(el.style.transform || '');
    return { id: el.dataset.id, x: m ? parseFloat(m[1]) : NaN, y: m ? parseFloat(m[2]) : NaN, w: el.offsetWidth, h: el.offsetHeight };
  });
  // B2: Band-Boxen (node id "band:<name>") sind eigene Nodes: sie duerfen von
  // Kanten durchkreuzt werden und ueberlappen gewollt mit ihren Kindern.
  const bandNodes = allNodes.filter(n => n.id.indexOf('band:') === 0);
  const nodes = allNodes.filter(n => n.id.indexOf('band:') !== 0);
  const edges = [...document.querySelectorAll('.react-flow__edge')].map(el => {
    const p = el.querySelector('path.react-flow__edge-path');
    const d = p.getAttribute('d');
    // Koordinatenpaare extrahieren (funktioniert für "M.. L.." Polylines und
    // für Kurven "M.. C.." — dort sind erster/letzter Punkt die Endpunkte)
    const pts = [...d.matchAll(/(-?[0-9.]+),(-?[0-9.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    // A2: Halbkreis-Boegen (Arcs "A r r 0 0 1 x,y") finden; Hop-Mitte ist der
    // Mittelpunkt zwischen dem Punkt vor dem Arc (E1) und dem Arc-Endpunkt (E2)
    const hopCenters = [];
    const arcPts = new Set(); // Indizes der Punkte, die direkt an einem Arc liegen (Hop- oder Corner-E1/E2)
    for (const m of d.matchAll(/A[0-9.]+ [0-9.]+ 0 0 [01] (-?[0-9.]+),(-?[0-9.]+)/g)) {
      const ex = Number(m[1]), ey = Number(m[2]);
      const idx = pts.findIndex((q) => Math.abs(q[0] - ex) < 0.01 && Math.abs(q[1] - ey) < 0.01);
      if (idx > 0) {
        hopCenters.push([(pts[idx - 1][0] + ex) / 2, (pts[idx - 1][1] + ey) / 2]);
        arcPts.add(idx - 1);
        arcPts.add(idx);
      }
    }
    const hopPtCoords = new Set();
    for (const i of arcPts) hopPtCoords.add(pts[i][0].toFixed(2) + ',' + pts[i][1].toFixed(2));
    const style = p.getAttribute('style') || '';
    return { id: el.dataset.id, d, pts, hops: hopCenters, hopPtCoords, curved: d.indexOf('C') !== -1, marker: p.getAttribute('marker-end'), style, cyclic: style.indexOf('dasharray') !== -1 };
  });
  const failures = [];
  const metrics = { nodes: nodes.length, bands: bandNodes.length, edges: edges.length };
  const box = n => ({ x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + n.h });
  function segHitsRect(x1, y1, x2, y2, b, eps) {
    const r = { x1: b.x1 + eps, y1: b.y1 + eps, x2: b.x2 - eps, y2: b.y2 - eps };
    const dx = x2 - x1, dy = y2 - y1; let t0 = 0, t1 = 1;
    const p = [-dx, dx, -dy, dy], q = [x1 - r.x1, r.x2 - x1, y1 - r.y1, r.y2 - y1];
    for (let i = 0; i < 4; i++) {
      if (p[i] === 0) { if (q[i] < 0) return false; }
      else { const t = q[i] / p[i]; if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; } }
    }
    return true;
  }
  // Endpunkt muss am Boxrand liegen: max. 5px außerhalb erlaubt (Handle-Mitte
  // sitzt leicht außerhalb), aber nicht tiefer als 2px IM Inneren der Box
  // (das wäre Clipping in die Box hinein).
  const HANDLE_OUT = 5, INNER = 2;
  const onBorder = (p, b) => {
    const nearX = p[0] >= b.x1 - HANDLE_OUT && p[0] <= b.x2 + HANDLE_OUT;
    const nearY = p[1] >= b.y1 - HANDLE_OUT && p[1] <= b.y2 + HANDLE_OUT;
    const notInside = p[0] < b.x1 + INNER || p[0] > b.x2 - INNER || p[1] < b.y1 + INNER || p[1] > b.y2 - INNER;
    const onV = Math.abs(p[0] - b.x1) < HANDLE_OUT || Math.abs(p[0] - b.x2) < HANDLE_OUT;
    const onH = Math.abs(p[1] - b.y1) < HANDLE_OUT || Math.abs(p[1] - b.y2) < HANDLE_OUT;
    return nearX && nearY && notInside && (onV || onH);
  };
  for (const e of edges) {
    if (e.pts.length < 2) { failures.push('edge ' + e.id + ': no drawable path, d=' + JSON.stringify(e.d)); continue; }
    const parts = e.id.split('->');
    const s = parts[0], t = parts[1];
    const sn = nodes.find(n => n.id === s), tn = nodes.find(n => n.id === t);
    if (!sn || !tn) { failures.push('edge ' + e.id + ': endpoint node missing'); continue; }
    if (!onBorder(e.pts[0], box(sn))) failures.push('edge ' + e.id + ': start not on source border ' + JSON.stringify(e.pts[0]) + ' vs ' + JSON.stringify(box(sn)));
    if (!onBorder(e.pts[e.pts.length - 1], box(tn))) failures.push('edge ' + e.id + ': end not on target border ' + JSON.stringify(e.pts[e.pts.length - 1]) + ' vs ' + JSON.stringify(box(tn)));
    if (!e.marker || e.marker.indexOf('url(') === -1) failures.push('edge ' + e.id + ': no arrow marker');
    if (!e.curved) {
      for (let i = 0; i < e.pts.length - 1; i++) {
        const x1 = e.pts[i][0], y1 = e.pts[i][1], x2 = e.pts[i + 1][0], y2 = e.pts[i + 1][1];
        for (const n of nodes) {
          if (n.id === s || n.id === t) continue;
          if (segHitsRect(x1, y1, x2, y2, box(n), EPS)) failures.push('edge ' + e.id + ': segment ' + i + ' crosses node ' + n.id);
        }
      }
    }
  }
  if (!opts.skipNodeOverlap) {
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const a = box(nodes[i]), b = box(nodes[j]);
    if (a.x1 < b.x2 - EPS && b.x1 < a.x2 - EPS && a.y1 < b.y2 - EPS && b.y1 < a.y2 - EPS)
      failures.push('nodes overlap: ' + nodes[i].id + ' & ' + nodes[j].id);
  }
  }
  // B2: Band-Prüfungen — jedes erwartete Band existiert als Box, umschließt
  // alle Mitglieder, und Band-Boxen überlappen sich nicht untereinander.
  // (Kanten duerfen Band-Grenzen kreuzen: segHitsRect/onAnyBorder laufen oben
  // nur über Todo-Nodes, nicht über bandNodes.)
  if (opts.expectBands) {
    for (const b of opts.expectBands) {
      const bn = bandNodes.find(n => n.id === 'band:' + b.name);
      if (!bn) { failures.push('band missing: ' + b.name); continue; }
      const bb = box(bn);
      for (const mid of b.members) {
        const mn = nodes.find(n => n.id === mid);
        if (!mn) { failures.push('band member missing: ' + mid); continue; }
        const mb = box(mn);
        if (mb.x1 < bb.x1 - EPS || mb.y1 < bb.y1 - EPS || mb.x2 > bb.x2 + EPS || mb.y2 > bb.y2 + EPS)
          failures.push('band ' + b.name + ' does not contain ' + mid);
      }
    }
    for (let i = 0; i < bandNodes.length; i++) for (let j = i + 1; j < bandNodes.length; j++) {
      const a = box(bandNodes[i]), b2 = box(bandNodes[j]);
      if (a.x1 < b2.x2 - EPS && b2.x1 < a.x2 - EPS && a.y1 < b2.y2 - EPS && b2.y1 < a.y2 - EPS)
        failures.push('bands overlap: ' + bandNodes[i].id + ' & ' + bandNodes[j].id);
    }
  }
  const segs = [];
  // Zyklus-Kanten (gestrichelt) sind als solche markiert und werden bei den
  // strikten Überlappungs-/Junction-Regeln ausgeklammert — sie sind kein
  // normales Routing, sondern ein sichtbar gemachter Fehlerzustand.
  const cyclicIds = new Set(edges.filter((e) => e.cyclic).map((e) => e.id));
  edges.forEach(e => { if (e.curved) return; for (let i = 0; i < e.pts.length - 1; i++) segs.push({ edge: e.id, cyclic: e.cyclic, x1: e.pts[i][0], y1: e.pts[i][1], x2: e.pts[i + 1][0], y2: e.pts[i + 1][1] }); });
  // Punkt liegt auf dem Rand irgendeiner Box (Within EPS)?
  const onAnyBorder = (px, py) => nodes.some(n => {
    const b = box(n);
    return px >= b.x1 - EPS && px <= b.x2 + EPS && py >= b.y1 - EPS && py <= b.y2 + EPS &&
      (Math.abs(px - b.x1) < EPS || Math.abs(px - b.x2) < EPS || Math.abs(py - b.y1) < EPS || Math.abs(py - b.y2) < EPS);
  });
  const pointOnSeg = (px, py, s) => {
    const cross = (s.x2 - s.x1) * (py - s.y1) - (s.y2 - s.y1) * (px - s.x1);
    if (Math.abs(cross) > EPS) return false;
    return Math.min(s.x1, s.x2) - EPS <= px && px <= Math.max(s.x1, s.x2) + EPS &&
           Math.min(s.y1, s.y2) - EPS <= py && py <= Math.max(s.y1, s.y2) + EPS;
  };
  const collinearOverlap = (a, b) => {
    const horiz = Math.abs(a.y1 - a.y2) < EPS && Math.abs(b.y1 - b.y2) < EPS && Math.abs(a.y1 - b.y1) < EPS;
    const vert = Math.abs(a.x1 - a.x2) < EPS && Math.abs(b.x1 - b.x2) < EPS && Math.abs(a.x1 - b.x1) < EPS;
    if (horiz) return Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
    if (vert) return Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
    return 0;
  };
  let maxOverlap = 0, overlapPairs = 0, junctions = 0, selfOverlaps = 0;
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const a = segs[i], b = segs[j];
    if (a.cyclic || b.cyclic) continue; // Zyklus-Kanten ausklammern
    const o = collinearOverlap(a, b);
    if (o > 2) {
      if (a.edge === b.edge) {
        // A2: Hop-Chords (E1->E2, Laenge = 2*HOP_R) sind Artefakte des Bogens
        // und duerfen sich mit benachbarten Hop-Chords derselben Kante beruehren
        const aIsArc = Math.hypot(a.x2 - a.x1, a.y2 - a.y1) <= 2 * 8 + 0.5;
        const bIsArc = Math.hypot(b.x2 - b.x1, b.y2 - b.y1) <= 2 * 8 + 0.5;
        if (aIsArc && bIsArc) continue; // Hop-/Corner-Sehnen ueberlappen gewollt
        selfOverlaps++; failures.push('self-overlap in edge ' + a.edge + ' (' + o.toFixed(1) + 'px)');
      }
      else {
        // Überlappung ist nur erlaubt, wenn sie am Boxrand liegt ("nur an den Enden")
        const horiz = Math.abs(a.y1 - a.y2) < EPS;
        const mid = horiz ? [(Math.max(a.x1, b.x1) + Math.min(a.x2, b.x2)) / 2, a.y1] : [a.x1, (Math.max(a.y1, b.y1) + Math.min(a.y2, b.y2)) / 2];
        const atEnd = onAnyBorder(mid[0], mid[1]) && onAnyBorder(horiz ? Math.max(a.x1, b.x1) : a.x1, horiz ? a.y1 : Math.max(a.y1, b.y1));
        if (!atEnd) { overlapPairs++; maxOverlap = Math.max(maxOverlap, o); }
      }
    }
    // Junction: Endpunkt einer Kante liegt auf der Strecke einer anderen Kante,
    // aber NICHT auf einem Boxrand -> verboten ("zusammenlaufen in der Mitte")
    if (a.edge !== b.edge) {
      const edgeById = {}; // Hop-Punkt-Koordinaten pro Kante
      const isHopPt = (edgeId, px, py) => {
        const e = edges.find((ee) => ee.id === edgeId);
        return e && e.hopPtCoords.has(px.toFixed(2) + ',' + py.toFixed(2));
      };
      for (const p of [[a.x1, a.y1], [a.x2, a.y2]]) {
        if (isHopPt(a.edge, p[0], p[1])) continue; // A2/A4: Arc-Punkt (Hop/Corner E1/E2), kein Junction
        if (pointOnSeg(p[0], p[1], b) && !onAnyBorder(p[0], p[1])) { junctions++; if (junctions <= 3) failures.push('junction: end of ' + a.edge + ' touches middle of ' + b.edge + ' at ' + p); }
      }
      for (const p of [[b.x1, b.y1], [b.x2, b.y2]]) {
        if (isHopPt(b.edge, p[0], p[1])) continue; // A2/A4
        if (pointOnSeg(p[0], p[1], a) && !onAnyBorder(p[0], p[1])) { junctions++; if (junctions <= 3) failures.push('junction: end of ' + b.edge + ' touches middle of ' + a.edge + ' at ' + p); }
      }
    }
  }
  // A2: echte X-Kreuzungen zwischen Segmenten verschiedener Kanten erkennen
  // (proper intersection) und verlangen, dass eine der beteiligten Kanten dort
  // einen Hop-Bogen gezeichnet hat. Kreuzungen zu nah an einem Segmentende
  // (< HOP_RADIUS+2) werden im Renderer ohnehin nicht gehopt -> hier auch ausgenommen.
  const HOP_R = 8;
  const segIntersect = (a, b) => {
    const d1x = a.x2 - a.x1, d1y = a.y2 - a.y1, d2x = b.x2 - b.x1, d2y = b.y2 - b.y1;
    const den = d1x * d2y - d1y * d2x;
    if (Math.abs(den) < 1e-9) return null;
    const t = ((b.x1 - a.x1) * d2y - (b.y1 - a.y1) * d2x) / den;
    const u = ((b.x1 - a.x1) * d1y - (b.y1 - a.y1) * d1x) / den;
    if (t <= 1e-6 || t >= 1 - 1e-6 || u <= 1e-6 || u >= 1 - 1e-6) return null;
    return [a.x1 + t * d1x, a.y1 + t * d1y];
  };
  let crossings = 0, crossingsWithoutHop = 0;
  const allHops = edges.flatMap((e) => e.hops);
  // A2: Kreuzungen auf den rohen DOM-Segmenten (so wie gezeichnet, inkl.
  // Hop-Chords E1->E2). Ein Hop-Chord liegt genau auf der Kreuzung -> gedeckt.
  // A2/A4: Sehnen von Arcs (Hop r=8, Corner r=8 -> Laenge <= 16.5) sind
  // Artefakte und nehmen nicht an der Kreuzungserkennung teil.
  const origSegs = segs.filter((sg) => Math.hypot(sg.x2 - sg.x1, sg.y2 - sg.y1) > 2 * HOP_R + 0.5);
  for (let i = 0; i < origSegs.length; i++) for (let j = i + 1; j < origSegs.length; j++) {
    const a = origSegs[i], b = origSegs[j];
    if (a.edge === b.edge || a.cyclic || b.cyclic) continue;
    const c = segIntersect(a, b);
    if (!c) continue;
    crossings++;
    const distToEnds = Math.min(
      Math.hypot(c[0] - a.x1, c[1] - a.y1), Math.hypot(c[0] - a.x2, c[1] - a.y2),
      Math.hypot(c[0] - b.x1, c[1] - b.y1), Math.hypot(c[0] - b.x2, c[1] - b.y2));
    if (distToEnds < 2 * HOP_R + 2) continue; // nahe Segmentenden: toleriert
    // Renderer hoppt nicht, wenn ein beteiligtes Segment zu kurz fuer einen Bogen ist
    if (Math.hypot(a.x2 - a.x1, a.y2 - a.y1) < 2 * HOP_R + 4) continue;
    if (Math.hypot(b.x2 - b.x1, b.y2 - b.y1) < 2 * HOP_R + 4) continue;
    const hasHop = allHops.some((h) => Math.hypot(h[0] - c[0], h[1] - c[1]) < 2 * HOP_R + 4);
    if (!hasHop) { crossingsWithoutHop++; if (crossingsWithoutHop <= 3) failures.push('A2 crossing without hop at ' + c.map(v => v.toFixed(0)) + ' (edges ' + a.edge + ' x ' + b.edge + ')'); }
  }
  metrics.crossings = crossings;
  metrics.hopsParsed = allHops.length;
  metrics.crossingsWithoutHop = crossingsWithoutHop;
  if (crossingsWithoutHop > 0) failures.push('A2: ' + crossingsWithoutHop + ' crossings without hop');

  metrics.maxSegmentOverlapPx = Math.round(maxOverlap * 10) / 10;
  metrics.overlappingSegmentPairs = overlapPairs;
  metrics.junctions = junctions;
  metrics.selfOverlaps = selfOverlaps;
  if (overlapPairs > 0) failures.push('edges overlap mid-segment: ' + overlapPairs + ' pairs, max ' + maxOverlap.toFixed(1) + 'px');
  if (junctions > 0) failures.push('edges converge/touch off-border: ' + junctions + ' junctions');
  if (selfOverlaps > 0) failures.push('self-overlapping edges: ' + selfOverlaps);
  if (opts.isolatedIds && !opts.skipIsolated) {
    const minX = Math.min.apply(null, nodes.map(n => n.x));
    // Band-Box in Spalte 1 zaehlt nicht als Todo-Spalte: isolierte Nodes
    // duerfen eine Spalte weiter rechts stehen (Band-Container + Padding).
    const bandAtMin = bandNodes.some(b => Math.abs(b.x - minX) < 200);
    const limit = minX + (bandAtMin ? 400 : 0) + EPS;
    for (const id of opts.isolatedIds) {
      const n = nodes.find(n => n.id === id);
      if (!n) { failures.push('isolated ' + id + ' missing'); continue; }
      if (n.x > limit) failures.push('isolated ' + id + ' not in first column (x=' + n.x + ', minX=' + minX + ')');
    }
  }
  if (opts.expectEdges !== undefined && edges.length !== opts.expectEdges) failures.push('edge count ' + edges.length + ' != ' + opts.expectEdges);
  // B2: expectNodes zaehlt nur Todo-Nodes (Band-Boxen extra ueber metrics.bands); SET_AND_WAIT wartet
  // ebenfalls auf .react-flow__node gesamt).
  if (opts.expectNodes !== undefined && nodes.length !== opts.expectNodes) failures.push('node count ' + nodes.length + ' != ' + opts.expectNodes);
  return {
    failures,
    metrics,
    nodes: nodes.map(n => ({ id: n.id, x: Math.round(n.x), y: Math.round(n.y) })),
    edges: edges.map(e => ({ id: e.id, cyclicDash: e.style.indexOf('dasharray') !== -1 })),
    cycleLabels: document.querySelectorAll('.todo-edge-label').length,
  };
}`;
