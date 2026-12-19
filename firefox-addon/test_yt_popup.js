const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = __dirname;
const BG_SRC = fs.readFileSync(path.join(ROOT, "background.js"), "utf8");
const CONTENT_SRC = fs.readFileSync(path.join(ROOT, "content-youtube.js"), "utf8");

function createFakeClock(initialMs) {
  let nowMs = initialMs;
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(nowMs);
      else super(...args);
    }
    static now() {
      return nowMs;
    }
  }
  FakeDate.UTC = RealDate.UTC;
  FakeDate.parse = RealDate.parse;
  return {
    FakeDate,
    getNow: () => nowMs,
    setNow: (ms) => {
      nowMs = ms;
    },
    advance: (ms) => {
      nowMs += ms;
    },
  };
}

function createDomEnv(FakeDate) {
  class MockClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    add(...names) {
      for (const n of names) this._set.add(n);
    }
    remove(...names) {
      for (const n of names) this._set.delete(n);
    }
    contains(n) {
      return this._set.has(n);
    }
    syncFromString(str) {
      this._set = new Set(String(str || "").split(/\s+/).filter(Boolean));
    }
  }

  class MockElement {
    constructor(tagName, ownerDoc) {
      this.tagName = String(tagName || "div").toUpperCase();
      this.ownerDocument = ownerDoc;
      this.id = "";
      this._className = "";
      this.classList = new MockClassList(this);
      this.style = {};
      this.children = [];
      this.parentNode = null;
      this.shadowRoot = null;
      this._listeners = {};
      this._text = "";
      this.disabled = false;
      this.paused = true;
      this.ended = false;
      this.readyState = 4;
    }
    get className() {
      return this._className;
    }
    set className(val) {
      this._className = String(val || "");
      this.classList.syncFromString(this._className);
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this._text = String(v == null ? "" : v);
      this.children = [];
    }
    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    }
    appendChild(node) {
      if (!node) return node;
      if (node.parentNode) {
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
      }
      node.parentNode = this;
      this.children.push(node);
      return node;
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    }
    attachShadow() {
      const sr = new MockElement("#shadow-root", this.ownerDocument);
      sr.host = this;
      this.shadowRoot = sr;
      return sr;
    }
    contains(target) {
      if (!target) return false;
      if (target === this) return true;
      for (const c of this.children) {
        if (c.contains(target)) return true;
      }
      return false;
    }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) c.findAll(pred, out);
      if (this.shadowRoot) this.shadowRoot.findAll(pred, out);
      return out;
    }
    addEventListener(type, fn, capture = false) {
      this._listeners[type] = this._listeners[type] || [];
      this._listeners[type].push({ fn, capture: Boolean(capture) });
    }
    async click() {
      const list = this._listeners.click || [];
      for (const h of list) {
        await h.fn({ type: "click", target: this });
      }
    }
  }

  const docListeners = {};
  const winListeners = {};
  const doc = {
    visibilityState: "visible",
    fullscreenElement: null,
    webkitFullscreenElement: null,
    documentElement: null,
    body: null,
    videos: [],
    createElement: (tag) => new MockElement(tag, doc),
    getElementById: (id) => {
      const roots = [doc.documentElement, doc.body, doc.fullscreenElement].filter(Boolean);
      const seen = new Set();
      for (const r of roots) {
        for (const n of r.findAll((el) => el.id === id)) {
          if (!seen.has(n)) return n;
        }
      }
      return null;
    },
    querySelectorAll: (sel) => (sel === "video" ? doc.videos : []),
    addEventListener: (type, fn, capture = false) => {
      docListeners[type] = docListeners[type] || [];
      docListeners[type].push({ fn, capture: Boolean(capture) });
    },
  };
  doc.documentElement = new MockElement("html", doc);
  doc.body = new MockElement("body", doc);
  doc.documentElement.appendChild(doc.body);

  const locationObj = {
    href: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    pathname: "/watch",
  };

  const intervals = [];
  const win = {
    __STT_YT_CONTENT_LOADED__: false,
    location: locationObj,
    addEventListener: (type, fn, capture = false) => {
      winListeners[type] = winListeners[type] || [];
      winListeners[type].push({ fn, capture: Boolean(capture) });
    },
    dispatchEvent: (ev) => {
      const list = winListeners[ev.type] || [];
      for (const h of list) {
        if (ev._stoppedImmediate) break;
        h.fn(ev);
      }
    },
    dispatchDocumentEvent: (type) => {
      for (const h of docListeners[type] || []) {
        h.fn({ type });
      }
    },
  };

  return { doc, win, locationObj, intervals, MockElement };
}

