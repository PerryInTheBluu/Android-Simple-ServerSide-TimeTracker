const DEFAULT_SERVER_URL = "https://time.ts.piusdischinger.com";

const PALETTE = [
  "#EF5350", "#EC407A", "#AB47BC", "#7E57C2", "#5C6BC0",
  "#42A5F5", "#29B6F6", "#26C6DA", "#26A69A", "#66BB6A",
  "#9CCC65", "#D4E157", "#FFEE58", "#FFCA28", "#FFA726",
  "#FF7043", "#8D6E63", "#78909C", "#546E7A",
];

let state = {
  serverUrl: DEFAULT_SERVER_URL,
  apiToken: "",
  activities: [],
  categories: [],
  tags: [],
  todayEntries: [],
  todayEntriesDayKey: null,
  current: null,
  offsetMinutes: 0,
  pendingTagActId: null,
  selectedTagIds: new Set(),
  activeTab: "main",
  lastWheelSwitchAt: 0,
};

let clockInterval = null;
let liveMetaState = null;

function el(id) {
  return document.getElementById(id);
}

function activityColor(act) {
  if (!act) return "#78909C";
  if (act.color && /^#[0-9a-fA-F]{6}$/.test(act.color)) return act.color;
  if (typeof act.color_id === "number" && act.color_id >= 0 && act.color_id < PALETTE.length) {
    return PALETTE[act.color_id];
  }
  return "#78909C";
}

function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h, m, sec].map((n) => String(n).padStart(2, "0")).join(":");
}

function showError(msg) {
  const banner = el("errorBanner");
  if (!msg) {
    banner.textContent = "";
    banner.classList.add("hidden");
    return;
  }
  banner.textContent = msg;
  banner.classList.remove("hidden");
}

function normalizeBaseUrl(raw) {
  return (raw || DEFAULT_SERVER_URL)
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/api$/, "");
}

async function apiFetch(path, options = {}) {
  const baseUrl = normalizeBaseUrl(state.serverUrl);
  const url = `${baseUrl}${path}`;
  const headers = Object.assign({}, options.headers || {});
  if (state.apiToken) {
    headers.Authorization = `Bearer ${state.apiToken}`;
  }
  const res = await fetch(url, Object.assign({}, options, { headers }));
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status} (${url}) ${text || res.statusText}`);
  }
  return res.json();
}

function getLocalDayBounds(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = d.getMonth();
  const day = d.getDate();
  const dayStartMs = new Date(y, m, day, 0, 0, 0, 0).getTime();
  const dayEndMs = new Date(y, m, day + 1, 0, 0, 0, 0).getTime();
  const dayKey = `${y}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { dayStartMs, dayEndMs, dayKey };
}

async function fetchTodayEntries() {
  const { dayStartMs, dayEndMs, dayKey } = getLocalDayBounds();
  // Look back 24h so entries starting yesterday and crossing midnight are included.
  const fromIso = new Date(dayStartMs - 24 * 3600 * 1000).toISOString();
  const toIso = new Date(dayEndMs).toISOString();
  const entries = await apiFetch(
    `/api/time-entries?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`
  );
  state.todayEntries = Array.isArray(entries) ? entries : [];
  state.todayEntriesDayKey = dayKey;
  return state.todayEntries;
}

function updateClockTick() {
  if (!state.current || !state.current.running || !state.current.entry) return;
  const nowMs = Date.now();
  const startedAtMs = new Date(state.current.entry.started_at).getTime();
  const elapsed = Math.floor((nowMs - startedAtMs) / 1000);
  el("runningClock").textContent = formatDuration(elapsed);

  if (liveMetaState) {
    if (nowMs >= liveMetaState.dayEndMs) {
      if (!liveMetaState.rolloverPending) {
        liveMetaState.rolloverPending = true;
        fetchTodayEntries().then(() => renderCurrent()).catch(() => {
          renderCurrent();
        });
      }
      return;
    }
    const runningTodayMs = Math.max(
      0,
      Math.min(nowMs, liveMetaState.dayEndMs) - Math.max(liveMetaState.startedAtMs, liveMetaState.dayStartMs)
    );
    liveMetaState.activityValueEl.textContent = formatShortMinutes(
      (liveMetaState.baseActivityMs + runningTodayMs) / 1000
    );
    for (const item of liveMetaState.tagItems) {
      item.valueEl.textContent = formatShortMinutes((item.baseMs + runningTodayMs) / 1000);
    }
  }
}

