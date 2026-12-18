import { useState } from 'react';
import { parseDeadline } from './inheritance';

export interface SeriesConfig {
  titleTemplate: string;
  from: number;
  to: number;
  step: number;
  chain: boolean;
  band?: string;
  deadline?: string | null;
  tags?: string[];
}

interface SeriesModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (config: SeriesConfig) => void;
}

// B3: Dialog "Serie anlegen" — Titel mit {n}, Von/Bis, Schritt,
// optional als Kette (deps) oder unabhängig.
export default function SeriesModal({ open, onClose, onCreate }: SeriesModalProps) {
  const [titleTemplate, setTitleTemplate] = useState('Übung {n}');
  const [from, setFrom] = useState(1);
  const [to, setTo] = useState(6);
  const [step, setStep] = useState(1);
  const [chain, setChain] = useState(true);
  const [band, setBand] = useState('');
  const [deadline, setDeadline] = useState('');
  const [tags, setTags] = useState('');
  const [error, setError] = useState('');

  if (!open) return null;

  const handleCreate = () => {
    setError('');
    if (!titleTemplate.includes('{n}')) {
      setError('Titel-Vorlage muss {n} enthalten');
      return;
    }
    if (from <= 0 || to <= 0 || step <= 0 || to < from) {
      setError('Von/Bis/Schritt müssen positiv sein und Bis ≥ Von');
      return;
    }
    const count = Math.floor((to - from) / step) + 1;
    if (count > 50) {
      setError('Maximum 50 Todos pro Serie');
      return;
    }
    onCreate({
      titleTemplate,
      from,
      to,
      step,
      chain,
      band: band.trim() || undefined,
      deadline: parseDeadline(deadline),
      tags: tags.split(',').map((s) => s.trim()).filter(Boolean),
    });
    onClose();
  };

  return (
    <div
      className="series-modal-overlay"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{
        position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
        background: 'rgba(0,0,0,0.5)', zIndex: 1000,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      <div
        className="series-modal"
        style={{
          background: 'var(--card, #1e1e1e)', color: 'var(--text, #e0e0e0)',
          border: '1px solid var(--line, #2a2a2a)', borderRadius: '14px',
          padding: '20px', width: '380px', maxWidth: '90vw',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 style={{ margin: '0 0 16px', fontSize: '16px' }}>Serie anlegen</h3>

        <label style={{ display: 'block', fontSize: '12px', marginBottom: '4px', color: 'var(--muted, #9a9a9a)' }}>
          Titel-Vorlage (mit {'{n}'})
        </label>
        <input
          value={titleTemplate}
          onChange={(e) => setTitleTemplate(e.target.value)}
          style={{ width: '100%', marginBottom: '12px', padding: '8px', borderRadius: '6px', border: '1px solid var(--line, #2a2a2a)', background: 'var(--card2, #232323)', color: 'inherit' }}
          autoFocus
        />

        <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
          <div style={{ flex: 1 }}>
            <label style={{ display: 'block', fontSize: '12px', marginBottom: '4px', color: 'var(--muted, #9a9a9a)' }}>Von</label>
            <input
              type="number" min={1} value={from}
              onChange={(e) => setFrom(parseInt(e.target.value, 10) || 1)}
              style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--line, #2a2a2a)', background: 'var(--card2, #232323)', color: 'inherit' }}
            />
          </div>
          <div style={{ flex: 1 }}>
            <label style={{ display: 'block', fontSize: '12px', marginBottom: '4px', color: 'var(--muted, #9a9a9a)' }}>Bis</label>
            <input
              type="number" min={1} value={to}
              onChange={(e) => setTo(parseInt(e.target.value, 10) || 1)}
              style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--line, #2a2a2a)', background: 'var(--card2, #232323)', color: 'inherit' }}
            />
          </div>
          <div style={{ flex: 1 }}>
            <label style={{ display: 'block', fontSize: '12px', marginBottom: '4px', color: 'var(--muted, #9a9a9a)' }}>Schritt</label>
            <input
              type="number" min={1} value={step}
              onChange={(e) => setStep(parseInt(e.target.value, 10) || 1)}
              style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--line, #2a2a2a)', background: 'var(--card2, #232323)', color: 'inherit' }}
            />
          </div>
        </div>

        <label style={{ display: 'block', fontSize: '12px', marginBottom: '4px', color: 'var(--muted, #9a9a9a)' }}>
          Band (optional)
        </label>
        <input
          value={band}
          onChange={(e) => setBand(e.target.value)}
          placeholder="z.B. Thermo"
          style={{ width: '100%', marginBottom: '12px', padding: '8px', borderRadius: '6px', border: '1px solid var(--line, #2a2a2a)', background: 'var(--card2, #232323)', color: 'inherit' }}
        />

        <label style={{ display: 'block', fontSize: '12px', marginBottom: '4px', color: 'var(--muted, #9a9a9a)' }}>
          Deadline (tt.mm oder tt.mm.jjjj)
        </label>
        <input
          value={deadline}
          onChange={(e) => setDeadline(e.target.value)}
          placeholder="31.12"
          style={{ width: '100%', marginBottom: '12px', padding: '8px', borderRadius: '6px', border: '1px solid var(--line, #2a2a2a)', background: 'var(--card2, #232323)', color: 'inherit' }}
        />

        <label style={{ display: 'block', fontSize: '12px', marginBottom: '4px', color: 'var(--muted, #9a9a9a)' }}>
          Tags (Komma-getrennt)
        </label>
        <input
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          placeholder="thermo, übung"
          style={{ width: '100%', marginBottom: '12px', padding: '8px', borderRadius: '6px', border: '1px solid var(--line, #2a2a2a)', background: 'var(--card2, #232323)', color: 'inherit' }}
        />

        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px', fontSize: '13px', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={chain}
            onChange={(e) => setChain(e.target.checked)}
            style={{ width: '16px', height: '16px' }}
          />
          Als Kette verketten (jedes Todo hängt vom vorherigen ab)
        </label>

        {error && (
          <div style={{ color: 'var(--danger, #c45a5a)', fontSize: '12px', marginBottom: '12px' }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            onClick={handleCreate}
            style={{ flex: 1, padding: '10px', borderRadius: '8px', border: 'none', background: 'var(--accent, #8ab661)', color: '#111', fontWeight: 600, cursor: 'pointer' }}
          >
            Serie anlegen
          </button>
          <button
            onClick={onClose}
            style={{ flex: 1, padding: '10px', borderRadius: '8px', border: '1px solid var(--line, #2a2a2a)', background: 'transparent', color: 'inherit', cursor: 'pointer' }}
          >
            Abbrechen
          </button>
        </div>
      </div>
    </div>
  );
}
