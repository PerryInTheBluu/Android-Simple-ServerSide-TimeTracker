import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { TodoNode } from './types';
import { formatDeadline } from './inheritance';

// Die Todo-Box. Sie hat pro Kante einen eigenen Handle (Anschlusspunkt),
// verteilt entlang der linken (eingehend) bzw. rechten (ausgehend) Seite:
//  - links  (type="target", id="in-i"):  eingehende Pfeile (deps)
//  - rechts (type="source", id="out-i"): ausgehende Pfeile
// React Flow clippt Kanten automatisch exakt an diesen Handle-Positionen,
// also exakt am Boxrand — unabhängig von der Boxhöhe. Mehrere Handles
// verhindern, dass sich Kanten am selben Punkt überlagern.
function CustomNode({ id, data, selected, positionAbsoluteX, positionAbsoluteY }: NodeProps<TodoNode>) {
  const inCount = Math.max(1, data.inCount ?? 1);
  const outCount = Math.max(1, data.outCount ?? 1);
  // C2: ×-Button nur im Edit-Modus (Handler wird nur dann durchgereicht).
  const onRequestDelete = data.onRequestDelete as ((ids: Iterable<string>) => void) | undefined;
  // UX: Selektions-Button (Kreis) — Callback liefert der Graph-Logic-Agent;
  // rendert nur wenn vorhanden. data.selected steuert die Kreis-Füllung,
  // data.moved die Orange-Hervorhebung.
  const onToggleSelect = data.onToggleSelect as ((todoId: string) => void) | undefined;
  const isSelected = Boolean(data.selected);
  const isMoved = Boolean(data.moved);
  const kind = data.kind ?? 'graph';
  const effectiveTags = data.effective_tags ?? data.tags ?? [];
  const effectiveDeadline = data.effective_deadline;
  return (
    <div className={`todo-node kind-${kind}${data.done ? ' done' : ''}${selected ? ' selected' : ''}${isMoved ? ' moved' : ''}`}>
      <div className="todo-node-actions">
        {onToggleSelect && (
          <button
            className={`todo-node-select${isSelected ? ' active' : ''}`}
            title={isSelected ? 'Selektion aufheben' : 'Todo selektieren'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect(id);
            }}
          >
            <span className="todo-node-select-circle" />
          </button>
        )}
        {onRequestDelete && (
          <button
            className="todo-node-delete"
            title="Todo löschen"
            onClick={(e) => {
              e.stopPropagation();
              onRequestDelete([id]);
            }}
          >
            ×
          </button>
        )}
      </div>
      {Array.from({ length: inCount }, (_, i) => (
        <Handle
          key={`in-${i}`}
          type="target"
          position={Position.Left}
          id={`in-${i}`}
          style={{ top: `${((i + 1) / (inCount + 1)) * 100}%` }}
        />
      ))}
      <div className="todo-node-title">{data.title}</div>
      {effectiveDeadline && (
        <div className="todo-node-deadline">{formatDeadline(effectiveDeadline)}</div>
      )}
      {effectiveTags.length > 0 && (
        <div className="todo-node-tags">
          {effectiveTags.map((t) => (
            <span key={t} className="todo-node-tag">{t}</span>
          ))}
        </div>
      )}
      {(data.showId as boolean) && (
        <div
          className="todo-node-id"
          style={
            data.tagPos
              ? {
                  left: data.tagPos.x - positionAbsoluteX,
                  top: data.tagPos.y - positionAbsoluteY,
                  transform: 'translate(-50%, -50%)',
                }
              : undefined
          }
        >
          #{id}
        </div>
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

export default memo(CustomNode);