function renderCurrent() {
  const running = Boolean(state.current && state.current.running && state.current.entry);
  el("brandDot").classList.toggle("active", running);
  el("runningView").classList.toggle("hidden", !running);
  el("idleView").classList.toggle("hidden", running);

  if (clockInterval) {
    clearInterval(clockInterval);
    clockInterval = null;
  }
  liveMetaState = null;

  const metaEl = el("runningMeta");
  metaEl.textContent = "";

  if (!running) return;

  const entry = state.current.entry;
  const act = entry.activity || state.activities.find((a) => a.id === entry.activity_id);
  const name = (act && act.name) || state.current.activity || "Aktivität";
  el("runningName").textContent = name;

  const nowMs = Date.now();
  const { dayStartMs, dayEndMs } = getLocalDayBounds(nowMs);
  const stats = computeTodayBaseStats(entry, dayStartMs, dayEndMs, nowMs);

  const actSpan = document.createElement("span");
  actSpan.className = "metaStat";
  const actLabel = document.createElement("span");
  actLabel.textContent = stats.activeTags.length > 0 ? "Aktivität heute:" : "Heute:";
  const actValueEl = document.createElement("span");
  actValueEl.className = "metaStatValue";
  actSpan.append(actLabel, actValueEl);
  metaEl.appendChild(actSpan);

  const tagItems = [];
  for (const tag of stats.activeTags) {
    const badge = document.createElement("span");
    badge.className = "metaTagBadge";

    const dot = document.createElement("span");
    dot.className = "metaTagDot";
    dot.style.background = tag.color;

    const label = document.createElement("span");
    label.textContent = `${tag.name} heute:`;

    const valueEl = document.createElement("span");
    valueEl.className = "metaStatValue";

    badge.append(dot, label, valueEl);
    metaEl.appendChild(badge);
    tagItems.push({
      key: tag.key,
      baseMs: stats.baseTagMs[tag.key] || 0,
      valueEl,
    });
  }

  if (entry.comment) {
    const commentEl = document.createElement("span");
    commentEl.className = "metaComment";
    commentEl.textContent = `· ${entry.comment}`;
    metaEl.appendChild(commentEl);
  }

  const startedAtMs = new Date(entry.started_at).getTime();
  liveMetaState = {
    dayStartMs,
    dayEndMs,
    startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : nowMs,
    baseActivityMs: stats.baseActivityMs,
    activityValueEl: actValueEl,
    tagItems,
    rolloverPending: false,
  };

  updateClockTick();
  clockInterval = setInterval(updateClockTick, 1000);
}

function parseActivityCategoryIds(act) {
  if (!act || !act.category || typeof act.category !== "string") return [];
  const trimmed = act.category.trim();
  if (!trimmed.startsWith("[")) return [];
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch (e) {
    return [];
  }
}

function getUniCategoryIds() {
  const ids = new Set();
  for (const cat of state.categories || []) {
    if (cat && typeof cat.name === "string" && cat.name.trim().toLowerCase() === "uni" && cat.id) {
      ids.add(cat.id);
    }
  }
  return ids;
}

function isUniActivity(act, uniCatIds) {
  if (!act) return false;
  const set = uniCatIds || getUniCategoryIds();
  if (!set.size) return false;
  return parseActivityCategoryIds(act).some((cid) => set.has(cid));
}

function getTabLists() {
  const sorted = [...(state.activities || [])]
    .filter((a) => !a.archived)
    .sort((a, b) => ((a.sort_order ?? 0) - (b.sort_order ?? 0)) || a.name.localeCompare(b.name));
  const uniCatIds = getUniCategoryIds();
  const main = [];
  const uni = [];
  for (const act of sorted) {
    if (isUniActivity(act, uniCatIds)) uni.push(act);
    else main.push(act);
  }
  return { main, uni };
}

function setActiveTab(tab, persist = true) {
  state.activeTab = tab === "uni" ? "uni" : "main";
  if (persist) {
    browser.storage.local.set({ popupActiveTab: state.activeTab }).catch(() => {});
  }
  renderTiles();
}

