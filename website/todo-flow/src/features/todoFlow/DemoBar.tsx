import { useEffect, useRef, useState } from 'react';
import type { Theme } from './theme';

interface DemoBarProps {
  dragging?: boolean;
  seed: number | null;
  todoCount: number;
  edgeCount: number;
  theme: Theme;
  onToggleTheme: () => void;
  onRandom: () => void;
  onLoadSeed: (seed: number) => void;
  onReset: () => void;
}

// Demo-Steuerung: Zufalls-Szenarien erzeugen, Seed (Szenario-Key) laden/anzeigen.
// Der Seed steht auch in der URL (#seed=...), damit ein Szenario per Link
// oder Key exakt reproduzierbar ist.
export default function DemoBar({ dragging = false, seed, todoCount, edgeCount, theme, onToggleTheme, onRandom, onLoadSeed, onReset }: DemoBarProps) {
  const [seedInput, setSeedInput] = useState('');
  const [fps, setFps] = useState<number | null>(null);
  const rafRef = useRef<number | null>(null);

  // A1-Messung: FPS via rAF zaehlen — nur waehrend eines Drags (Akku:
  // kein permanenter rAF-Loop im Idle). Anzeige waehrend Drag sichtbar.
  useEffect(() => {
    if (!dragging) {
      setFps(null);
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }
    let frames = 0;
    let last = performance.now();
    const tick = (now: number) => {
      frames++;
      if (now - last >= 500) {
        setFps(Math.round((frames * 1000) / (now - last)));
        frames = 0;
        last = now;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [dragging]);

  return (
    <div className="demo-bar">
      <span className="demo-bar-title">Demo v1</span>
      <span className="demo-bar-stat">{todoCount} Todos · {edgeCount} Abhängigkeiten</span>
      {dragging && fps != null && (
        <span className="demo-bar-stat" title="Frames pro Sekunde (rAF) — während Drag ablesen">FPS: {fps}</span>
      )}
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
      <button className="demo-btn" onClick={onToggleTheme} title="Farbschema wechseln (wird gespeichert)">
        Theme: {theme === 'dark' ? 'Dark' : 'Light'}
      </button>
    </div>
  );
}
