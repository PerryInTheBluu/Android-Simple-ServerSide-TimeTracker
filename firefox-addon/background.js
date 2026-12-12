const DEFAULT_SERVER_URL = "https://time.ts.piusdischinger.com";

async function refreshBadge() {
  try {
    const cfg = await browser.storage.local.get(["serverUrl", "apiToken"]);
    const baseUrl = (cfg.serverUrl || DEFAULT_SERVER_URL).replace(/\/+$/, "");
    const token = (cfg.apiToken || "").trim();
    if (!token) {
      await browser.browserAction.setBadgeText({ text: "" });
      await browser.browserAction.setTitle({ title: "Simple Time Tracker – Nicht angemeldet" });
      return;
    }

    const res = await fetch(`${baseUrl}/api/timer/current`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;

    const data = await res.json();
    if (data && data.running && data.entry) {
      const startedAt = new Date(data.entry.started_at).getTime();
      const mins = Math.max(0, Math.floor((Date.now() - startedAt) / 60000));
      const badge = mins >= 60 ? `${Math.floor(mins / 60)}h` : `${mins}m`;
      const actName = (data.entry.activity && data.entry.activity.name) || data.activity || "Timer";
      await browser.browserAction.setBadgeBackgroundColor({ color: "#4d8a35" });
      await browser.browserAction.setBadgeText({ text: badge });
      await browser.browserAction.setTitle({ title: `Läuft: ${actName} (${badge})` });
    } else {
      await browser.browserAction.setBadgeText({ text: "" });
      await browser.browserAction.setTitle({ title: "Simple Time Tracker – Kein Timer aktiv" });
    }
  } catch (e) {
    // Keep last state on transient offline errors
  }
}

browser.alarms.create("tt-badge-refresh", { periodInMinutes: 1 });
browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "tt-badge-refresh") refreshBadge();
});

browser.runtime.onInstalled.addListener(() => {
  refreshBadge();
});

browser.runtime.onStartup.addListener(() => {
  refreshBadge();
});

browser.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "refreshBadge") {
    refreshBadge();
  }
});