function renderTiles() {
  const grid = el("tilesGrid");
  const tabsBar = el("tileTabsBar");
  grid.textContent = "";

  if (!state.apiToken) {
    tabsBar.classList.add("hidden");
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.textContent = "Bitte oben über ⚙ anmelden oder Token speichern.";
    grid.appendChild(empty);
    return;
  }

  const lists = getTabLists();
  const hasUni = lists.uni.length > 0;
  const effectiveTab = hasUni && state.activeTab === "uni" ? "uni" : "main";

  const runningActId = state.current && state.current.running && state.current.entry
    ? state.current.entry.activity_id
    : null;
  const runningAct = runningActId ? (state.activities || []).find((a) => a.id === runningActId) : null;
  const runningIsUni = runningAct ? isUniActivity(runningAct) : false;

  tabsBar.classList.toggle("hidden", !hasUni);
  el("tabMainBtn").classList.toggle("active", effectiveTab === "main");
  el("tabUniBtn").classList.toggle("active", effectiveTab === "uni");
  el("tabMainDot").classList.toggle("hidden", !(runningActId && !runningIsUni));
  el("tabUniDot").classList.toggle("hidden", !(runningActId && runningIsUni));

  const activeList = effectiveTab === "uni" ? lists.uni : lists.main;

  if (!activeList.length) {
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.textContent = "Keine aktiven Aktivitäten gefunden.";
    grid.appendChild(empty);
    return;
  }

  for (const act of activeList) {
    const isRunning = runningActId === act.id;
    const btn = document.createElement("button");
    btn.className = `tile${isRunning ? " active" : ""}`;
    btn.style.borderLeftColor = activityColor(act);
    btn.title = isRunning ? "Klick zum Stoppen" : `Starten: ${act.name}`;

    const nameEl = document.createElement("div");
    nameEl.className = "tileName";
    nameEl.textContent = act.name;

    const subEl = document.createElement("div");
    subEl.className = "tileSub";
    subEl.textContent = isRunning ? "● Läuft (Stopp)" : "Starten";

    btn.appendChild(nameEl);
    btn.appendChild(subEl);
    btn.addEventListener("click", () => handleTileClick(act.id, isRunning));
    grid.appendChild(btn);
  }
}

async function fetchCurrentTimerWithFallback() {
  try {
    return await apiFetch("/api/timer/current");
  } catch (e) {
    if (!String(e.message).startsWith("404 ")) throw e;
    const entries = await apiFetch("/api/time-entries");
    const running = (entries || []).find((x) => !x.ended_at && !x.deleted_at);
    return running ? { running: true, entry: running } : { running: false, entry: null };
  }
}

function parseEntryTagIds(rawTags) {
  if (!rawTags || typeof rawTags !== "string") return [];
  const trimmed = rawTags.trim();
  if (!trimmed.startsWith("[")) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((x) => (x && typeof x.id === "string" ? x.id : null)).filter(Boolean);
  } catch (e) {
    return [];
  }
}

function encodeTagIdsForSync(tagIds) {
  const clean = (tagIds || []).map((id) => String(id || "").trim()).filter(Boolean);
  if (!clean.length) return "";
  return JSON.stringify(clean.map((id) => ({ id, value: null })));
}

