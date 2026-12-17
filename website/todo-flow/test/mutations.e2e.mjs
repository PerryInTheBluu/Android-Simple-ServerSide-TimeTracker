// E2E-Tests für Daten-Mutationen (Phase 2).
// Testet Hinzufügen/Löschen von Todos sowie Band-Operationen,
// jeweils mit Regel-Check via window.__violations.
//
// Usage: node test/mutations.e2e.mjs
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECK_SRC, SET_AND_WAIT_SRC } from './shared.mjs';
import { generateTestData } from './generators.mjs';
import { addTodo, addTodos, removeTodo, removeTodos, compressBand, expandBand, groupSingles } from './mutations.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5404; // eigener Port
const BASE = `http://127.0.0.1:${PORT}/`;
const cleanEnv = { ...process.env };
delete cleanEnv.LD_LIBRARY_PATH;

async function waitPort(port, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ok = await new Promise((res) => {
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => { s.end(); res(true); });
      s.once('error', () => res(false));
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`port ${port} nicht erreichbar`);
}

// --- Test-Runner ---

async function main() {
  console.log('=== Mutation E2E-Tests (Phase 2) ===\n');

  const preview = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT, env: cleanEnv, stdio: 'ignore',
  });
  await waitPort(PORT);

  const puppeteer = (await import('puppeteer-core')).default;
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/chromium',
    headless: true,
    env: cleanEnv,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1400,900'],
  });

  let passed = 0, failed = 0;
  const failures = [];

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
    await page.waitForSelector('.react-flow__node', { timeout: 30000 });

    const exec = (script) =>
      script.startsWith('return ')
        ? page.evaluate(`(async () => { return (${script.slice(7)}); })()`)
        : page.evaluate(`(async () => { ${script} })()`);

    // Basis-Szenario: 20 Todos mit ~60% in Bändern
    const baseTodos = generateTestData({ todoCount: 20, bandPercentage: 0.6, bandCount: 3, seed: 42 });
    const baseEdges = baseTodos.reduce((s, t) => s + t.deps.length, 0);

    // Hilfsfunktion: Todos laden + Regeln prüfen
    const loadAndCheck = async (todos, label) => {
      const expectNodes = todos.length;
      const expectEdges = todos.reduce((s, t) => s + t.deps.length, 0);
      await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${expectNodes}, ${expectEdges})`);
      const violations = await exec('return (window.__violations || []).map(v => v.rule + ": " + v.detail)');
      return { ok: violations.length === 0, violations, expectNodes, expectEdges };
    };

    const report = (name, ok, detail = '') => {
      if (ok) { passed++; console.log(`  [PASS] ${name}`); }
      else { failed++; console.log(`  [FAIL] ${name}${detail ? ' — ' + detail : ''}`); failures.push({ name, detail }); }
    };

    // ---------- M1: Todo hinzufügen (einzeln) ----------
    {
      const mutated = addTodo(baseTodos, 'm1_new', 'M1 Neu');
      const r = await loadAndCheck(mutated, 'M1');
      report('M1 Todo hinzufügen (einzeln)', r.ok, r.violations.slice(0, 2).join('; '));
    }

    // ---------- M2: Todos hinzufügen (mehrere) ----------
    {
      const mutated = addTodos(baseTodos, 5, 'm2_');
      const r = await loadAndCheck(mutated, 'M2');
      report('M2 Todos hinzufügen (5 Stück)', r.ok, r.violations.slice(0, 2).join('; '));
    }

    // ---------- M3: Todo löschen (einzeln) ----------
    {
      // Finde eine Todo mit deps und lösche sie
      const victim = baseTodos.find((t) => t.deps.length > 0) || baseTodos[0];
      const mutated = removeTodo(baseTodos, victim.id);
      const r = await loadAndCheck(mutated, 'M3');
      report(`M3 Todo löschen (einzeln: ${victim.id})`, r.ok, r.violations.slice(0, 2).join('; '));
    }

    // ---------- M4: Todos löschen (mehrere) ----------
    {
      const idsToRemove = baseTodos.slice(0, 3).map((t) => t.id);
      const mutated = removeTodos(baseTodos, idsToRemove);
      const r = await loadAndCheck(mutated, 'M4');
      report(`M4 Todos löschen (${idsToRemove.length} Stück)`, r.ok, r.violations.slice(0, 2).join('; '));
    }

    // ---------- M5: Band komprimieren ----------
    {
      // Finde ein Band (Komponente >= 2) via deps
      const parent = new Map();
      const find = (x) => { let r = parent.get(x) ?? x; if (r === x) return x; r = find(r); parent.set(x, r); return r; };
      const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
      for (const t of baseTodos) {
        if (!parent.has(t.id)) parent.set(t.id, t.id);
        for (const d of t.deps) { if (!parent.has(d)) parent.set(d, d); union(t.id, d); }
      }
      const comps = new Map();
      for (const t of baseTodos) { const r = find(t.id); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(t.id); }
      const band = [...comps.values()].find((c) => c.length >= 2);
      if (band && band.length >= 2) {
        const targetId = band[0];
        const mutated = compressBand(baseTodos, band, targetId);
        const r = await loadAndCheck(mutated, 'M5');
        report(`M5 Band komprimieren (${band.length} → 1 Todo)`, r.ok, r.violations.slice(0, 2).join('; '));
      } else {
        report('M5 Band komprimieren', false, 'kein Band gefunden im Basis-Szenario');
      }
    }

    // ---------- M6: Band aufklappen ----------
    {
      // Nehme eine Todo mit deps und splitte sie auf
      const victim = baseTodos.find((t) => t.deps.length > 0) || baseTodos[0];
      const mutated = expandBand(baseTodos, victim.id);
      const r = await loadAndCheck(mutated, 'M6');
      report(`M6 Band aufklappen (${victim.id} → 3 Todos)`, r.ok, r.violations.slice(0, 2).join('; '));
    }

    // ---------- M7: Band-Overview (Daten-Seite) ----------
    {
      // Identifiziere alle Bänder im aktuellen Zustand
      const parent = new Map();
      const find = (x) => { let r = parent.get(x) ?? x; if (r === x) return x; r = find(r); parent.set(x, r); return r; };
      const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
      for (const t of baseTodos) {
        if (!parent.has(t.id)) parent.set(t.id, t.id);
        for (const d of t.deps) { if (!parent.has(d)) parent.set(d, d); union(t.id, d); }
      }
      const comps = new Map();
      for (const t of baseTodos) { const r = find(t.id); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(t.id); }
      const bands = [...comps.values()].filter((c) => c.length >= 2);
      const r = await loadAndCheck(baseTodos, 'M7');
      report(`M7 Band-Overview (${bands.length} Bänder identifiziert)`, r.ok && bands.length > 0, r.violations.slice(0, 2).join('; '));
    }

    // ---------- M8: Single-Notes-Overview ----------
    {
      const parent = new Map();
      const find = (x) => { let r = parent.get(x) ?? x; if (r === x) return x; r = find(r); parent.set(x, r); return r; };
      const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
      for (const t of baseTodos) {
        if (!parent.has(t.id)) parent.set(t.id, t.id);
        for (const d of t.deps) { if (!parent.has(d)) parent.set(d, d); union(t.id, d); }
      }
      const comps = new Map();
      for (const t of baseTodos) { const r = find(t.id); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(t.id); }
      const singles = [...comps.values()].filter((c) => c.length === 1).map((c) => c[0]);
      const r = await loadAndCheck(baseTodos, 'M8');
      report(`M8 Single-Notes-Overview (${singles.length} Singles identifiziert)`, r.ok, r.violations.slice(0, 2).join('; '));
    }

    // ---------- M9: Single-Notes gruppieren ----------
    {
      // Finde 2+ Single-Notes und gruppiere sie
      const parent = new Map();
      const find = (x) => { let r = parent.get(x) ?? x; if (r === x) return x; r = find(r); parent.set(x, r); return r; };
      const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
      for (const t of baseTodos) {
        if (!parent.has(t.id)) parent.set(t.id, t.id);
        for (const d of t.deps) { if (!parent.has(d)) parent.set(d, d); union(t.id, d); }
      }
      const comps = new Map();
      for (const t of baseTodos) { const r = find(t.id); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(t.id); }
      const singles = [...comps.values()].filter((c) => c.length === 1).map((c) => c[0]);
      if (singles.length >= 2) {
        const toGroup = singles.slice(0, 2);
        const mutated = groupSingles(baseTodos, toGroup);
        const r = await loadAndCheck(mutated, 'M9');
        report(`M9 Single-Notes gruppieren (${toGroup.join(' + ')})`, r.ok, r.violations.slice(0, 2).join('; '));
      } else {
        report('M9 Single-Notes gruppieren', false, `nicht genug Singles (${singles.length})`);
      }
    }

    console.log(`\n==== ERGEBNIS: ${passed}/${passed + failed} PASS ====`);
    if (failures.length > 0) {
      console.log('\nFehlgeschlagen:');
      failures.forEach((f) => console.log(`  ${f.name}: ${f.detail}`));
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
    preview.kill('SIGTERM');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
