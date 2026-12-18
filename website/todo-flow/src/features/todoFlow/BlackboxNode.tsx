import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { NODE_HEIGHT, NODE_WIDTH } from './types';

// Blackbox: eingeklapptes Band. Sie bündelt alle Middle-Karten (in UND out)
// eines Bands zu einer Node mit dem Band-Titel. Start-Karten (nur out) und
// End-Karten (nur in) bleiben als eigene Boxen neben der Blackbox sichtbar.
// Handles wie bei Todo-Nodes: eine pro Kante, damit sich Pfeile nicht teilen.

export interface BlackboxNodeData {
  title: string;
  tags?: string[];
  count: number;
  inCount?: number;
  outCount?: number;
  onToggleExpand?: () => void;
  showId?: boolean;
  [key: string]: unknown;
}

function BlackboxNode({ id, data }: NodeProps) {
  const d = data as unknown as BlackboxNodeData;
  const inCount = Math.max(1, d.inCount ?? 1);
  const outCount = Math.max(1, d.outCount ?? 1);
  return (
    <div
      className="todo-blackbox"
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
    >
      {Array.from({ length: inCount }, (_, i) => (
        <Handle
          key={`in-${i}`}
          type="target"
          position={Position.Left}
          id={`in-${i}`}
          style={{ top: `${((i + 1) / (inCount + 1)) * 100}%` }}
        />
      ))}
      <div className="todo-blackbox-title">{d.title}</div>
      <div className="todo-blackbox-count">
        {d.count === 1 ? '1 Karte' : `${d.count} Karten`} gebündelt
      </div>
      {(d.tags ?? []).length > 0 && (
        <div className="todo-node-tags">
          {(d.tags ?? []).map((t) => (
            <span key={t} className="todo-node-tag">{t}</span>
          ))}
        </div>
      )}
      {d.showId && <div className="todo-node-id">#{id}</div>}
      {d.onToggleExpand && (
        <button
          className="nodrag todo-blackbox-expand"
          title="Band ausklappen"
          onClick={(e) => {
            e.stopPropagation();
            d.onToggleExpand!();
          }}
        >
          ↔
        </button>
      )}
      {Array.from({ length: outCount }, (_, i) => (
        <Handle
          key={`out-${i}`}
          type="source"
          position={Position.Right}
          id={`out-${i}`}
          style={{ top: `${((i + 1) / (outCount + 1)) * 100}%` }}
        />
      ))}
    </div>
  );
}

export default memo(BlackboxNode);
