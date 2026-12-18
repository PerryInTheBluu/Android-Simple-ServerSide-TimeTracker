// Robustheitstest-Suite für Step 1 — läuft die echte App (vite preview)
// in Chromium (puppeteer-core) und/oder Firefox (Marionette) und prüft:
//  S1 Clipping/Pfeilspitzen + isolierte Todos in Spalte 1
//  S2 keine Segment-Überlagerungen bei Verzweigungen/Kreuzungen
//  S3 Re-Layout bei Abhängigkeits-Änderung ohne zurückgebliebene Boxen
//  S4 60 Todos: Layout-Zeit + FPS beim Zoomen
//  S5 Zyklus wird erkannt und markiert (App hängt nicht)
// Usage: node test/run.mjs [chromium|firefox|all]
import { spawn } from 'node:child_process';
import os from 'node:os';
import { startStaticServer } from './static-server.mjs';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECK_SRC, SET_AND_WAIT_SRC, FPS_SRC, SCENARIOS, makeBigTodos, EDGE_CASES, makeMixed, CONVERGENCE_CASES } from './shared.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = '/tmp/vibe-scratchpad';
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 5399;
const BASE = `http://127.0.0.1:${PORT}/`;
const cleanEnv = { ...process.env };
delete cleanEnv.LD_LIBRARY_PATH;
// Firefox bricht mit "Could not find profile folder" ab, wenn HOME fehlt oder
// relativ ist (z. B. env -i ... HOME=$USER -> HOME="piusd"). Der Runner spawnt
// Firefox mit cleanEnv, deshalb immer den echten Home des effektiven Users
// setzen (aus /etc/passwd, unabhaengig von der HOME-Env).
cleanEnv.HOME = os.userInfo().homedir;

const results = [];
function report(browser, name, ok, detail) {
  results.push({ browser, name, ok, detail });
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`);
}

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

async function startPreview() {
  const srv = await startStaticServer(PORT, path.join(ROOT, 'dist'));
  return { kill: () => srv.close() };
}

// ---------- generische Szenario-Ausführung ----------
// load(todos, expectNodes) lädt ein Szenario und wartet bis zum fertigen Layout.
async function runScenarios(browser, exec, load, screenshot) {
  console.log(`\n=== ${browser} ===`);
  await exec(`window.__errors = []; window.addEventListener('error', e => window.__errors.push(String(e.message)));`);

  // S1: Basis-Szenario
  const layoutMs1 = Math.round(await load(SCENARIOS.base.todos, 5, SCENARIOS.base.expectEdges));
  let c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 5, expectEdges: SCENARIOS.base.expectEdges, isolatedIds: ['a', 'e'] })})`);
  report(browser, 'S1 Clipping am Boxrand + Pfeilspitzen + isolierte in Spalte 1',
    c.failures.length === 0, `layout=${layoutMs1}ms, failures=[${c.failures.join('; ')}], nodes=${JSON.stringify(c.nodes)}`);
  await screenshot(`${browser}-s1-base.png`);
  const basePos = c.nodes;

  // S2: Verzweigungen/Kreuzungen
  await load(SCENARIOS.branching.todos, 7, SCENARIOS.branching.expectEdges);
  c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 7, expectEdges: SCENARIOS.branching.expectEdges, isolatedIds: ['a', 'b', 'g'] })})`);
  report(browser, 'S2 keine Überlagerung bei Verzweigungen/Kreuzungen',
    c.failures.length === 0, `overlapPairs=${c.metrics.overlappingSegmentPairs}, maxOverlap=${c.metrics.maxSegmentOverlapPx}px, failures=[${c.failures.join('; ')}]`);

  // S3: Abhängigkeits-Änderung -> Re-Layout ohne Reste
  await load(SCENARIOS.diamond.todos, 5, SCENARIOS.diamond.expectEdges);
  c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 5, expectEdges: SCENARIOS.diamond.expectEdges, isolatedIds: ['a', 'e'] })})`);
  const posById = Object.fromEntries(c.nodes.map((n) => [n.id, n]));
  const moved = basePos.filter((n) => posById[n.id] && (posById[n.id].x !== n.x || posById[n.id].y !== n.y)).length;
  const colOk = posById.a.x < Math.min(posById.b.x, posById.c.x) && Math.max(posById.b.x, posById.c.x) < posById.d.x;
  report(browser, 'S3 Re-Layout bei deps-Änderung, keine Reste, Spaltenordnung',
    c.failures.length === 0 && moved >= 2 && colOk,
    `moved=${moved}/5, colOk=${colOk}, failures=[${c.failures.join('; ')}]`);
  await screenshot(`${browser}-s3-diamond.png`);

  // S4: 60 Todos — Layout-Zeit + FPS beim Zoomen
  const big = makeBigTodos(60);
  const bigEdges = big.reduce((s, t) => s + t.deps.length, 0);
  const layoutMs = Math.round(await load(big, 60, bigEdges));
  const fps = Math.round((await exec(`return (${FPS_SRC})(1500)`)) * 10) / 10;
  c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 60, expectEdges: bigEdges })})`);
  report(browser, 'S4 60 Todos: Layout flüssig + Interaktion flüssig',
    c.failures.length === 0 && layoutMs < 5000 && fps >= 20,
    `layout=${layoutMs}ms, fps(zoom)=${fps}, overlapPairs=${c.metrics.overlappingSegmentPairs}, failures=[${c.failures.slice(0, 5).join('; ')}]`);
  await screenshot(`${browser}-s4-60todos.png`);

  // S5: Zyklus
  await load(SCENARIOS.cycle.todos, 3, SCENARIOS.cycle.expectEdges);
  c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 3, expectEdges: 3 })})`);
  const dashed = c.edges.filter((e) => e.cyclicDash).length;
  report(browser, 'S5 Zyklus: kein Hängen, Zyklus-Kante markiert',
    c.failures.filter((f) => !f.startsWith('edge b->a') && !f.startsWith('edge a->b')).length === 0 && c.cycleLabels >= 1 && dashed >= 1,
    `cycleLabels=${c.cycleLabels}, dashedEdges=${dashed}, failures=[${c.failures.join('; ')}]`);

  // "ResizeObserver loop completed with undelivered notifications" ist ein
  // harmloser Chromium-Hinweis (React Flow ResizeObserver), kein App-Fehler.
  const errs = (await exec(`return window.__errors`)).filter((e) => !String(e).includes('ResizeObserver loop'));
  report(browser, 'keine JS-Fehler (window.onerror)', Array.isArray(errs) && errs.length === 0, JSON.stringify(errs));
}