function extractEntryTags(entry) {
  if (!entry || !entry.tags || typeof entry.tags !== "string") return [];
  const trimmed = entry.tags.trim();
  if (!trimmed) return [];

  const byId = {};
  const byNameLower = {};
  for (const t of state.tags || []) {
    if (!t || !t.id) continue;
    byId[t.id] = t;
    if (t.name) {
      byNameLower[String(t.name).trim().toLowerCase()] = t;
    }
  }

  const out = [];
  const seen = new Set();
  const ids = parseEntryTagIds(trimmed);
  if (ids.length) {
    for (const id of ids) {
      const tag = byId[id];
      if (!tag) continue;
      const key = `id:${tag.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, name: tag.name, color: activityColor(tag) });
    }
    return out;
  }

  const tokens = trimmed.split(",").map((s) => s.trim()).filter(Boolean);
  for (const token of tokens) {
    const matched = byNameLower[token.toLowerCase()];
    if (matched) {
      const key = `id:${matched.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, name: matched.name, color: activityColor(matched) });
    } else {
      const key = `name:${token.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, name: token, color: "#78909C" });
    }
  }
  return out;
}

function computeTodayBaseStats(currentEntry, dayStartMs, dayEndMs, nowMs) {
  const activeTags = extractEntryTags(currentEntry);
  const activeTagKeySet = new Set(activeTags.map((t) => t.key));
  const baseTagMs = {};
  for (const key of activeTagKeySet) {
    baseTagMs[key] = 0;
  }

  let baseActivityMs = 0;
  for (const e of state.todayEntries || []) {
    if (!e || e.deleted_at) continue;
    if (currentEntry && e.id && currentEntry.id && e.id === currentEntry.id) continue;

    const startMs = Date.parse(e.started_at);
    if (!Number.isFinite(startMs)) continue;

    let endMs;
    if (e.ended_at) {
      endMs = Date.parse(e.ended_at);
    } else if (Number.isFinite(Number(e.duration_seconds)) && Number(e.duration_seconds) > 0) {
      endMs = startMs + Number(e.duration_seconds) * 1000;
    } else {
      endMs = nowMs;
    }
    if (!Number.isFinite(endMs) || endMs <= startMs) continue;

    const cStart = Math.max(startMs, dayStartMs);
    const cEnd = Math.min(endMs, dayEndMs);
    if (cEnd <= cStart) continue;

    const sliceMs = cEnd - cStart;
    if (currentEntry && e.activity_id === currentEntry.activity_id) {
      baseActivityMs += sliceMs;
    }
    if (activeTagKeySet.size > 0) {
      const entryTags = extractEntryTags(e);
      for (const t of entryTags) {
        if (activeTagKeySet.has(t.key)) {
          baseTagMs[t.key] = (baseTagMs[t.key] || 0) + sliceMs;
        }
      }
    }
  }

  return { baseActivityMs, activeTags, baseTagMs };
}

function getPromptTagsForActivity(act) {
  if (!act || !Array.isArray(state.tags) || !state.tags.length) return [];
  const activeTags = state.tags
    .filter((t) => !t.archived)
    .sort((a, b) => ((a.sort_order ?? 0) - (b.sort_order ?? 0)) || String(a.name || "").localeCompare(String(b.name || "")));
  if (!activeTags.length) return [];

  const specific = activeTags.filter((t) => {
    const explicit = Array.isArray(t.activity_ids) && t.activity_ids.includes(act.id);
    const used = Array.isArray(t.used_activity_ids) && t.used_activity_ids.includes(act.id);
    return explicit || used;
  });
  if (specific.length > 0) return specific;

  const nameLower = String(act.name || "").trim().toLowerCase();
  if (nameLower === "lernen" || nameLower.includes("lern") || nameLower === "studium") {
    return activeTags;
  }
  return [];
}

function closeTagPicker() {
  state.pendingTagActId = null;
  state.selectedTagIds = new Set();
  el("tagPickerPanel").classList.add("hidden");
}

function renderTagPickerChips(tags) {
  const box = el("tagPickerChips");
  box.textContent = "";
  for (const tag of tags) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `tagChip${state.selectedTagIds.has(tag.id) ? " selected" : ""}`;

    const dot = document.createElement("span");
    dot.className = "tagChipDot";
    dot.style.background = activityColor(tag);

    const label = document.createElement("span");
    label.textContent = tag.name;

    btn.append(dot, label);
    btn.addEventListener("click", () => {
      if (state.selectedTagIds.has(tag.id)) state.selectedTagIds.delete(tag.id);
      else state.selectedTagIds.add(tag.id);
      renderTagPickerChips(tags);
    });
    btn.addEventListener("dblclick", () => {
      const actId = state.pendingTagActId;
      closeTagPicker();
      if (actId) startActivityWithTags(actId, [tag.id]);
    });
    box.appendChild(btn);
  }
}

function openTagPicker(act, tags) {
  state.pendingTagActId = act.id;
  state.selectedTagIds = new Set();
  el("tagPickerTitle").textContent = `${act.name}: Welcher Tag?`;
  renderTagPickerChips(tags);
  el("tagPickerPanel").classList.remove("hidden");
}

async function handleTileClick(activityId, isRunning) {
  showError("");
  if (isRunning) {
    closeTagPicker();
    await stopTimer();
    return;
  }
  const act = state.activities.find((a) => a.id === activityId);
  const promptTags = getPromptTagsForActivity(act);
  if (promptTags.length > 0) {
    openTagPicker(act, promptTags);
    return;
  }
  await startActivityWithTags(activityId, []);
}

async function startActivityWithTags(activityId, tagIds = []) {
  showError("");
  try {
    const comment = el("commentInput").value.trim();
    const startedAt = state.offsetMinutes > 0
      ? new Date(Date.now() - state.offsetMinutes * 60000).toISOString()
      : new Date().toISOString();
    const tagsJson = encodeTagIdsForSync(tagIds);
    const payload = { activity_id: activityId };
    if (comment) payload.comment = comment;
    if (tagsJson) payload.tags = tagsJson;
    if (tagIds.length) payload.tag_ids = tagIds;
    if (state.offsetMinutes > 0) payload.started_at = startedAt;
    try {
      state.current = await apiFetch("/api/timer/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      if (!String(e.message).startsWith("404 ")) throw e;
      await stopTimer(true);
      const act = state.activities.find((a) => a.id === activityId);
      const created = await apiFetch("/api/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          activity_id: activityId,
          parent_activity_ids: (act && act.parent_activity_id) || "",
          started_at: startedAt,
          ended_at: null,
          duration_seconds: 0,
          comment,
          tags: tagsJson,
        }),
      });
      state.current = { running: true, entry: created };
    }
    el("commentInput").value = "";
    setOffset(0);
    renderCurrent();
    renderTiles();
    browser.runtime.sendMessage({ type: "refreshBadge" }).catch(() => {});
    fetchTodayEntries().then(() => {
      if (state.current && state.current.running) renderCurrent();
    }).catch(() => {});
  } catch (e) {
    showError(`Start fehlgeschlagen: ${e.message}`);
  }
}

async function stopTimer(silent = false) {
  if (!silent) showError("");
  try {
    try {
      state.current = await apiFetch("/api/timer/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
    } catch (e) {
      if (!String(e.message).startsWith("404 ")) throw e;
      const cur = await fetchCurrentTimerWithFallback();
      if (cur && cur.running && cur.entry) {
        const entry = cur.entry;
        const now = new Date();
        const dur = Math.max(0, Math.floor((now.getTime() - new Date(entry.started_at).getTime()) / 1000));
        await apiFetch(`/api/time-entries/${encodeURIComponent(entry.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: entry.id,
            activity_id: entry.activity_id,
            parent_activity_ids: entry.parent_activity_ids || "",
            started_at: entry.started_at,
            ended_at: now.toISOString(),
            duration_seconds: dur,
            comment: entry.comment || "",
            tags: entry.tags || "",
            updated_at: now.toISOString(),
          }),
        });
      }
      state.current = { running: false, entry: null };
    }
    renderCurrent();
    renderTiles();
    browser.runtime.sendMessage({ type: "refreshBadge" }).catch(() => {});
    fetchTodayEntries().catch(() => {});
  } catch (e) {
    if (!silent) showError(`Stopp fehlgeschlagen: ${e.message}`);
  }
}

