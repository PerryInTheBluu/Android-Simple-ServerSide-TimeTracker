// Test-Report-Modul (Phase 3d).
// Sammelt Testergebnisse, erzeugt JSON-Reports, filtert nach Kriterien.
// Zeitmessung pro Test für Performance-Analyse.
//
// Usage:
//   import { TestReport } from './report.mjs';
//   const report = new TestReport();
//   report.addResult({ browser: 'chromium', name: 'S1', ok: true, durationMs: 450 });
//   report.addResult({ browser: 'chromium', name: 'S2', ok: false, durationMs: 620, failures: [...] });
//   console.log(report.toJSON());
//   console.log(report.filter({ ok: false }).toJSON());
//   console.log(report.summary());

export class TestReport {
  constructor() {
    this.results = [];
    this.startTime = Date.now();
  }

  // Ein Testergebnis hinzufügen
  addResult({ browser, name, ok, durationMs, failures = [], metrics = {}, category = 'general' }) {
    this.results.push({
      browser,
      name,
      ok,
      durationMs: Math.round(durationMs * 10) / 10,
      failures,
      metrics,
      category,
      timestamp: new Date().toISOString(),
    });
  }

  // Ergebnisse filtern
  filter(criteria = {}) {
    const filtered = this.results.filter((r) => {
      if (criteria.browser && r.browser !== criteria.browser) return false;
      if (criteria.category && r.category !== criteria.category) return false;
      if (criteria.ok !== undefined && r.ok !== criteria.ok) return false;
      if (criteria.name && !r.name.includes(criteria.name)) return false;
      if (criteria.minDurationMs && r.durationMs < criteria.minDurationMs) return false;
      if (criteria.maxDurationMs && r.durationMs > criteria.maxDurationMs) return false;
      return true;
    });
    const sub = new TestReport();
    sub.results = filtered;
    sub.startTime = this.startTime;
    return sub;
  }

  // Zusammenfassung
  summary() {
    const total = this.results.length;
    const passed = this.results.filter((r) => r.ok).length;
    const failed = total - passed;
    const durations = this.results.map((r) => r.durationMs);
    const totalDurationMs = durations.reduce((s, d) => s + d, 0);
    const avgDurationMs = total > 0 ? totalDurationMs / total : 0;
    const maxDurationMs = durations.length > 0 ? Math.max(...durations) : 0;
    const minDurationMs = durations.length > 0 ? Math.min(...durations) : 0;

    // Nach Browser gruppieren
    const byBrowser = {};
    for (const r of this.results) {
      if (!byBrowser[r.browser]) byBrowser[r.browser] = { total: 0, passed: 0, failed: 0 };
      byBrowser[r.browser].total++;
      if (r.ok) byBrowser[r.browser].passed++;
      else byBrowser[r.browser].failed++;
    }

    // Nach Kategorie gruppieren
    const byCategory = {};
    for (const r of this.results) {
      if (!byCategory[r.category]) byCategory[r.category] = { total: 0, passed: 0, failed: 0 };
      byCategory[r.category].total++;
      if (r.ok) byCategory[r.category].passed++;
      else byCategory[r.category].failed++;
    }

    return {
      total,
      passed,
      failed,
      passRate: total > 0 ? Math.round((passed / total) * 1000) / 10 : 0,
      duration: {
        totalMs: Math.round(totalDurationMs),
        avgMs: Math.round(avgDurationMs * 10) / 10,
        minMs: Math.round(minDurationMs * 10) / 10,
        maxMs: Math.round(maxDurationMs * 10) / 10,
      },
      wallClockMs: Date.now() - this.startTime,
      byBrowser,
      byCategory,
    };
  }

  // JSON-Report
  toJSON() {
    return {
      summary: this.summary(),
      results: this.results,
    };
  }

  // Konsolen-Output (lesbar)
  toConsole() {
    const s = this.summary();
    const lines = [];
    lines.push(`\n==== TEST-REPORT ====`);
    lines.push(`Gesamt: ${s.passed}/${s.total} PASS (${s.passRate}%)`);
    lines.push(`Dauer: ${s.duration.totalMs}ms (Ø ${s.duration.avgMs}ms, min ${s.duration.minMs}ms, max ${s.duration.maxMs}ms)`);
    lines.push(`Wall-Clock: ${s.wallClockMs}ms`);
    lines.push('');
    lines.push('Nach Browser:');
    for (const [browser, stats] of Object.entries(s.byBrowser)) {
      lines.push(`  ${browser}: ${stats.passed}/${stats.total} PASS`);
    }
    lines.push('');
    lines.push('Nach Kategorie:');
    for (const [cat, stats] of Object.entries(s.byCategory)) {
      lines.push(`  ${cat}: ${stats.passed}/${stats.total} PASS`);
    }
    lines.push('');
    lines.push('Einzelne Ergebnisse:');
    for (const r of this.results) {
      const status = r.ok ? 'PASS' : 'FAIL';
      lines.push(`  [${status}] ${r.browser}/${r.category}/${r.name} (${r.durationMs}ms)`);
      if (!r.ok && r.failures.length > 0) {
        r.failures.slice(0, 2).forEach((f) => lines.push(`    ${f}`));
      }
    }
    return lines.join('\n');
  }

  // Langsame Tests finden (> threshold ms)
  slowTests(thresholdMs = 1000) {
    return this.results
      .filter((r) => r.durationMs > thresholdMs)
      .sort((a, b) => b.durationMs - a.durationMs);
  }

  // Fehlgeschlagene Tests
  failures() {
    return this.results.filter((r) => !r.ok);
  }
}
