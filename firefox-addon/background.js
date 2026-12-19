const DEFAULT_SERVER_URL = "https://time.ts.piusdischinger.com";
const DEFAULT_YT_ACTIVITY_NAME = "YouTube";
const DEFAULT_PROMPT_MINUTES = 5;
const SNOOZE_30_MS = 30 * 60 * 1000;
const SNOOZE_60_MS = 60 * 60 * 1000;
const SESSION_GAP_RESET_MS = 2 * 60 * 1000;
const TIMER_CACHE_TTL_MS = 20 * 1000;
const USAGE_CACHE_TTL_MS = 30 * 1000;
const FLUSH_INTERVAL_MS = 30 * 1000;
const PROMPT_RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_BACKDATE_ACCEPT_MS = 20 * 60 * 1000;
const EXTERNAL_REFRESH_COOLDOWN_MS = 10 * 1000;
const SITE_KEY_RE = /^[a-z0-9._-]{1,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

let opQueue = Promise.resolve();
let lastFlushAttemptMs = 0;
let lastPromptSentMs = 0;
let lastExternalRefreshMs = 0;
let cachedIsAndroid = null;

async function isAndroidPlatform() {
  if (cachedIsAndroid !== null) return cachedIsAndroid;
  try {
    if (browser.runtime && typeof browser.runtime.getPlatformInfo === "function") {
      const info = await browser.runtime.getPlatformInfo();
      cachedIsAndroid = Boolean(info && info.os === "android");
      return cachedIsAndroid;
    }
  } catch {}
  cachedIsAndroid = false;
  return cachedIsAndroid;
}

async function configurePlatformUi() {
  if (!(await isAndroidPlatform())) return false;
  try {
    if (browser.browserAction && typeof browser.browserAction.setPopup === "function") {
      await browser.browserAction.setPopup({ popup: "" });
    }
  } catch {}
  try {
    if (browser.browserAction && typeof browser.browserAction.disable === "function") {
      await browser.browserAction.disable();
    }
  } catch {}
  try {
    if (browser.browserAction && typeof browser.browserAction.setBadgeText === "function") {
      await browser.browserAction.setBadgeText({ text: "" });
    }
  } catch {}
  try {
    if (browser.browserAction && typeof browser.browserAction.setTitle === "function") {
      await browser.browserAction.setTitle({
        title: "Simple Time Tracker (Android: nur YouTube-Tracking)",
      });
    }
  } catch {}
  return true;
}

function enqueue(fn) {
  const next = opQueue.then(fn, fn);
  opQueue = next.catch(() => {});
  return next;
}

function normalizeBaseUrl(raw) {
  return (raw || DEFAULT_SERVER_URL)
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/api$/, "");
}

function formatLocalDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatLocalTimeHM(ms) {
  return new Date(ms).toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function splitIntervalByLocalDay(startMs, endMs) {
  const result = [];
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return result;
  }
  let cursor = startMs;
  while (cursor < endMs) {
    const curDate = new Date(cursor);
    const nextMidnight = new Date(
      curDate.getFullYear(),
      curDate.getMonth(),
      curDate.getDate() + 1,
      0, 0, 0, 0
    ).getTime();
    const sliceEnd = Math.min(endMs, nextMidnight);
    const ms = sliceEnd - cursor;
    if (ms > 0) {
      result.push({ date: formatLocalDate(curDate), ms });
    }
    cursor = sliceEnd;
  }
  return result;
}

function isYoutubeUrl(url) {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "youtube.com" || host.endsWith(".youtube.com");
  } catch (e) {
    return false;
  }
}

function isDashboardUrl(url, configuredBaseUrl) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const configured = new URL(normalizeBaseUrl(configuredBaseUrl));
    if (parsed.origin === configured.origin) return true;
    return parsed.origin === "https://time.ts.piusdischinger.com" || parsed.origin === "http://192.168.0.15";
  } catch (e) {
    return false;
  }
}

