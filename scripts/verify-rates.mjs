// Reproducible stress cases for alert timing. The multiplier changes tokens
// per report. Randomized inter-arrival times also affect the observed rate.
import { measure, budgetNotifier, minute } from '../lib/budget.js';
import assert from 'node:assert/strict';

const scenarios = ['steady', 'variable', 'brief burst', 'resume', '4x', '8x'];
const options = { basis: 'total', day: 'rolling', spike: 3 };
const periodSeconds = [15, 39, 62, 95, 130, 180];
const trials = 100;

function run(scenario, spacing, seed) {
  let rng = seed;
  function random() {
    rng = Math.imul(16807, rng) >>> 0;
    return rng / 4294967296;
  }
  const session = { provider: 'Codex' };
  const series = { charges: [], marks: [] };
  let at = -90 * minute;
  while (at < 15 * minute) {
    at += Math.floor(spacing * 1000 * (0.45 + random() * 1.1));
    if (scenario === 'resume' && at < 0 && at > -40 * minute) continue;
    let tokens = Math.floor(1300 * (0.65 + random() * 0.7));
    if ((scenario === 'brief burst' || scenario === 'resume') && at >= 0 && at < minute) tokens *= 70;
    if (at >= 0 && scenario === '8x') tokens *= 8;
    if (at >= 0 && scenario === '4x') tokens *= 4;
    if (scenario === 'variable') tokens *= 1 + Math.round(random() * 10);
    series.charges.push({ at, fresh: tokens, out: 0, read: 0, write: 0, session });
  }
  const notify = budgetNotifier();
  const fired = [];
  for (let t = 0; t <= 15 * minute; t += 10000) {
    const result = measure(series, t, options);
    for (const alert of notify(result, false, t)) if (alert.state === 'spike') fired.push(t / 1000);
  }
  return fired;
}

const totals = { cases: 0, signals: 0, repeats: 0 };
for (const scenario of scenarios) {
  let detected = 0,
    repeats = 0;
  const perSpacing = [];
  for (const spacing of periodSeconds) {
    let count = 0;
    for (let trial = 0; trial < trials; trial++) {
      const fired = run(scenario, spacing, 1627183 + trial * 36181);
      if (fired.length) count++;
      repeats += Math.max(0, fired.length - 1);
      totals.cases++;
    }
    detected += count;
    perSpacing.push(count);
  }
  totals.signals += detected;
  totals.repeats += repeats;
  console.log(scenario, { detected, repeats, perSpacing });
  if (['steady', 'brief burst', 'resume'].includes(scenario)) assert.equal(detected, 0);
  if (scenario === '8x') assert.ok(detected >= 0.95 * periodSeconds.length * trials);
}
console.log(totals);
