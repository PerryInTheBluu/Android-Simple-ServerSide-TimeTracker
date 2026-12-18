/**
 * Autoclose-Grace-Fenster Tests für das Web-Dashboard (website/index.html).
 * Isolierter vm-Kontext pro Szenario, deterministische Uhr per FakeDate.
 * Aufruf: node test_autoclose.js
 */
"use strict";
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

const html = fs.readFileSync(__dirname + "/index.html", "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function createDashboard(search) {
  const elements = {};
  function makeEl(id) {
    if (!elements[id]) {
      elements[id] = {
        id, value: "", textContent: "", innerHTML: "", disabled: false,
        classList: {
          _set: new Set(),
          add(c) { this._set.add(c); },
          remove(c) { this._set.delete(c); },
          contains(c) { return this._set.has(c); },
        },
        addEventListener() {},
        style: {},
      };
    }
    return elements[id];
  }
  const posted = [];
  let closeCount = 0;
  let now = 1000000;
  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(now);
      else super(...args);
    }
    static now() { return now; }
  }
  const location = { hash: "", origin: "http://x", pathname: "/", search };
  const sandbox = {
    console,
    Date: FakeDate,
    URL,
    URLSearchParams,
    document: {
      getElementById: makeEl,
      createElement: () => ({ style: {} }),
      documentElement: { setAttribute() {} },
      hidden: false,
    },
    localStorage: { getItem: () => "", setItem() {}, removeItem() {} },
    location,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }),
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
  };
  sandbox.window = {
    location,
    postMessage: (msg) => posted.push(msg),
    close: () => { closeCount += 1; },
    addEventListener() {},
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox);
  return {
    step: (advanceMs, state) => {
      now += advanceMs;
      sandbox.maybeAutocloseDashboard(state);
    },
    get closeCount() { return closeCount; },
    get posted() { return posted; },
  };
}

const running = (id) => ({ running: true, entry: { activity_id: id, started_at: "2026-10-05T10:00:00Z" } });
const stopped = { running: false, entry: null };

let passed = 0;
const total = 7;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

console.log("=== AUTOCLOSE GRACE TESTS ===");

// 1: Wechsel innerhalb der Standard-Schonfrist (5s) schließt das Tab.
test("Wechsel innerhalb 5s -> schließt", () => {
  const dash = createDashboard("?stt_autoclose=1");
  dash.step(0, running("A"));       // Basis: A läuft bei Öffnen
  dash.step(1000, stopped);          // nur stoppen -> kein Close
  assert.strictEqual(dash.closeCount, 0, "Stoppen allein darf nicht schließen");
  dash.step(3000, running("B"));     // t=4000ms <= 5000 -> Close
  assert.strictEqual(dash.closeCount, 1, "Wechsel innerhalb der Schonfrist muss schließen");
  assert(dash.posted.some((m) => m && m.type === "stt-close-tab"), "stt-close-tab muss gesendet werden");
});

// 2: Kernfall — nur stoppen, nächster Start >5s nach Öffnen -> bleibt offen.
test("Start >5s nach Öffnen -> bleibt offen", () => {
  const dash = createDashboard("?stt_autoclose=1");
  dash.step(0, running("A"));
  dash.step(1000, stopped);
  dash.step(5000, running("B"));     // t=6000ms > 5000 -> kein Close
  assert.strictEqual(dash.closeCount, 0, "Später Start nach Schonfrist darf nicht schließen");
});

// 3: Nur stoppen, nichts weiter -> bleibt offen.
test("Nur Stoppen -> bleibt offen", () => {
  const dash = createDashboard("?stt_autoclose=1");
  dash.step(0, running("A"));
  dash.step(2000, stopped);
  dash.step(2000, stopped);
  assert.strictEqual(dash.closeCount, 0);
});

// 4: Gleiche Aktivität neu starten innerhalb der Schonfrist -> kein Close.
test("Gleiche Aktivität innerhalb Schonfrist -> bleibt offen", () => {
  const dash = createDashboard("?stt_autoclose=1");
  dash.step(0, running("A"));
  dash.step(1000, stopped);
  dash.step(1000, running("A"));
  assert.strictEqual(dash.closeCount, 0);
});

// 5: Eigene Schonfrist via URL-Parameter.
test("Eigene Schonfrist (10s) wird respektiert", () => {
  const dash = createDashboard("?stt_autoclose=1&stt_autoclose_grace_ms=10000");
  dash.step(0, running("A"));
  dash.step(1000, stopped);
  dash.step(8000, running("B"));     // t=9000ms <= 10000 -> Close
  assert.strictEqual(dash.closeCount, 1);
});

// 6: Ohne stt_autoclose=1 niemals Close.
test("Ohne Autoclose-Param -> niemals Close", () => {
  const dash = createDashboard("");
  dash.step(0, running("A"));
  dash.step(1000, running("B"));
  assert.strictEqual(dash.closeCount, 0);
});

// 7: Keine Aktivität bei Öffnen, Start innerhalb Schonfrist -> Close (wie bisher).
test("Start ohne Basis-Aktivität innerhalb Schonfrist -> schließt", () => {
  const dash = createDashboard("?stt_autoclose=1");
  dash.step(0, stopped);
  dash.step(1000, running("A"));
  assert.strictEqual(dash.closeCount, 1);
});

console.log(`\n${passed}/${total} Autoclose-Tests bestanden.`);