function isYoutubeActivity(currentTimer, configuredName) {
  if (!currentTimer || !currentTimer.running || !currentTimer.entry) {
    return false;
  }
  const target = (configuredName || DEFAULT_YT_ACTIVITY_NAME).trim().toLowerCase();
  const entry = currentTimer.entry;
  const actName = (
    (entry.activity && entry.activity.name) ||
    currentTimer.activity ||
    ""
  ).trim().toLowerCase();
  if (!actName) return false;
  return actName === target || actName.includes(target) || (target === "youtube" && (actName === "yt" || /\byt\b/.test(actName)));
}

function getCurrentActivityName(currentTimer) {
  if (!currentTimer || !currentTimer.running || !currentTimer.entry) {
    return null;
  }
  return (
    (currentTimer.entry.activity && currentTimer.entry.activity.name) ||
    currentTimer.activity ||
    null
  );
}

async function getConfig() {
  const cfg = await browser.storage.local.get([
    "serverUrl",
    "apiToken",
    "deviceId",
    "ytActivityName",
    "ytPromptMinutes",
    "externalAllowedIds",
  ]);
  let deviceId = (cfg.deviceId || "").trim();
  if (!deviceId) {
    const rand = Math.random().toString(36).slice(2, 10);
    deviceId = `firefox-${rand}`;
    await browser.storage.local.set({ deviceId });
  }
  const externalAllowedIds = String(cfg.externalAllowedIds || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    baseUrl: normalizeBaseUrl(cfg.serverUrl),
    token: (cfg.apiToken || "").trim(),
    deviceId,
    ytActivityName: (cfg.ytActivityName || DEFAULT_YT_ACTIVITY_NAME).trim() || DEFAULT_YT_ACTIVITY_NAME,
    ytPromptMinutes: Math.max(1, Number(cfg.ytPromptMinutes) || DEFAULT_PROMPT_MINUTES),
    externalAllowedIds,
  };
}

