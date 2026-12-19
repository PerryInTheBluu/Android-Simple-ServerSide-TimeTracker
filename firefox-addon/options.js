const DEFAULT_SERVER_URL = "https://time.ts.piusdischinger.com";

const state = {
  serverUrl: DEFAULT_SERVER_URL,
  apiToken: "",
  dashboardAutoclose: false,
  dashboardAutocloseGraceSec: 5,
};

function el(id) {
  return document.getElementById(id);
}

function normalizeBaseUrl(raw) {
  return (raw || DEFAULT_SERVER_URL)
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/api$/, "");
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

function showStatus(msg) {
  const banner = el("statusBanner");
  if (!msg) {
    banner.textContent = "";
    banner.classList.add("hidden");
    return;
  }
  banner.textContent = msg;
  banner.classList.remove("hidden");
}

function formatShortMinutes(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

async function apiFetch(path, options = {}) {
  const headers = Object.assign({}, options.headers || {});
  if (state.apiToken) {
    headers.Authorization = `Bearer ${state.apiToken}`;
  }
  const url = `${state.serverUrl}${path}`;
  const res = await fetch(url, Object.assign({}, options, { headers }));
  if (!res.ok) {
    let detail = "";
    try {
      detail = await res.text();
    } catch {}
    throw new Error(`${res.status} (${url})${detail ? " " + detail.slice(0, 120) : ""}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

async function loadYoutubeState(forceRefresh = false) {
  const card = el("ytUsageCard");
  if (!state.apiToken) {
    card.classList.add("hidden");
  }
  try {
    const info = await browser.runtime.sendMessage({
      type: "yt.getPopupState",
      forceRefresh,
    });
    if (!info || !info.ok) return;
    if (info.deviceId) {
      el("deviceIdInput").value = info.deviceId;
    }
    if (typeof info.externalAllowedIds === "string") {
      el("allowedAddonsInput").value = info.externalAllowedIds;
    }
    if (!state.apiToken) {
      card.classList.add("hidden");
      return;
    }
    const usage = info.usage || {};
    const totalSec = Number(usage.total_seconds) || 0;
    const videoSec = Number(usage.breakdown && usage.breakdown.youtube_video) || 0;
    const shortsSec = Number(usage.breakdown && usage.breakdown.youtube_shorts) || 0;
    el("ytUsageText").textContent = shortsSec > 0
      ? `${formatShortMinutes(totalSec)} (Videos ${formatShortMinutes(videoSec)} · Shorts ${formatShortMinutes(shortsSec)})`
      : `${formatShortMinutes(totalSec)} (Shorts 0m)`;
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
    showError(`YouTube-Status konnte nicht geladen werden: ${e.message}`);
  }
}

async function loginWithPassword() {
  showError("");
  showStatus("");
  const serverUrl = normalizeBaseUrl(el("serverUrlInput").value);
  const username = el("usernameInput").value.trim();
  const password = el("passwordInput").value;
  if (!username || !password) {
    showError("Bitte Benutzername und Passwort eingeben.");
    return;
  }
  state.serverUrl = serverUrl;
  el("serverUrlInput").value = serverUrl;
  try {
    const data = await apiFetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    state.apiToken = (data.access_token || "").trim();
    el("tokenInput").value = state.apiToken;
    el("passwordInput").value = "";
    await browser.storage.local.set({
      serverUrl: state.serverUrl,
      apiToken: state.apiToken,
    });
    showStatus("Angemeldet und Token gespeichert.");
    await loadYoutubeState(true);
  } catch (e) {
    showError(`Anmeldung fehlgeschlagen: ${e.message}`);
  }
}

async function saveManualToken() {
  showError("");
  showStatus("");
  const serverUrl = normalizeBaseUrl(el("serverUrlInput").value);
  const apiToken = el("tokenInput").value.trim();
  state.serverUrl = serverUrl;
  state.apiToken = apiToken;
  el("serverUrlInput").value = serverUrl;
  await browser.storage.local.set({ serverUrl, apiToken });
  if (apiToken) {
    showStatus("Verbindung und Token gespeichert.");
  } else {
    showStatus("Server-URL gespeichert (kein Token gesetzt).");
  }
  await loadYoutubeState(Boolean(apiToken));
}

async function saveDeviceId() {
  showError("");
  showStatus("");
  const raw = (el("deviceIdInput").value || "").trim();
  if (!raw) {
    showError("Bitte einen Gerätenamen eingeben.");
    return;
  }
  await browser.storage.local.set({ deviceId: raw });
  showStatus("Gerätename gespeichert.");
  await loadYoutubeState(true);
}

async function saveAllowedAddons() {
  showError("");
  showStatus("");
  const raw = (el("allowedAddonsInput").value || "").trim();
  await browser.storage.local.set({ externalAllowedIds: raw });
  showStatus("Externe Add-on-IDs gespeichert.");
  await loadYoutubeState(false);
}

async function saveDashboardSettings() {
  showError("");
  showStatus("");
  const autoclose = Boolean(el("dashboardAutocloseInput").checked);
  const graceSec = Math.max(0, Math.min(300, parseInt(el("dashboardAutocloseGraceInput").value, 10) || 0));
  state.dashboardAutoclose = autoclose;
  state.dashboardAutocloseGraceSec = graceSec;
  await browser.storage.local.set({
    dashboardAutoclose: autoclose,
    dashboardAutocloseGraceSec: graceSec,
  });
  showStatus("Dashboard-Einstellungen gespeichert.");
}

async function clearYoutubeSnooze() {
  showError("");
  showStatus("");
  await browser.runtime.sendMessage({ type: "yt.clearSnooze" }).catch(() => {});
  showStatus("YouTube-Rückfrage-Pause aufgehoben.");
  await loadYoutubeState(false);
}

async function init() {
  try {
    if (browser.runtime && typeof browser.runtime.getPlatformInfo === "function") {
      const info = await browser.runtime.getPlatformInfo();
      if (info && info.os === "android") {
        el("platformHint").textContent =
          "Android-Modus aktiv: Das Add-on ist in Firefox für Android nicht aufklappbar und läuft im Hintergrund für YouTube-Tracking (inkl. Shorts & 5-Minuten-Rückfrage).";
      }
    }
  } catch {}

  const stored = await browser.storage.local.get([
    "serverUrl",
    "apiToken",
    "deviceId",
    "externalAllowedIds",
    "dashboardAutoclose",
    "dashboardAutocloseGraceSec",
  ]);
  state.serverUrl = normalizeBaseUrl(stored.serverUrl);
  state.apiToken = (stored.apiToken || "").trim();
  state.dashboardAutoclose = Boolean(stored.dashboardAutoclose);
  const storedGrace = Number(stored.dashboardAutocloseGraceSec);
  state.dashboardAutocloseGraceSec = Number.isFinite(storedGrace) && storedGrace >= 0 ? storedGrace : 5;

  el("serverUrlInput").value = state.serverUrl;
  el("tokenInput").value = state.apiToken;
  el("dashboardAutocloseInput").checked = state.dashboardAutoclose;
  el("dashboardAutocloseGraceInput").value = state.dashboardAutocloseGraceSec;
  if (stored.deviceId) {
    el("deviceIdInput").value = stored.deviceId;
  }
  if (typeof stored.externalAllowedIds === "string") {
    el("allowedAddonsInput").value = stored.externalAllowedIds;
  }

  el("loginBtn").addEventListener("click", loginWithPassword);
  el("saveTokenBtn").addEventListener("click", saveManualToken);
  el("saveDeviceBtn").addEventListener("click", saveDeviceId);
  el("saveAllowedAddonsBtn").addEventListener("click", saveAllowedAddons);
  el("saveDashboardBtn").addEventListener("click", saveDashboardSettings);
  el("clearSnoozeBtn").addEventListener("click", clearYoutubeSnooze);

  el("passwordInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") loginWithPassword();
  });

  await loadYoutubeState(false);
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
  // Globale Präferenz (Coordinator): Versionszeile klick-zum-Kopieren —
  // wie im Popup (popup.js loadVersionFooter).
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
    const res = await fetch(`${state.serverUrl}/dashboard-meta.json`, { cache: "no-store" });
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

document.addEventListener("DOMContentLoaded", init);