function formatShortMinutes(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

async function loadYoutubeUsage(forceRefresh = false) {
  const card = el("ytUsageCard");
  if (!state.apiToken) {
    card.classList.add("hidden");
    return;
  }
  try {
    const info = await browser.runtime.sendMessage({
      type: "yt.getPopupState",
      forceRefresh,
    });
    if (!info || !info.ok) return;
    if (info.deviceId && el("deviceIdInput")) {
      el("deviceIdInput").value = info.deviceId;
    }
    if (typeof info.externalAllowedIds === "string" && el("allowedAddonsInput")) {
      el("allowedAddonsInput").value = info.externalAllowedIds;
    }
    const usage = info.usage || {};
    const totalSec = Number(usage.total_seconds) || 0;
    const videoSec = Number(usage.breakdown && usage.breakdown.youtube_video) || 0;
    const shortsSec = Number(usage.breakdown && usage.breakdown.youtube_shorts) || 0;
    const text = shortsSec > 0
      ? `${formatShortMinutes(totalSec)} (Videos ${formatShortMinutes(videoSec)} · Shorts ${formatShortMinutes(shortsSec)})`
      : `${formatShortMinutes(totalSec)} (Shorts 0m)`;
    el("ytUsageText").textContent = text;
    card.classList.remove("hidden");

    const snoozeRow = el("ytSnoozeRow");
    const snoozeUntilMs = Number(info.snoozeUntilMs) || 0;
    if (snoozeUntilMs > Date.now()) {
      const untilStr = new Date(snoozeUntilMs).toLocaleTimeString("de-DE", {
        hour: "2-digit",
        minute: "2-digit",
      });
      el("ytSnoozeText").textContent = `YouTube-Rückfrage pausiert bis ${untilStr}`;
      snoozeRow.classList.remove("hidden");
    } else {
      snoozeRow.classList.add("hidden");
    }
  } catch (e) {
    // Non-fatal in popup
  }
}

async function saveDeviceId() {
  const raw = (el("deviceIdInput").value || "").trim();
  if (!raw) return;
  await browser.storage.local.set({ deviceId: raw });
  await loadYoutubeUsage(true);
}

async function saveAllowedAddons() {
  const raw = (el("allowedAddonsInput").value || "").trim();
  await browser.storage.local.set({ externalAllowedIds: raw });
  await loadYoutubeUsage(false);
}

async function clearYoutubeSnooze() {
  await browser.runtime.sendMessage({ type: "yt.clearSnooze" }).catch(() => {});
  await loadYoutubeUsage(false);
}

async function loadData() {
  showError("");
  if (!state.apiToken) {
    renderCurrent();
    renderTiles();
    el("ytUsageCard").classList.add("hidden");
    el("settingsPanel").classList.remove("hidden");
    return;
  }
  try {
    const [activities, current, tags, categories] = await Promise.all([
      apiFetch("/api/activities"),
      fetchCurrentTimerWithFallback(),
      apiFetch("/api/tags").catch(() => []),
      apiFetch("/api/categories").catch(() => []),
      fetchTodayEntries().catch(() => {}),
    ]);
    state.activities = Array.isArray(activities) ? activities : [];
    state.tags = Array.isArray(tags) ? tags : [];
    state.categories = Array.isArray(categories) ? categories : [];
    state.current = current;
    renderCurrent();
    renderTiles();
    loadYoutubeUsage(false);
    browser.runtime.sendMessage({ type: "refreshBadge" }).catch(() => {});
  } catch (e) {
    showError(`Verbindung fehlgeschlagen: ${e.message}`);
    renderCurrent();
    renderTiles();
  }
}

function setOffset(mins) {
  state.offsetMinutes = mins;
  const chips = el("offsetChips").querySelectorAll(".chip");
  for (const chip of chips) {
    chip.classList.toggle("active", Number(chip.dataset.offset) === mins);
  }
}

async function loginWithPassword() {
  showError("");
  const serverUrl = (el("serverUrlInput").value.trim() || DEFAULT_SERVER_URL).replace(/\/+$/, "");
  const username = el("usernameInput").value.trim();
  const password = el("passwordInput").value;
  if (!username || !password) {
    showError("Bitte Benutzername und Passwort eingeben.");
    return;
  }
  state.serverUrl = serverUrl;
  try {
    const data = await apiFetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    state.apiToken = data.access_token;
    el("tokenInput").value = state.apiToken;
    el("passwordInput").value = "";
    await browser.storage.local.set({ serverUrl: state.serverUrl, apiToken: state.apiToken });
    el("settingsPanel").classList.add("hidden");
    await loadData();
  } catch (e) {
    showError(`Anmeldung fehlgeschlagen: ${e.message}`);
  }
}

async function saveManualToken() {
  showError("");
  const serverUrl = (el("serverUrlInput").value.trim() || DEFAULT_SERVER_URL).replace(/\/+$/, "");
  const apiToken = el("tokenInput").value.trim();
  state.serverUrl = serverUrl;
  state.apiToken = apiToken;
  await browser.storage.local.set({ serverUrl, apiToken });
  if (apiToken) {
    el("settingsPanel").classList.add("hidden");
  }
  await loadData();
}

async function openDashboardTab() {
  const url = normalizeBaseUrl(state.serverUrl);
  try {
    await browser.tabs.create({ url });
    window.close();
  } catch (e) {
    window.open(url, "_blank");
  }
}

async function init() {
  try {
    if (browser.runtime && typeof browser.runtime.getPlatformInfo === "function") {
      const info = await browser.runtime.getPlatformInfo();
      if (info && info.os === "android") {
        try {
          await browser.browserAction.setPopup({ popup: "" });
          if (typeof browser.browserAction.disable === "function") {
            await browser.browserAction.disable();
          }
        } catch {}
        window.close();
        return;
      }
    }
  } catch {}

  const stored = await browser.storage.local.get(["serverUrl", "apiToken", "popupActiveTab"]);
  state.serverUrl = normalizeBaseUrl(stored.serverUrl);
  state.apiToken = (stored.apiToken || "").trim();
  state.activeTab = stored.popupActiveTab === "uni" ? "uni" : "main";

  el("serverUrlInput").value = state.serverUrl;
  el("tokenInput").value = state.apiToken;

  el("tabMainBtn").addEventListener("click", () => setActiveTab("main"));
  el("tabUniBtn").addEventListener("click", () => setActiveTab("uni"));

  const appRoot = document.querySelector(".app");
  if (appRoot) {
    appRoot.addEventListener("wheel", (ev) => {
      const lists = getTabLists();
      if (!lists.uni.length) return;
      if (!el("tagPickerPanel").classList.contains("hidden")) return;
      if (!el("settingsPanel").classList.contains("hidden")) return;

      const absY = Math.abs(ev.deltaY);
      const absX = Math.abs(ev.deltaX);
      const delta = absX > absY ? ev.deltaX : ev.deltaY;
      if (Math.abs(delta) < 4) return;

      const grid = el("tilesGrid");
      if (grid && grid.contains(ev.target) && absY >= absX && grid.scrollHeight > grid.clientHeight + 2) {
        if (ev.deltaY < 0 && grid.scrollTop > 1) return;
        if (ev.deltaY > 0 && grid.scrollTop + grid.clientHeight < grid.scrollHeight - 1) return;
      }

      ev.preventDefault();
      const now = Date.now();
      if (now - state.lastWheelSwitchAt < 180) return;
      state.lastWheelSwitchAt = now;

      const targetTab = delta > 0 ? "uni" : "main";
      if (targetTab !== state.activeTab) {
        setActiveTab(targetTab);
      }
    }, { passive: false });
  }

  el("openDashboardBtn").addEventListener("click", openDashboardTab);
  el("refreshBtn").addEventListener("click", loadData);
  el("settingsBtn").addEventListener("click", () => {
    el("settingsPanel").classList.toggle("hidden");
  });
  el("stopBtn").addEventListener("click", stopTimer);
  el("loginBtn").addEventListener("click", loginWithPassword);
  el("saveTokenBtn").addEventListener("click", saveManualToken);
  el("saveDeviceBtn").addEventListener("click", saveDeviceId);
  el("saveAllowedAddonsBtn").addEventListener("click", saveAllowedAddons);
  el("clearSnoozeBtn").addEventListener("click", clearYoutubeSnooze);
  el("tagPickerCancelBtn").addEventListener("click", closeTagPicker);
  el("tagPickerPanel").addEventListener("click", (ev) => {
    if (ev.target === el("tagPickerPanel")) closeTagPicker();
  });
  el("tagPickerSkipBtn").addEventListener("click", () => {
    const actId = state.pendingTagActId;
    closeTagPicker();
    if (actId) startActivityWithTags(actId, []);
  });
  el("tagPickerStartBtn").addEventListener("click", () => {
    const actId = state.pendingTagActId;
    const tagIds = Array.from(state.selectedTagIds);
    closeTagPicker();
    if (actId) startActivityWithTags(actId, tagIds);
  });

  const chips = el("offsetChips").querySelectorAll(".chip");
  for (const chip of chips) {
    chip.addEventListener("click", () => setOffset(Number(chip.dataset.offset) || 0));
  }

  await loadData();
}

init();
