import { setTimeout as delay } from 'node:timers/promises';
import { budgetNotifier, measure, type BudgetOptions, type Measurement, type BudgetAlert } from './budget.js';
import { demoLimits } from './commands.js';
import { demoMinutes, usageDemo } from './usage-demo.js';
import type { Combined, Scope } from './usage-log.js';
import { usageIndex } from './usage-index.js';

export type UsageOptions = Scope &
  BudgetOptions & {
    root?: string;
    interval: number;
    demo: boolean;
    live: boolean;
  };

export type Summary = Measurement & {
  version: 1;
  scope: 'current' | 'filtered' | 'all';
  type: 'usage';
  demo: boolean;
  coverage: Combined['coverage'];
  alerts: BudgetAlert[];
};

export function budgetExitCode(view: Summary) {
  if ([view.hour, view.day].some((w) => w.budget?.state === 'reached')) return 2;
  if (view.coverage.partial || !view.coverage.timed) return 3;
  return 0;
}

export function reporter(options: BudgetOptions & Scope & { root?: string; live?: boolean }, demo = false) {
  const notify = budgetNotifier();
  let pendingSince: number | undefined;
  const limits =
    demo && options.hourly === undefined && options.daily === undefined
      ? { ...options, ...demoLimits(options.basis) }
      : options;
  return ({ series, coverage }: Combined, now: number): Summary => {
    const view = measure(series, now, limits, options.onProjects);
    // A writer can split a line across flushes. Report incomplete coverage
    // immediately, but do not ring for an ordinary short-lived append.
    pendingSince = options.live && coverage.pendingOnly ? (pendingSince ?? now) : undefined;
    const settling = pendingSince !== undefined && now - pendingSince < 15000;

    return {
      version: 1,
      type: 'usage',
      scope: options.thread
        ? 'current'
        : options.provider || options.filter || options.root
          ? 'filtered'
          : 'all',
      demo,
      ...view,
      coverage,
      alerts: notify(view, settling ? null : coverage.partial || !coverage.timed, now),
    };
  };
}

export async function* summaries(options: UsageOptions, signal: AbortSignal) {
  const report = reporter(options, options.demo);
  if (options.demo) {
    for (const elapsed of options.live ? demoMinutes : [45]) {
      if (signal.aborted) return;
      const sample = usageDemo(elapsed, options.day);
      yield report(sample, sample.now);
      if (options.live && elapsed < 45) await delay(options.interval, undefined, { signal });
    }
    return;
  }
  const poll = usageIndex(options);
  do {
    const data = await poll(Date.now(), signal);
    if (signal.aborted) return;
    yield report(data, Date.now());
    if (options.live) await delay(options.interval, undefined, { signal });
  } while (options.live && !signal.aborted);
}