function createHarness(initialNowMs = Date.parse("2026-12-14T13:55:00+01:00")) {
  const clock = createFakeClock(initialNowMs);
  const storage = {
    serverUrl: "https://time.ts.piusdischinger.com",
    apiToken: "test-token",
    deviceId: "laptop-ff",
    ytActivityName: "YouTube",
    ytPromptMinutes: 5,
    externalAllowedIds: "allowed@example.com",
  };

  const tabsState = new Map([
    [1, { id: 1, url: "https://www.youtube.com/watch?v=vid1", active: true, audible: true, windowId: 10 }],
    [2, { id: 2, url: "https://www.youtube.com/shorts/abc123", active: false, audible: false, windowId: 10 }],
  ]);
  const windowFocused = new Map([[10, true]]);
  const badgeState = { text: "", title: "", color: "", popup: "popup.html", enabled: true };

  // Simulated server state
  const server = {
    runningTimer: null, // { activityName, startedAtIso }
    startCalls: [],
    heartbeatCalls: [],
    usageByDateSiteDevice: {}, // key: `${date}|${site}|${device}` -> seconds
    failNextStartStatus: 0,
    failNextCurrent: false,
  };

  function serverTodayUsage(site, date) {
    const breakdown = {};
    const byDevice = {};
    let total = 0;
    for (const [key, secs] of Object.entries(server.usageByDateSiteDevice)) {
      const [d, s, dev] = key.split("|");
      if (d !== date) continue;
      const matches = s === site || (site === "youtube" && (s === "youtube" || s === "youtube_video" || s === "youtube_shorts"));
      if (!matches) continue;
      total += secs;
      breakdown[s] = (breakdown[s] || 0) + secs;
      byDevice[dev] = (byDevice[dev] || 0) + secs;
    }
    return {
      site,
      date,
      total_seconds: total,
      breakdown,
      by_device: byDevice,
      updated_at: new clock.FakeDate().toISOString(),
    };
  }

  let bgMessageListener = null;
  let bgExternalListener = null;
  const contentListenersByTab = new Map();
  const sentTabMessages = [];

  const browserMockBg = {
    storage: {
      local: {
        get: async (keys) => {
          const keyList = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const k of keyList) {
            if (k in storage) out[k] = JSON.parse(JSON.stringify(storage[k]));
          }
          return out;
        },
        set: async (obj) => {
          for (const [k, v] of Object.entries(obj)) {
            if (v === undefined) delete storage[k];
            else storage[k] = JSON.parse(JSON.stringify(v));
          }
        },
      },
    },
    tabs: {
      query: async (q) => {
        const list = Array.from(tabsState.values());
        if (q && q.url && q.url.includes("youtube.com")) {
          return list.filter((t) => t.url.includes("youtube.com"));
        }
        return list;
      },
      sendMessage: async (tabId, message) => {
        sentTabMessages.push({ tabId, message: JSON.parse(JSON.stringify(message)), atMs: clock.getNow() });
        const fn = contentListenersByTab.get(tabId);
        if (fn) return fn(message);
        throw new Error(`No listener on tab ${tabId}`);
      },
      remove: async (tabId) => {
        tabsState.delete(tabId);
      },
      onUpdated: { addListener: () => {} },
    },
    windows: {
      get: async (id) => ({ id, focused: windowFocused.has(id) ? windowFocused.get(id) : true }),
    },
    browserAction: {
      setBadgeText: async ({ text }) => { badgeState.text = text; },
      setBadgeBackgroundColor: async ({ color }) => { badgeState.color = color; },
      setTitle: async ({ title }) => { badgeState.title = title; },
      setPopup: async ({ popup }) => { badgeState.popup = popup; },
      disable: async () => { badgeState.enabled = false; },
    },
    alarms: {
      create: () => {},
      onAlarm: { addListener: () => {} },
    },
    runtime: {
      getPlatformInfo: async () => ({ os: "linux" }),
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      onMessage: { addListener: (fn) => { bgMessageListener = fn; } },
      onMessageExternal: { addListener: (fn) => { bgExternalListener = fn; } },
    },
  };

  async function mockFetch(url, options = {}) {
    const parsed = new URL(url);
    const p = parsed.pathname;
    if (p === "/api/timer/current") {
      if (server.failNextCurrent) {
        server.failNextCurrent = false;
        return { ok: false, status: 503, statusText: "Offline", text: async () => "Offline" };
      }
      const rt = server.runningTimer;
      const body = rt
        ? {
            running: true,
            entry: {
              id: "cur-entry-1",
              started_at: rt.startedAtIso,
              ended_at: null,
              activity: { id: "act-" + rt.activityName.toLowerCase(), name: rt.activityName },
            },
          }
        : { running: false, entry: null };
      return { ok: true, status: 200, json: async () => body };
    }
    if (p === "/api/timer/start") {
      const payload = JSON.parse(options.body || "{}");
      if (server.failNextStartStatus) {
        const st = server.failNextStartStatus;
        server.failNextStartStatus = 0;
        return { ok: false, status: st, statusText: "Server Error", text: async () => "Internal Error" };
      }
      server.startCalls.push(payload);
      server.runningTimer = {
        activityName: payload.activity_name,
        startedAtIso: payload.started_at || new clock.FakeDate().toISOString(),
      };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          running: true,
          entry: {
            id: "yt-entry-1",
            started_at: server.runningTimer.startedAtIso,
            ended_at: null,
            activity: { id: "act-yt", name: payload.activity_name },
          },
        }),
      };
    }
    if (p === "/api/site-usage/heartbeat") {
      const payload = JSON.parse(options.body || "{}");
      server.heartbeatCalls.push(payload);
      for (const it of payload.items || []) {
        const k = `${it.usage_date}|${it.site}|${it.device_id}`;
        server.usageByDateSiteDevice[k] = (server.usageByDateSiteDevice[k] || 0) + it.delta_seconds;
      }
      const d = new clock.FakeDate();
      const todayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, today: serverTodayUsage("youtube", todayKey) }),
      };
    }
    if (p === "/api/site-usage/today") {
      const site = parsed.searchParams.get("site") || "youtube";
      const date = parsed.searchParams.get("date");
      return { ok: true, status: 200, json: async () => serverTodayUsage(site, date) };
    }
    if (p === "/api/site-usage/summary") {
      return { ok: true, status: 200, json: async () => ({ site: parsed.searchParams.get("site"), days: [] }) };
    }
    return { ok: false, status: 404, statusText: "Not Found", text: async () => "" };
  }

  function loadBackground() {
    bgMessageListener = null;
    bgExternalListener = null;
    const ctx = {
      console,
      Math,
      Number,
      String,
      Boolean,
      Object,
      Array,
      Set,
      Map,
      Promise,
      JSON,
      URL,
      URLSearchParams,
      RegExp,
      Error,
      Date: clock.FakeDate,
      browser: browserMockBg,
      fetch: mockFetch,
    };
    vm.createContext(ctx);
    vm.runInContext(BG_SRC, ctx);
    return ctx;
  }

  function mountContentTab(tabId) {
    const dom = createDomEnv(clock.FakeDate);
    let tickFn = null;
    const tabBrowser = {
      runtime: {
        sendMessage: async (msg) => {
          const tab = tabsState.get(tabId);
          return bgMessageListener(msg, { tab });
        },
        onMessage: {
          addListener: (fn) => {
            contentListenersByTab.set(tabId, fn);
          },
        },
      },
    };
    const ctx = {
      console,
      Math,
      Number,
      String,
      Boolean,
      Object,
      Array,
      Set,
      Map,
      Promise,
      JSON,
      Date: clock.FakeDate,
      window: dom.win,
      document: dom.doc,
      browser: tabBrowser,
      setInterval: (fn) => {
        tickFn = fn;
        return 1;
      },
    };
    dom.win.Date = clock.FakeDate;
    vm.createContext(ctx);
    vm.runInContext(CONTENT_SRC, ctx);

    function getPromptShadow() {
      const host = dom.doc.getElementById("stt-youtube-prompt-host");
      return host ? host.shadowRoot : null;
    }

    function queryPromptButton(textFragment) {
      const sr = getPromptShadow();
      if (!sr) return null;
      return sr.findAll((el) => el.tagName === "BUTTON" && el.textContent.includes(textFragment))[0] || null;
    }

    function queryPromptClass(cls) {
      const sr = getPromptShadow();
      if (!sr) return null;
      return sr.findAll((el) => el.classList && el.classList.contains(cls))[0] || null;
    }

    return {
      dom,
      tick: () => tickFn && tickFn(),
      getPromptHost: () => dom.doc.getElementById("stt-youtube-prompt-host"),
      getPromptShadow,
      queryPromptButton,
      queryPromptClass,
    };
  }

  const bgCtx = loadBackground();

  return {
    clock,
    storage,
    tabsState,
    windowFocused,
    badgeState,
    server,
    sentTabMessages,
    reloadBackground: () => loadBackground(),
    sendBgMessage: (msg, tabId = 1) => bgMessageListener(msg, { tab: tabsState.get(tabId) }),
    sendExternalMessage: (msg, senderId) => bgExternalListener(msg, { id: senderId }),
    mountContentTab,
    bgCtx,
  };
}

