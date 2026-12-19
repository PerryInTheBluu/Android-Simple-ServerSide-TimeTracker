// Theme-Store: dark/light mit persistenter Wahl und Subscribe-Mechanismus.
// Das data-theme-Attribut liegt am <html>-Element; index.css ueberschreibt
// dort die semantischen CSS-Variablen. JS-Farben (Marker, Band-Palette)
// lesen das Theme ueber getTheme()/useTheme().
import { useSyncExternalStore } from 'react';

export type Theme = 'dark' | 'light';

const STORAGE_KEY = 'todo-flow:theme';
const listeners = new Set<() => void>();

export function getTheme(): Theme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

// Einmalig vor dem ersten Render aufrufen (main.tsx): liest die gespeicherte
// Wahl und setzt data-theme.
export function initTheme(): Theme {
  let t: Theme = 'dark';
  try {
    t = localStorage.getItem(STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    // localStorage nicht verfuegbar -> Dark
  }
  document.documentElement.dataset.theme = t;
  return t;
}

export function setTheme(t: Theme): void {
  document.documentElement.dataset.theme = t;
  try {
    localStorage.setItem(STORAGE_KEY, t);
  } catch {
    // ignorieren
  }
  listeners.forEach((l) => l());
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribeTheme, getTheme);
}

// Marker-Farben fuer React Flow (XML-Attribute unterstuetzen kein var() —
// deshalb JS-Farben pro Theme). Die sichtbare Pfeilspitze ist allerdings das
// eigene Polygon in CustomEdge (fill per CSS-Variable) — diese Marker-Farben
// sind zusaetzlich theme-faehig, damit auch sie beim Theme-Wechsel mitgehen.
export function markerColor(theme: Theme, cyclic: boolean): string {
  if (cyclic) return theme === 'light' ? '#c43338' : '#e5484d';
  return theme === 'light' ? '#808080' : '#9a9a9a';
}

// Band-Palette: der bestehende Dark-Stand plus dunklere Light-Varianten
// (Kontrast auf hellem Hintergrund).
export const BAND_PALETTE: Record<Theme, string[]> = {
  dark: ['#5a8fc4', '#c44d7a', '#8ab661', '#c49a4d', '#9a6fc4', '#4dc4b0', '#c4744d', '#7a8fc4'],
  light: ['#2f6db3', '#b03a63', '#4d7a2a', '#9a7420', '#7a4fb0', '#2a9a86', '#a85a2a', '#4f6fb0'],
};
