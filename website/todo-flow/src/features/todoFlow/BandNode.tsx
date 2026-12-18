import { memo } from 'react';
import type { NodeProps } from '@xyflow/react';
import { BAND_PALETTE, type Theme } from './theme';

// Band-Box — umschließende Region für eine Zusammenhangskomponente von
// >= 2 abhängigen Todos (aus den deps abgeleitet, siehe computeBands).
// Position und Größe kommen vom ELK-Compound-Layout (useElkLayout), die
// Kinder (Todo-Nodes) sitzen als React-Flow-Children mit parentId im Band.
// Der Header zeigt die Band-Tags (Union der Notiz-Tags) + Mitgliederzahl.
// Die Farbe wird aus der Band-ID gehasht, damit ein Band konsistent
// dieselbe Farbe hat — pro Theme aus der eigenen Palette (theme.ts).

export interface BandNodeData {
  name: string;
  color: string;
  count: number;
  tags?: string[];
  onToggleCollapse?: () => void;
}

// Stabile Farbcodierung: einfacher String-Hash -> Theme-Palette.
export function bandColor(name: string, theme: Theme = 'dark'): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  const palette = BAND_PALETTE[theme];
  return palette[Math.abs(h) % palette.length];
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
            className="nodrag todo-band-collapse"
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
