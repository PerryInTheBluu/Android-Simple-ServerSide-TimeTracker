const DEFAULT_SERVER_URL = "https://time.ts.piusdischinger.com";

const DEFAULT_POPUP_W = 520;
const DEFAULT_POPUP_H = 480;
const MIN_POPUP_W = 360;
const MAX_POPUP_W = 780;
const MIN_POPUP_H = 280;
const MAX_POPUP_H = 590;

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
  pendingTagActId: null,
  tagPickerMode: "start",
  editingEntryId: null,
  selectedTagIds: new Set(),
  activeTab: "main",
  lastWheelSwitchAt: 0,
  popupWidth: DEFAULT_POPUP_W,
  popupHeight: DEFAULT_POPUP_H,
  showCommentInput: false,
  dashboardAutoclose: false,
  dashboardAutocloseGraceSec: 5,
};

let clockInterval = null;
let liveMetaState = null;
let infoBannerTimer = null;

function el(id) {
  return document.getElementById(id);
}

function clampPopupSize(w, h) {
  const numW = Number(w);
  const numH = Number(h);
  const width = Math.round(
    Math.min(MAX_POPUP_W, Math.max(MIN_POPUP_W, Number.isFinite(numW) && numW > 0 ? numW : DEFAULT_POPUP_W))
  );
  const height = Math.round(
    Math.min(MAX_POPUP_H, Math.max(MIN_POPUP_H, Number.isFinite(numH) && numH > 0 ? numH : DEFAULT_POPUP_H))
  );
  return { width, height };
}

function applyPopupSize(w, h) {
  const clamped = clampPopupSize(w, h);
  state.popupWidth = clamped.width;
  state.popupHeight = clamped.height;
  document.documentElement.style.setProperty("--popup-w", `${clamped.width}px`);
  document.documentElement.style.setProperty("--popup-h", `${clamped.height}px`);
}

function persistPopupSize(w, h) {
  const clamped = clampPopupSize(w, h);
  browser.storage.local.set({
    popupWidth: clamped.width,
    popupHeight: clamped.height,
  }).catch(() => {});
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
  showInfo("");
  banner.textContent = msg;
  banner.classList.remove("hidden");
}

