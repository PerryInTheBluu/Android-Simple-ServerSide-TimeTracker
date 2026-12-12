(() => {
  if (window.__STT_DASHBOARD_CONTENT_LOADED__) return;
  window.__STT_DASHBOARD_CONTENT_LOADED__ = true;

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.origin !== window.location.origin) return;
    if (event.data && event.data.type === "stt-close-tab") {
      browser.runtime.sendMessage({ type: "dashboard.closeTab" }).catch(() => {});
    }
  });
})();
