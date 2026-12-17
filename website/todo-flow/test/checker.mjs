// Geometrie-Checker für Todo-Flow Tests (Phase 3c).
// CHECK_SRC wird aus shared.mjs re-exportiert, damit es nur EINE Quelle gibt
// (früher eigene Kopie — dadurch sind isBand-/Suffix-Fixes auseinander gelaufen
// und B2g schlug auf feat/test-optimization fehl).
//
// Usage:
//   import { CHECK_SRC } from './checker.mjs';
//   const result = await page.evaluate(`return (${CHECK_SRC})({})`);

export { CHECK_SRC } from './shared.mjs';
