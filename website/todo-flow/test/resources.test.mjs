// Unit-Tests für resources.mjs (Phase 3b).
// Usage: node test/resources.test.mjs
import { getSystemStats, recommendWorkers, formatStats } from './resources.mjs';
import os from 'node:os';

let passed = 0, failed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  [PASS] ${name}`); }
  else { failed++; console.log(`  [FAIL] ${name}${detail ? ' — ' + detail : ''}`); }
}

console.log('=== Resources Unit-Tests (Phase 3b) ===\n');

// R1: getSystemStats()
{
  const stats = getSystemStats();
  check('R1.1 cpuCount > 0', stats.cpuCount > 0, `got ${stats.cpuCount}`);
  check('R1.2 cpuCount === os.cpus().length', stats.cpuCount === os.cpus().length);
  check('R1.3 loadAvg ist Array mit 3 Einträgen', Array.isArray(stats.loadAvg) && stats.loadAvg.length === 3);
  check('R1.4 cpuLoadPercent ist Zahl 0-100+', typeof stats.cpuLoadPercent === 'number' && stats.cpuLoadPercent >= 0);
  check('R1.5 memUsedPercent ist Zahl 0-100', typeof stats.memUsedPercent === 'number' && stats.memUsedPercent >= 0 && stats.memUsedPercent <= 100);
  check('R1.6 memTotalGB > 0', stats.memTotalGB > 0, `got ${stats.memTotalGB}`);
}

// R2: recommendWorkers() mit Default-Parametern
{
  const rec = recommendWorkers();
  check('R2.1 recommended ist Zahl >= 1', typeof rec.recommended === 'number' && rec.recommended >= 1, `got ${rec.recommended}`);
  check('R2.2 recommended <= cpuCount', rec.recommended <= os.cpus().length, `got ${rec.recommended}, cpuCount=${os.cpus().length}`);
  check('R2.3 reason ist String', typeof rec.reason === 'string' && rec.reason.length > 0);
  check('R2.4 stats ist Objekt', typeof rec.stats === 'object' && rec.stats !== null);
}

// R3: recommendWorkers() mit maxWorkers Limit
{
  const rec = recommendWorkers({ maxWorkers: 2 });
  check('R3.1 recommended <= maxWorkers (2)', rec.recommended <= 2, `got ${rec.recommended}`);
}

// R4: recommendWorkers() mit minWorkers
{
  const rec = recommendWorkers({ minWorkers: 3, maxWorkers: 8 });
  check('R4.1 recommended >= minWorkers (3)', rec.recommended >= 3, `got ${rec.recommended}`);
}

// R5: recommendWorkers() mit safetyMargin
{
  // safetyMargin=0.5 → nur 50% der CPU verfügbar
  const rec = recommendWorkers({ safetyMargin: 0.5, maxWorkers: 16 });
  check('R5.1 recommended <= cpuCount * 0.5', rec.recommended <= os.cpus().length * 0.5, `got ${rec.recommended}, cpuCount=${os.cpus().length}`);
}

// R6: formatStats()
{
  const stats = getSystemStats();
  const formatted = formatStats(stats);
  check('R6.1 formatStats gibt String zurück', typeof formatted === 'string');
  check('R6.2 Enthält "CPU"', formatted.includes('CPU'));
  check('R6.3 Enthält "Mem"', formatted.includes('Mem'));
  check('R6.4 Enthält Kern-Zahl', /\d+ Kerne/.test(formatted), formatted);
}

// R7: recommendWorkers() Edge-Cases
{
  // maxWorkers=1
  const rec1 = recommendWorkers({ maxWorkers: 1 });
  check('R7.1 maxWorkers=1 → recommended=1', rec1.recommended === 1, `got ${rec1.recommended}`);

  // maxWorkers=0 (sollte auf minWorkers zurückfallen)
  const rec0 = recommendWorkers({ maxWorkers: 0, minWorkers: 1 });
  check('R7.2 maxWorkers=0 → recommended >= 1', rec0.recommended >= 1, `got ${rec0.recommended}`);
}

console.log(`\n==== ERGEBNIS: ${passed}/${passed + failed} PASS ====`);
if (failed > 0) process.exit(1);