function showInfo(msg) {
  const banner = el("infoBanner");
  if (!banner) return;
  if (infoBannerTimer) {
    clearTimeout(infoBannerTimer);
    infoBannerTimer = null;
  }
  if (!msg) {
    banner.textContent = "";
    banner.classList.add("hidden");
    return;
  }
  banner.textContent = msg;
  banner.classList.remove("hidden");
  infoBannerTimer = setTimeout(() => {
    banner.textContent = "";
    banner.classList.add("hidden");
    infoBannerTimer = null;
  }, 3500);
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
  updateRepeatButtonState();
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

function getRunningActivityId() {
  return state.current && state.current.running && state.current.entry
    ? state.current.entry.activity_id
    : null;
}

function findLastFinishedEntry(entries, excludeActivityId = null) {
  if (!Array.isArray(entries) || !entries.length) return null;
  const actById = new Map(
    (state.activities || [])
      .filter((a) => a && !a.deleted_at && !a.archived)
      .map((a) => [a.id, a])
  );
  const nowLimitMs = Date.now() + 60 * 1000;
  let best = null;
  let bestEndMs = -1;
  let bestStartMs = -1;
  for (const e of entries) {
    if (!e || e.deleted_at || !e.ended_at || !e.activity_id) continue;
    if (excludeActivityId && e.activity_id === excludeActivityId) continue;
    if (!actById.has(e.activity_id)) continue;
    const endMs = Date.parse(e.ended_at);
    if (!Number.isFinite(endMs) || endMs > nowLimitMs) continue;
    const parsedStart = Date.parse(e.started_at);
    const startMs = Number.isFinite(parsedStart) ? parsedStart : 0;
    if (endMs > bestEndMs || (endMs === bestEndMs && startMs > bestStartMs)) {
      bestEndMs = endMs;
      bestStartMs = startMs;
      best = e;
    }
  }
  return best;
}

function updateRepeatButtonState() {
  const btn = el("repeatLastBtn");
  if (!btn) return;
  if (!state.apiToken) {
    btn.disabled = true;
    btn.title = "Letzte Aktivität erneut tracken";
    btn.setAttribute("aria-label", btn.title);
    return;
  }
  btn.disabled = false;
  const last = findLastFinishedEntry(state.todayEntries, getRunningActivityId());
  if (last) {
    const act = (state.activities || []).find((a) => a.id === last.activity_id);
    const label = (act && act.name) || "Letzte Aktivität";
    const tags = extractEntryTags(last).map((t) => t.name).join(", ");
    const fullTitle = tags
      ? `Letzte Aktivität erneut tracken: ${label} (${tags})`
      : `Letzte Aktivität erneut tracken: ${label}`;
    btn.title = fullTitle;
    btn.setAttribute("aria-label", fullTitle);
  } else {
    btn.title = "Letzte Aktivität erneut tracken";
    btn.setAttribute("aria-label", btn.title);
  }
}

async function repeatLastActivity() {
  if (!state.apiToken) return;
  showError("");
  const btn = el("repeatLastBtn");
  if (btn) btn.disabled = true;
  try {
    const excludeId = getRunningActivityId();
    let last = findLastFinishedEntry(state.todayEntries, excludeId);
    if (!last) {
      const now = Date.now();
      const fromIso = new Date(now - 14 * 24 * 3600 * 1000).toISOString();
      const toIso = new Date(now + 60 * 1000).toISOString();
      const older = await apiFetch(
        `/api/time-entries?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`
      );
      last = findLastFinishedEntry(older, excludeId);
    }
    if (!last) {
      showError("Keine vorherige Aktivität zum Wiederholen gefunden.");
      return;
    }
    const tagIds = parseEntryTagIds(last.tags);
    await startActivityWithTags(
      last.activity_id,
      tagIds,
      state.showCommentInput ? (last.comment || "") : ""
    );
  } catch (e) {
    showError(`Wiederholen fehlgeschlagen: ${e.message}`);
  } finally {
    updateRepeatButtonState();
  }
}

function renderCurrent() {
  const running = Boolean(state.current && state.current.running && state.current.entry);
  el("brandDot").classList.toggle("active", running);
  el("runningView").classList.toggle("hidden", !running);
  el("idleView").classList.toggle("hidden", running);
  updateRepeatButtonState();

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

  const selectableTags = act ? getPromptTagsForActivity(act) : [];
  if (selectableTags.length > 0) {
    const editTagsBtn = document.createElement("button");
    editTagsBtn.type = "button";
    editTagsBtn.className = "metaTagEditBtn";
    editTagsBtn.textContent = stats.activeTags.length > 0 ? "✎ Tags" : "+ Tag";
    editTagsBtn.title = "Tags des laufenden Timers bearbeiten";
    editTagsBtn.addEventListener("click", () => openEditRunningTagsModal(act, entry, selectableTags));
    metaEl.appendChild(editTagsBtn);
  }

  if (state.showCommentInput && entry.comment) {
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
  const nextTab = tab === "uni" ? "uni" : "main";
  const changed = state.activeTab !== nextTab;
  state.activeTab = nextTab;
  if (persist && changed) {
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
  const effectiveTab = state.activeTab === "uni" ? "uni" : "main";

  const runningActId = state.current && state.current.running && state.current.entry
    ? state.current.entry.activity_id
    : null;
  const runningAct = runningActId ? (state.activities || []).find((a) => a.id === runningActId) : null;
  const runningIsUni = runningAct ? isUniActivity(runningAct) : false;

  tabsBar.classList.remove("hidden");
  const mainSelected = effectiveTab === "main";
  const uniSelected = effectiveTab === "uni";
  el("tabMainBtn").setAttribute("aria-selected", mainSelected ? "true" : "false");
  el("tabUniBtn").setAttribute("aria-selected", uniSelected ? "true" : "false");
  grid.setAttribute("aria-labelledby", uniSelected ? "tabUniBtn" : "tabMainBtn");
  el("tabMainDot").classList.toggle("hidden", !(runningActId && !runningIsUni));
  el("tabUniDot").classList.toggle("hidden", !(runningActId && runningIsUni));

  const activeList = effectiveTab === "uni" ? lists.uni : lists.main;

  if (!activeList.length) {
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.textContent = effectiveTab === "uni"
      ? "Keine Uni-Aktivitäten gefunden (Kategorie „Uni“)."
      : "Keine aktiven Aktivitäten gefunden.";
    grid.appendChild(empty);
    return;
  }

  for (const act of activeList) {
    const isRunning = runningActId === act.id;
    const actTags = getPromptTagsForActivity(act);
    const btn = document.createElement("div");
    btn.setAttribute("role", "button");
    btn.setAttribute("tabindex", "0");
    btn.className = `tile${isRunning ? " active" : ""}`;
    btn.style.borderLeftColor = activityColor(act);
    btn.title = isRunning ? "Klick zum Stoppen" : `Starten: ${act.name}`;

    const headerRow = document.createElement("div");
    headerRow.className = "tileHeaderRow";

    const nameEl = document.createElement("div");
    nameEl.className = "tileName";
    nameEl.textContent = act.name;
    headerRow.appendChild(nameEl);

    if (effectiveTab === "uni") {
      const lectureBtn = document.createElement("button");
      lectureBtn.type = "button";
      lectureBtn.className = "tileLectureBtn";
      lectureBtn.title = "Vorlesung buchen (90 Min.)";
      lectureBtn.setAttribute("aria-label", `Vorlesung buchen: ${act.name}`);
      lectureBtn.appendChild(createLectureIconSvg());
      lectureBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        logUniLecture(act, lectureBtn);
      });
      headerRow.appendChild(lectureBtn);
    }

    const subEl = document.createElement("div");
    subEl.className = "tileSub";
    if (isRunning) {
      subEl.textContent = "● Läuft (Stopp)";
    } else if (actTags.length > 0) {
      subEl.textContent = actTags.length <= 2
        ? actTags.map((t) => t.name).join(" · ")
        : `${actTags.length} Tags`;
    } else {
      subEl.textContent = "Starten";
    }

    btn.appendChild(headerRow);
    btn.appendChild(subEl);
    btn.addEventListener("click", () => handleTileClick(act.id, isRunning));
    btn.addEventListener("keydown", (ev) => {
      if (ev.target !== btn) return;
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        handleTileClick(act.id, isRunning);
      }
    });
    grid.appendChild(btn);
  }
}

