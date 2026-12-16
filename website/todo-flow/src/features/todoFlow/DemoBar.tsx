import { useState } from 'react';

interface DemoBarProps {
  seed: number | null;
  todoCount: number;
  edgeCount: number;
  v2: boolean;
  onToggleV2: () => void;
  onRandom: () => void;
  onLoadSeed: (seed: number) => void;
  onReset: () => void;
}

// Demo-Steuerung: Zufalls-Szenarien erzeugen, Seed (Szenario-Key) laden/anzeigen.
// Der Seed steht auch in der URL (#seed=...), damit ein Szenario per Link
// oder Key exakt reproduzierbar ist.
export default function DemoBar({ seed, todoCount, edgeCount, v2, onToggleV2, onRandom, onLoadSeed, onReset }: DemoBarProps) {
  const [seedInput, setSeedInput] = useState('');

  return (
    <div className="demo-bar">
      <span className="demo-bar-title">Demo v1</span>
      <span className="demo-bar-stat">{todoCount} Todos · {edgeCount} Abhängigkeiten</span>
      <span className="demo-bar-seed" title="Szenario-Key — damit kann das exakte Szenario reproduziert werden">
        Key: <code>{seed != null ? `#seed=${seed}` : '—'}</code>
      </span>
      <button className="demo-btn primary" onClick={onRandom}>
        Zufällig verbinden
      </button>
      <input
        className="demo-seed-input"
        type="number"
        placeholder="Seed"
        value={seedInput}
        onChange={(e) => setSeedInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && seedInput.trim() !== '') {
            onLoadSeed(parseInt(seedInput.trim(), 10));
            setSeedInput('');
          }
        }}
      />
      <button
        className="demo-btn"
        onClick={() => {
          if (seedInput.trim() !== '') onLoadSeed(parseInt(seedInput.trim(), 10));
        }}
      >
        Key laden
      </button>
      <button className="demo-btn" onClick={onReset}>
        Zurücksetzen
      </button>
      <button className={`demo-btn${v2 ? ' primary' : ''}`} onClick={onToggleV2} title="Demo v2: Todos per Click+Drag verschieben">
        {v2 ? 'v2: Ziehen an' : 'v2: Ziehen aus'}
      </button>
    </div>
  );
}