// ---------- Grenzfälle E1–E16 ----------
async function runEdgeCases(browser, exec, load, screenshot, liveSupported) {
  console.log(`\n=== ${browser} GRENZFÄLLE ===`);
  for (const ec of EDGE_CASES) {
    // expectEdges mitgeben: Firefox rendert Edges einen Pass nach den Nodes
    // (z. B. durch WASM-Compile beim Reload verzoegert) — ohne Edge-Wait
    // waere der Checker ein Race (edge count 0).
    const layoutMs = Math.round(await load(ec.todos, ec.expectNodes, ec.expectEdges));
    const c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: ec.expectNodes, expectEdges: ec.expectEdges, isolatedIds: ec.isolatedIds })})`);
    let failures = c.failures;
    if (ec.cyclicEdgeIds) failures = failures.filter((f) => !ec.cyclicEdgeIds.some((id) => f.startsWith('edge ' + id + ':')));
    const labelOk = ec.expectCycleLabels === undefined || c.cycleLabels >= ec.expectCycleLabels;
    report(browser, ec.name, failures.length === 0 && labelOk,
      `layout=${layoutMs}ms, overlapPairs=${c.metrics.overlappingSegmentPairs}, maxOverlap=${c.metrics.maxSegmentOverlapPx}px, cycleLabels=${c.cycleLabels}, failures=[${failures.slice(0, 4).join('; ')}]`);
    if (ec.name.startsWith('E7') || ec.name.startsWith('E8')) await screenshot(`${browser}-${ec.name.slice(0, 2)}.png`);
  }

  // E17–E19: Konvergenz-Stress (nur an den Enden zusammenlaufen)
  for (const ec of CONVERGENCE_CASES) {
    await load(ec.todos, ec.expectNodes, ec.expectEdges);
    const c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: ec.expectNodes, expectEdges: ec.expectEdges })})`);
    report(browser, ec.name, c.failures.length === 0,
      `overlapPairs=${c.metrics.overlappingSegmentPairs}, junctions=${c.metrics.junctions}, selfOverlaps=${c.metrics.selfOverlaps}, failures=[${c.failures.slice(0, 4).join('; ')}]`);
  }

  // E15: 120 Todos gemischt (Perf)
  const mixed = makeMixed(120);
  const mixedEdges = mixed.reduce((s, t) => s + t.deps.length, 0);
  const layoutMs = Math.round(await load(mixed, 120, mixedEdges));
  const fps = Math.round((await exec(`return (${FPS_SRC})(1500)`)) * 10) / 10;
  const c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 120, expectEdges: mixedEdges })})`);
  report(browser, 'E15 120 Todos gemischt (Perf: Layout + FPS)',
    c.failures.length === 0 && layoutMs < 5000 && fps >= 20,
    `layout=${layoutMs}ms, fps=${fps}, overlapPairs=${c.metrics.overlappingSegmentPairs}, failures=[${c.failures.slice(0, 4).join('; ')}]`);

  // E16: schnelle Hintereinander-Änderungen (nur live, also Chromium)
  if (liveSupported) {
    const seq = [SCENARIOS.base.todos, SCENARIOS.diamond.todos, SCENARIOS.branching.todos, SCENARIOS.cycle.todos, SCENARIOS.base.todos];
    await exec(`return (async () => { for (const t of ${JSON.stringify(seq)}) { window.__setTodos(t); await new Promise(r => setTimeout(r, 30)); } return 'ok'; })()`);
    await exec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(SCENARIOS.base.todos)}, 5, ${SCENARIOS.base.expectEdges})`);
    const c2 = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 5, expectEdges: 3, isolatedIds: ['a', 'e'] })})`);
    report(browser, 'E16 5 schnelle deps-Änderungen hintereinander -> Endzustand korrekt',
      c2.failures.length === 0, `failures=[${c2.failures.slice(0, 4).join('; ')}], nodes=${c2.metrics.nodes}, edges=${c2.metrics.edges}`);
  } else {
    console.log(`  [SKIP] E16 schnelle Änderungen (live) — ${browser} lädt Szenarien per Reload; Live-Pfad ist in Chromium abgedeckt`);
  }
}

// ---------- B2: Bänder ----------
async function runBandTests(browser, exec, load, screenshot, reload) {
  console.log(`\n=== ${browser} BÄNDER (B2) ===`);
  // B2a: zwei Bänder, deps zwischen Bändern — Box wächst mit, keine Überlappung,
  // Kanten kreuzen Band-Grenzen (segHitsRect ignoriert Band-Nodes).
  await load(SCENARIOS.bands.todos, SCENARIOS.bands.expectNodes, SCENARIOS.bands.expectEdges);
  let c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: SCENARIOS.bands.expectNodes, expectEdges: SCENARIOS.bands.expectEdges, expectBands: SCENARIOS.bands.expectBands })})`);
  report(browser, 'B2a Bänder: Box umschließt Mitglieder, keine Band-Überlappung, Kanten kreuzen Grenzen',
    c.failures.length === 0 && c.metrics.bands === 2,
    `bands=${c.metrics.bands}, failures=[${c.failures.slice(0, 5).join('; ')}]`);
  await screenshot(`${browser}-b2-bands.png`);

  // B2b: großes Band (8er-Kette) + kleines Band mit Quer-deps dazwischen.
  // reload: nach Szenario-Wechsel kann React Flow kurzzeitig Ghost-Nodes
  // behalten — frische Page macht den Check deterministisch.
  if (reload) await reload();
  await load(SCENARIOS.bandBig.todos, SCENARIOS.bandBig.expectNodes, SCENARIOS.bandBig.expectEdges);
  c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: SCENARIOS.bandBig.expectNodes, expectEdges: SCENARIOS.bandBig.expectEdges, expectBands: SCENARIOS.bandBig.expectBands })})`);
  report(browser, 'B2b große Bänder via deps zwischen Bändern: Box wächst mit, keine Überlappung',
    c.failures.length === 0 && c.metrics.bands === 2,
    `bands=${c.metrics.bands}, overlapPairs=${c.metrics.overlappingSegmentPairs}, failures=[${c.failures.slice(0, 5).join('; ')}]`);
  await screenshot(`${browser}-b2-big.png`);

  // B2c: Single-Note x bekommt eine Abhängigkeit auf a1 -> x wird Teil des
  // Bands (abgeleitet), behält aber Titel/tags; Band-Box wächst mit.
  const joined = SCENARIOS.bands.todos.map((t) => (t.id === 'x' ? { ...t, deps: ['a1'], tags: ['Backend'] } : t));
  await load(joined, 6, 4);
  c = await exec(`return (${CHECK_SRC})(${JSON.stringify({
    expectNodes: 6,
    expectEdges: 4,
    expectBands: [
      { name: 'a1', members: ['a1', 'a2', 'a3', 'x'] },
      { name: 'b1', members: ['b1', 'b2'] },
    ],
  })})`);
  report(browser, 'B2c Dep von Single-Note ins Band: x ist Band-Mitglied, behält Daten, Box wächst',
    c.failures.length === 0 && c.metrics.bands === 2,
    `bands=${c.metrics.bands}, failures=[${c.failures.slice(0, 5).join('; ')}]`);

  // B2d: alle deps entfernen -> keine Bänder mehr (Single-Notes sind keine Bands)
  if (reload) await reload();
  const noDeps = SCENARIOS.bands.todos.map((t) => ({ ...t, deps: [] }));
  await load(noDeps, 6, 0);
  c = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 6, expectEdges: 0 })})`);
  report(browser, 'B2d alle deps entfernt: keine Band-Boxen mehr, Graph intakt',
    c.failures.length === 0 && c.metrics.bands === 0,
    `bands=${c.metrics.bands}, failures=[${c.failures.slice(0, 4).join('; ')}]`);

  // B2e: Tag-Regel — Tag auf Single-Note ist ein Verstoß, sobald die Note per
  // Dep ins Band kommt, ist der Verstoß weg und das Band trägt den Tag.
  await load(SCENARIOS.bands.todos.map((t) => (t.id === 'x' ? { ...t, tags: ['Übung'] } : t)), 6, 3);
  let v = await exec('return (window.__violations || []).map(v => v.rule + ": " + v.detail)');
  report(browser, 'B2e Tag auf Single-Note x -> Violation tags-nur-in-baendern',
    v.some((x) => x.startsWith('tags-nur-in-baendern')),
    `violations=[${v.slice(0, 3).join('; ')}]`);
  await load(SCENARIOS.bands.todos.map((t) => (t.id === 'x' ? { ...t, deps: ['a1'], tags: ['Übung'] } : t)), 6, 4);
  v = await exec('return (window.__violations || []).map(v => v.rule + ": " + v.detail)');
  const bandTags = await exec('return Array.from(document.querySelectorAll(".todo-band-tag")).map(e => e.textContent)');
  report(browser, 'B2f x mit Dep + Tag im Band: keine Tag-Violation mehr, Band-Tags enthalten Übung',
    !v.some((x) => x.startsWith('tags-nur-in-baendern')) && JSON.stringify(bandTags).indexOf('\u00dcbung') !== -1,
    `violations=[${v.slice(0, 3).join('; ')}], bands=${JSON.stringify(bandTags).slice(0, 160)}`);

  // B2g: Einklappen — Base-Szenario: Band {a,b,c,d} (a->b->c, a->d), e frei.
  // a = Start-Karte (nur out), b = Middle, c+d = End-Karten (nur in).
  // Erwartet: b versteckt, Blackbox band:a, Kanten a->band:a, band:a->c,
  // a->d bleibt DIREKT (Grenzfall Start->End). Danach Ausklappen.
  if (reload) await reload();
  await load(SCENARIOS.base.todos, 5, 3);
  const colClicked = await exec(`return (() => {
    const btn = document.querySelector('.react-flow__node[data-id="band:a"] .todo-band-collapse');
    if (!btn) return 'no-btn';
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return 'ok';
  })()`);
  await new Promise((r) => setTimeout(r, 900));
  const colState = JSON.parse(await exec(`return JSON.stringify({
    bHidden: !document.querySelector('.react-flow__node[data-id="b"]'),
    blackbox: !!document.querySelector('.react-flow__node[data-id="band:a"].react-flow__node-blackbox'),
    aVisible: !!document.querySelector('.react-flow__node[data-id="a"]'),
    cVisible: !!document.querySelector('.react-flow__node[data-id="c"]'),
    dVisible: !!document.querySelector('.react-flow__node[data-id="d"]'),
    edgeIds: Array.from(document.querySelectorAll('.react-flow__edge')).map(e => e.dataset.id).sort(),
    violations: (window.__violations || []).map(v => v.rule + ': ' + v.detail),
  })`));
  const colCheck = await exec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 5, expectEdges: 3, skipIsolated: true })})`);
  const wantEdges = JSON.stringify(['a->band:a', 'a->d', 'band:a->c']);
  report(browser, 'B2g Einklappen: b in Blackbox, Start/End-Karten sichtbar, a->d direkt, keine Violations',
    colClicked === 'ok' && colState.bHidden && colState.blackbox && colState.aVisible
      && colState.cVisible && colState.dVisible
      && JSON.stringify(colState.edgeIds) === wantEdges
      && colState.violations.length === 0 && colCheck.failures.length === 0,
    `clicked=${colClicked}, edges=${JSON.stringify(colState.edgeIds)}, violations=[${colState.violations.slice(0, 2).join('; ')}], failures=[${colCheck.failures.slice(0, 3).join('; ')}]`);
  await screenshot(`${browser}-b2-collapsed.png`);

  // Ausklappen ueber Blackbox-Button -> urspruenglicher Zustand
  await exec(`return (() => {
    const btn = document.querySelector('.react-flow__node[data-id="band:a"] .todo-blackbox-expand');
    if (btn) btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return 1;
  })()`);
  await new Promise((r) => setTimeout(r, 900));
  const expState = JSON.parse(await exec(`return JSON.stringify({
    bVisible: !!document.querySelector('.react-flow__node[data-id="b"]'),
    blackboxGone: !document.querySelector('.react-flow__node-blackbox'),
    bandBack: !!document.querySelector('.react-flow__node[data-id="band:a"].react-flow__node-band'),
    violations: (window.__violations || []).length,
  })`));
  report(browser, 'B2h Ausklappen: b und Band-Container zurueck, Blackbox weg, keine Violations',
    expState.bVisible && expState.blackboxGone && expState.bandBack && expState.violations === 0,
    JSON.stringify(expState));
}

// ---------- Chromium via puppeteer-core ----------
async function runChromium() {
  const puppeteer = (await import('puppeteer-core')).default;
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/chromium',
    headless: true,
    env: cleanEnv,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1400,900'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  const wrappedExec = async (script) => {
    if (script.startsWith('return ')) {
      return page.evaluate(`(async () => { return (${script.slice(7)}); })()`);
    }
    return page.evaluate(`(async () => { ${script} })()`);
  };
  // Chromium: Live-Update über den Test-Hook (funktioniert zuverlässig).
  const load = (todos, n, e) => wrappedExec(`return (${SET_AND_WAIT_SRC})(${JSON.stringify(todos)}, ${n}, ${e})`);
  await runScenarios('chromium', wrappedExec, load, async (name) => {
    await page.screenshot({ path: path.join(SHOTS, name) });
  });
  await runEdgeCases('chromium', wrappedExec, load, async (name) => {
    await page.screenshot({ path: path.join(SHOTS, name) });
  }, true);
  // Frische Page vor den Band-Tests: nach den 120-Todo-Szenarien ist der
  // Renderer-Speicher voll — Reload gibt der JS-Heap frei und vermeidet
  // einen Target-Crash mitten in der Band-Sektion.
  await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  await runBandTests('chromium', wrappedExec, load, async (name) => {
    await page.screenshot({ path: path.join(SHOTS, name) });
  }, async () => {
    await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
    await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  });

  // D1: Demo v2 — echtes Click+Drag per CDP-Maus (trusted events)
  // Seite frisch laden, damit der Viewport-Zustand der vorherigen Szenarien nicht stört
  await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  await wrappedExec(`window.__setV2(true); return 1`);
  await new Promise((r) => setTimeout(r, 500));
  await load(SCENARIOS.base.todos, 5, SCENARIOS.base.expectEdges);
  const dragClass = await wrappedExec(`return document.querySelector('.react-flow__node').className`);
  const before = await wrappedExec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 5, expectEdges: 3 })})`);
  const nodeA = before.nodes.find((n) => n.id === 'a');
  const handle = await page.$('.react-flow__node[data-id="a"]');
  const bb = await handle.boundingBox();
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(bb.x + bb.width / 2 - i * 13, bb.y + bb.height / 2 + i * 25);
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 600));
  const after = await wrappedExec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 5, expectEdges: 3, skipNodeOverlap: true, skipIsolated: true })})`);
  const nodeAAfter = after.nodes.find((n) => n.id === 'a');
  const moved = nodeAAfter && (Math.abs(nodeAAfter.x - nodeA.x) > 50 || Math.abs(nodeAAfter.y - nodeA.y) > 50);
  report('chromium', 'D1 v2 Click+Drag: Todo verschoben, Kanten clippen weiter am Boxrand',
    after.failures.length === 0 && moved,
    `class="${dragClass}", a: (${nodeA.x},${nodeA.y}) -> (${nodeAAfter && nodeAAfter.x},${nodeAAfter && nodeAAfter.y}), failures=[${after.failures.slice(0, 3).join('; ')}]`);
  await page.screenshot({ path: path.join(SHOTS, 'chromium-d1-drag.png') });
  // Auto-Layout-Button klicken -> manuelles Drag wird zurückgesetzt
  const autoBtn = await page.$('.auto-layout-btn');
  if (autoBtn) {
    await autoBtn.click();
    await new Promise((r) => setTimeout(r, 500));
    const reset = await wrappedExec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 5, expectEdges: 3, isolatedIds: ['a', 'e'] })})`);
    report('chromium', 'D2 v2 Auto-Layout-Button setzt manuelle Positionen zurück',
      reset.failures.length === 0 && reset.nodes.find((n) => n.id === 'a').x === nodeA.x,
      `a.x=${reset.nodes.find((n) => n.id === 'a').x} (erwartet ${nodeA.x}), failures=[${reset.failures.slice(0, 3).join('; ')}]`);
  } else {
    report('chromium', 'D2 v2 Auto-Layout-Button setzt manuelle Positionen zurück', false, 'Button nicht gefunden');
  }
  // D3: A3 Hover-Highlight — Maus ueber Node b (a->b->c, a->d): prereq={a}, dependent={c}
  const nodeB = await page.$('.react-flow__node[data-id="b"]');
  const bbB = await nodeB.boundingBox();
  await page.mouse.move(bbB.x + bbB.width / 2, bbB.y + bbB.height / 2);
  await new Promise((r) => setTimeout(r, 400));
  const hl = await wrappedExec(`return (() => {
    const q = (cls) => Array.from(document.querySelectorAll('.react-flow__node.' + cls)).map(n => n.dataset.id);
    return JSON.stringify({ self: q('hl-self'), prereq: q('hl-prereq'), dependent: q('hl-dependent') });
  })()`);
  const hlParsed = JSON.parse(hl);
  const hlOk = hlParsed.self.length === 1 && hlParsed.self[0] === 'b'
    && hlParsed.prereq.length === 1 && hlParsed.prereq[0] === 'a'
    && hlParsed.dependent.length === 1 && hlParsed.dependent[0] === 'c';
  report('chromium', 'D3 A3 Hover-Highlight: prereq gruen (a), dependent rot (c), nur direkte Nachbarn',
    hlOk, `self=${JSON.stringify(hlParsed.self)} prereq=${JSON.stringify(hlParsed.prereq)} dependent=${JSON.stringify(hlParsed.dependent)}`);
  // Maus weg -> kein Highlight mehr
  await page.mouse.move(30, 700);
  await new Promise((r) => setTimeout(r, 300));
  const hlAfter = await wrappedExec(`return document.querySelectorAll('.react-flow__node[class*="hl-"]').length`);
  report('chromium', 'D3b Hover weg: keine Highlight-Klassen mehr', hlAfter === 0, `hl-count=${hlAfter}`);
  // D4: A4 Runde Ecken — Branching-Szenario (mehr Kanten -> Bends), danach Base neu laden
  await load(SCENARIOS.branching.todos, SCENARIOS.branching.expectNodes, SCENARIOS.branching.expectEdges);
  const arcCount = await wrappedExec(`return Array.from(document.querySelectorAll('.react-flow__edge path.react-flow__edge-path')).filter(p => (p.getAttribute('d')||'').includes(' A8 8')).length`);
  const chkD4 = await wrappedExec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: SCENARIOS.branching.expectNodes, expectEdges: SCENARIOS.branching.expectEdges, skipIsolated: true })})`);
  await load(SCENARIOS.base.todos, SCENARIOS.base.expectNodes, SCENARIOS.base.expectEdges);
  report('chromium', 'D4 A4 Runde Ecken an Bends (Arc r=8), Clipping am Boxrand unberuehrt',
    arcCount > 0 && chkD4.failures.length === 0,
    `arcs=${arcCount}, failures=[${chkD4.failures.slice(0, 2).join('; ')}]`);
  // D5: B1 Rubber-Band — Shift+Drag ueber mehrere Nodes selektiert sie (.selected)
  // Start/Ziel dynamisch: horizontale Linie auf Node-Mittelhoehe, von links
  // ausserhalb aller Nodes bis rechts ausserhalb (nur Pane, keine Node).
  const sel0 = await wrappedExec(`return document.querySelectorAll('.react-flow__node.selected').length`);
  const band = JSON.parse(await wrappedExec(`return (() => {
    const p = document.querySelector('.react-flow__pane').getBoundingClientRect();
    let minT = Infinity, maxB = -Infinity;
    for (const el of document.querySelectorAll('.react-flow__node')) {
      const b = el.getBoundingClientRect();
      minT = Math.min(minT, b.top); maxB = Math.max(maxB, b.bottom);
    }
    const y1 = isFinite(minT) ? Math.max(p.top + 4, minT - 20) : p.top + 4;
    const y2 = isFinite(maxB) ? Math.min(p.bottom - 4, maxB + 20) : p.bottom - 4;
    return JSON.stringify({ x1: p.left + 4, x2: p.right - 4, y1, y2 });
  })()`));
  await page.keyboard.down('Shift');
  await page.mouse.move(band.x1, band.y1);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(band.x1 + ((band.x2 - band.x1) * i) / 10, band.y1 + ((band.y2 - band.y1) * i) / 10);
  }
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await new Promise((r) => setTimeout(r, 400));
  const sel1 = await wrappedExec(`return document.querySelectorAll('.react-flow__node.selected').length`);
  report('chromium', 'D5 B1 Rubber-Band: Shift+Drag selektiert mehrere Todos (.selected)',
    sel0 === 0 && sel1 >= 2, `selected ${sel0} -> ${sel1}`);
  // D5b: Plain click auf leerem Canvas raeumt die Selektion — Punkt dynamisch
  // oberhalb aller Nodes innerhalb der Pane waehlen (fern von Controls/MiniMap)
  const panePt = JSON.parse(await wrappedExec(`return (() => {
    const p = document.querySelector('.react-flow__pane').getBoundingClientRect();
    let minTop = Infinity;
    for (const n of document.querySelectorAll('.react-flow__node')) minTop = Math.min(minTop, n.getBoundingClientRect().top);
    const y = isFinite(minTop) ? Math.max(p.top + 8, minTop - 30) : p.top + p.height / 2;
    return JSON.stringify({ x: p.left + p.width / 2, y });
  })()`));
  await page.mouse.move(panePt.x, panePt.y);
  await page.mouse.down();
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 300));
  const sel2 = await wrappedExec(`return document.querySelectorAll('.react-flow__node.selected').length`);
  report('chromium', 'D5b B1 Plain-Click auf Pane cleart Selektion', sel2 === 0, `selected=${sel2} @(${panePt.x.toFixed(0)},${panePt.y.toFixed(0)})`);
  // D6: C1 Kanten per Drag verbinden / per Klick entfernen (v2 aktiv aus D1)
  // Vorher fitView klicken, damit alle Nodes sicher im Viewport liegen (Re-Layout
  // nach Kanten-Aenderung fitten nicht automatisch neu).
  const fitBtn = await page.$('.react-flow__controls-fitview');
  if (fitBtn) { await fitBtn.click(); await new Promise((r) => setTimeout(r, 400)); }
  const edgeCount = () => wrappedExec(`return document.querySelectorAll('.react-flow__edge').length`);
  const ec0 = await edgeCount();
  // Handle-Positionen jeweils frisch abfragen (Re-Layout nach jeder neuen Kante!)
  const handlePos = async (id, sel) => JSON.parse(await wrappedExec(`return (() => {
    const el = document.querySelector('.react-flow__node[data-id="' + ${JSON.stringify(id)} + '"] .react-flow__handle.' + ${JSON.stringify(sel)});
    const b = el.getBoundingClientRect(); return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
  })()`));
  const dragHandle = async (fromId, toId) => {
    const from = await handlePos(fromId, 'source');
    const to = await handlePos(toId, 'target');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8);
    await page.mouse.up();
    await new Promise((r) => setTimeout(r, 600));
  };
  // D6a: a -> e verbinden (e ist isoliert)
  await dragHandle('a', 'e');
  const ec1 = await edgeCount();
  const chkC1a = await wrappedExec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 5, expectEdges: 4 })})`);
  report('chromium', 'D6a C1 Kante per Drag verbinden: a->e, Kanten 3->4, Layout fehlerfrei',
    ec0 === 3 && ec1 === 4 && chkC1a.failures.length === 0, `edges ${ec0}->${ec1}, failures=[${chkC1a.failures.slice(0, 2).join('; ')}]`);
  // D6b: c -> a verbinden (Zyklus a->b->c->a): Kante wird als Zyklus markiert (gestrichelt)
  // Re-Layout nach D6a fitten, sonst liegen Nodes ausserhalb des Viewports
  if (fitBtn) { await fitBtn.click(); await new Promise((r) => setTimeout(r, 400)); }
  await dragHandle('c', 'a');
  const ec2 = await edgeCount();
  const cycCount = await wrappedExec(`return Array.from(document.querySelectorAll('.react-flow__edge path')).filter((p) => (p.getAttribute('style') || '').includes('dasharray')).length`);
  report('chromium', 'D6b C1 Zyklus-Kante c->a wird als Zyklus markiert (gestrichelt)',
    ec2 === 5 && cycCount >= 1, `edges=${ec2}, dashed=${cycCount}`);
  // D6c: Klick auf Kante a->b entfernt die dep
  const edgeClicked = await wrappedExec(`return (() => {
    const g = document.querySelector('.react-flow__edge[data-id="a->b"]');
    if (!g) return 'no-edge-el';
    g.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return 'ok';
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  const ec3 = await edgeCount();
  report('chromium', 'D6c C1 Klick auf Kante a->b entfernt dep', edgeClicked === 'ok' && ec3 === ec2 - 1, `clicked=${edgeClicked}, edges ${ec2}->${ec3}`);
  // D7: C2 Todos löschen — Zustand nach D6: nodes {a,b,c,d,e}, edges {b->c, a->d, a->e, c->a}
  const nodeCount = () => wrappedExec(`return document.querySelectorAll(".react-flow__node:not([data-id^='band:'])").length`);
  // D7a: ×-Button auf Todo b klicken -> Todo weg, seine Kante (b->c) auch
  const delClicked = await wrappedExec(`return (() => {
    const b = document.querySelector('.react-flow__node[data-id="b"] .todo-node-delete');
    if (!b) return 'no-btn';
    b.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return 'ok';
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  const nc1 = await nodeCount();
  const ec4 = await edgeCount();
  const chkC2a = await wrappedExec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 4, expectEdges: 3 })})`);
  report('chromium', 'D7a C2 ×-Button löscht Todo b inkl. Kanten', delClicked === 'ok' && nc1 === 4 && ec4 === 3 && chkC2a.failures.length === 0,
    `clicked=${delClicked}, nodes=${nc1}, edges=${ec4}, failures=[${chkC2a.failures.slice(0, 2).join('; ')}]`);
  // D7b: Rubber-Band selektiert Todo d, Delete-Taste löscht die Selektion
  if (fitBtn) { await fitBtn.click(); await new Promise((r) => setTimeout(r, 400)); }
  const dBox = JSON.parse(await wrappedExec(`return (() => { const b = document.querySelector('.react-flow__node[data-id="d"]').getBoundingClientRect(); return JSON.stringify({ x1: b.left - 12, y1: b.top - 12, x2: b.right + 12, y2: b.bottom + 12 }); })()`));
  await page.keyboard.down('Shift');
  await page.mouse.move(dBox.x1, dBox.y1);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(dBox.x1 + ((dBox.x2 - dBox.x1) * i) / 6, dBox.y1 + ((dBox.y2 - dBox.y1) * i) / 6);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await new Promise((r) => setTimeout(r, 400));
  const selBefore = JSON.parse(await wrappedExec(`return JSON.stringify(Array.from(document.querySelectorAll('.react-flow__node.selected')).map((n) => n.dataset.id))`));
  await page.keyboard.press('Delete');
  await new Promise((r) => setTimeout(r, 600));
  const nc2 = await nodeCount();
  const ec5 = await edgeCount();
  const chkC2b = await wrappedExec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 4 - selBefore.length, expectEdges: 2 })})`);
  report('chromium', 'D7b C2 Shift-Drag selektiert + Delete löscht Selektion (d inkl. Kante a->d)',
    selBefore.length === 1 && selBefore[0] === 'd' && nc2 === 3 && ec5 === 2 && chkC2b.failures.length === 0,
    `sel=${JSON.stringify(selBefore)}, nodes ${nc1}->${nc2}, edges ${ec4}->${ec5}, failures=[${chkC2b.failures.slice(0, 2).join('; ')}]`);
  // D6d/e: Whole-Node-Drop (ganze Box = Hitbox). Frischer Base-Stand, damit
  // D7/D8 unveraendert bleiben. Echter Reload noetig: lokale States
  // (deletedIds etc.) ueberleben __setTodos nicht.
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.react-flow__node');
  await load(SCENARIOS.base.todos, 5, 3);
  await wrappedExec(`window.__setV2(true); return 1`);
  await new Promise((r) => setTimeout(r, 400));
  const fitBtn2 = await page.$('.react-flow__controls-fitview');
  if (fitBtn2) { await fitBtn2.click(); await new Promise((r) => setTimeout(r, 400)); }
  const nodeCenter = async (id) => JSON.parse(await wrappedExec(`return (() => {
    const b = document.querySelector('.react-flow__node[data-id="' + ${JSON.stringify(id)} + '"]').getBoundingClientRect();
    return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
  })()`));
  const dragHandleToNode = async (fromId, sel, toId) => {
    const from = await handlePos(fromId, sel);
    const to = await nodeCenter(toId);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8);
    await page.mouse.up();
    await new Promise((r) => setTimeout(r, 700));
  };
  const edgeIds = () => wrappedExec(`return JSON.stringify(Array.from(document.querySelectorAll('.react-flow__edge')).map(e => e.dataset.id).sort())`);
  // D6d: Start RECHTS (out) an a, Loslassen auf der ganzen Box e
  // -> Automat: a(out) -> e(in), also a->e
  await dragHandleToNode('a', 'source', 'e');
  const idsD = JSON.parse(await edgeIds());
  report('chromium', 'D6d Whole-Node-Drop rechts->links: a(out) auf Box e gelassen -> a->e',
    idsD.includes('a->e') && idsD.length === 4, `edges=${JSON.stringify(idsD)}`);
  // D6e: Start LINKS (in) an e, Loslassen auf der ganzen Box b
  // -> Automat: b(out) -> e(in), also b->e (Richtung umgekehrt!)
  await dragHandleToNode('e', 'target', 'b');
  const idsE = JSON.parse(await edgeIds());
  report('chromium', 'D6e Whole-Node-Drop links->rechts: e(in) auf Box b gelassen -> b->e',
    idsE.includes('b->e') && idsE.length === 5, `edges=${JSON.stringify(idsE)}`);

  // D9: Gruppen-Leiste — Alle / Singles (grupppiert) / Button pro Band.
  // Frischer Base-Stand: Band {a,b,c,d} + Single e.
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.react-flow__node');
  await load(SCENARIOS.base.todos, 5, 3);
  await new Promise((r) => setTimeout(r, 500));
  const groupButtons = JSON.parse(await wrappedExec(`return JSON.stringify(
    Array.from(document.querySelectorAll('.todo-group-btn')).map(b => b.textContent.trim()))`));
  const clickGroup = async (label) => {
    await wrappedExec(`return (() => {
      const btn = Array.from(document.querySelectorAll('.todo-group-btn')).find(b => b.textContent.trim().startsWith(${JSON.stringify(label)}));
      if (btn) btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return 1;
    })()`);
    await new Promise((r) => setTimeout(r, 500));
  };
  const focusedIds = () => wrappedExec(`return JSON.stringify(
    Array.from(document.querySelectorAll('.react-flow__node.group-focus')).map(n => n.dataset.id).sort())`);
  const clickSingles = async () => clickGroup('Singles');
  const clickBand = async () => clickGroup('Band');
  const clickAlle = async () => clickGroup('Alle');
  const focusSingles = JSON.parse(await (async () => { await clickSingles(); return focusedIds(); })());
  const focusBand = JSON.parse(await (async () => { await clickBand(); return focusedIds(); })());
  await clickAlle();
  const focusAlle = JSON.parse(await focusedIds());
  report('chromium', 'D9 Gruppen-Leiste: Singles-Button grupppiert Single-Notes, Band-Button markiert Band, Alle zurueck',
    JSON.stringify(groupButtons) === JSON.stringify(['Alle (5)', 'Singles (1)', 'Band (4)'])
      && JSON.stringify(focusSingles) === JSON.stringify(['e'])
      && JSON.stringify(focusBand) === JSON.stringify(['a', 'b', 'band:a', 'c', 'd'])
      && focusAlle.length === 0,
    `buttons=${JSON.stringify(groupButtons)}, singles=${JSON.stringify(focusSingles)}, band=${JSON.stringify(focusBand)}, alle=${focusAlle.length}`);

  // D8: B5 kein offen/erledigt-Sublabel mehr; erledigt nur über .done (grün/durchgestrichen)
  const subCount = await wrappedExec(`return document.querySelectorAll('.todo-node-sub').length`);
  const doneInfo = JSON.parse(await wrappedExec(`return (() => {
    const n = document.querySelector('.react-flow__node[data-id="a"] .todo-node');
    return JSON.stringify({ hasDone: n.classList.contains('done'), strike: getComputedStyle(n.querySelector('.todo-node-title')).textDecorationLine });
  })()`));
  report('chromium', 'D8 B5 Sublabel entfernt, erledigt nur via .done + line-through',
    subCount === 0 && doneInfo.hasDone && doneInfo.strike.includes('line-through'),
    `sub=${subCount}, done=${doneInfo.hasDone}, strike=${doneInfo.strike}`);
  // D10: Theme-System — Toggle wechselt data-theme, speichert in localStorage,
  // Light-Screenshot fuer die visuelle Pruefung.
  const theme0 = await wrappedExec(`return document.documentElement.dataset.theme || 'dark'`);
  const clickTheme = () => wrappedExec(`return (() => {
    const btn = Array.from(document.querySelectorAll('.demo-btn')).find(b => b.textContent.includes('Theme:'));
    if (btn) btn.click();
    return 1;
  })()`);
  await clickTheme();
  await new Promise((r) => setTimeout(r, 400));
  const theme1 = await wrappedExec(`return document.documentElement.dataset.theme || 'dark'`);
  const stored = await wrappedExec(`return localStorage.getItem('todo-flow:theme')`);
  await page.screenshot({ path: path.join(SHOTS, `chromium-theme-${theme1}.png`) });
  report('chromium', 'D10 Theme-Toggle: data-theme wechselt, localStorage speichert, Theme-Screenshot',
    theme0 !== theme1 && stored === theme1,
    `theme ${theme0} -> ${theme1}, stored=${stored}`);
  // Zurueck auf Dark (Standard), damit der Rest der Suite unveraendert bleibt.
  await clickTheme();
  await new Promise((r) => setTimeout(r, 300));
  // P1 Persistenz (Roadmap Punkt 8): Reload erhält todos, dep-Entfernung,
  // Todo-Löschung und manuelle Position. Ablauf: definierten Stand laden,
  // drei UI-Aktionen ausführen (Edge-Klick, ×-Button, echtes Drag), Reload,
  // und prüfen, dass der geänderte Stand wiederhergestellt wird.
  await page.evaluate('localStorage.clear()');
  await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  await wrappedExec(`window.__setV2(true); return 1`);
  await new Promise((r) => setTimeout(r, 400));
  await load(SCENARIOS.base.todos, 5, 3);
  // Aktion 1: dep a->b entfernen (Edge-Klick, wie D6c)
  const p1edgeClick = await wrappedExec(`return (() => {
    const g = document.querySelector('.react-flow__edge[data-id="a->b"]');
    if (!g) return 'no-edge';
    g.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return 'ok';
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  // Aktion 2: Todo e löschen (×-Button, wie D7a)
  const p1delClick = await wrappedExec(`return (() => {
    const b = document.querySelector('.react-flow__node[data-id="e"] .todo-node-delete');
    if (!b) return 'no-btn';
    b.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return 'ok';
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  // Aktion 3: Todo a manuell draggen (echtes Click+Drag per CDP-Maus, wie D1)
  const p1pre = await wrappedExec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 4, expectEdges: 2, skipNodeOverlap: true, skipIsolated: true })})`);
  const p1Handle = await page.$('.react-flow__node[data-id="a"]');
  const p1bb = await p1Handle.boundingBox();
  await page.mouse.move(p1bb.x + p1bb.width / 2, p1bb.y + p1bb.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(p1bb.x + p1bb.width / 2 + i * 11, p1bb.y + p1bb.height / 2 + i * 17);
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 600));
  const p1dragged = await wrappedExec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 4, expectEdges: 2, skipNodeOverlap: true, skipIsolated: true })})`);
  const nodeADragged = p1dragged.nodes.find((n) => n.id === 'a');
  // Reload — die Persistenz muss todos + Overlays wiederherstellen.
  await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  // Warten auf den effektiven Stand OHNE __setTodos (der würde den
  // wiederhergestellten Stand Überschreiben): 4 Nodes, 2 Edges, frisches Layout.
  await wrappedExec(`return (async () => {
    await new Promise((res, rej) => {
      let stable = null;
      const iv = setInterval(() => {
        const n = document.querySelectorAll(".react-flow__node:not([data-id^='band:'])").length;
        const e = document.querySelectorAll('.react-flow__edge').length;
        if ((window.__layoutNonce || 0) > 0 && n === 4 && e === 2) {
          if (stable === null) stable = performance.now();
          else if (performance.now() - stable > 200) { clearInterval(iv); res(); }
        } else stable = null;
      }, 50);
      setTimeout(() => { clearInterval(iv); rej(new Error('P1 reload timeout')); }, 30000);
    });
    return 1;
  })()`);
  const p1post = await wrappedExec(`return (${CHECK_SRC})(${JSON.stringify({ expectNodes: 4, expectEdges: 2, skipNodeOverlap: true, skipIsolated: true })})`);
  const nodeAPost = p1post.nodes.find((n) => n.id === 'a');
  const p1eGone = !p1post.nodes.some((n) => n.id === 'e');
  const p1abGone = !p1post.edges.some((e) => e.id === 'a->b');
  const p1posKept = nodeAPost && nodeADragged
    && Math.abs(nodeAPost.x - nodeADragged.x) < 2 && Math.abs(nodeAPost.y - nodeADragged.y) < 2;
  report('chromium', 'P1 Persistenz: Reload erhält todos, dep-Entfernung, Löschung und manuelle Position',
    p1edgeClick === 'ok' && p1delClick === 'ok' && p1eGone && p1abGone && p1posKept && p1post.failures.length === 0,
    `clicks=${p1edgeClick}/${p1delClick}, eGone=${p1eGone}, a->bWeg=${p1abGone}, a: (${nodeADragged && nodeADragged.x},${nodeADragged && nodeADragged.y}) -> (${nodeAPost && nodeAPost.x},${nodeAPost && nodeAPost.y}), failures=[${p1post.failures.slice(0, 3).join('; ')}]`);
  await page.screenshot({ path: path.join(SHOTS, 'chromium-p1-persist.png') });
  // Aufraeumen: persistenten Stand leeren, damit kein Folgelauf davon erbt.
  await page.evaluate('localStorage.clear()');

  // P1b Collapse-Persistenz: eingeklapptes Band muss einen Reload ueberleben.
  // Ablauf: Base-Szenario (Band {a,b,c,d}) laden, Band a einklappen, Reload
  // OHNE Hooks, dann pruefen dass Blackbox da und b weiterhin versteckt ist.
  await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  await load(SCENARIOS.base.todos, 5, 3);
  const p1bCollapse = await wrappedExec(`return (() => {
    const btn = document.querySelector('.react-flow__node[data-id="band:a"] .todo-band-collapse');
    if (!btn) return 'no-btn';
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return 'ok';
  })()`);
  await new Promise((r) => setTimeout(r, 900));
  const p1bBefore = JSON.parse(await wrappedExec(`return JSON.stringify({
    blackbox: !!document.querySelector('.react-flow__node[data-id="band:a"].react-flow__node-blackbox'),
    bHidden: !document.querySelector('.react-flow__node[data-id="b"]'),
  })`));
  await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.react-flow__node', { timeout: 30000 });
  await wrappedExec(`return (async () => {
    await new Promise((res, rej) => {
      let stable = null;
      const iv = setInterval(() => {
        const bb = document.querySelector('.react-flow__node[data-id="band:a"].react-flow__node-blackbox');
        const b = document.querySelector('.react-flow__node[data-id="b"]');
        if ((window.__layoutNonce || 0) > 0 && bb && !b) {
          if (stable === null) stable = performance.now();
          else if (performance.now() - stable > 200) { clearInterval(iv); res(); }
        } else stable = null;
      }, 50);
      setTimeout(() => { clearInterval(iv); rej(new Error('P1b reload timeout')); }, 30000);
    });
    return 1;
  })()`).catch((e) => String(e && e.message || e));
  const p1bAfter = JSON.parse(await wrappedExec(`return JSON.stringify({
    blackbox: !!document.querySelector('.react-flow__node[data-id="band:a"].react-flow__node-blackbox'),
    bHidden: !document.querySelector('.react-flow__node[data-id="b"]'),
  })`));
  report('chromium', 'P1b Collapse-Persistenz: eingeklapptes Band ueberlebt Reload',
    p1bCollapse === 'ok' && p1bBefore.blackbox && p1bBefore.bHidden && p1bAfter.blackbox && p1bAfter.bHidden,
    `collapse=${p1bCollapse}, before=${JSON.stringify(p1bBefore)}, after=${JSON.stringify(p1bAfter)}`);
  await page.screenshot({ path: path.join(SHOTS, 'chromium-p1b-collapse-persist.png') });
  await page.evaluate('localStorage.clear()');
  await wrappedExec(`window.__setV2(false); return 1`);
  await browser.close();
}

