import type { Counters, Provider, Totals } from './types.js';

export const minute = 60_000;
export const hour = 60 * minute;
export const day = 24 * hour;

export type Basis = 'total' | 'fresh';
export type Day = 'rolling' | 'local' | 'utc';
export type BudgetOptions = {
  basis: Basis;
  day: Day;
  hourly?: number;
  daily?: number;
  spike: number | null;
};

// A logical session has only an in-memory handle. Neither it nor the event times
// are part of an export. A copied response can belong to only one session.
export type SessionRef = { provider: Provider; project?: string };
export type Charge = Counters & { at: number; session: SessionRef };
export type Mark = { at: number; session: SessionRef; kind: 'start' | 'end' | 'compact' };
export type Series = { charges: Charge[]; marks: Mark[] };

function empty(): Totals {
  return { total: 0, fresh: 0, write: 0, read: 0, out: 0, input: 0 };
}

function add(dest: Totals, u: Counters) {
  dest.fresh += u.fresh;
  dest.read += u.read;
  dest.write += u.write;
  dest.out += u.out;
  dest.input = dest.fresh + dest.read + dest.write;
  dest.total = dest.input + dest.out;
  if (!Number.isSafeInteger(dest.total)) throw Error('Token totals exceed the safe integer range.');
}

function value(u: Counters, basis: Basis) {
  return basis === 'fresh' ? u.fresh : u.fresh + u.read + u.out + u.write;
}

// A rolling window excludes its left endpoint. Calendar days include midnight
// and can be shorter or longer than 24 hours when the local time changes.
function dayWindow(now: number, mode: Day) {
  if (mode === 'rolling') return { after: now - day, rollover: null };
  const d = new Date(now);
  const start = mode === 'utc' ? d.setUTCHours(0, 0, 0, 0) : d.setHours(0, 0, 0, 0);
  const rollover = mode === 'utc' ? d.setUTCDate(d.getUTCDate() + 1) : d.setDate(d.getDate() + 1);
  return { after: start - 1, rollover };
}

const seconds = (ms: number) => Math.max(0, Math.ceil(ms / 1000));

export function budgetState(used: number, limit: number) {
  return used >= limit ? 'reached' : used >= Math.ceil(limit * 0.8) ? 'near' : 'ok';
}

function budget(
  totals: Totals,
  limit: number | undefined,
  basis: Basis,
  events: Charge[],
  after: number,
  now: number,
  rollover: number | null = null,
) {
  if (limit === undefined) return null;
  const used = totals[basis];
  const state = budgetState(used, limit);
  let belowInSeconds: number | null = null;
  if (state === 'reached') {
    if (rollover !== null) belowInSeconds = seconds(rollover - now);
    else {
      let balance = used;
      for (const u of events) {
        if (u.at <= after || u.at > now) continue;
        balance -= value(u, basis);
        if (balance < limit) {
          belowInSeconds = seconds(u.at - after);
          break;
        }
      }
    }
  }
  return { state, limit, used, remaining: Math.max(0, limit - used), belowInSeconds } as const;
}

