// Optimierte In-Page-Helfer für Todo-Flow Tests (Phase 3c).
// Ersetzt die Polling-basierten Helfer aus shared.mjs.
//
// Usage:
//   import { SET_AND_WAIT_SRC, CHECK_SRC, FPS_SRC } from './wait-helper.mjs';

// Setzt Todos über den Test-Hook und wartet, bis das Layout fertig ist.
// MutationObserver + 100ms Fallback-Polling — reagiert sofort auf DOM-Änderungen
// statt alle 50ms zu polln (wie in shared.mjs).
// Rückgabe: layoutMs — Zeit von State-Übergabe bis alle Nodes gerendert.
export const SET_AND_WAIT_SRC = `async function setTodosAndWait(todos, expectNodes, expectEdges) {
  const t0 = performance.now();
  const startLayout = window.__layoutNonce || 0;
  const nonce = (window.__setNonce || 0) + 1;
  window.__setTodos(todos);
  const matches = () => (window.__setNonce || 0) >= nonce
    && (window.__layoutNonce || 0) > startLayout
    && document.querySelectorAll(".react-flow__node:not([data-id^='band:'])").length === expectNodes
    && (expectEdges === undefined || document.querySelectorAll('.react-flow__edge').length === expectEdges);
  await new Promise((res, rej) => {
    let stableSince = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      observer.disconnect();
      clearInterval(fallbackIv);
      clearTimeout(timeoutId);
      res();
    };
    const check = () => {
      if (done) return;
      if (matches()) {
        if (stableSince === null) stableSince = performance.now();
        else if (performance.now() - stableSince > 200) finish();
      } else stableSince = null;
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    const fallbackIv = setInterval(check, 100);
    const timeoutId = setTimeout(() => {
      if (done) return;
      done = true;
      observer.disconnect();
      clearInterval(fallbackIv);
      rej(new Error('timeout waiting for ' + expectNodes + ' nodes / ' + expectEdges + ' edges'));
    }, 30000);
    check();
  });
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  return performance.now() - t0;
}`;

// Misst FPS während kontinuierlichem Zoom (Wheel-Events auf der Pane).
// Unverändert gegenüber shared.mjs.
export const FPS_SRC = `async function measureFps(ms) {
  const pane = document.querySelector('.react-flow__pane');
  let frames = 0;
  const start = performance.now();
  const iv = setInterval(() => {
    pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientX: 500, clientY: 350, bubbles: true, cancelable: true }));
  }, 50);
  await new Promise(res => {
    (function loop() { frames++; if (performance.now() - start < ms) requestAnimationFrame(loop); else res(); })(0);
  });
  clearInterval(iv);
  return frames / ((performance.now() - start) / 1000);
}`;

// Re-exportiert CHECK_SRC aus shared.mjs für bequemeren Import.
// TODO: CHECK_SRC sollte in eine eigene Datei checker.mjs ausgelagert werden,
// damit es nicht mehr als String in shared.mjs steht.
export { CHECK_SRC } from './shared.mjs';
