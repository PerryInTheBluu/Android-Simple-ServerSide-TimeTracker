(() => {
  if (window.__STT_YT_CONTENT_LOADED__) return;
  window.__STT_YT_CONTENT_LOADED__ = true;

  const TICK_INTERVAL_MS = 1000;
  const MAX_TICK_SPIKE_MS = 2500;
  const FLUSH_BATCH_MS = 5000;
  const HOST_ID = "stt-youtube-prompt-host";

  let tabAudible = false;
  let lastTickMs = Date.now();
  let pendingStartMs = null;
  let pendingEndMs = null;
  let pendingSite = null;
  let lastUrl = window.location.href;
  let promptState = null;
  let promptNodes = null;
  let keyGuardInstalled = false;

  function classifyYoutubeSite(pathname) {
    if (pathname && (pathname === "/shorts" || pathname.startsWith("/shorts/"))) {
      return "youtube_shorts";
    }
    return "youtube_video";
  }

  function isVideoWatchPage(pathname) {
    if (!pathname) return false;
    return (
      pathname.startsWith("/watch") ||
      pathname === "/shorts" ||
      pathname.startsWith("/shorts/") ||
      pathname.startsWith("/live/") ||
      pathname.startsWith("/embed/")
    );
  }

  function isAnyVideoPlaying() {
    const videos = document.querySelectorAll("video");
    for (const v of videos) {
      if (!v.paused && !v.ended && v.readyState >= 2) {
        return true;
      }
    }
    return false;
  }

  function isWatchingNow() {
    const pathname = window.location.pathname || "";
    if (tabAudible) {
      return true;
    }
    if (document.visibilityState === "visible" && isVideoWatchPage(pathname) && isAnyVideoPlaying()) {
      return true;
    }
    return false;
  }

  function flushPending(force = false) {
    if (pendingStartMs === null || pendingEndMs === null || !pendingSite) {
      return;
    }
    const elapsed = pendingEndMs - pendingStartMs;
    if (!force && elapsed < FLUSH_BATCH_MS) {
      return;
    }
    const payload = {
      type: "yt.tick",
      site: pendingSite,
      startMs: pendingStartMs,
      endMs: pendingEndMs,
      url: window.location.href,
      visible: document.visibilityState === "visible",
      audible: tabAudible,
    };
    pendingStartMs = null;
    pendingEndMs = null;
    pendingSite = null;

    if (elapsed > 0) {
      browser.runtime.sendMessage(payload).catch(() => {});
    }
  }

  function onTick() {
    const now = Date.now();
    const delta = now - lastTickMs;
    lastTickMs = now;

    if (window.location.href !== lastUrl) {
      flushPending(true);
      lastUrl = window.location.href;
    }

    // Spike guard (e.g. after laptop suspend/sleep), inspired by tt4b.
    if (delta <= 0 || delta > MAX_TICK_SPIKE_MS) {
      flushPending(true);
      return;
    }

    if (!isWatchingNow()) {
      flushPending(true);
      return;
    }

    const currentSite = classifyYoutubeSite(window.location.pathname);
    if (pendingSite && pendingSite !== currentSite) {
      flushPending(true);
    }

    const tickStart = now - delta;
    if (pendingStartMs === null) {
      pendingStartMs = tickStart;
    }
    pendingEndMs = now;
    pendingSite = currentSite;

    flushPending(false);
  }

  function formatShortDuration(totalSeconds) {
    const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  function getPromptMountTarget() {
    return document.fullscreenElement || document.webkitFullscreenElement || document.body || document.documentElement;
  }

  function syncPromptMount() {
    const host = document.getElementById(HOST_ID);
    if (!host) return;
    const target = getPromptMountTarget();
    if (target && host.parentNode !== target) {
      target.appendChild(host);
    }
  }

  function handlePromptKeyGuard(event) {
    if (!promptState) return;
    const host = document.getElementById(HOST_ID);
    if (!host) return;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    const target = event.target;
    const insidePrompt = path.includes(host) || (target && (target === host || (host.shadowRoot && host.shadowRoot.contains(target))));
    if (!insidePrompt) {
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.type === "keydown") {
        event.preventDefault();
      }
    }
  }

  function installKeyGuard() {
    if (keyGuardInstalled) return;
    keyGuardInstalled = true;
    window.addEventListener("keydown", handlePromptKeyGuard, true);
    window.addEventListener("keypress", handlePromptKeyGuard, true);
    window.addEventListener("keyup", handlePromptKeyGuard, true);
    document.addEventListener("fullscreenchange", syncPromptMount);
    document.addEventListener("webkitfullscreenchange", syncPromptMount);
  }

  function removePrompt() {
    promptState = null;
    promptNodes = null;
    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();
  }

  function formatBadgeText(data) {
    const totalStr = formatShortDuration(data.todayTotalSeconds);
    const shortsStr = formatShortDuration(data.todayShortsSeconds);
    return data.todayShortsSeconds > 0
      ? `Heute: ${totalStr} (Shorts ${shortsStr})`
      : `Heute: ${totalStr}`;
  }

  function renderPrompt(data) {
    installKeyGuard();
    let host = document.getElementById(HOST_ID);
    if (host && promptNodes && promptState) {
      // Preserve existing confirmBox/error/busy state + original startedAtIso when refreshed live.
      const merged = Object.assign({}, data, {
        startedAtIso: promptState.startedAtIso || data.startedAtIso,
        startedAtLabel: promptState.startedAtLabel || data.startedAtLabel,
      });
      promptState = merged;
      const mins = Math.max(1, Number(merged.elapsedMinutes) || 5);
      promptNodes.title.textContent = `YouTube läuft seit ${mins} Min`;
      promptNodes.badge.textContent = formatBadgeText(merged);
      promptNodes.meta.textContent = merged.currentActivityName
        ? `Aktuell getrackt: ${merged.currentActivityName}`
        : "Aktuell läuft kein Time-Tracker-Timer";
      syncPromptMount();
      return;
    }

    promptState = data;
    if (!host) {
      host = document.createElement("div");
      host.id = HOST_ID;
      host.style.all = "initial";
      host.style.position = "fixed";
      host.style.inset = "0";
      host.style.width = "100vw";
      host.style.height = "100vh";
      host.style.zIndex = "2147483647";
      const target = getPromptMountTarget();
      if (target) target.appendChild(host);
    } else {
      syncPromptMount();
    }

    const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
    shadow.textContent = "";

    const style = document.createElement("style");
    style.textContent = `
      :host {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        color-scheme: dark;
      }
      .backdrop {
        position: fixed;
        inset: 0;
        width: 100vw;
        height: 100vh;
        background: rgba(0, 0, 0, 0.72);
        backdrop-filter: blur(3px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        box-sizing: border-box;
      }
      .card {
        width: 380px;
        max-width: calc(100vw - 40px);
        background: #181a1f;
        color: #e8ecf1;
        border: 1px solid #353b47;
        border-radius: 12px;
        box-shadow: 0 18px 48px rgba(0, 0, 0, 0.72);
        padding: 16px 18px;
        box-sizing: border-box;
        font-size: 13px;
        line-height: 1.45;
      }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 6px;
      }
      .title {
        font-size: 14px;
        font-weight: 700;
        color: #f3f5f8;
      }
      .badge {
        font-size: 11px;
        font-weight: 600;
        color: #9AA1B2;
        background: rgba(154, 161, 178, 0.14);
        border: 1px solid rgba(154, 161, 178, 0.3);
        border-radius: 999px;
        padding: 2px 8px;
        white-space: nowrap;
      }
      .meta {
        font-size: 12px;
        color: #9aa3b2;
        margin-bottom: 8px;
      }
      .question {
        margin: 0 0 12px 0;
        color: #e8ecf1;
      }
      .error {
        display: none;
        background: rgba(196, 139, 139, 0.16);
        border: 1px solid rgba(196, 139, 139, 0.45);
        color: #f3b8b8;
        border-radius: 8px;
        padding: 6px 8px;
        font-size: 12px;
        margin-bottom: 10px;
      }
      .error.visible {
        display: block;
      }
      .actions {
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 7px;
      }
      button {
        appearance: none;
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        border: 1px solid #3a414f;
        background: #232730;
        color: #e8ecf1;
        transition: background 0.14s, border-color 0.14s;
        text-align: center;
      }
      button:hover:not(:disabled) {
        background: #2d323e;
        border-color: #64748b;
      }
      button:disabled {
        opacity: 0.6;
        cursor: wait;
      }
      .btnAccept {
        background: rgba(136, 173, 161, 0.24);
        border-color: rgba(136, 173, 161, 0.52);
        color: #edf5f2;
      }
      .btnAccept:hover:not(:disabled) {
        background: rgba(136, 173, 161, 0.36);
        border-color: #88ADA1;
      }
      .btnNeutral {
        background: rgba(154, 161, 178, 0.14);
        border-color: rgba(154, 161, 178, 0.34);
        color: #e2e6ef;
      }
      .btnWarn {
        background: rgba(196, 139, 139, 0.18);
        border-color: rgba(196, 139, 139, 0.42);
        color: #f0d0d0;
      }
      .btnWarn:hover:not(:disabled) {
        background: rgba(196, 139, 139, 0.28);
        border-color: #C48B8B;
      }
      .confirmBox {
        display: none;
        margin-top: 8px;
        padding: 10px;
        border-radius: 8px;
        background: #20242d;
        border: 1px solid rgba(154, 161, 178, 0.35);
      }
      .confirmBox.visible {
        display: block;
      }
      .confirmText {
        font-size: 12px;
        color: #e8ecf1;
        margin: 0 0 8px 0;
      }
    `;

    const card = document.createElement("div");
    card.className = "card";

    const header = document.createElement("div");
    header.className = "header";

    const title = document.createElement("div");
    title.className = "title";
    const mins = Math.max(1, Number(data.elapsedMinutes) || 5);
    title.textContent = `YouTube läuft seit ${mins} Min`;

    const badge = document.createElement("div");
    badge.className = "badge";
    badge.textContent = formatBadgeText(data);

    header.append(title, badge);

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = data.currentActivityName
      ? `Aktuell getrackt: ${data.currentActivityName}`
      : "Aktuell läuft kein Time-Tracker-Timer";

    const question = document.createElement("p");
    question.className = "question";
    const startLabel = data.startedAtLabel || "vor 5 Min";
    question.textContent = data.currentActivityName
      ? `Soll „${data.currentActivityName}“ um ${startLabel} gestoppt und stattdessen YouTube ab ${startLabel} getrackt werden?`
      : `Soll YouTube rückwirkend ab ${startLabel} getrackt werden?`;

    const errorEl = document.createElement("div");
    errorEl.className = "error";

    const actions = document.createElement("div");
    actions.className = "actions";

    const acceptBtn = document.createElement("button");
    acceptBtn.className = "btnAccept";
    acceptBtn.textContent = `Ja, ab ${startLabel} als YouTube tracken`;

    const secondaryRow = document.createElement("div");
    secondaryRow.className = "row";

    const snooze30Btn = document.createElement("button");
    snooze30Btn.className = "btnNeutral";
    snooze30Btn.textContent = data.currentActivityName
      ? `Weiter ${data.currentActivityName} (30m)`
      : "Nein (30 Min Ruhe)";

    const snooze60Btn = document.createElement("button");
    snooze60Btn.className = "btnWarn";
    snooze60Btn.textContent = "1 Std. zurückstellen";

    secondaryRow.append(snooze30Btn, snooze60Btn);
    actions.append(acceptBtn, secondaryRow);

    const confirmBox = document.createElement("div");
    confirmBox.className = "confirmBox";

    const confirmText = document.createElement("p");
    confirmText.className = "confirmText";
    confirmText.textContent = "Bist du dir sicher, dass die YouTube-Rückfrage für 1 Stunde pausiert werden soll?";

    const confirmRow = document.createElement("div");
    confirmRow.className = "row";

    const confirmYesBtn = document.createElement("button");
    confirmYesBtn.className = "btnWarn";
    confirmYesBtn.textContent = "Ja, sicher (1 Std.)";

    const confirmCancelBtn = document.createElement("button");
    confirmCancelBtn.className = "btnNeutral";
    confirmCancelBtn.textContent = "Abbrechen";

    confirmRow.append(confirmYesBtn, confirmCancelBtn);
    confirmBox.append(confirmText, confirmRow);

    function setBusy(busy) {
      acceptBtn.disabled = busy;
      snooze30Btn.disabled = busy;
      snooze60Btn.disabled = busy;
      confirmYesBtn.disabled = busy;
      confirmCancelBtn.disabled = busy;
    }

    function showError(msg) {
      errorEl.textContent = msg;
      errorEl.classList.add("visible");
    }

    async function sendAction(action) {
      setBusy(true);
      errorEl.classList.remove("visible");
      try {
        const res = await browser.runtime.sendMessage({
          type: "yt.promptAction",
          action,
          startedAtIso: (promptState && promptState.startedAtIso) || data.startedAtIso,
        });
        if (res && res.ok === false) {
          showError(res.error || "Aktion fehlgeschlagen");
          setBusy(false);
          return;
        }
        removePrompt();
      } catch (err) {
        showError(String(err && err.message ? err.message : err));
        setBusy(false);
      }
    }

    acceptBtn.addEventListener("click", () => sendAction("accept"));
    snooze30Btn.addEventListener("click", () => sendAction("snooze30"));
    snooze60Btn.addEventListener("click", () => {
      confirmBox.classList.add("visible");
    });
    confirmCancelBtn.addEventListener("click", () => {
      confirmBox.classList.remove("visible");
    });
    confirmYesBtn.addEventListener("click", () => sendAction("snooze60"));

    const backdrop = document.createElement("div");
    backdrop.className = "backdrop";
    card.append(header, meta, question, errorEl, actions, confirmBox);
    backdrop.append(card);
    shadow.append(style, backdrop);

    promptNodes = {
      title,
      badge,
      meta,
      confirmBox,
      errorEl,
      acceptBtn,
    };
  }

  browser.runtime.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "yt.syncAudible") {
      tabAudible = Boolean(msg.audible);
      if (!tabAudible) flushPending(true);
      return;
    }
    if (msg.type === "yt.showPrompt" && msg.payload) {
      renderPrompt(msg.payload);
      return;
    }
    if (msg.type === "yt.hidePrompt") {
      removePrompt();
      return;
    }
  });

  window.addEventListener("yt-navigate-finish", () => {
    flushPending(true);
    lastUrl = window.location.href;
  });
  window.addEventListener("popstate", () => {
    flushPending(true);
    lastUrl = window.location.href;
  });
  window.addEventListener("hashchange", () => {
    flushPending(true);
    lastUrl = window.location.href;
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") {
      flushPending(true);
    }
    lastTickMs = Date.now();
  });
  window.addEventListener("pagehide", () => flushPending(true));
  window.addEventListener("beforeunload", () => flushPending(true));

  browser.runtime.sendMessage({ type: "yt.getTabState" })
    .then((res) => {
      if (res && typeof res.audible === "boolean") {
        tabAudible = res.audible;
      }
    })
    .catch(() => {});

  setInterval(onTick, TICK_INTERVAL_MS);
})();
