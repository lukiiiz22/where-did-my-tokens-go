import { sumUsage } from './metrics.js';
import type { Counters, Coverage, Totals } from './types.js';
import type { Reading } from './watch.js';

type Baseline = 'start' | 'reset' | 'source' | 'counters' | 'correction';
export type Activity = {
  baseline: Baseline;
  elapsedMs: number;
  windowMs: number;
  delta: Totals;
  sinceStart: Totals;
  recent: Totals;
  tokensPerSecond: number | null;
};

function difference(current: Totals, previous: Totals) {
  const { fresh, read, write, out } = current;
  return sumUsage([
    {
      fresh: fresh - previous.fresh,
      read: read - previous.read,
      write: write - previous.write,
      out: out - previous.out,
    },
  ]);
}

// Poll time measures when usage became visible. Never expose log timestamps or
// count pre-existing history when the file or the selected timeline changes.
export function activityTracker() {
  let initial: Totals | undefined;
  let previous = sumUsage([]),
    delta = sumUsage([]);
  let source: Coverage['usageSource'] = 'none';
  let start = 0,
    resets = 0;
  let baseline: Baseline = 'start';
  const samples: (Counters & { at: number })[] = [];

  function snapshot(now: number): Activity {
    while (samples.length && samples[0].at <= now - 60000) samples.shift();
    const elapsedMs = Math.max(0, Math.round(now - start));
    const windowMs = Math.min(60000, elapsedMs);
    const recent = sumUsage(samples);
    return {
      baseline,
      elapsedMs,
      windowMs,
      delta,
      recent,
      sinceStart: difference(previous, initial ?? previous),
      tokensPerSecond:
        source === 'none' || windowMs < 1000 ? null : Math.round((recent.total * 10000) / windowMs) / 10,
    };
  }
  function update({ reason, state }: Reading, now: number) {
    const { totals, quality, coverage } = state;
    const change = difference(totals, previous);
    let rebase: Baseline | undefined;
    if (reason !== 'append') rebase = reason;
    else if (!initial) rebase = 'start';
    else if (source !== 'none' && coverage.usageSource !== source) rebase = 'source';
    else if (quality.resets !== resets) rebase = 'counters';
    else if (Object.values(change).some((n) => n < 0)) rebase = 'correction';
    if (rebase) {
      initial = totals;
      start = now;
      baseline = rebase;
      samples.length = 0;
      delta = sumUsage([]);
    } else {
      delta = change;
      if (delta.total) samples.push({ ...delta, at: now });
    }
    previous = totals;
    resets = quality.resets;
    source = coverage.usageSource;
    return snapshot(now);
  }
  return { update, snapshot };
}
