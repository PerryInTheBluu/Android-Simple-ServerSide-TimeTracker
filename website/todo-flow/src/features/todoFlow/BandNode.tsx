import { memo } from 'react';
import type { NodeProps } from '@xyflow/react';

// Band-Box — umschließende Region für eine Zusammenhangskomponente von
// >= 2 abhängigen Todos (aus den deps abgeleitet, siehe computeBands).
// Position und Größe kommen vom ELK-Compound-Layout (useElkLayout), die
// Kinder (Todo-Nodes) sitzen als React-Flow-Children mit parentId im Band.
// Der Header zeigt die Band-Tags (Union der Notiz-Tags) + Mitgliederzahl.
// Die Farbe wird aus der Band-ID gehasht, damit ein Band konsistent
// dieselbe Farbe hat.

export interface BandNodeData {
  name: string;
  color: string;
  count: number;
  tags?: string[];
  onToggleCollapse?: () => void;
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
        {d.onToggleCollapse && (
          <button
            className="todo-band-collapse"
            title="Band einklappen (Start/End-Karten + Blackbox)"
            onClick={(e) => {
              e.stopPropagation();
              d.onToggleCollapse!();
            }}
          >
            ⊞
          </button>
        )}
      </div>
      {(d.tags ?? []).length > 0 && (
        <div className="todo-band-tags">
          {(d.tags ?? []).map((t) => (
            <span key={t} className="todo-band-tag">{t}</span>
          ))}
        </div>
      )}
    </div>
  );
}

export default memo(BandNode);
