// System-Ressourcen-Monitoring für Test-Runner (Phase 3b).
// Misst CPU, Memory und Load Average und empfiehlt Worker-Anzahl.
//
// Usage:
//   import { getSystemStats, monitorResources, recommendWorkers } from './resources.mjs';
//
//   const stats = getSystemStats();
//   console.log(stats); // { cpuCount, loadAvg, memTotal, memFree, memUsedPercent }
//
//   const rec = recommendWorkers({ maxWorkers: 8, safetyMargin: 0.7 });
//   console.log(rec); // { recommended, reason, stats }

import os from 'node:os';

// Aktuelle System-Statistiken
export function getSystemStats() {
  const cpus = os.cpus();
  const loadAvg = os.loadavg();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;

  // CPU-Last: average of loadavg / cpuCount
  const cpuLoadPercent = (loadAvg[0] / cpus.length) * 100;
  const memUsedPercent = (usedMem / totalMem) * 100;

  return {
    cpuCount: cpus.length,
    loadAvg: loadAvg.map((l) => Math.round(l * 100) / 100),
    cpuLoadPercent: Math.round(cpuLoadPercent * 10) / 10,
    memTotalGB: Math.round((totalMem / 1024 ** 3) * 10) / 10,
    memFreeGB: Math.round((freeMem / 1024 ** 3) * 10) / 10,
    memUsedPercent: Math.round(memUsedPercent * 10) / 10,
  };
}

// Empfiehlt Worker-Anzahl basierend auf System-Auslastung.
// @param {object} opts
// @param {number} opts.maxWorkers     Hard limit (Default: CPU count)
// @param {number} opts.safetyMargin   0-1, Anteil der Ressourcen der frei bleiben soll (Default: 0.7 = 70%)
// @param {number} opts.minWorkers     Minimum (Default: 1)
export function recommendWorkers(opts = {}) {
  const {
    maxWorkers = os.cpus().length,
    safetyMargin = 0.7,
    minWorkers = 1,
  } = opts;

  const stats = getSystemStats();
  const availableCpu = stats.cpuCount * safetyMargin;
  const currentLoad = stats.loadAvg[0];

  // Wie viele Worker können noch starten ohne die CPU zu überlasten?
  // Jeder Worker benötigt ~1 CPU-Kern
  const remainingCores = Math.max(0, availableCpu - currentLoad);
  const recommended = Math.max(minWorkers, Math.min(maxWorkers, Math.floor(remainingCores)));

  let reason = '';
  if (stats.cpuLoadPercent > 80) {
    reason = `CPU stark ausgelastet (${stats.cpuLoadPercent}%), reduziere Worker`;
  } else if (stats.memUsedPercent > 85) {
    reason = `Memory stark ausgelastet (${stats.memUsedPercent}%), reduziere Worker`;
  } else if (recommended >= maxWorkers) {
    reason = `System hat Kapazität für ${maxWorkers} Worker`;
  } else {
    reason = `Basierend auf Load ${currentLoad} und ${stats.cpuCount} Kernen: ${recommended} Worker empfohlen`;
  }

  return { recommended, reason, stats };
}

// Überwacht Ressourcen über einen Zeitraum und sammelt Statistiken.
// @param {number} durationMs  Überwachungsdauer in Millisekunden
// @param {number} intervalMs  Messintervall (Default: 1000)
// @returns {Promise<{samples: Array, avg: object, peak: object}>}
export function monitorResources(durationMs, intervalMs = 1000) {
  return new Promise((resolve) => {
    const samples = [];
    const iv = setInterval(() => {
      samples.push(getSystemStats());
    }, intervalMs);
    setTimeout(() => {
      clearInterval(iv);
      // Durchschnitt und Peak berechnen
      const avg = {};
      const peak = {};
      const keys = ['cpuLoadPercent', 'memUsedPercent', 'loadAvg'];
      for (const k of ['cpuLoadPercent', 'memUsedPercent']) {
        avg[k] = Math.round((samples.reduce((s, x) => s + x[k], 0) / samples.length) * 10) / 10;
        peak[k] = Math.max(...samples.map((x) => x[k]));
      }
      avg.loadAvg = samples.reduce((s, x) => s + x.loadAvg[0], 0) / samples.length;
      peak.loadAvg = Math.max(...samples.map((x) => x.loadAvg[0]));
      resolve({ samples, avg, peak, durationMs });
    }, durationMs);
  });
}

// Formatiert Statistiken als lesbaren String
export function formatStats(stats) {
  return `CPU: ${stats.cpuCount} Kerne, Load: ${stats.loadAvg[0]} (${stats.cpuLoadPercent}%), ` +
    `Mem: ${stats.memUsedPercent}% verwendet (${stats.memFreeGB}/${stats.memTotalGB} GB frei)`;
}
