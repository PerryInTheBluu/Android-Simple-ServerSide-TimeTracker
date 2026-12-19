// Globale Präferenz (Coordinator): kopierbare Versionszeile.
// analog zum Theme-Store (theme.ts): localStorage + Subscribe-Mechanismus.
// Die Versionszeile zeigt die App-Version (package.json) und — wenn der
// Server den Stand-Endpoint liefert (vite dev/preview) — Branch @ Commit.
// Klick kopiert die Zeile in die Zwischenablage.
import { useSyncExternalStore } from 'react';
import pkg from '../../../package.json';

const STORAGE_KEY = 'todo-flow:version-line';
const listeners = new Set<() => void>();

export interface StandInfo {
  branch: string;
  commit: string;
  dirty: boolean;
  cwd?: string;
}

export const APP_VERSION: string = pkg.version;

// Default: Präferenz ist AN (Coordinator hat die Zeile eingefuehrt).
export function getVersionLinePref(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setVersionLinePref(on: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off');
  } catch {
    // ignorieren
  }
  listeners.forEach((l) => l());
}

export function subscribeVersionLine(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useVersionLinePref(): boolean {
  return useSyncExternalStore(subscribeVersionLine, getVersionLinePref);
}

// Die kopierbare Zeile: App-Version, plus Stand-Info falls verfuegbar.
export function buildVersionLine(stand: StandInfo | null): string {
  const base = `todo-flow v${APP_VERSION}`;
  if (!stand || stand.commit === '?') return base;
  return `${base} · ${stand.branch}@${stand.commit}${stand.dirty ? ' ●' : ''}`;
}

// Kopieren mit Fallback fuer Browser ohne async clipboard API.
export async function copyVersionLine(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}
