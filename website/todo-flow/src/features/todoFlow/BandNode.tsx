import { memo } from 'react';
import type { NodeProps } from '@xyflow/react';

// B2: Band-Box — umschließende Region für alle Todos mit gleichem `band`.
// Position und Größe kommen vom ELK-Compound-Layout (useElkLayout), die
// Kinder (Todo-Nodes) sitzen als React-Flow-Children mit parentId im Band.
// Die Farbe wird aus dem Band-Namen gehasht, damit ein Band konsistent
// dieselbe Farbe hat.

export interface BandNodeData {
  name: string;
  color: string;
  count: number;
}

// Stabile Farbcodierung: einfacher String-Hash -> Palette.
const PALETTE = ['#5a8fc4', '#c44d7a', '#8ab661', '#c49a4d', '#9a6fc4', '#4dc4b0', '#c4744d', '#7a8fc4'];

export function bandColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

function BandNode({ data }: NodeProps) {
  const d = data as unknown as BandNodeData;
  return (
    <div
      className="todo-band"
      style={{ borderColor: d.color, background: `${d.color}14` }}
    >
      <div className="todo-band-label" style={{ color: d.color }}>
        {d.name} · {d.count}
      </div>
    </div>
  );
}

export default memo(BandNode);