// The fast reference uses the previous hour. Slow agents may record only
// one response every few minutes. For those, try eight 15-minute intervals.
const lookback = 135;
function paceWindow(minutes: number[], width: 1 | 3) {
  const blocks: number[] = [],
    history: number[] = [],
    latest: number[] = [];
  const span = 5 * width;
  const count = width === 1 ? 13 : 9;
  for (let i = 0; i < count; i++) {
    let tokens = 0,
      active = 0;
    for (let j = 0; j < 5; j++) {
      let slice = 0;
      for (let k = 0; k < width; k++) slice += minutes[i * span + j * width + k];
      if (slice > 0) active++;
      if (i === 0) latest.push(slice);
      tokens += slice;
    }
    if (!Number.isSafeInteger(tokens)) throw Error('Token totals exceed the safe integer range.');
    blocks.push(tokens);
    if (i && active >= 3) history.push(tokens);
  }
  history.sort((a, b) => a - b);
  const samples = history.length;
  const median =
    samples < 3 ? null : history[Math.floor((samples - 1) / 2)] / 2 + history[Math.floor(samples / 2)] / 2;
  return { span, blocks, samples, median, latest };
}
function pace(minutes: number[], factor: number | null) {
  const fast = paceWindow(minutes, 1);
  const slow = fast.samples < 6 ? paceWindow(minutes, 3) : null;
  const window = slow && slow.samples >= 3 ? slow : fast;
  const { span, latest, samples, median } = window;
  const recent = window.blocks[0];
  const multiple = median === null ? null : Math.round(100 * (recent / median)) / 100;
  // One unusually large response can straddle two time bins in a burst.
  // Require three substantial bins, even when the baseline is small.
  const threshold =
    median !== null && factor !== null ? Math.max((median / 5) * factor, recent / 10) : Infinity;
  const sustained = latest.filter((amount) => amount >= threshold).length >= 3;
  const high =
    factor !== null && median !== null && recent >= span * 200 && recent >= median * factor && sustained;
  const status =
    factor === null
      ? 'off'
      : !fast.blocks[0]
        ? 'quiet'
        : median === null
          ? 'learning'
          : high
            ? 'spike'
            : 'normal';
  return {
    status,
    factor,
    windowMinutes: span,
    recent,
    median,
    samples,
    multiple,
    lastHour5m: fast.blocks.slice(0, 12).reverse(),
  } as const;
}

// Input is in event-time order, oldest first. Output contains counters, relative
// ages and fixed labels only, even when a transcript contains private data.
export function measure(
  series: Series,
  now: number,
  options: BudgetOptions,
  onProjects?: (labels: string[]) => void,
) {
  const { charges, marks } = series;
  const { after, rollover } = dayWindow(now, options.day);
  const hourly = empty(),
    daily = empty();
  const minutes = new Array<number>(lookback).fill(0);
  const contributors = new Map<SessionRef, { hour: Totals; day: Totals; last: number }>();
  const byProvider = new Map<Provider, { hour: Totals; day: Totals }>();
  const inHour = new Set<SessionRef>(),
    inDay = new Set<SessionRef>();
  const open = new Map<SessionRef, number>();
  let compactions = 0,
    starts = 0;
  for (const m of marks) {
    if (m.at > now) break;
    if (m.kind === 'compact') {
      if (m.at > now - hour) compactions++;
    } else if (m.kind === 'start') {
      open.set(m.session, m.at);
      if (m.at > now - hour) starts++;
    } else open.delete(m.session);
  }
  let oldest = now;
  for (const t of open.values()) oldest = Math.min(oldest, t);
  const openUsage = empty();
  let last: number | undefined,
    observations = 0;
  for (const u of charges) {
    if (u.at > now) break;
    const opened = open.get(u.session);
    if (opened !== undefined && u.at >= opened && u.at > now - day) add(openUsage, u);
    if (u.at <= Math.min(after, now - lookback * minute)) continue;
    const age = now - u.at;
    if (age < lookback * minute) {
      const at = Math.floor(age / minute);
      minutes[at] += value(u, options.basis);
      if (!Number.isSafeInteger(minutes[at])) throw Error('Token totals exceed the safe integer range.');
    }
    if (age >= hour && u.at <= after) continue;
    last = u.at;
    observations++;
    const s = u.session;
    let row = contributors.get(s);
    if (!row) contributors.set(s, (row = { hour: empty(), day: empty(), last: u.at }));
    row.last = u.at;
    let client = byProvider.get(s.provider);
    if (!client) byProvider.set(s.provider, (client = { hour: empty(), day: empty() }));
    if (age < hour) {
      add(hourly, u);
      add(row.hour, u);
      add(client.hour, u);
      inHour.add(s);
    }
    if (u.at > after) {
      add(daily, u);
      add(row.day, u);
      add(client.day, u);
      inDay.add(s);
    }
  }
  const byUsage = (a: { hour: Totals; day: Totals }, b: { hour: Totals; day: Totals }) =>
    b.hour[options.basis] - a.hour[options.basis] || b.day[options.basis] - a.day[options.basis];
  const ranked = Array.from(contributors)
    .sort(([, a], [, b]) => byUsage(a, b) || b.last - a.last)
    .slice(0, 5);
  // Local labels go directly to the TTY. Never attach them to an export.
  onProjects?.(ranked.map(([session]) => session.project ?? '—'));
  const top = ranked.map(([s, r]) => ({
    provider: s.provider,
    hour: r.hour[options.basis],
    day: r.day[options.basis],
    lastUsageSecondsAgo: seconds(now - r.last),
  }));
  return {
    basis: options.basis,
    hour: {
      ...hourly,
      sessions: inHour.size,
      budget: budget(hourly, options.hourly, options.basis, charges, now - hour, now),
    },
    day: {
      ...daily,
      mode: options.day,
      sessions: inDay.size,
      budget: budget(daily, options.daily, options.basis, charges, after, now, rollover),
    },
    rate: pace(minutes, options.spike),
    activity: {
      observations,
      lastUsageSecondsAgo: last === undefined ? null : seconds(now - last),
      state: last === undefined ? 'unknown' : now - last >= 5 * minute ? 'quiet' : 'recent',
      turnStartsLastHour: starts,
      compactionsLastHour: compactions,
      openTurns: open.size,
      sinceOpen: open.size ? { ...openUsage, cappedAt24h: oldest <= now - day } : null,
      oldestOpenSeconds: open.size ? seconds(now - oldest) : null,
    },
    clients: Array.from(byProvider, ([provider, r]) => ({ provider, ...r })).sort(byUsage),
    top,
  } as const;
}

