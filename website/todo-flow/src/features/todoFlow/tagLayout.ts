// Tag-Layout (Debug-Modus): Alle Node- und Edge-ID-Tags bekommen eine
// Wunschposition und werden dann iterativ entzerrt (repulsion), bis alle
// Anker mindestens TAG_MIN_DIST+2 auseinanderliegen. Renderer (CustomNode,
// CustomEdge) und Rules-Engine (rules.ts) verwenden dieselben Positionen —
// dadurch ist die Regel keine-tag-ueberdeckung konstruktiv erfuellt.
import { NODE_HEIGHT, NODE_WIDTH, type FlowPoint } from './types';

export interface TagAnchorInput {
  kind: 'node' | 'edge';
  id: string;
  x: number; // Wunschposition
  y: number;
}

export const TAG_MIN_DIST = 26;

// Deterministische iterative Repulsion (Gauss-Seidel). Rueckgabe:
// Map "kind:id" -> finale Position.
export function layoutTags(anchors: TagAnchorInput[]): Map<string, FlowPoint> {
  const pts = anchors.map((a) => ({ ...a }));
  const MIN = TAG_MIN_DIST + 2;
  for (let iter = 0; iter < 150; iter++) {
    let moved = false;
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j];
        let dx = a.x - b.x, dy = a.y - b.y;
        let d = Math.hypot(dx, dy);
        if (d >= MIN) continue;
        if (d < 0.01) { dx = 0; dy = 1; d = 1; } // identisch -> vertikal trennen
        const push = (MIN - d) / 2 + 0.05;
        const ux = dx / d, uy = dy / d;
        a.x += ux * push; a.y += uy * push;
        b.x -= ux * push; b.y -= uy * push;
        moved = true;
      }
    }
    if (!moved) break;
  }
  const out = new Map<string, FlowPoint>();
  for (const p of pts) out.set(`${p.kind}:${p.id}`, { x: p.x, y: p.y });
  return out;
}

// Wunschpositionen fuer alle Tags eines Graphen.
// nodes: React-Flow-Nodes (Band-Container ausgenommen; Child-Positionen werden
//   zum absoluten Position umgerechnet).
// edges: React-Flow-Edges mit data.pts (absolut).
export function desiredTagAnchors(
  nodes: { id: string; type?: string; position: FlowPoint; parentId?: string | null }[],
  edges: { id: string; targetHandle?: string | null; data?: { pts?: FlowPoint[] } }[],
  bandPositions: Map<string, FlowPoint>,
): TagAnchorInput[] {
  const anchors: TagAnchorInput[] = [];
  for (const n of nodes) {
    if (n.type === 'band') continue;
    const parent = n.parentId ? bandPositions.get(n.parentId) : undefined;
    const absX = n.position.x + (parent?.x ?? 0);
    const absY = n.position.y + (parent?.y ?? 0);
    anchors.push({ kind: 'node', id: n.id, x: absX + NODE_WIDTH - 22, y: absY + NODE_HEIGHT - 8 });
  }
  for (const e of edges) {
    const pts = e.data?.pts ?? [];
    if (pts.length < 2) continue;
    const tip = pts[pts.length - 1];
    const inIdx = Number(String(e.targetHandle ?? 'in-0').replace('in-', '')) || 0;
    anchors.push({ kind: 'edge', id: e.id, x: tip.x - 24 - inIdx * 24, y: tip.y });
  }
  return anchors;
}