async function apiRequest(path, options = {}) {
  const cfg = await getConfig();
  if (!cfg.token) {
    throw new Error("Nicht angemeldet (kein API-Token gespeichert)");
  }
  const url = `${cfg.baseUrl}${path}`;
  const headers = Object.assign({}, options.headers || {}, {
    Authorization: `Bearer ${cfg.token}`,
  });
  const res = await fetch(url, Object.assign({}, options, { headers }));
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${res.status} ${text || res.statusText}`);
  }
  return res.json();
}

async function fetchCurrentTimer(forceRefresh = false) {
  const stored = await browser.storage.local.get(["ytCachedTimer"]);
  const cached = stored.ytCachedTimer;
  if (!forceRefresh && cached && cached.data && Date.now() - cached.fetchedAtMs < TIMER_CACHE_TTL_MS) {
    return cached.data;
  }
  const data = await apiRequest("/api/timer/current");
  await browser.storage.local.set({
    ytCachedTimer: { data, fetchedAtMs: Date.now() },
  });
  return data;
}

async function refreshBadge() {
  try {
    if (await configurePlatformUi()) return;
    const cfg = await getConfig();
    if (!cfg.token) {
      await browser.browserAction.setBadgeText({ text: "" });
      await browser.browserAction.setTitle({ title: "Simple Time Tracker - Nicht angemeldet" });
      return;
    }

    const data = await fetchCurrentTimer(true);
    if (data && data.running && data.entry) {
      const startedAt = new Date(data.entry.started_at).getTime();
      const mins = Math.max(0, Math.floor((Date.now() - startedAt) / 60000));
      const badge = mins >= 60 ? `${Math.floor(mins / 60)}h` : `${mins}m`;
      const actName = getCurrentActivityName(data) || "Timer";
      await browser.browserAction.setBadgeBackgroundColor({ color: "#4d8a35" });
      await browser.browserAction.setBadgeText({ text: badge });
      await browser.browserAction.setTitle({ title: `Läuft: ${actName} (${badge})` });
      if (isYoutubeActivity(data, cfg.ytActivityName)) {
        lastPromptSentMs = 0;
        await browser.storage.local.set({ ytUntrackedSession: null, ytLastPromptSentMs: 0 });
        await broadcastToYoutubeTabs({ type: "yt.hidePrompt" });
      }
    } else {
      await browser.browserAction.setBadgeText({ text: "" });
      await browser.browserAction.setTitle({ title: "Simple Time Tracker - Kein Timer aktiv" });
    }
  } catch (e) {
    // Keep last state on transient offline errors
  }
}

async function broadcastToYoutubeTabs(message) {
  try {
    const tabs = await browser.tabs.query({ url: "*://*.youtube.com/*" });
    for (const tab of tabs) {
      if (tab.id != null) {
        browser.tabs.sendMessage(tab.id, message).catch(() => {});
      }
    }
  } catch (e) {
    // Ignore if tabs query fails
  }
}

async function isWindowFocused(windowId) {
  if (windowId == null || !browser.windows || typeof browser.windows.get !== "function") {
    return true;
  }
  try {
    const win = await browser.windows.get(windowId);
    return Boolean(win && win.focused);
  } catch (e) {
    return true;
  }
}

async function flushPendingUsage(force = false) {
  const cfg = await getConfig();
  if (!cfg.token) return null;

  const now = Date.now();
  if (!force && now - lastFlushAttemptMs < FLUSH_INTERVAL_MS) {
    return null;
  }

  const stored = await browser.storage.local.get(["ytPendingMs"]);
  const pending = Object.assign({}, stored.ytPendingMs || {});
  const items = [];
  const consumedKeys = [];

  for (const [key, rawMs] of Object.entries(pending)) {
    const wholeSeconds = Math.floor((Number(rawMs) || 0) / 1000);
    if (wholeSeconds <= 0) continue;
    const sepIdx = key.indexOf("|");
    if (sepIdx <= 0) continue;
    const usageDate = key.slice(0, sepIdx);
    const site = key.slice(sepIdx + 1);
    const clamped = Math.min(3600, wholeSeconds);
    items.push({
      site,
      usage_date: usageDate,
      device_id: cfg.deviceId,
      delta_seconds: clamped,
    });
    consumedKeys.push({ key, seconds: clamped });
  }

  if (!items.length) {
    return null;
  }

  lastFlushAttemptMs = now;
  try {
    const res = await apiRequest("/api/site-usage/heartbeat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    });

    for (const c of consumedKeys) {
      const rem = (Number(pending[c.key]) || 0) - c.seconds * 1000;
      if (rem >= 100) {
        pending[c.key] = rem;
      } else {
        delete pending[c.key];
      }
    }

    const toSave = { ytPendingMs: pending };
    if (res && res.today && res.today.site === "youtube") {
      toSave.ytCachedUsage = {
        site: "youtube",
        date: res.today.date,
        data: res.today,
        fetchedAtMs: Date.now(),
      };
    }
    await browser.storage.local.set(toSave);
    return res;
  } catch (e) {
    // Keep pending deltas in local storage for retry once back online.
    return null;
  }
}

function getPendingSecondsFor(pendingMs, site, dateStr) {
  const pending = pendingMs || {};
  const breakdown = {};
  let total = 0;

  for (const [key, rawMs] of Object.entries(pending)) {
    const sepIdx = key.indexOf("|");
    if (sepIdx <= 0) continue;
    const d = key.slice(0, sepIdx);
    const s = key.slice(sepIdx + 1);
    if (d !== dateStr) continue;
    const matches =
      site === "*" ||
      s === site ||
      (site === "youtube" && (s === "youtube" || s === "youtube_video" || s === "youtube_shorts"));
    if (!matches) continue;
    const secs = Math.floor((Number(rawMs) || 0) / 1000);
    if (secs <= 0) continue;
    total += secs;
    breakdown[s] = (breakdown[s] || 0) + secs;
  }
  return { total, breakdown };
}

async function getSiteUsageTodayCombined(site = "youtube", dateOpt = null, forceRefresh = false) {
  const cfg = await getConfig();
  const targetSite = (site || "youtube").trim().toLowerCase();
  const dateStr = dateOpt || formatLocalDate(new Date());

  if (forceRefresh) {
    await flushPendingUsage(true);
  }

  const stored = await browser.storage.local.get(["ytCachedUsage", "ytPendingMs"]);
  let serverData = null;

  const cacheHit =
    !forceRefresh &&
    stored.ytCachedUsage &&
    stored.ytCachedUsage.site === targetSite &&
    stored.ytCachedUsage.date === dateStr &&
    Date.now() - stored.ytCachedUsage.fetchedAtMs < USAGE_CACHE_TTL_MS;

  if (cacheHit) {
    serverData = stored.ytCachedUsage.data;
  } else if (cfg.token) {
    try {
      const qs = `site=${encodeURIComponent(targetSite)}&date=${encodeURIComponent(dateStr)}`;
      serverData = await apiRequest(`/api/site-usage/today?${qs}`);
      if (targetSite === "youtube") {
        await browser.storage.local.set({
          ytCachedUsage: {
            site: targetSite,
            date: dateStr,
            data: serverData,
            fetchedAtMs: Date.now(),
          },
        });
      }
    } catch (e) {
      if (
        stored.ytCachedUsage &&
        stored.ytCachedUsage.site === targetSite &&
        stored.ytCachedUsage.date === dateStr
      ) {
        serverData = stored.ytCachedUsage.data;
      }
    }
  }

  const freshStored = await browser.storage.local.get(["ytPendingMs"]);
  const localPending = getPendingSecondsFor(freshStored.ytPendingMs, targetSite, dateStr);

  const baseBreakdown = Object.assign(
    targetSite === "youtube" ? { youtube_video: 0, youtube_shorts: 0 } : {},
    (serverData && serverData.breakdown) || {}
  );
  for (const [k, v] of Object.entries(localPending.breakdown)) {
    baseBreakdown[k] = (baseBreakdown[k] || 0) + v;
  }

  const baseByDevice = Object.assign({}, (serverData && serverData.by_device) || {});
  if (localPending.total > 0) {
    baseByDevice[cfg.deviceId] = (baseByDevice[cfg.deviceId] || 0) + localPending.total;
  }

  const totalSeconds = ((serverData && serverData.total_seconds) || 0) + localPending.total;
  return {
    ok: true,
    site: targetSite,
    date: dateStr,
    total_seconds: totalSeconds,
    total_minutes: Math.floor(totalSeconds / 60),
    breakdown: baseBreakdown,
    by_device: baseByDevice,
    pending_local_seconds: localPending.total,
    synced_at: (serverData && serverData.updated_at) || null,
  };
}

async function handleYoutubeTick(msg, sender) {
  const tab = sender && sender.tab;
  if (!tab || !isYoutubeUrl(tab.url || msg.url)) {
    return { ok: false, ignored: true };
  }

  // If audio is not playing in this tab, require the tab to be active in a focused window.
  const audible = Boolean(tab.audible || msg.audible);
  if (!audible) {
    if (!tab.active) return { ok: true, ignored: "inactive_tab" };
    const focused = await isWindowFocused(tab.windowId);
    if (!focused) return { ok: true, ignored: "unfocused_window" };
  }

  const startMs = Number(msg.startMs);
  const endMs = Number(msg.endMs);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { ok: false, ignored: "invalid_range" };
  }

  const site = msg.site === "youtube_shorts" ? "youtube_shorts" : "youtube_video";

  const stored = await browser.storage.local.get([
    "ytLastCountedEndMs",
    "ytPendingMs",
    "ytSnoozeUntilMs",
    "ytUntrackedSession",
    "ytLastPromptSentMs",
  ]);

  // High-water-mark deduplication across multiple YouTube tabs (inspired by tt4b).
  const lastCountedEndMs = Number(stored.ytLastCountedEndMs) || 0;
  const effectiveStart = Math.max(lastCountedEndMs, startMs);
  if (endMs <= effectiveStart) {
    return { ok: true, deduplicated: true };
  }
  const deltaMs = Math.min(30000, endMs - effectiveStart);
  const clampedStart = endMs - deltaMs;

  const pendingMs = Object.assign({}, stored.ytPendingMs || {});
  const slices = splitIntervalByLocalDay(clampedStart, endMs);
  for (const slice of slices) {
    const key = `${slice.date}|${site}`;
    pendingMs[key] = (Number(pendingMs[key]) || 0) + slice.ms;
  }

  await browser.storage.local.set({
    ytLastCountedEndMs: endMs,
    ytPendingMs: pendingMs,
  });

  // Flush to server periodically or once >= 30s accumulated.
  let totalPendingSec = 0;
  for (const rawMs of Object.values(pendingMs)) {
    totalPendingSec += Math.floor((Number(rawMs) || 0) / 1000);
  }
  if (totalPendingSec >= 30 || Date.now() - lastFlushAttemptMs >= FLUSH_INTERVAL_MS) {
    await flushPendingUsage(totalPendingSec >= 30);
  }

  // Evaluate 5-minute prompt state machine.
  const cfg = await getConfig();
  if (!cfg.token) {
    return { ok: true };
  }

  let currentTimer = null;
  try {
    currentTimer = await fetchCurrentTimer(false);
  } catch (e) {
    return { ok: true, offline: true };
  }

  if (isYoutubeActivity(currentTimer, cfg.ytActivityName)) {
    lastPromptSentMs = 0;
    if (stored.ytUntrackedSession || stored.ytLastPromptSentMs) {
      await browser.storage.local.set({ ytUntrackedSession: null, ytLastPromptSentMs: 0 });
    }
    return { ok: true, tracked: true };
  }

  const now = Date.now();
  const snoozeUntilMs = Number(stored.ytSnoozeUntilMs) || 0;
  if (now < snoozeUntilMs) {
    if (stored.ytUntrackedSession) {
      await browser.storage.local.set({ ytUntrackedSession: null });
    }
    return { ok: true, snoozedUntil: snoozeUntilMs };
  }

  let session = stored.ytUntrackedSession;
  if (!session || !session.startMs || clampedStart - (session.lastTickMs || 0) > SESSION_GAP_RESET_MS) {
    session = {
      startMs: clampedStart,
      accumMs: 0,
      lastTickMs: clampedStart,
    };
  }
  session.accumMs += deltaMs;
  session.lastTickMs = endMs;
  await browser.storage.local.set({ ytUntrackedSession: session });

  const effectiveLastPromptMs = Math.max(lastPromptSentMs, Number(stored.ytLastPromptSentMs) || 0);
  const thresholdMs = cfg.ytPromptMinutes * 60 * 1000;
  if (session.accumMs >= thresholdMs && now - effectiveLastPromptMs >= PROMPT_RESEND_COOLDOWN_MS) {
    // Re-check live server timer before prompting (in case user started YouTube on phone).
    try {
      currentTimer = await fetchCurrentTimer(true);
    } catch (e) {
      // Proceed with cached timer if refresh fails
    }
    if (isYoutubeActivity(currentTimer, cfg.ytActivityName)) {
      lastPromptSentMs = 0;
      await browser.storage.local.set({ ytUntrackedSession: null, ytLastPromptSentMs: 0 });
      return { ok: true, tracked: true };
    }

    const minAllowedStart = now - Math.max(thresholdMs * 2, 15 * 60 * 1000);
    const startedAtMs = Math.max(minAllowedStart, session.startMs);
    const todayUsage = await getSiteUsageTodayCombined("youtube", null, false);

    const payload = {
      startedAtIso: new Date(startedAtMs).toISOString(),
      startedAtLabel: formatLocalTimeHM(startedAtMs),
      elapsedMinutes: Math.max(1, Math.round(session.accumMs / 60000)),
      currentActivityName: getCurrentActivityName(currentTimer),
      site,
      todayTotalSeconds: todayUsage.total_seconds,
      todayShortsSeconds: (todayUsage.breakdown && todayUsage.breakdown.youtube_shorts) || 0,
    };

    if (tab.id != null) {
      try {
        await browser.tabs.sendMessage(tab.id, { type: "yt.showPrompt", payload });
        lastPromptSentMs = now;
        await browser.storage.local.set({ ytLastPromptSentMs: now });
      } catch (e) {
        // Tab was not ready or closed; allow immediate retry on next tick.
      }
    }
  }

  return { ok: true };
}

async function handlePromptAction(msg) {
  const cfg = await getConfig();
  const action = msg && msg.action;

  if (action === "accept") {
    const now = Date.now();
    const fallbackStart = now - cfg.ytPromptMinutes * 60 * 1000;
    const requestedMs = msg.startedAtIso ? Date.parse(msg.startedAtIso) : fallbackStart;
    if (!Number.isFinite(requestedMs) || requestedMs > now + 60 * 1000 || now - requestedMs > MAX_BACKDATE_ACCEPT_MS) {
      return {
        ok: false,
        error: "Die Rückfrage ist abgelaufen (> 20 Min alt). Bitte Timer manuell starten.",
      };
    }
    const startedAtIso = new Date(Math.min(now, requestedMs)).toISOString();
    const res = await apiRequest("/api/timer/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        activity_name: cfg.ytActivityName,
        started_at: startedAtIso,
      }),
    });
    lastPromptSentMs = 0;
    await browser.storage.local.set({
      ytUntrackedSession: null,
      ytSnoozeUntilMs: 0,
      ytLastPromptSentMs: 0,
      ytCachedTimer: { data: res, fetchedAtMs: Date.now() },
    });
    await broadcastToYoutubeTabs({ type: "yt.hidePrompt" });
    await refreshBadge();
    return { ok: true, timer: res };
  }

  if (action === "snooze30" || action === "snooze60") {
    const durationMs = action === "snooze60" ? SNOOZE_60_MS : SNOOZE_30_MS;
    const snoozeUntilMs = Date.now() + durationMs;
    lastPromptSentMs = 0;
    await browser.storage.local.set({
      ytSnoozeUntilMs: snoozeUntilMs,
      ytUntrackedSession: null,
      ytLastPromptSentMs: 0,
    });
    await broadcastToYoutubeTabs({ type: "yt.hidePrompt" });
    return { ok: true, snoozeUntilMs };
  }

  return { ok: false, error: "Unbekannte Aktion" };
}

async function handleExternalOrInternalQuery(msg, isExternal = false) {
  if (!msg || typeof msg !== "object") {
    return { ok: false, error: "Invalid message" };
  }
  if (msg.type === "getSiteUsageToday") {
    const site = String(msg.site || "youtube").trim().toLowerCase();
    if (!SITE_KEY_RE.test(site)) {
      return { ok: false, error: "Invalid site key" };
    }
    const dateOpt = msg.date ? String(msg.date).trim() : null;
    if (dateOpt && !DATE_RE.test(dateOpt)) {
      return { ok: false, error: "Date must be YYYY-MM-DD" };
    }
    let forceRefresh = Boolean(msg.forceRefresh);
    if (isExternal && forceRefresh) {
      const now = Date.now();
      if (now - lastExternalRefreshMs < EXTERNAL_REFRESH_COOLDOWN_MS) {
        forceRefresh = false;
      } else {
        lastExternalRefreshMs = now;
      }
    }
    return getSiteUsageTodayCombined(site, dateOpt, forceRefresh);
  }
  if (msg.type === "getSiteUsageSummary") {
    const site = String(msg.site || "youtube").trim().toLowerCase();
    if (!SITE_KEY_RE.test(site)) {
      return { ok: false, error: "Invalid site key" };
    }
    const params = new URLSearchParams({ site });
    if (msg.from) {
      const f = String(msg.from).trim();
      if (!DATE_RE.test(f)) return { ok: false, error: "Invalid 'from' date" };
      params.set("from", f);
    }
    if (msg.to) {
      const t = String(msg.to).trim();
      if (!DATE_RE.test(t)) return { ok: false, error: "Invalid 'to' date" };
      params.set("to", t);
    }
    const data = await apiRequest(`/api/site-usage/summary?${params.toString()}`);
    return Object.assign({ ok: true }, data);
  }
  if (!isExternal && msg.type === "getCurrentTimer") {
    const data = await fetchCurrentTimer(Boolean(msg.forceRefresh));
    return Object.assign({ ok: true }, data);
  }
  return { ok: false, error: `Unsupported message type: ${msg.type}` };
}

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (typeof changeInfo.audible === "boolean" && tab && isYoutubeUrl(tab.url)) {
    browser.tabs.sendMessage(tabId, {
      type: "yt.syncAudible",
      audible: changeInfo.audible,
    }).catch(() => {});
  }
});

browser.alarms.create("tt-badge-refresh", { periodInMinutes: 1 });
browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "tt-badge-refresh") {
    enqueue(async () => {
      await flushPendingUsage(false);
      await refreshBadge();
    });
  }
});

browser.runtime.onInstalled.addListener(() => {
  enqueue(async () => {
    await configurePlatformUi();
    await refreshBadge();
  });
});

browser.runtime.onStartup.addListener(() => {
  enqueue(async () => {
    await configurePlatformUi();
    await flushPendingUsage(true);
    await refreshBadge();
  });
});

enqueue(() => configurePlatformUi());

browser.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || typeof msg !== "object") return undefined;

  if (msg.type === "refreshBadge") {
    return enqueue(() => refreshBadge());
  }
  if (msg.type === "dashboard.closeTab") {
    return enqueue(async () => {
      const cfg = await getConfig();
      const tabs = await browser.tabs.query({});
      const targets = tabs.filter((tab) => {
        if (!tab.url || !isDashboardUrl(tab.url, cfg.baseUrl)) return false;
        try {
          return new URL(tab.url).searchParams.get("stt_autoclose") === "1";
        } catch { return false; }
      });
      await Promise.all(targets.map((tab) => browser.tabs.remove(tab.id).catch(() => {})));
      return { ok: true, closed: targets.length };
    });
  }
  if (msg.type === "yt.getTabState") {
    return Promise.resolve({
      audible: Boolean(sender && sender.tab && sender.tab.audible),
    });
  }
  if (msg.type === "yt.tick") {
    return enqueue(() => handleYoutubeTick(msg, sender));
  }
  if (msg.type === "yt.promptAction") {
    return enqueue(() => handlePromptAction(msg)).catch((e) => ({
      ok: false,
      error: String(e && e.message ? e.message : e),
    }));
  }
  if (msg.type === "yt.getPopupState") {
    return enqueue(async () => {
      const cfg = await getConfig();
      const stored = await browser.storage.local.get(["ytSnoozeUntilMs"]);
      const usage = await getSiteUsageTodayCombined("youtube", null, Boolean(msg.forceRefresh));
      return {
        ok: true,
        usage,
        snoozeUntilMs: Number(stored.ytSnoozeUntilMs) || 0,
        deviceId: cfg.deviceId,
        ytActivityName: cfg.ytActivityName,
        externalAllowedIds: cfg.externalAllowedIds.join(", "),
      };
    });
  }
  if (msg.type === "yt.clearSnooze") {
    return enqueue(async () => {
      lastPromptSentMs = 0;
      await browser.storage.local.set({
        ytSnoozeUntilMs: 0,
        ytUntrackedSession: null,
        ytLastPromptSentMs: 0,
      });
      return { ok: true };
    });
  }
  if (
    msg.type === "getSiteUsageToday" ||
    msg.type === "getSiteUsageSummary" ||
    msg.type === "getCurrentTimer"
  ) {
    return enqueue(() => handleExternalOrInternalQuery(msg)).catch((e) => ({
      ok: false,
      error: String(e && e.message ? e.message : e),
    }));
  }
  return undefined;
});

// Allowlisted extension-to-extension bridge for other Firefox add-ons (site usage only).
browser.runtime.onMessageExternal.addListener((msg, sender) => {
  return enqueue(async () => {
    const senderId = sender && typeof sender.id === "string" ? sender.id.trim() : "";
    const cfg = await getConfig();
    const allowed = cfg.externalAllowedIds.includes("*") || (senderId && cfg.externalAllowedIds.includes(senderId));
    if (!allowed) {
      return {
        ok: false,
        error: `Add-on '${senderId || "unknown"}' ist nicht freigegeben. Bitte in den Simple-Time-Tracker-Einstellungen unter 'Erlaubte externe Add-on-IDs' eintragen.`,
      };
    }
    return handleExternalOrInternalQuery(msg, true);
  }).catch((e) => ({
    ok: false,
    error: String(e && e.message ? e.message : e),
  }));
});
