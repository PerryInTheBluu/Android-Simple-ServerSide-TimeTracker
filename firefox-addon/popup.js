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
  current: null,
  offsetMinutes: 0,
};

let clockInterval = null;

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

function updateClockTick() {
  if (!state.current || !state.current.running || !state.current.entry) return;
  const startedAt = new Date(state.current.entry.started_at).getTime();
  const elapsed = Math.floor((Date.now() - startedAt) / 1000);
  el("runningClock").textContent = formatDuration(elapsed);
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

  if (!running) return;

  const entry = state.current.entry;
  const act = entry.activity || state.activities.find((a) => a.id === entry.activity_id);
  const name = (act && act.name) || state.current.activity || "Aktivität";
  el("runningName").textContent = name;

  const startedStr = new Date(entry.started_at).toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const commentPart = entry.comment ? ` · ${entry.comment}` : "";
  el("runningMeta").textContent = `Seit ${startedStr}${commentPart}`;

  updateClockTick();
  clockInterval = setInterval(updateClockTick, 1000);
}

function renderTiles() {
  const grid = el("tilesGrid");
  grid.textContent = "";

  if (!state.apiToken) {
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.textContent = "Bitte oben über ⚙ anmelden oder Token speichern.";
    grid.appendChild(empty);
    return;
  }

  const activeList = [...state.activities]
    .filter((a) => !a.archived)
    .sort((a, b) => ((a.sort_order ?? 0) - (b.sort_order ?? 0)) || a.name.localeCompare(b.name));

  if (!activeList.length) {
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.textContent = "Keine aktiven Aktivitäten gefunden.";
    grid.appendChild(empty);
    return;
  }

  const runningActId = state.current && state.current.running && state.current.entry
    ? state.current.entry.activity_id
    : null;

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

async function handleTileClick(activityId, isRunning) {
  showError("");
  try {
    if (isRunning) {
      await stopTimer();
      return;
    }
    const comment = el("commentInput").value.trim();
    const startedAt = state.offsetMinutes > 0
      ? new Date(Date.now() - state.offsetMinutes * 60000).toISOString()
      : new Date().toISOString();
    const payload = { activity_id: activityId };
    if (comment) payload.comment = comment;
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
          tags: "",
        }),
      });
      state.current = { running: true, entry: created };
    }
    el("commentInput").value = "";
    setOffset(0);
    renderCurrent();
    renderTiles();
    browser.runtime.sendMessage({ type: "refreshBadge" }).catch(() => {});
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
  } catch (e) {
    if (!silent) showError(`Stopp fehlgeschlagen: ${e.message}`);
  }
}

async function loadData() {
  showError("");
  if (!state.apiToken) {
    renderCurrent();
    renderTiles();
    el("settingsPanel").classList.remove("hidden");
    return;
  }
  try {
    const [activities, current] = await Promise.all([
      apiFetch("/api/activities"),
      fetchCurrentTimerWithFallback(),
    ]);
    state.activities = Array.isArray(activities) ? activities : [];
    state.current = current;
    renderCurrent();
    renderTiles();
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
  const stored = await browser.storage.local.get(["serverUrl", "apiToken"]);
  state.serverUrl = normalizeBaseUrl(stored.serverUrl);
  state.apiToken = (stored.apiToken || "").trim();

  el("serverUrlInput").value = state.serverUrl;
  el("tokenInput").value = state.apiToken;

  el("openDashboardBtn").addEventListener("click", openDashboardTab);
  el("refreshBtn").addEventListener("click", loadData);
  el("settingsBtn").addEventListener("click", () => {
    el("settingsPanel").classList.toggle("hidden");
  });
  el("stopBtn").addEventListener("click", stopTimer);
  el("loginBtn").addEventListener("click", loginWithPassword);
  el("saveTokenBtn").addEventListener("click", saveManualToken);

  const chips = el("offsetChips").querySelectorAll(".chip");
  for (const chip of chips) {
    chip.addEventListener("click", () => setOffset(Number(chip.dataset.offset) || 0));
  }

  await loadData();
}

init();