function createLectureIconSvg() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  const cap = document.createElementNS(ns, "path");
  cap.setAttribute("d", "M22 10l-10-5-10 5 10 5 10-5z");
  const base = document.createElementNS(ns, "path");
  base.setAttribute("d", "M6 12v5c3 3 9 3 12 0v-5");
  svg.appendChild(cap);
  svg.appendChild(base);
  return svg;
}

function calculateUniLectureRange(nowMs = Date.now(), defaultDurationSeconds = 0) {
  const d = new Date(nowMs);
  const hour = d.getHours();
  const minute = d.getMinutes();
  let startMs = nowMs;
  if (hour >= 8 && hour < 18 && minute >= 5 && minute <= 25) {
    const snapped = new Date(nowMs);
    snapped.setMinutes(15, 0, 0);
    startMs = snapped.getTime();
  }
  const durRaw = Number(defaultDurationSeconds);
  const durationSec = Number.isFinite(durRaw) && durRaw > 0 ? Math.round(durRaw) : 90 * 60;
  return {
    startMs,
    endMs: startMs + durationSec * 1000,
    durationSec,
  };
}

function findLectureTagForActivity(act) {
  const isLectureTag = (t) => t && !t.archived && String(t.name || "").trim().toLowerCase() === "vorlesung";
  const allowed = act ? getPromptTagsForActivity(act) : [];
  return allowed.find(isLectureTag) || (state.tags || []).find(isLectureTag) || null;
}

