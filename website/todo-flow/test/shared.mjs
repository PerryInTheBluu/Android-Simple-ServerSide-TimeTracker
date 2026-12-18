// Gemeinsame In-Page-Testfunktionen + Szenarien für beide Browser-Runner.
// Die Funktionsrümpfe werden als String in die Seite evaluiert, damit sie
// sowohl von puppeteer (Chromium) als auch von Marionette (Firefox) nutzbar sind.

// Self-contained In-Page-Checker: liest Nodes/Edges aus dem DOM und prüft
// alle geometrischen Anforderungen. opts: { expectNodes, expectEdges, isolatedIds }
export const CHECK_SRC = `function checkGraph(opts) {
  const EPS = 1.5;
  const allNodes = [...document.querySelectorAll('.react-flow__node')].map(el => {
    const m = /translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)/.exec(el.style.transform || '');
    return { id: el.dataset.id, x: m ? parseFloat(m[1]) : NaN, y: m ? parseFloat(m[2]) : NaN, w: el.offsetWidth, h: el.offsetHeight,
      isBand: el.classList.contains('react-flow__node-band') };
  });
  // B2: Band-Boxen (node id "band:<name>") sind eigene Nodes: sie duerfen von
  // Kanten durchkreuzt werden und ueberlappen gewollt mit ihren Kindern.
  const bandNodes = allNodes.filter(n => n.isBand);
  const nodes = allNodes.filter(n => !n.isBand);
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
    const s = parts[0], t = parts[1].split('#')[0];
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
  // Cache: onAnyBorder wird im Segmentpaar-Loop mit denselben Endpunkten
  // wiederholt aufgerufen — Ergebnis pro Koordinate merken (semantisch identisch).
  const borderCache = new Map();
  const onAnyBorder = (px, py) => {
    const key = px + ',' + py;
    let v = borderCache.get(key);
    if (v === undefined) {
      v = nodes.some(n => {
        const b = box(n);
        return px >= b.x1 - EPS && px <= b.x2 + EPS && py >= b.y1 - EPS && py <= b.y2 + EPS &&
          (Math.abs(px - b.x1) < EPS || Math.abs(px - b.x2) < EPS || Math.abs(py - b.y1) < EPS || Math.abs(py - b.y2) < EPS);
      });
      borderCache.set(key, v);
    }
    return v;
  };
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
  // Hop-Punkt-Koordinaten pro Kante als Map fuer O(1)-Lookups im Junction-Check
  // (linearers edges.find() pro Punkt waere O(E) pro Segmentpaar — bei dichten
  // Graphen der dominante Kostenfaktor).
  const hopPtSets = new Map(edges.map((e) => [e.id, e.hopPtCoords]));
  // Memoisation von isHopPt: jeder Segment-Endpunkt wird in allen Paaren mit
  // anderen Segmenten abgefragt — toFixed() nur einmal pro Punkt/Kante.
  const hopPtCache = new Map();
  // Bounding-Box-Prefilter: bei mehr als EPS disjunkten Boxen koennen weder
  // kollineare Ueberlappung (o > 2) noch Junction (pointOnSeg mit EPS-Toleranz)
  // entstehen — der Rest der Paar-Behandlung waere ein No-Op.
  const boxesNear = (a, b) =>
    Math.max(a.x1, a.x2) >= Math.min(b.x1, b.x2) - EPS &&
    Math.max(b.x1, b.x2) >= Math.min(a.x1, a.x2) - EPS &&
    Math.max(a.y1, a.y2) >= Math.min(b.y1, b.y2) - EPS &&
    Math.max(b.y1, b.y2) >= Math.min(a.y1, a.y2) - EPS;
  let maxOverlap = 0, overlapPairs = 0, junctions = 0, selfOverlaps = 0;
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const a = segs[i], b = segs[j];
    if (a.cyclic || b.cyclic) continue; // Zyklus-Kanten ausklammern
    if (!boxesNear(a, b)) continue; // Prefilter: sonst nur No-Op-Faelle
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
        let m = hopPtCache.get(edgeId);
        if (!m) { m = new Map(); hopPtCache.set(edgeId, m); }
        const key = px + ',' + py;
        let v = m.get(key);
        if (v === undefined) {
          const set = hopPtSets.get(edgeId);
          v = !!set && set.has(px.toFixed(2) + ',' + py.toFixed(2));
          m.set(key, v);
        }
        return v;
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
  // Grid ueber Hop-Positionen fuer Nahe-Abfragen: Zellgroesse = Suchradius,
  // deshalb deckt die 3x3-Nachbarschaft alle Hops mit Abstand < Radius ab
  // (semantisch identisch zu allHops.some, aber O(1) statt O(Hops) pro Kreuzung).
  const HOP_NET_R = 2 * HOP_R + 4;
  const hopGrid = new Map();
  for (const h of allHops) {
    const key = Math.floor(h[0] / HOP_NET_R) + ',' + Math.floor(h[1] / HOP_NET_R);
    const arr = hopGrid.get(key) ?? [];
    arr.push(h);
    hopGrid.set(key, arr);
  }
  const hasHopNear = (cx, cy) => {
    const gx = Math.floor(cx / HOP_NET_R), gy = Math.floor(cy / HOP_NET_R);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const arr = hopGrid.get((gx + dx) + ',' + (gy + dy));
      if (!arr) continue;
      for (const h of arr) if (Math.hypot(h[0] - cx, h[1] - cy) < HOP_NET_R) return true;
    }
    return false;
  };
  // A2: Kreuzungen auf den rohen DOM-Segmenten (so wie gezeichnet, inkl.
  // Hop-Chords E1->E2). Ein Hop-Chord liegt genau auf der Kreuzung -> gedeckt.
  // A2/A4: Sehnen von Arcs (Hop r=8, Corner r=8 -> Laenge <= 16.5) sind
  // Artefakte und nehmen nicht an der Kreuzungserkennung teil.
  const origSegs = segs.filter((sg) => Math.hypot(sg.x2 - sg.x1, sg.y2 - sg.y1) > 2 * HOP_R + 0.5);
  // Exakter Prefilter fuer segIntersect: disjunkte Bounding-Boxen koennen nie
  // schneiden (segIntersect nutzt keine EPS-Toleranz).
  const boxesOverlap = (a, b) =>
    Math.max(a.x1, a.x2) >= Math.min(b.x1, b.x2) &&
    Math.max(b.x1, b.x2) >= Math.min(a.x1, a.x2) &&
    Math.max(a.y1, a.y2) >= Math.min(b.y1, b.y2) &&
    Math.max(b.y1, b.y2) >= Math.min(a.y1, a.y2);
  for (let i = 0; i < origSegs.length; i++) for (let j = i + 1; j < origSegs.length; j++) {
    const a = origSegs[i], b = origSegs[j];
    if (a.edge === b.edge || a.cyclic || b.cyclic) continue;
    if (!boxesOverlap(a, b)) continue;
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
    const hasHop = hasHopNear(c[0], c[1]);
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

// Setzt Todos über den Test-Hook und wartet, bis das Layout fertig ist.
// Rückgabe: { layoutMs } — Zeit von State-Übergabe bis alle Nodes gerendert.
export const SET_AND_WAIT_SRC = `async function setTodosAndWait(todos, expectNodes, expectEdges) {
  const t0 = performance.now();
  const startLayout = window.__layoutNonce || 0;
  const nonce = (window.__setNonce || 0) + 1;
  window.__setTodos(todos);
  const matches = () => (window.__setNonce || 0) >= nonce
    && (window.__layoutNonce || 0) > startLayout
    && document.querySelectorAll(".react-flow__node:not([data-id^='band:'])").length === expectNodes
    && (expectEdges === undefined || document.querySelectorAll('.react-flow__edge').length === expectEdges);
  await new Promise((res, rej) => {
    let stableSince = null;
    const iv = setInterval(() => {
      if (matches()) {
        if (stableSince === null) stableSince = performance.now();
        else if (performance.now() - stableSince > 200) { clearInterval(iv); res(); }
      } else stableSince = null;
    }, 50);
    setTimeout(() => { clearInterval(iv); rej(new Error('timeout waiting for ' + expectNodes + ' nodes / ' + expectEdges + ' edges')); }, 30000);
  });
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  return performance.now() - t0;
}`;

// Misst FPS während kontinuierlichem Zoom (Wheel-Events auf der Pane).
export const FPS_SRC = `async function measureFps(ms) {
  const pane = document.querySelector('.react-flow__pane');
  let frames = 0;
  const start = performance.now();
  const iv = setInterval(() => {
    pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientX: 500, clientY: 350, bubbles: true, cancelable: true }));
  }, 50);
  await new Promise(res => {
    (function loop() { frames++; if (performance.now() - start < ms) requestAnimationFrame(loop); else res(); })(0);
  });
  clearInterval(iv);
  return frames / ((performance.now() - start) / 1000);
}`;

// --- Szenarien (als Daten, werden per JSON in die Page gegeben) ---

export const SCENARIOS = {
  base: {
    todos: [
      { id: 'a', title: 'A — Konzept schreiben', done: true, deps: [] },
      { id: 'b', title: 'B — Entwurf (braucht A)', done: false, deps: ['a'] },
      { id: 'c', title: 'C — Review (braucht B)', done: false, deps: ['b'] },
      { id: 'd', title: 'D — Verzweigung (braucht A)', done: false, deps: ['a'] },
      { id: 'e', title: 'E — isoliert, keine deps', done: false, deps: [] },
    ],
    expectNodes: 5,
    expectEdges: 3,
    isolatedIds: ['a', 'e'],
  },
  branching: {
    // Mehrere eingehende Pfeile auf dasselbe Ziel + verzweigte Ketten
    todos: [
      { id: 'a', title: 'A', done: false, deps: [] },
      { id: 'b', title: 'B', done: false, deps: [] },
      { id: 'c', title: 'C braucht A+B', done: false, deps: ['a', 'b'] },
      { id: 'd', title: 'D braucht B', done: false, deps: ['b'] },
      { id: 'e', title: 'E braucht A+C', done: false, deps: ['a', 'c'] },
      { id: 'f', title: 'F braucht D+E', done: false, deps: ['d', 'e'] },
      { id: 'g', title: 'G isoliert', done: false, deps: [] },
    ],
    expectNodes: 7,
    expectEdges: 7,
    isolatedIds: ['a', 'b', 'g'],
  },
  diamond: {
    todos: [
      { id: 'a', title: 'A', done: true, deps: [] },
      { id: 'b', title: 'B braucht A', done: false, deps: ['a'] },
      { id: 'c', title: 'C braucht A', done: false, deps: ['a'] },
      { id: 'd', title: 'D braucht B+C', done: false, deps: ['b', 'c'] },
      { id: 'e', title: 'E isoliert', done: false, deps: [] },
    ],
    expectNodes: 5,
    expectEdges: 4,
    isolatedIds: ['a', 'e'],
  },
  cycle: {
    todos: [
      { id: 'a', title: 'A depends on B', done: false, deps: ['b'] },
      { id: 'b', title: 'B depends on A', done: false, deps: ['a'] },
      { id: 'c', title: 'C braucht A', done: false, deps: ['a'] },
    ],
    expectNodes: 3,
    expectEdges: 3,
  },
  // Bänder werden aus den deps abgeleitet (Zusammenhangskomponenten >= 2):
  // Komponente 1 = a1->a2->a3, Komponente 2 = b1->b2, x ist Single-Note.
  // Tags sitzen an den Notizen; das Band zeigt die Union.
  bands: {
    todos: [
      { id: 'a1', title: 'A1 Konzept', done: true, deps: [], tags: ['Backend'] },
      { id: 'a2', title: 'A2 API', done: false, deps: ['a1'], tags: ['Backend'] },
      { id: 'a3', title: 'A3 DB', done: false, deps: ['a2'] },
      { id: 'b1', title: 'B1 UI', done: false, deps: [], tags: ['Frontend'] },
      { id: 'b2', title: 'B2 Styles', done: false, deps: ['b1'], tags: ['Frontend', 'Design'] },
      { id: 'x', title: 'X einzeln', done: false, deps: [] },
    ],
    expectNodes: 6, // 6 Todos (+ 2 Band-Boxen via metrics.bands)
    expectEdges: 3, // a2<-a1, a3<-a2, b2<-b1
    expectBands: [
      { name: 'a1', members: ['a1', 'a2', 'a3'] },
      { name: 'b1', members: ['b1', 'b2'] },
    ],
  },
  // Großes Band (8er-Kette) + kleines Band (4er-Kette), getrennt; f ist frei.
  bandBig: {
    todos: [
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `g${i}`, title: `G${i}`, done: i < 2, deps: i > 0 ? [`g${i - 1}`] : [],
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `k${i}`, title: `K${i}`, done: false, deps: i > 0 ? [`k${i - 1}`] : [],
      })),
      { id: 'f', title: 'F frei', done: false, deps: [] },
    ],
    expectNodes: 13, // 13 Todos (8 G + 4 K + F) (+ 2 Band-Boxen via metrics.bands)
    expectEdges: 7 + 3, // G-Kette 7, K-Kette 3
    expectBands: [
      { name: 'g0', members: ['g0', 'g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7'] },
      { name: 'k0', members: ['k0', 'k1', 'k2', 'k3'] },
    ],
  },
};

// 60 Todos: Kette aus 40 mit Querverbindungen + 20 isolierte.
export function makeBigTodos(n = 60) {
  const todos = [];
  const chainLen = 40;
  for (let i = 0; i < chainLen; i++) {
    const deps = i > 0 ? [`n${i - 1}`] : [];
    if (i > 2 && i % 4 === 0) deps.push(`n${i - 2}`);
    todos.push({ id: `n${i}`, title: `Todo ${i}`, done: i < 5, deps });
  }
  for (let i = 0; i < n - chainLen; i++) {
    todos.push({ id: `iso${i}`, title: `Isoliert ${i}`, done: false, deps: [] });
  }
  return todos;
}

// ---------- Grenzfälle (E1–E15) ----------

function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Zufälliges DAG (garantiert kreisfrei: Kanten nur von niedrigerem zu höherem Index)
export function makeRandomDag(n, extraEdges, seed = 42) {
  const rnd = mulberry32(seed);
  const todos = [];
  for (let i = 0; i < n; i++) todos.push({ id: `r${i}`, title: `R${i}`, done: false, deps: [] });
  for (let i = 1; i < n; i++) {
    const k = 1 + Math.floor(rnd() * Math.min(3, i));
    const deps = new Set();
    while (deps.size < k) deps.add(`r${Math.floor(rnd() * i)}`);
    todos[i].deps = [...deps];
  }
  for (let e = 0; e < extraEdges; e++) {
    const t = 1 + Math.floor(rnd() * (n - 1));
    const s = Math.floor(rnd() * t);
    todos[t].deps.push(`r${s}`);
  }
  for (const t of todos) t.deps = [...new Set(t.deps)];
  return todos;
}

export function makeChain(n) {
  const todos = [];
  for (let i = 0; i < n; i++) todos.push({ id: `c${i}`, title: `Kette ${i}`, done: false, deps: i > 0 ? [`c${i - 1}`] : [] });
  return todos;
}

export function makeStar(targets) {
  const todos = [{ id: 's', title: 'Quelle', done: false, deps: [] }];
  for (let i = 0; i < targets; i++) todos.push({ id: `w${i}`, title: `Ziel ${i}`, done: false, deps: ['s'] });
  return todos;
}

export function makeCompleteBipartite(k) {
  const todos = [];
  for (let i = 0; i < k; i++) todos.push({ id: `k${i}`, title: `K${i}`, done: false, deps: [] });
  for (let j = 0; j < k; j++) todos.push({ id: `m${j}`, title: `M${j}`, done: false, deps: todos.filter((t) => t.id.startsWith('k')).map((t) => t.id) });
  return todos;
}

// Statische Grenzfall-Szenarien (laden per Reload/Hook, prüfbar in beiden Browsern)
export const EDGE_CASES = [
  { name: 'E1 leere Liste (0 Todos)', todos: [], expectNodes: 0, expectEdges: 0 },
  { name: 'E2 einzelnes Todo', todos: [{ id: 'solo', title: 'Solo', done: false, deps: [] }], expectNodes: 1, expectEdges: 0, isolatedIds: ['solo'] },
  {
    name: 'E3 Self-Dep + unbekannte dep + doppelte dep',
    todos: [
      { id: 'a', title: 'A self/ghost/dup', done: false, deps: ['a', 'ghost', 'b', 'b'] },
      { id: 'b', title: 'B', done: false, deps: [] },
    ],
    expectNodes: 2, expectEdges: 1, isolatedIds: ['b'],
  },
  {
    name: 'E4 zwei getrennte Ketten + isoliert',
    todos: [
      { id: 'a', title: 'A', done: false, deps: [] }, { id: 'b', title: 'B', done: false, deps: ['a'] },
      { id: 'c', title: 'C', done: false, deps: [] }, { id: 'd', title: 'D', done: false, deps: ['c'] },
      { id: 'e', title: 'E', done: false, deps: [] },
    ],
    expectNodes: 5, expectEdges: 2, isolatedIds: ['a', 'c', 'e'],
  },
  { name: 'E5 Kette mit 100 Todos', todos: makeChain(100), expectNodes: 100, expectEdges: 99 },
  { name: 'E6 Stern: 1 Quelle -> 40 Ziele', todos: makeStar(40), expectNodes: 41, expectEdges: 40, isolatedIds: ['s'] },
  { name: 'E7 dichtes Zufalls-DAG (50 Nodes, ~130 Kanten)', todos: makeRandomDag(50, 80, 42), expectNodes: 50, expectEdges: makeRandomDag(50, 80, 42).reduce((s, t) => s + t.deps.length, 0) },
  { name: 'E8 K5,5 komplett bipartit (25 Kanten, viele Kreuzungen)', todos: makeCompleteBipartite(5), expectNodes: 10, expectEdges: 25 },
  {
    name: 'E9 3er-Zyklus (a->b->c->a)',
    todos: [
      { id: 'a', title: 'A', done: false, deps: ['c'] },
      { id: 'b', title: 'B', done: false, deps: ['a'] },
      { id: 'c', title: 'C', done: false, deps: ['b'] },
    ],
    expectNodes: 3, expectEdges: 3, cyclicEdgeIds: ['c->a'],
  },
  {
    name: 'E10 zwei getrennte 2er-Zyklen',
    todos: [
      { id: 'a', title: 'A', done: false, deps: ['b'] }, { id: 'b', title: 'B', done: false, deps: ['a'] },
      { id: 'c', title: 'C', done: false, deps: ['d'] }, { id: 'd', title: 'D', done: false, deps: ['c'] },
      { id: 'e', title: 'E', done: false, deps: [] },
    ],
    expectNodes: 5, expectEdges: 4, cyclicEdgeIds: ['b->a', 'd->c'], expectCycleLabels: 2,
  },
  {
    name: 'E11 Todo verliert alle deps -> wandert in Spalte 1',
    todos: [
      { id: 'a', title: 'A', done: true, deps: [] },
      { id: 'b', title: 'B war abhängig, jetzt frei', done: false, deps: [] },
      { id: 'c', title: 'C braucht A', done: false, deps: ['a'] },
    ],
    expectNodes: 3, expectEdges: 1, isolatedIds: ['a', 'b'],
  },
  {
    name: 'E12 Viele eingehende Pfeile auf ein Ziel (10 deps)',
    todos: [
      ...Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, title: `P${i}`, done: false, deps: [] })),
      { id: 'z', title: 'Ziel mit 10 deps', done: false, deps: Array.from({ length: 10 }, (_, i) => `p${i}`) },
    ],
    expectNodes: 11, expectEdges: 10,
  },
  {
    name: 'E13 doppelte Todo-ID (defensiv)',
    todos: [
      { id: 'a', title: 'A original', done: false, deps: [] },
      { id: 'a', title: 'A duplikat', done: false, deps: ['b'] },
      { id: 'b', title: 'B', done: false, deps: [] },
    ],
    expectNodes: 2, expectEdges: 0, isolatedIds: ['a', 'b'],
  },
  {
    name: 'E14 sehr langer Titel + Sonderzeichen',
    todos: [
      { id: 'a', title: 'ÄÖÜ ß — sehr langer Titel der über die Box hinausragen könnte 🚀✨ 1234567890 '.repeat(3), done: false, deps: [] },
      { id: 'b', title: 'B <script>alert(1)</script>', done: false, deps: ['a'] },
    ],
    expectNodes: 2, expectEdges: 1, isolatedIds: ['a'],
  },
];

// 120 Todos gemischt: Kette 80 + 40 isolierte
export function makeMixed(n = 120) {
  const chain = makeChain(80);
  const iso = Array.from({ length: n - 80 }, (_, i) => ({ id: `iso${i}`, title: `Iso ${i}`, done: false, deps: [] }));
  return [...chain, ...iso];
}

// ---------- Stress-Szenarien für "nur an den Enden zusammenlaufen" (E17–E19) ----------
export const CONVERGENCE_CASES = [
  {
    name: 'E17 Bus-Routen: Kette x->y->z plus Langstrecke x->z (3 parallele Busse)',
    todos: [
      { id: 'x1', title: 'X1', done: false, deps: [] }, { id: 'y1', title: 'Y1', done: false, deps: ['x1'] }, { id: 'z1', title: 'Z1', done: false, deps: ['y1', 'x1'] },
      { id: 'x2', title: 'X2', done: false, deps: [] }, { id: 'y2', title: 'Y2', done: false, deps: ['x2'] }, { id: 'z2', title: 'Z2', done: false, deps: ['y2', 'x2'] },
      { id: 'x3', title: 'X3', done: false, deps: [] }, { id: 'y3', title: 'Y3', done: false, deps: ['x3'] }, { id: 'z3', title: 'Z3', done: false, deps: ['y3', 'x3'] },
    ],
    expectNodes: 9, expectEdges: 9,
  },
  {
    name: 'E18 Doppel-Diamant mit gemeinsamem Downstream (a->d und b->e, c->e)',
    todos: [
      { id: 'a', title: 'A', done: false, deps: [] },
      { id: 'b', title: 'B braucht A', done: false, deps: ['a'] },
      { id: 'c', title: 'C braucht A', done: false, deps: ['a'] },
      { id: 'd', title: 'D braucht B+C', done: false, deps: ['b', 'c'] },
      { id: 'e', title: 'E braucht B+C+D', done: false, deps: ['b', 'c', 'd'] },
      { id: 'f', title: 'F braucht A+D+E', done: false, deps: ['a', 'd', 'e'] },
    ],
    expectNodes: 6, expectEdges: 10,
  },
  {
    name: 'E19 Fan-in (8 Quellen -> z) + gemeinsamer Weiter-Trunk (z -> w -> v)',
    todos: [
      ...Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, title: `P${i}`, done: false, deps: [] })),
      { id: 'z', title: 'Z (8 deps)', done: false, deps: Array.from({ length: 8 }, (_, i) => `p${i}`) },
      { id: 'w', title: 'W braucht Z', done: false, deps: ['z'] },
      { id: 'v', title: 'V braucht W+Z', done: false, deps: ['w', 'z'] },
    ],
    expectNodes: 11, expectEdges: 11,
  },
];
