// Unit-Tests für report.mjs (Phase 3d).
// Usage: node test/report.test.mjs
import { TestReport } from './report.mjs';

let passed = 0, failed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  [PASS] ${name}`); }
  else { failed++; console.log(`  [FAIL] ${name}${detail ? ' — ' + detail : ''}`); }
}

console.log('=== Report Unit-Tests (Phase 3d) ===\n');

// R1: Grundlegende Funktionen
{
  const report = new TestReport();
  report.addResult({ browser: 'chromium', name: 'Test1', ok: true, durationMs: 100 });
  report.addResult({ browser: 'chromium', name: 'Test2', ok: false, durationMs: 200, failures: ['error1'] });
  report.addResult({ browser: 'firefox', name: 'Test3', ok: true, durationMs: 150, category: 'layout' });

  const s = report.summary();
  check('R1.1 Gesamt: 3 Tests', s.total === 3, `got ${s.total}`);
  check('R1.2 Passed: 2', s.passed === 2, `got ${s.passed}`);
  check('R1.3 Failed: 1', s.failed === 1, `got ${s.failed}`);
  check('R1.4 PassRate: 66.7%', s.passRate === 66.7, `got ${s.passRate}`);
  check('R1.5 byBrowser.chromium: 2 Tests', s.byBrowser.chromium?.total === 2);
  check('R1.6 byBrowser.firefox: 1 Test', s.byBrowser.firefox?.total === 1);
  check('R1.7 byCategory.general: 2 Tests', s.byCategory.general?.total === 2);
  check('R1.8 byCategory.layout: 1 Test', s.byCategory.layout?.total === 1);
}

// R2: Filter
{
  const report = new TestReport();
  report.addResult({ browser: 'chromium', name: 'Test1', ok: true, durationMs: 100, category: 'layout' });
  report.addResult({ browser: 'chromium', name: 'Test2', ok: false, durationMs: 200, category: 'layout' });
  report.addResult({ browser: 'firefox', name: 'Test3', ok: true, durationMs: 150, category: 'general' });

  const onlyFailures = report.filter({ ok: false });
  check('R2.1 Filter ok=false: 1 Ergebnis', onlyFailures.results.length === 1, `got ${onlyFailures.results.length}`);

  const onlyChromium = report.filter({ browser: 'chromium' });
  check('R2.2 Filter browser=chromium: 2 Ergebnisse', onlyChromium.results.length === 2, `got ${onlyChromium.results.length}`);

  const onlyLayout = report.filter({ category: 'layout' });
  check('R2.3 Filter category=layout: 2 Ergebnisse', onlyLayout.results.length === 2, `got ${onlyLayout.results.length}`);

  const slowTests = report.filter({ minDurationMs: 180 });
  check('R2.4 Filter minDurationMs=180: 1 Ergebnis', slowTests.results.length === 1, `got ${slowTests.results.length}`);
}

// R3: failures() und slowTests()
{
  const report = new TestReport();
  report.addResult({ browser: 'chromium', name: 'Fast', ok: true, durationMs: 100 });
  report.addResult({ browser: 'chromium', name: 'Slow', ok: true, durationMs: 1500 });
  report.addResult({ browser: 'chromium', name: 'Fail', ok: false, durationMs: 200, failures: ['error'] });

  const fails = report.failures();
  check('R3.1 failures(): 1 Ergebnis', fails.length === 1, `got ${fails.length}`);
  check('R3.2 failures(): Name "Fail"', fails[0]?.name === 'Fail');

  const slow = report.slowTests(1000);
  check('R3.3 slowTests(1000): 1 Ergebnis', slow.length === 1, `got ${slow.length}`);
  check('R3.4 slowTests(1000): Name "Slow"', slow[0]?.name === 'Slow');
}

// R4: toJSON()
{
  const report = new TestReport();
  report.addResult({ browser: 'chromium', name: 'Test1', ok: true, durationMs: 100 });
  const json = report.toJSON();
  check('R4.1 toJSON() hat summary', typeof json.summary === 'object');
  check('R4.2 toJSON() hat results', Array.isArray(json.results));
  check('R4.3 toJSON().results.length === 1', json.results.length === 1);
  check('R4.4 toJSON() ist JSON-serialisierbar', (() => { try { JSON.stringify(json); return true; } catch { return false; } })());
}

// R5: toConsole()
{
  const report = new TestReport();
  report.addResult({ browser: 'chromium', name: 'Test1', ok: true, durationMs: 100 });
  report.addResult({ browser: 'chromium', name: 'Test2', ok: false, durationMs: 200, failures: ['error1', 'error2'] });
  const output = report.toConsole();
  check('R5.1 toConsole() gibt String zurück', typeof output === 'string');
  check('R5.2 Enthält "TEST-REPORT"', output.includes('TEST-REPORT'));
  check('R5.3 Enthält "PASS"', output.includes('PASS'));
  check('R5.4 Enthält "FAIL"', output.includes('FAIL'));
  check('R5.5 Enthält "error1"', output.includes('error1'));
}

// R6: Zeitmessung
{
  const report = new TestReport();
  report.addResult({ browser: 'chromium', name: 'T1', ok: true, durationMs: 100.456 });
  const r = report.results[0];
  check('R6.1 durationMs gerundet auf 1 Dezimal', r.durationMs === 100.5, `got ${r.durationMs}`);
}

console.log(`\n==== ERGEBNIS: ${passed}/${passed + failed} PASS ====`);
if (failed > 0) process.exit(1);