async function logUniLecture(act, lectureBtn = null) {
  if (!act || !act.id) return;
  showError("");
  if (lectureBtn) lectureBtn.disabled = true;
  try {
    const nowMs = Date.now();
    const range = calculateUniLectureRange(nowMs, act.default_duration || 0);
    const lectureTag = findLectureTagForActivity(act);
    const tagsJson = encodeTagIdsForSync(lectureTag ? [lectureTag.id] : []);

    if (state.current && state.current.running && state.current.entry) {
      const runningStartMs = new Date(state.current.entry.started_at).getTime();
      const clampedStopMs = Number.isFinite(runningStartMs)
        ? Math.max(runningStartMs, range.startMs)
        : range.startMs;
      await stopTimer(true, new Date(clampedStopMs).toISOString());
    }

    await apiFetch("/api/time-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        activity_id: act.id,
        parent_activity_ids: act.parent_activity_id || "",
        started_at: new Date(range.startMs).toISOString(),
        ended_at: new Date(range.endMs).toISOString(),
        duration_seconds: range.durationSec,
        comment: "",
        tags: tagsJson,
      }),
    });

    await fetchTodayEntries().catch(() => {});
    renderCurrent();
    renderTiles();
    browser.runtime.sendMessage({ type: "refreshBadge" }).catch(() => {});

    const startText = new Date(range.startMs).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    const endText = new Date(range.endMs).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    showInfo(`${act.name} · Vorlesung (${startText} bis ${endText})`);
    if (lectureBtn && lectureBtn.isConnected) {
      lectureBtn.classList.add("isBooked");
      setTimeout(() => lectureBtn.classList.remove("isBooked"), 1000);
    }
  } catch (e) {
    showError(`Vorlesung buchen fehlgeschlagen: ${e.message}`);
  } finally {
    if (lectureBtn && lectureBtn.isConnected) lectureBtn.disabled = false;
  }
}

function applySyncedShowCommentInput(timerState) {
  if (timerState && typeof timerState.show_comment_input === "boolean") {
    state.showCommentInput = timerState.show_comment_input;
    browser.storage.local.set({ showCommentInput: state.showCommentInput }).catch(() => {});
  }
}

async function fetchCurrentTimerWithFallback() {
  try {
    const cur = await apiFetch("/api/timer/current");
    applySyncedShowCommentInput(cur);
    return cur;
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
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const id = item && typeof item.id === "string" ? item.id : null;
          if (!id) continue;
          const tag = byId[id];
          if (!tag) continue;
          const key = `id:${tag.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ key, name: tag.name, color: activityColor(tag) });
        }
        return out;
      }
    } catch (e) {}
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
    .filter((t) => t && !t.archived && !t.deleted_at)
    .sort((a, b) => ((a.sort_order ?? 0) - (b.sort_order ?? 0)) || String(a.name || "").localeCompare(String(b.name || "")));
  if (!activeTags.length) return [];

  return activeTags.filter((t) => {
    const assigned = Array.isArray(t.activity_ids) ? t.activity_ids : [];
    const defaults = Array.isArray(t.default_activity_ids) ? t.default_activity_ids : [];
    return (assigned.length === 0 && defaults.length === 0) ||
      assigned.includes(act.id) ||
      defaults.includes(act.id);
  });
}

function closeTagPicker() {
  state.pendingTagActId = null;
  state.tagPickerMode = "start";
  state.editingEntryId = null;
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
      const mode = state.tagPickerMode;
      const actId = state.pendingTagActId;
      const entryId = state.editingEntryId;
      closeTagPicker();
      if (mode === "edit_running" && entryId) {
        updateRunningEntryTags(entryId, [tag.id]);
      } else if (actId) {
        startActivityWithTags(actId, [tag.id]);
      }
    });
    box.appendChild(btn);
  }
}

function openTagPicker(act, tags) {
  state.pendingTagActId = act.id;
  state.tagPickerMode = "start";
  state.editingEntryId = null;
  state.selectedTagIds = new Set();
  el("tagPickerTitle").textContent = `${act.name}: Welcher Tag?`;
  el("tagPickerSkipBtn").textContent = "Ohne Tag";
  el("tagPickerStartBtn").textContent = "▶ Starten";
  renderTagPickerChips(tags);
  el("tagPickerPanel").classList.remove("hidden");
}

function openEditRunningTagsModal(act, entry, tags) {
  state.pendingTagActId = act.id;
  state.tagPickerMode = "edit_running";
  state.editingEntryId = entry.id;
  state.selectedTagIds = new Set(parseEntryTagIds(entry.tags));
  el("tagPickerTitle").textContent = `${act.name}: Tags bearbeiten`;
  el("tagPickerSkipBtn").textContent = "Ohne Tag";
  el("tagPickerStartBtn").textContent = "Speichern";
  renderTagPickerChips(tags);
  el("tagPickerPanel").classList.remove("hidden");
}

async function updateRunningEntryTags(entryId, tagIds = []) {
  showError("");
  try {
    const tagsJson = encodeTagIdsForSync(tagIds);
    const updated = await apiFetch(`/api/time-entries/${encodeURIComponent(entryId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tags: tagsJson,
        updated_at: new Date().toISOString(),
      }),
    });
    if (state.current && state.current.entry && state.current.entry.id === entryId) {
      state.current.entry.tags = (updated && typeof updated.tags === "string") ? updated.tags : tagsJson;
    }
    await fetchTodayEntries().catch(() => {});
    renderCurrent();
  } catch (e) {
    showError(`Tags speichern fehlgeschlagen: ${e.message}`);
  }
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
  if (promptTags.length > 0 && !isUniActivity(act)) {
    openTagPicker(act, promptTags);
    return;
  }
  await startActivityWithTags(activityId, []);
}

