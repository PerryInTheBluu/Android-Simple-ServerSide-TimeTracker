import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './index.css';
import App from './App';
import { initTheme } from './features/todoFlow/theme';
import { ensureAvoidLoaded } from './features/todoFlow/avoidRouter';

initTheme();

// libavoid-WASM vor dem ersten React-Render laden. Grund (Firefox-Befund):
// ein spaetes setAvoidReady-State-Update waehrend des ELK-Layouts konnte bei
// React Flow dazu fuehren, dass Edge-Gruppen dauerhaft nicht gerendert
// wurden (nodes da, edges 0, keine Konsolenwarnung). Mit Load vor dem Render
// ist der Router von Anfang an bereit und es gibt kein spaetes State-Update.
// Timeout als Fallback: App rendert auch ohne WASM (Routing-Fallback).
const wasmReady = Promise.race([
  ensureAvoidLoaded(`${import.meta.env.BASE_URL}libavoid.wasm`),
  new Promise((resolve) => setTimeout(resolve, 5000)),
]);
wasmReady
  .catch((err) => console.error('libavoid-js (WASM) konnte nicht geladen werden', err))
  .finally(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