export type Measurement = ReturnType<typeof measure>;
export type BudgetAlert =
  | { kind: 'hour' | 'day'; state: 'near' | 'reached' | 'below-limit' | 'clear' }
  | { kind: 'rate'; state: 'spike' | 'clear' }
  | { kind: 'coverage'; state: 'partial' | 'clear' };

// Alert only on transitions. A little headroom prevents a rolling window
// oscillating near a boundary from producing a notification on every poll.
export function budgetNotifier() {
  const previous = { hour: 0, day: 0 };
  let midnight: number | null = null;
  let spiking = false,
    cooledSince: number | undefined,
    partial = false;
  return (view: Measurement, incomplete: boolean | null, now = Date.now()) => {
    const alerts: BudgetAlert[] = [];
    for (const kind of ['hour', 'day'] as const) {
      const b = view[kind].budget;
      if (!b) continue;
      if (kind === 'day' && view.day.mode !== 'rolling') {
        const { rollover } = dayWindow(now, view.day.mode);
        // A new day can start over budget before the first wake-up poll.
        if (rollover !== midnight) {
          if (previous.day && b.state === 'ok') alerts.push({ kind, state: 'clear' });
          previous.day = 0;
        }
        midnight = rollover;
      }
      const level = b.state === 'reached' ? 2 : b.state === 'near' ? 1 : 0;
      if (level > previous[kind]) {
        alerts.push({ kind, state: level === 2 ? 'reached' : 'near' });
        previous[kind] = level;
      } else if (previous[kind] && b.used < b.limit * 0.75) {
        previous[kind] = 0;
        alerts.push({ kind, state: 'clear' });
      } else if (previous[kind] === 2 && b.used < b.limit * 0.95) {
        // Re-arm the hard threshold independently. A single episode gets
        // exactly one clear, even when tokens expire over several polls.
        previous[kind] = 1;
        alerts.push({ kind, state: 'below-limit' });
      }
    }
    // A moving bucket can lose and regain evidence while the same burst is
    // still happening. Re-arm only after a whole quiet or non-spiking window.
    const { status, median, factor, recent } = view.rate;
    const cooled = median === null || factor === null || recent < 0.8 * factor * median;
    if (status === 'spike') {
      if (!spiking) alerts.push({ kind: 'rate', state: 'spike' });
      spiking = true;
      cooledSince = undefined;
    } else if (spiking) {
      cooledSince = cooled ? (cooledSince ?? now) : undefined;
      if (status === 'quiet' || (cooledSince !== undefined && now - cooledSince >= 5 * minute)) {
        alerts.push({ kind: 'rate', state: 'clear' });
        spiking = false;
        cooledSince = undefined;
      }
    }
    if (incomplete !== null && partial !== incomplete) {
      alerts.push({ kind: 'coverage', state: incomplete ? 'partial' : 'clear' });
      partial = incomplete;
    }
    return alerts;
  };
}