async function startActivityWithTags(activityId, tagIds = [], comment = "") {
  showError("");
  try {
    const cleanComment = String(comment || "").trim();
    const startedAt = new Date().toISOString();
    const tagsJson = encodeTagIdsForSync(tagIds);
    const payload = { activity_id: activityId };
    if (cleanComment) payload.comment = cleanComment;
    if (tagsJson) payload.tags = tagsJson;
    if (tagIds.length) payload.tag_ids = tagIds;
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
          comment: cleanComment,
          tags: tagsJson,
        }),
      });
      state.current = { running: true, entry: created };
    }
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

async function stopTimer(silent = false, endedAtIso = null) {
  if (!silent) showError("");
  try {
    try {
      const stopBody = endedAtIso ? { ended_at: endedAtIso } : {};
      state.current = await apiFetch("/api/timer/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(stopBody),
      });
      if (endedAtIso && state.current && state.current.stopped && state.current.stopped.id) {
        const stopped = state.current.stopped;
        const dur = stopped.duration_seconds != null
          ? stopped.duration_seconds
          : Math.floor((new Date(stopped.ended_at).getTime() - new Date(stopped.started_at).getTime()) / 1000);
        if (dur < 60) {
          await apiFetch(`/api/time-entries/${encodeURIComponent(stopped.id)}`, {
            method: "DELETE",
          }).catch(() => {});
          state.current.stopped = null;
        }
      }
    } catch (e) {
      if (!String(e.message).startsWith("404 ")) throw e;
      const cur = await fetchCurrentTimerWithFallback();
      if (cur && cur.running && cur.entry) {
        const entry = cur.entry;
        const stopDate = endedAtIso ? new Date(endedAtIso) : new Date();
        const dur = Math.max(0, Math.floor((stopDate.getTime() - new Date(entry.started_at).getTime()) / 1000));
        if (endedAtIso && dur < 60) {
          await apiFetch(`/api/time-entries/${encodeURIComponent(entry.id)}`, {
            method: "DELETE",
          }).catch(() => {});
        } else {
          await apiFetch(`/api/time-entries/${encodeURIComponent(entry.id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: entry.id,
              activity_id: entry.activity_id,
              parent_activity_ids: entry.parent_activity_ids || "",
              started_at: entry.started_at,
              ended_at: stopDate.toISOString(),
              duration_seconds: dur,
              comment: entry.comment || "",
              tags: entry.tags || "",
              updated_at: new Date().toISOString(),
            }),
          });
        }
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
    let syncFallbackPromise = null;
    const getSyncFallback = () => {
      if (!syncFallbackPromise) {
        syncFallbackPromise = apiFetch("/api/sync/pull").catch(() => null);
      }
      return syncFallbackPromise;
    };

    const [activities, current, tags, categories] = await Promise.all([
      apiFetch("/api/activities"),
      fetchCurrentTimerWithFallback(),
      apiFetch("/api/tags").catch(async () => {
        const pull = await getSyncFallback();
        return pull && Array.isArray(pull.tags) ? pull.tags : [];
      }),
      apiFetch("/api/categories").catch(async () => {
        const pull = await getSyncFallback();
        return pull && Array.isArray(pull.categories) ? pull.categories : [];
      }),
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
  let url = normalizeBaseUrl(state.serverUrl);
  const queryParams = [];
  if (state.dashboardAutoclose) {
    const graceMs = Math.round(state.dashboardAutocloseGraceSec * 1000);
    queryParams.push("stt_autoclose=1", `stt_autoclose_grace_ms=${graceMs}`);
  }
  if (queryParams.length) url += `${url.includes("?") ? "&" : "?"}${queryParams.join("&")}`;
  if (state.apiToken) {
    url += `${url.includes("#") ? "&" : "#"}token=${encodeURIComponent(state.apiToken)}`;
  }
  try {
    await browser.tabs.create({ url });
    window.close();
  } catch (e) {
    window.open(url, "_blank");
  }
}

function setupResizeHandles() {
  const handles = document.querySelectorAll(".resizeHandle");
  let activeDrag = null;
  let rafId = null;

  for (const handle of handles) {
    handle.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      applyPopupSize(DEFAULT_POPUP_W, DEFAULT_POPUP_H);
      persistPopupSize(DEFAULT_POPUP_W, DEFAULT_POPUP_H);
    });

    handle.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      const edge = handle.dataset.resize;
      if (!edge) return;
      ev.preventDefault();
      activeDrag = {
        edge,
        pointerId: ev.pointerId,
        startScreenX: ev.screenX,
        startScreenY: ev.screenY,
        startW: state.popupWidth,
        startH: state.popupHeight,
        latestW: state.popupWidth,
        latestH: state.popupHeight,
      };
      document.body.classList.add("isResizing");
      try {
        handle.setPointerCapture(ev.pointerId);
      } catch {}
    });

    handle.addEventListener("pointermove", (ev) => {
      if (!activeDrag || ev.pointerId !== activeDrag.pointerId) return;
      const dx = ev.screenX - activeDrag.startScreenX;
      const dy = ev.screenY - activeDrag.startScreenY;
      let nextW = activeDrag.startW;
      let nextH = activeDrag.startH;

      if (activeDrag.edge === "left" || activeDrag.edge === "bottom-left") {
        nextW = activeDrag.startW - dx;
      } else if (activeDrag.edge === "right" || activeDrag.edge === "bottom-right") {
        nextW = activeDrag.startW + dx;
      }

      if (
        activeDrag.edge === "bottom" ||
        activeDrag.edge === "bottom-left" ||
        activeDrag.edge === "bottom-right"
      ) {
        nextH = activeDrag.startH + dy;
      }

      const clamped = clampPopupSize(nextW, nextH);
      activeDrag.latestW = clamped.width;
      activeDrag.latestH = clamped.height;

      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          if (activeDrag) {
            applyPopupSize(activeDrag.latestW, activeDrag.latestH);
          }
        });
      }
    });

    const finishDrag = (ev) => {
      if (!activeDrag || ev.pointerId !== activeDrag.pointerId) return;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      applyPopupSize(activeDrag.latestW, activeDrag.latestH);
      persistPopupSize(activeDrag.latestW, activeDrag.latestH);
      document.body.classList.remove("isResizing");
      try {
        handle.releasePointerCapture(ev.pointerId);
      } catch {}
      activeDrag = null;
    };

    handle.addEventListener("pointerup", finishDrag);
    handle.addEventListener("pointercancel", finishDrag);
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

  const stored = await browser.storage.local.get([
    "serverUrl",
    "apiToken",
    "popupActiveTab",
    "popupWidth",
    "popupHeight",
    "showCommentInput",
    "dashboardAutoclose",
    "dashboardAutocloseGraceSec",
  ]);
  applyPopupSize(stored.popupWidth, stored.popupHeight);
  state.serverUrl = normalizeBaseUrl(stored.serverUrl);
  state.apiToken = (stored.apiToken || "").trim();
  state.activeTab = stored.popupActiveTab === "uni" ? "uni" : "main";
  state.showCommentInput = Boolean(stored.showCommentInput);
  state.dashboardAutoclose = Boolean(stored.dashboardAutoclose);
  const storedGrace = Number(stored.dashboardAutocloseGraceSec);
  state.dashboardAutocloseGraceSec = Number.isFinite(storedGrace) && storedGrace >= 0 ? storedGrace : 5;

  el("serverUrlInput").value = state.serverUrl;
  el("tokenInput").value = state.apiToken;

  setupResizeHandles();

  el("tabMainBtn").addEventListener("click", () => setActiveTab("main"));
  el("tabUniBtn").addEventListener("click", () => setActiveTab("uni"));

  document.addEventListener("wheel", (ev) => {
    if (!state.apiToken) return;
    if (!el("tagPickerPanel").classList.contains("hidden")) return;
    if (!el("settingsPanel").classList.contains("hidden")) return;

    ev.preventDefault();

    const absY = Math.abs(ev.deltaY);
    const absX = Math.abs(ev.deltaX);
    const delta = absX > absY ? ev.deltaX : ev.deltaY;
    if (Math.abs(delta) < 10) return;

    const now = Date.now();
    if (now - state.lastWheelSwitchAt < 260) return;
    state.lastWheelSwitchAt = now;

    const targetTab = delta > 0 ? "uni" : "main";
    if (targetTab !== state.activeTab) {
      setActiveTab(targetTab);
    }
  }, { passive: false });

  el("repeatLastBtn").addEventListener("click", repeatLastActivity);
  el("openDashboardBtn").addEventListener("click", openDashboardTab);
  el("refreshBtn").addEventListener("click", loadData);
  el("settingsBtn").addEventListener("click", () => {
    el("settingsPanel").classList.toggle("hidden");
  });
  el("stopBtn").addEventListener("click", () => stopTimer(false));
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
    const mode = state.tagPickerMode;
    const actId = state.pendingTagActId;
    const entryId = state.editingEntryId;
    closeTagPicker();
    if (mode === "edit_running" && entryId) {
      updateRunningEntryTags(entryId, []);
    } else if (actId) {
      startActivityWithTags(actId, []);
    }
  });
  el("tagPickerStartBtn").addEventListener("click", () => {
    const mode = state.tagPickerMode;
    const actId = state.pendingTagActId;
    const entryId = state.editingEntryId;
    const tagIds = Array.from(state.selectedTagIds);
    closeTagPicker();
    if (mode === "edit_running" && entryId) {
      updateRunningEntryTags(entryId, tagIds);
    } else if (actId) {
      startActivityWithTags(actId, tagIds);
    }
  });

  await loadData();
  loadVersionFooter();
}

async function loadVersionFooter() {
  const footer = el("versionFooter");
  if (!footer) return;
  let manifestVer = "";
  try {
    manifestVer = (browser.runtime && browser.runtime.getManifest && browser.runtime.getManifest().version) || "";
  } catch {}
  const baseLabel = manifestVer ? `Add-on v${manifestVer}` : "Add-on";
  footer.textContent = baseLabel;
  footer.title = "Klicken zum Kopieren";
  footer.style.cursor = "pointer";
  footer.onclick = async () => {
    const text = footer.textContent;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
  };
  try {
    const res = await fetch(`${normalizeBaseUrl(state.serverUrl)}/dashboard-meta.json`, { cache: "no-store" });
    if (!res.ok) return;
    const meta = await res.json();
    if (meta && meta.updated_at) {
      const updated = new Date(meta.updated_at).toLocaleString("de-DE", {
        dateStyle: "short",
        timeStyle: "short",
      });
      const dashVer = meta.version ? ` v${meta.version}` : "";
      footer.textContent = `${baseLabel} · Dashboard${dashVer}: ${updated}`;
    }
  } catch {}
}

init();