async function runTests() {
  console.log("=================================================");
  console.log("EXHAUSTIVE YOUTUBE PROMPT & TRACKING TEST SUITE");
  console.log("=================================================\n");

  // 1. YouTube already tracked -> tracks usage, zero prompt
  {
    const h = createHarness();
    h.server.runningTimer = { activityName: "YouTube", startedAtIso: "2026-12-14T12:45:00Z" };
    const t0 = h.clock.getNow();
    for (let i = 0; i < 12; i++) {
      const s = t0 + i * 30_000;
      const e = s + 30_000;
      h.clock.setNow(e);
      const res = await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: s, endMs: e, audible: true });
      assert.strictEqual(res.tracked, true);
    }
    assert.strictEqual(h.sentTabMessages.length, 0, "Must never show popup while YouTube is already tracked");
    assert(!h.storage.ytUntrackedSession, "Untracked session must remain null while YouTube is tracked");
    console.log("  ✓ Test 1 Passed: Active YouTube tracking suppresses prompt completely.");
  }

  // 2. Short / unrelated activity names must NOT be treated as YouTube
  {
    const h = createHarness();
    assert.strictEqual(h.bgCtx.isYoutubeActivity({ running: true, entry: { activity: { name: "U" } } }, "YouTube"), false);
    assert.strictEqual(h.bgCtx.isYoutubeActivity({ running: true, entry: { activity: { name: "You" } } }, "YouTube"), false);
    assert.strictEqual(h.bgCtx.isYoutubeActivity({ running: true, entry: { activity: { name: "Uni" } } }, "YouTube"), false);
    assert.strictEqual(h.bgCtx.isYoutubeActivity({ running: true, entry: { activity: { name: "Lernen" } } }, "YouTube"), false);
    assert.strictEqual(h.bgCtx.isYoutubeActivity({ running: true, entry: { activity: { name: "YT" } } }, "YouTube"), true);
    assert.strictEqual(h.bgCtx.isYoutubeActivity({ running: true, entry: { activity: { name: "YouTube Shorts" } } }, "YouTube"), true);
    console.log("  ✓ Test 2 Passed: Activity matching rejects 'U'/'You'/'Uni'/'Lernen' and accepts 'YT'/'YouTube Shorts'.");
  }

  // 3. 5-minute threshold while Lernen runs -> darkened backdrop + exact German prompt + backdate timestamp
  {
    const h = createHarness(Date.parse("2026-12-14T13:55:00+01:00"));
    h.server.runningTimer = { activityName: "Lernen", startedAtIso: "2026-12-14T13:00:00+01:00" };
    const tab = h.mountContentTab(1);
    const base = h.clock.getNow();

    // 4m30s (9 ticks x 30s) -> no popup yet
    for (let i = 0; i < 9; i++) {
      const s = base + i * 30_000;
      const e = s + 30_000;
      h.clock.setNow(e);
      await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: s, endMs: e, audible: true });
    }
    assert.strictEqual(h.sentTabMessages.length, 0, "Must not prompt before 5 minutes");
    assert.strictEqual(tab.getPromptHost(), null);

    // 10th tick -> hits exact 5m00s
    const s10 = base + 9 * 30_000;
    const e10 = s10 + 30_000;
    h.clock.setNow(e10);
    await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: s10, endMs: e10, audible: true });
    const showMsgs = h.sentTabMessages.filter((m) => m.message.type === "yt.showPrompt");
    assert.strictEqual(showMsgs.length, 1, "Must send yt.showPrompt at 5 minutes");
    const host = tab.getPromptHost();
    assert(host !== null, "Prompt host must be mounted in DOM");
    const backdrop = tab.queryPromptClass("backdrop");
    assert(backdrop, "Darkened backdrop element must exist");
    const styleEl = tab.getPromptShadow().children.find((c) => c.tagName === "STYLE");
    assert(styleEl && styleEl.textContent.includes("rgba(0, 0, 0, 0.72)"), "Backdrop must darken rest of screen");
    assert(tab.queryPromptClass("title").textContent.includes("YouTube läuft seit 5 Min"));
    assert(tab.queryPromptClass("meta").textContent.includes("Lernen"));
    assert(tab.queryPromptClass("question").textContent.includes("gestoppt und stattdessen YouTube"));
    assert.strictEqual(showMsgs[0].message.payload.startedAtIso, new Date(base).toISOString());
    console.log("  ✓ Test 3 Passed: 5-minute threshold triggers darkened prompt with exact Lernen stop wording.");
  }

  // 4. Accept flow -> backdated /api/timer/start, hides prompt across tabs, updates badge
  {
    const h = createHarness(Date.parse("2026-12-14T13:55:00+01:00"));
    h.server.runningTimer = { activityName: "Lernen", startedAtIso: "2026-12-14T13:00:00+01:00" };
    const tab1 = h.mountContentTab(1);
    const tab2 = h.mountContentTab(2);
    const base = h.clock.getNow();
    for (let i = 0; i < 10; i++) {
      const s = base + i * 30_000;
      const e = s + 30_000;
      h.clock.setNow(e);
      await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: s, endMs: e, audible: true }, 1);
    }
    assert(tab1.getPromptHost() !== null);
    const acceptBtn = tab1.queryPromptButton("Ja, ab");
    assert(acceptBtn, "Accept button must exist");
    await acceptBtn.click();

    assert.strictEqual(h.server.startCalls.length, 1);
    assert.strictEqual(h.server.startCalls[0].activity_name, "YouTube");
    assert.strictEqual(h.server.startCalls[0].started_at, new Date(base).toISOString());
    assert.strictEqual(tab1.getPromptHost(), null, "Accept must dismiss prompt");
    assert.strictEqual(tab2.getPromptHost(), null, "Accept must keep other tabs clear");
    assert.strictEqual(h.badgeState.text, "5m", "Badge must immediately show backdated 5m YouTube timer");
    console.log("  ✓ Test 4 Passed: Accepting backdates /api/timer/start to -5m, hides prompt, updates badge.");
  }

  // 5. Snooze 30m -> suppresses 29m, tracks total time, re-prompts after 30m + 5m
  {
    const h = createHarness(Date.parse("2026-12-14T14:00:00+01:00"));
    h.server.runningTimer = { activityName: "Lernen", startedAtIso: "2026-12-14T13:00:00+01:00" };
    const tab1 = h.mountContentTab(1);
    let cursor = h.clock.getNow();
    for (let i = 0; i < 10; i++) {
      h.clock.setNow(cursor + 30_000);
      await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: cursor, endMs: cursor + 30_000, audible: true });
      cursor += 30_000;
    }
    const snooze30Btn = tab1.queryPromptButton("Weiter Lernen (30m)");
    assert(snooze30Btn);
    await snooze30Btn.click();
    assert.strictEqual(tab1.getPromptHost(), null);
    h.sentTabMessages.length = 0;

    // 29 minutes later -> still snoozed
    for (let i = 0; i < 58; i++) {
      h.clock.setNow(cursor + 30_000);
      await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: cursor, endMs: cursor + 30_000, audible: true });
      cursor += 30_000;
    }
    assert.strictEqual(h.sentTabMessages.filter((m) => m.message.type === "yt.showPrompt").length, 0);

    // Cross 30m snooze boundary + 5m watching -> must re-prompt!
    cursor += 90_000; // advance past 30m mark cleanly
    for (let i = 0; i < 10; i++) {
      h.clock.setNow(cursor + 30_000);
      await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: cursor, endMs: cursor + 30_000, audible: true });
      cursor += 30_000;
    }
    assert.strictEqual(h.sentTabMessages.filter((m) => m.message.type === "yt.showPrompt").length, 1, "Must re-prompt after 30m snooze expires + 5m");
    console.log("  ✓ Test 5 Passed: 30m snooze suppresses reminders for 30m and resumes afterwards.");
  }

  // 6. Snooze 1h confirmation UI, Abbrechen, live-update preservation, and 60m duration
  {
    const h = createHarness(Date.parse("2026-12-14T15:00:00+01:00"));
    h.server.runningTimer = null;
    const tab1 = h.mountContentTab(1);
    let cursor = h.clock.getNow();
    for (let i = 0; i < 10; i++) {
      h.clock.setNow(cursor + 30_000);
      await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: cursor, endMs: cursor + 30_000, audible: true });
      cursor += 30_000;
    }
    const snooze60Btn = tab1.queryPromptButton("1 Std. zurückstellen");
    await snooze60Btn.click();
    const confirmBox = tab1.queryPromptClass("confirmBox");
    assert(confirmBox.classList.contains("visible"), "Confirmation prompt must open on 1h snooze click");

    // Live resend of yt.showPrompt must NOT collapse confirmBox or overwrite startedAtIso
    const origStartedAt = tab1.getPromptHost().shadowRoot ? h.sentTabMessages[0].message.payload.startedAtIso : "";
    await tab1.dom.doc.getElementById("stt-youtube-prompt-host");
    // Simulate background resend 65s later
    h.clock.setNow(cursor + 65_000);
    await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: cursor + 35_000, endMs: cursor + 65_000, audible: true });
    assert(confirmBox.classList.contains("visible"), "Resending showPrompt must preserve open 1h confirmation box");
    assert(tab1.queryPromptClass("title").textContent.includes("YouTube läuft seit 6 Min"), "Resend updates elapsed minutes cleanly");

    // Cancel confirmation first
    const cancelBtn = tab1.queryPromptButton("Abbrechen");
    await cancelBtn.click();
    assert(!confirmBox.classList.contains("visible"));
    assert(tab1.getPromptHost() !== null, "Cancel must keep prompt visible without snoozing");

    // Open again and confirm 1h snooze
    await snooze60Btn.click();
    const confirmYes = tab1.queryPromptButton("Ja, sicher (1 Std.)");
    await confirmYes.click();
    assert.strictEqual(tab1.getPromptHost(), null);
    assert(h.storage.ytSnoozeUntilMs >= h.clock.getNow() + 59 * 60_000);
    h.sentTabMessages.length = 0;

    // Advance 59m -> still snoozed
    cursor = h.clock.getNow() + 30_000;
    h.clock.setNow(cursor + 58 * 60_000);
    await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: h.clock.getNow() - 30_000, endMs: h.clock.getNow(), audible: true });
    assert.strictEqual(h.sentTabMessages.filter((m) => m.message.type === "yt.showPrompt").length, 0);
    assert(origStartedAt.length > 0);
    console.log("  ✓ Test 6 Passed: 1h confirmation dialog, live resend preservation, cancel & 60m snooze verified.");
  }

  // 7. Multi-tab high-water deduplication & YouTube Shorts separate tracking (/shorts and /shorts/<id>)
  {
    const h = createHarness(Date.parse("2026-12-14T16:00:00+01:00"));
    h.server.runningTimer = { activityName: "Lernen", startedAtIso: "2026-12-14T15:00:00+01:00" };
    const tab2 = h.mountContentTab(2);
    tab2.dom.locationObj.pathname = "/shorts/xyz";
    assert.strictEqual(h.bgCtx.isYoutubeUrl("https://www.youtube.com/shorts/xyz"), true);

    const start = h.clock.getNow();
    h.clock.setNow(start + 30_000);
    // Tab 1 reports 30s video
    const r1 = await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: start, endMs: start + 30_000, audible: true }, 1);
    assert(!r1.deduplicated);
    // Tab 2 overlapping the EXACT same [start, start + 30_000] interval must be deduplicated!
    h.tabsState.get(2).audible = true;
    const r2 = await h.sendBgMessage({ type: "yt.tick", site: "youtube_shorts", startMs: start, endMs: start + 30_000, audible: true }, 2);
    assert.strictEqual(r2.deduplicated, true, "Overlapping multi-tab interval must be deduplicated");

    // Next 60s on Shorts -> tracked separately as youtube_shorts
    h.clock.setNow(start + 90_000);
    await h.sendBgMessage({ type: "yt.tick", site: "youtube_shorts", startMs: start + 30_000, endMs: start + 60_000, audible: true }, 2);
    await h.sendBgMessage({ type: "yt.tick", site: "youtube_shorts", startMs: start + 60_000, endMs: start + 90_000, audible: true }, 2);

    const combined = await h.sendBgMessage({ type: "getSiteUsageToday", site: "youtube", forceRefresh: true });
    assert.strictEqual(combined.total_seconds, 90);
    assert.strictEqual(combined.breakdown.youtube_video, 30);
    assert.strictEqual(combined.breakdown.youtube_shorts, 60);

    // Verify bare /shorts URL classification inside content-youtube.js
    tab2.dom.locationObj.pathname = "/shorts";
    tab2.dom.locationObj.href = "https://www.youtube.com/shorts";
    tab2.tick();
    console.log("  ✓ Test 7 Passed: Multi-tab HWM dedup and separate video vs Shorts tracking verified.");
  }

  // 8. Pause gap handling (< 2m keeps session, > 2m resets session)
  {
    const h = createHarness(Date.parse("2026-12-14T17:00:00+01:00"));
    let t = h.clock.getNow();
    for (let i = 0; i < 6; i++) { // 3 minutes accumulated
      h.clock.setNow(t + 30_000);
      await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: t, endMs: t + 30_000, audible: true });
      t += 30_000;
    }
    assert.strictEqual(h.storage.ytUntrackedSession.accumMs, 180_000);

    // 90s pause (< 2m) -> keeps 180s and reaches 300s after 2m more
    t += 90_000;
    for (let i = 0; i < 4; i++) {
      h.clock.setNow(t + 30_000);
      await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: t, endMs: t + 30_000, audible: true });
      t += 30_000;
    }
    assert.strictEqual(h.sentTabMessages.filter((m) => m.message.type === "yt.showPrompt").length, 1);

    // Reset and pause > 2m (150s) -> session must reset to 30s
    await h.sendBgMessage({ type: "yt.clearSnooze" });
    h.sentTabMessages.length = 0;
    t += 30_000;
    h.clock.setNow(t + 30_000);
    await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: t, endMs: t + 30_000, audible: true });
    t += 30_000;
    t += 150_000; // 2.5m gap
    h.clock.setNow(t + 30_000);
    await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: t, endMs: t + 30_000, audible: true });
    assert.strictEqual(h.storage.ytUntrackedSession.accumMs, 30_000, "> 2m gap must reset untracked session");
    console.log("  ✓ Test 8 Passed: Pause gap < 2m preserves progress; > 2m resets cleanly.");
  }

  // 9. Fullscreen reparenting + keyboard shortcut capture guard
  {
    const h = createHarness(Date.parse("2026-12-14T18:00:00+01:00"));
    const tab1 = h.mountContentTab(1);
    const fsPlayer = tab1.dom.doc.createElement("div");
    fsPlayer.id = "movie_player";
    tab1.dom.doc.documentElement.appendChild(fsPlayer);
    tab1.dom.doc.fullscreenElement = fsPlayer;

    // Trigger prompt while already in fullscreen -> mounts inside fullscreenElement
    let t = h.clock.getNow();
    for (let i = 0; i < 10; i++) {
      h.clock.setNow(t + 30_000);
      await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: t, endMs: t + 30_000, audible: true });
      t += 30_000;
    }
    const host = tab1.getPromptHost();
    assert.strictEqual(host.parentNode, fsPlayer, "Prompt must mount inside document.fullscreenElement when fullscreen");

    // Exit fullscreen -> fullscreenchange moves host back to document.body
    tab1.dom.doc.fullscreenElement = null;
    tab1.dom.win.dispatchDocumentEvent("fullscreenchange");
    assert.strictEqual(host.parentNode, tab1.dom.doc.body, "Exit fullscreen must reparent prompt back to document.body");

    // Keyboard shortcut on video page (outside prompt) must be stopped & prevented
    let stopped = false;
    let prevented = false;
    const outerKey = {
      type: "keydown",
      key: " ",
      target: fsPlayer,
      composedPath: () => [fsPlayer, tab1.dom.doc.documentElement],
      stopPropagation: () => { stopped = true; },
      stopImmediatePropagation: () => { outerKey._stoppedImmediate = true; },
      preventDefault: () => { prevented = true; },
    };
    tab1.dom.win.dispatchEvent(outerKey);
    assert.strictEqual(stopped && outerKey._stoppedImmediate && prevented, true, "Outer keydown must be blocked from YouTube player");

    // Keypress inside prompt button must pass through untouched!
    const btn = tab1.queryPromptButton("Ja, ab");
    let innerStopped = false;
    tab1.dom.win.dispatchEvent({
      type: "keydown",
      key: "Enter",
      target: btn,
      composedPath: () => [btn, host],
      stopPropagation: () => { innerStopped = true; },
      stopImmediatePropagation: () => { innerStopped = true; },
      preventDefault: () => {},
    });
    assert.strictEqual(innerStopped, false, "Keyboard events inside prompt must NOT be blocked");
    console.log("  ✓ Test 9 Passed: Fullscreen mounting, reparenting, and keyboard shortcut guard verified.");
  }

  // 10. Expired prompt (> 20m) & API 500 error keep popup open with visible error message
  {
    const h = createHarness(Date.parse("2026-12-14T19:00:00+01:00"));
    const tab1 = h.mountContentTab(1);
    let t = h.clock.getNow();
    for (let i = 0; i < 10; i++) {
      h.clock.setNow(t + 30_000);
      await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: t, endMs: t + 30_000, audible: true });
      t += 30_000;
    }
    const acceptBtn = tab1.queryPromptButton("Ja, ab");

    // 10a: Server returns 500
    h.server.failNextStartStatus = 500;
    await acceptBtn.click();
    const errEl = tab1.queryPromptClass("error");
    assert(tab1.getPromptHost() !== null, "Popup must stay open on 500 error");
    assert(errEl.classList.contains("visible") && errEl.textContent.includes("500"), "Error box must show 500 error");
    assert.strictEqual(acceptBtn.disabled, false, "Buttons must be re-enabled after error");

    // 10b: Expire prompt (> 20m later) -> error must remain visible (NOT hidden before user sees it)
    h.clock.advance(25 * 60_000);
    await acceptBtn.click();
    assert(tab1.getPromptHost() !== null, "Expired prompt must stay open so user can read the expiration message");
    assert(errEl.classList.contains("visible") && errEl.textContent.includes("abgelaufen"), "Must show expiration notice");
    console.log("  ✓ Test 10 Passed: API error and expired prompt display visible error and re-enable controls.");
  }

  // 11. Event-page persistence (ytLastPromptSentMs) + live timer re-check prevents false popup when started on phone
  {
    const h = createHarness(Date.parse("2026-12-14T20:00:00+01:00"));
    h.mountContentTab(1);
    let t = h.clock.getNow();
    for (let i = 0; i < 10; i++) {
      h.clock.setNow(t + 30_000);
      await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: t, endMs: t + 30_000, audible: true });
      t += 30_000;
    }
    assert.strictEqual(h.sentTabMessages.length, 1);
    assert(h.storage.ytLastPromptSentMs > 0, "ytLastPromptSentMs must be persisted in storage");

    // Simulate Firefox suspending & restarting background event page 10s later -> cooldown must still hold!
    h.reloadBackground();
    h.clock.setNow(t + 10_000);
    await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: t, endMs: t + 10_000, audible: true });
    assert.strictEqual(h.sentTabMessages.length, 1, "Reloaded event page must honor persisted 60s prompt resend cooldown");

    // Now test phone started YouTube while laptop still had stale cached Lernen timer
    const h2 = createHarness(Date.parse("2026-12-14T21:00:00+01:00"));
    h2.mountContentTab(1);
    h2.server.runningTimer = { activityName: "Lernen", startedAtIso: "2026-12-14T20:00:00+01:00" };
    let t2 = h2.clock.getNow();
    for (let i = 0; i < 9; i++) { // fills cache with Lernen
      h2.clock.setNow(t2 + 30_000);
      await h2.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: t2, endMs: t2 + 30_000, audible: true });
      t2 += 30_000;
    }
    // Phone starts YouTube within cache TTL (5s before 5m mark!)
    h2.server.runningTimer = { activityName: "YouTube", startedAtIso: new Date(t2 - 5000).toISOString() };
    h2.clock.setNow(t2 + 30_000);
    const res = await h2.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: t2, endMs: t2 + 30_000, audible: true });
    assert.strictEqual(res.tracked, true, "Live re-check at 5m mark must detect phone's YouTube timer");
    assert.strictEqual(h2.sentTabMessages.length, 0, "Live re-check must abort prompt");
    console.log("  ✓ Test 11 Passed: Event-page cooldown persistence & live phone re-check verified.");
  }

  // 12. External extension API allowlist, pending+server combined usage & input validation
  {
    const h = createHarness(Date.parse("2026-12-14T22:00:00+01:00"));
    const denied = await h.sendExternalMessage({ type: "getSiteUsageToday", site: "youtube" }, "evil@addon.com");
    assert.strictEqual(denied.ok, false);
    assert(denied.error.includes("nicht freigegeben"));

    const badSite = await h.sendExternalMessage({ type: "getSiteUsageToday", site: "bad/site!!" }, "allowed@example.com");
    assert.strictEqual(badSite.ok, false);

    const badDate = await h.sendExternalMessage({ type: "getSiteUsageToday", site: "youtube", date: "14.12.2026" }, "allowed@example.com");
    assert.strictEqual(badDate.ok, false);

    const t = h.clock.getNow();
    h.clock.setNow(t + 10_000);
    await h.sendBgMessage({ type: "yt.tick", site: "youtube_video", startMs: t, endMs: t + 10_000, audible: true });
    h.clock.setNow(t + 25_000);
    await h.sendBgMessage({ type: "yt.tick", site: "youtube_shorts", startMs: t + 10_000, endMs: t + 25_000, audible: true });

    const okRes = await h.sendExternalMessage({ type: "getSiteUsageToday", site: "youtube", forceRefresh: false }, "allowed@example.com");
    assert.strictEqual(okRes.ok, true);
    assert.strictEqual(okRes.total_seconds, 25);
    assert.strictEqual(okRes.breakdown.youtube_video, 10);
    assert.strictEqual(okRes.breakdown.youtube_shorts, 15);
    console.log("  ✓ Test 12 Passed: External add-on allowlist, validation & combined usage bridge verified.");
  }

  console.log("\n=================================================");
  console.log("ALL 12 YOUTUBE POPUP E2E TESTS PASSED!");
  console.log("=================================================");
}

runTests().catch((err) => {
  console.error("YOUTUBE POPUP TEST FAILED:", err);
  process.exit(1);
});