// ---------- Firefox via Marionette (natives TCP-Protokoll: "laenge:json", ohne Zusatzlib) ----------
class Marionette {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d]);
      // Frames: "<laenge>:<json>"
      for (;;) {
        const colon = this.buf.indexOf(58); // ':'
        if (colon === -1) return;
        const len = parseInt(this.buf.subarray(0, colon).toString(), 10);
        if (Number.isNaN(len) || this.buf.length < colon + 1 + len) return;
        const payload = this.buf.subarray(colon + 1, colon + 1 + len).toString();
        this.buf = this.buf.subarray(colon + 1 + len);
        const msg = JSON.parse(payload);
        if (Array.isArray(msg) && msg[0] === 1 && this.pending.has(msg[1])) {
          const { resolve } = this.pending.get(msg[1]);
          this.pending.delete(msg[1]);
          resolve({ error: msg[2], result: msg[3] });
        }
      }
    });
  }
  send(name, params) {
    const id = this.nextId++;
    const p = new Promise((resolve) => this.pending.set(id, { resolve }));
    const body = JSON.stringify([0, id, name, params]);
    this.socket.write(`${Buffer.byteLength(body)}:${body}`);
    return p;
  }
}

async function runFirefox() {
  const profile = '/tmp/ff-robustness-profile';
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  const ff = spawn('firefox', ['--headless', '--marionette', '--marionette-port', '2828', '--profile', profile, '--no-remote', 'about:blank'], {
    env: cleanEnv, stdio: 'ignore',
  });
  try {
    await waitPort(2828, 60000);
    const socket = await new Promise((res, rej) => {
      const s = net.connect(2828, '127.0.0.1');
      s.once('connect', () => res(s));
      s.once('error', rej);
    });
    const m = new Marionette(socket);
    const session = await m.send('WebDriver:NewSession', { capabilities: { alwaysMatch: {} } });
    if (session.error) throw new Error('NewSession: ' + JSON.stringify(session.error));
    await m.send('WebDriver:Navigate', { url: BASE });
    // warten bis App geladen
    for (let i = 0; i < 120; i++) {
      const r = await m.send('WebDriver:ExecuteScript', { script: 'return document.querySelectorAll(".react-flow__node").length', args: [] });
      if (r.result && r.result.value >= 5) break;
      await new Promise((r2) => setTimeout(r2, 500));
    }
    const exec = async (script) => {
      const r = await m.send('WebDriver:ExecuteScript', { script, args: [] });
      if (r.error) throw new Error('ExecuteScript: ' + JSON.stringify(r.error));
      return r.result.value;
    };
    // Firefox: Live-State-Updates kommen via Marionette nicht in React an,
    // deshalb Szenario via localStorage seeden und Seite neu laden.
    const load = async (todos, expectNodes, expectEdges) => {
      const t0 = Date.now();
      await exec(`localStorage.setItem('todo-flow:test-todos', ${JSON.stringify(JSON.stringify(todos))}); localStorage.removeItem('todo-flow:overlays'); return 1`);
      // Cache-Buster erzwingt echtes Reload (Navigate auf identische URL kann
      // no-op sein). Band-Boxen (data-id^="band:") zaehlen NICHT mit — analog
      // zum Chromium-Hook SET_AND_WAIT_SRC, sonst timeout bei Szenarios mit
      // Baendern (Base: 5 Todos + 1 Band-Box = 6 DOM-Nodes statt 5).
      await m.send('WebDriver:Navigate', { url: BASE + '?ff=' + Date.now() });
      for (let i = 0; i < 120; i++) {
        const r = await exec('return (document.querySelector(".react-flow") ? 1 : 0) + ":" + document.querySelectorAll(".react-flow__node:not([data-id^=\'band:\'])").length + ":" + document.querySelectorAll(".react-flow__edge").length');
        const [loaded, count, edges] = String(r).split(':').map(Number);
        if (loaded === 1 && count === expectNodes && (expectEdges === undefined || edges === expectEdges)) {
          await exec('return new Promise(r2 => requestAnimationFrame(() => requestAnimationFrame(r2)))');
          await exec(`window.__errors = []; window.addEventListener('error', e => window.__errors.push(String(e.message))); return 1`);
          return Date.now() - t0;
        }
        await new Promise((r2) => setTimeout(r2, 250));
      }
      throw new Error('Firefox: timeout waiting for ' + expectNodes + ' nodes');
    };
    const screenshot = async (name) => {
      const r = await m.send('WebDriver:TakeScreenshot', {});
      if (r.result && r.result.value) fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.result.value, 'base64'));
    };
    await runScenarios('firefox', exec, load, screenshot);
    await runEdgeCases('firefox', exec, load, screenshot, false);
    await runBandTests('firefox', exec, load, screenshot); // firefox load() lädt ohnehin frisch

    // P1 Persistenz (Roadmap Punkt 8), Firefox: UI-Actions kommen via
    // Marionette nicht reliably in React an (Runner-Prinzip: seeden via
    // localStorage + Reload). Daher den Overlays-Stand direkt seeden und per
    // Navigate laden — das prueft den Lade-Pfad; der Schreib-Pfad
    // (Actions -> Persist -> Reload -> Laden) deckt Chromium P1 ab.
    const p1overlays = { addedDeps: [], removedDeps: ['a->b'], deletedIds: ['e'], manualPos: {} };
    await exec(`localStorage.setItem('todo-flow:test-todos', ${JSON.stringify(JSON.stringify(SCENARIOS.base.todos))}); localStorage.setItem('todo-flow:overlays', ${JSON.stringify(JSON.stringify(p1overlays))}); return 1`);
    await m.send('WebDriver:Navigate', { url: BASE + '?ff=' + Date.now() });
    let p1stand = false;
    for (let i = 0; i < 120; i++) {
      const r = await exec(`return (document.querySelector(".react-flow") ? 1 : 0) + ":" + document.querySelectorAll(".react-flow__node:not([data-id^='band:'])").length + ":" + document.querySelectorAll(".react-flow__edge").length`);
      const [loaded, count, edges] = String(r).split(':').map(Number);
      if (loaded === 1 && count === 4 && edges === 2) { p1stand = true; break; }
      await new Promise((r2) => setTimeout(r2, 250));
    }
    const p1c = JSON.parse(await exec(`return JSON.stringify((${CHECK_SRC})({ expectNodes: 4, expectEdges: 2, skipNodeOverlap: true, skipIsolated: true }))`));
    const p1nodes = p1c.nodes.map((n) => n.id);
    const p1abGone = !p1c.edges.some((e) => e.id === 'a->b');
    report('firefox', 'P1 Persistenz: Reload lädt todos + Overlays (Löschung e, dep-Entfernung a->b)',
      p1stand && !p1nodes.includes('e') && p1abGone && p1c.failures.length === 0,
      `stand=${p1stand}, nodes=[${p1nodes}], a->bWeg=${p1abGone}, failures=[${p1c.failures.slice(0, 3).join('; ')}]`);
    await m.send('WebDriver:DeleteSession', {});
    socket.end();
  } finally {
    ff.kill('SIGTERM');
  }
}

// ---------- main ----------
const which = process.argv[2] || 'all';
const preview = await startPreview();
try {
  // Phase 3a: Chromium und Firefox parallel statt sequentiell
  const jobs = [];
  if (which === 'chromium' || which === 'all') jobs.push(runChromium());
  if (which === 'firefox' || which === 'all') jobs.push(runFirefox());
  await Promise.all(jobs);
} finally {
  preview.kill('SIGTERM');
}

const failed = results.filter((r) => !r.ok);
console.log(`\n==== ERGEBNIS: ${results.length - failed.length}/${results.length} PASS ====`);
if (failed.length) { console.log('FEHLER:'); failed.forEach((f) => console.log(` - [${f.browser}] ${f.name}: ${f.detail}`)); process.exit(1); }
