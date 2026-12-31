import assert from 'node:assert/strict';
import { test } from 'node:test';
import { budgetNotifier, day, hour, measure, minute } from '../lib/budget.js';
import { usageDemo } from '../lib/usage-demo.js';
import { tokenLimit } from '../lib/commands.js';
import { budgetExitCode, reporter } from '../lib/usage.js';

const now = Date.UTC(2026, 11, 31, 23, 59, 59, 999);
const session = { provider: 'Codex' };
const options = { basis: 'total', day: 'rolling', spike: 3 };
const point = (at, fresh = 1, read = 0, s = session) => ({ at, fresh, read, write: 0, out: 0, session: s });
function view(points, settings = {}, clock = now, marks = []) {
  return measure({ charges: [...points].sort((a, b) => a.at - b.at), marks }, clock, {
    ...options,
    ...settings,
  });
}

test('token budgets accept whole tokens and exact decimal suffixes only', () => {
  assert.equal(tokenLimit(undefined), undefined);
  for (const [text, value] of [
    ['1', 1],
    ['1.5k', 1500],
    ['002K', 2000],
    ['0.008m', 8000],
    ['1.001B', 1001000000],
    ['0.001k', 1],
  ])
    assert.equal(tokenLimit(text), value);
  for (const bogus of [
    '',
    '-1',
    '0',
    '0.5',
    '5t',
    'dog',
    '1e6',
    '1,000',
    '0.0001m',
    ' 1',
    '9.9billion',
    'NaN',
    'Infinity',
    '9007199254740992',
  ])
    assert.throws(() => tokenLimit(bogus), /budget|tokens/);
});

test('rolling windows exclude the left endpoint, carry across midnight and do not count future events', () => {
  const other = { provider: 'Claude Code' };
  const points = [
    point(now - day, 300),
    point(now - day + 1, 16),
    point(now - hour, 8, 0, other),
    point(now - hour + 1, 4),
    point(now, 2, 0, other),
    point(now + 2, 1),
  ];
  const s = view(points, { hourly: 6, daily: 19 });
  assert.deepEqual([s.hour.total, s.day.total, s.hour.sessions, s.day.sessions], [6, 30, 2, 2]);
  assert.equal(s.hour.budget.belowInSeconds, 1);
  assert.equal(s.day.budget.belowInSeconds, 1);
  assert.equal(s.day.budget.remaining, 0);
  assert.equal(s.hour.budget.state, 'reached');
  assert.deepEqual(
    s.clients.map((c) => [c.provider, c.hour.total, c.day.total]),
    [
      ['Codex', 4, 20],
      ['Claude Code', 2, 10],
    ],
  );
  const next = view(points, { hourly: 6, daily: 19 }, now + 1);
  assert.deepEqual([next.hour.total, next.day.total], [2, 14]);
  assert.equal(next.day.budget.remaining, 5);
  assert.equal(next.hour.budget.belowInSeconds, null);
});

test('daily boundaries can use the UTC calendar without clearing the moving hourly cap', () => {
  const midnight = now + 1;
  const points = [point(now, 900), point(midnight, 100)];
  const s = view(points, { day: 'utc', daily: 100 }, midnight);
  assert.equal(s.day.total, 100);
  assert.equal(s.hour.total, 1000);
  assert.equal(s.day.budget.belowInSeconds, 86400);
  assert.equal(view(points, {}, midnight).day.total, 1000);
});

test('local calendar days account for spring and autumn clock changes', (t) => {
  const tz = process.env.TZ;
  t.after(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });
  process.env.TZ = 'America/New_York';
  for (const [iso, hours] of [
    ['2026-03-08T00:00:00-05:00', 23],
    ['2026-11-01T00:00:00-04:00', 25],
  ]) {
    const time = Date.parse(iso);
    const points = [point(time - 1, 300), point(time, 4)];
    const decision = view(points, { day: 'local', daily: 4 }, time);
    assert.equal(decision.day.budget.belowInSeconds, hours * 3600);
    assert.equal(view(points, { day: 'local' }, time + hours * hour - 1).day.total, 4);
    assert.equal(view(points, { day: 'local' }, time + hours * hour).day.total, 0);
  }
});

test('fresh-input limits do not count cache reads, writes or output', () => {
  const u = { ...point(now, 0, 1_000_000), write: 25_000, out: 1500 };
  const s = view([u, point(now, 25)], { hourly: 100, basis: 'fresh' });
  assert.equal(s.hour.total, 1_026_525);
  assert.equal(s.hour.budget.used, 25);
  assert.equal(s.hour.budget.state, 'ok');
  assert.equal(s.rate.recent, 25);
  assert.equal(s.top[0].hour, 25);
});

test('a rolling budget can expire without another model call', () => {
  const rows = [point(now - 59 * minute, 200), point(now - 45 * minute, 600), point(now - 8 * minute, 700)];
  const s = view(rows, { hourly: 1000 });
  assert.equal(s.hour.budget.belowInSeconds, 900);
  assert.equal(s.activity.state, 'quiet');
  assert.equal(view(rows, { hourly: 1000 }, now + 15 * minute).hour.budget.state, 'ok');
});

const samples = (n, amount = 200, start = 5) =>
  Array.from({ length: n }, (_, i) => point(now - (start + i) * minute - 1, amount));

test('spikes require repeated high minutes and a non-idle history', () => {
  const warm = samples(30);
  const burst = samples(5, 1000, 0);
  const v = view([...warm, ...burst]);
  assert.deepEqual([v.rate.status, v.rate.median, v.rate.multiple, v.rate.samples], ['spike', 1000, 5, 6]);
  assert.equal(v.rate.lastHour5m.at(-1), 5000);
  assert.equal(
    v.rate.lastHour5m.reduce((a, b) => a + b),
    v.hour.total,
  );
  assert.equal(view([...samples(10), ...burst]).rate.status, 'learning');
  assert.equal(view([...warm, ...burst], { spike: 6 }).rate.status, 'normal');
  assert.equal(view([...warm, ...burst], { spike: null }).rate.status, 'off');
  assert.equal(view([...warm, ...burst], {}, now + 5 * minute).rate.status, 'quiet');
  assert.equal(view([...warm, ...samples(4, 1, 1), point(now, 1000000)]).rate.status, 'normal');
  assert.equal(view([...samples(30, 1), ...samples(5, 16, 0)]).rate.status, 'normal');
  // Model context reuse is not new input.
  const cached = burst.map((e) => ({ ...e, fresh: 200, read: 800 }));
  assert.equal(view([...warm, ...cached], { basis: 'fresh' }).rate.status, 'normal');
  assert.equal(view([...warm, ...cached]).rate.status, 'spike');
});

test('a quiet turn has an age but never generates a failure alert', () => {
  const marks = [
    { session, kind: 'start', at: now - 32 * hour },
    { session, kind: 'compact', at: now - 4 * minute },
  ];
  const notify = budgetNotifier();
  const quiet = view([point(now - 30 * minute)], {}, now, marks);
  assert.equal(quiet.activity.oldestOpenSeconds, 32 * 3600);
  assert.equal(quiet.activity.compactionsLastHour, 1);
  assert.equal(quiet.activity.state, 'quiet');
  assert.deepEqual(notify(quiet, false), []);
  const ended = view([], {}, now, [...marks, { session, kind: 'end', at: now }]);
  assert.equal(ended.activity.openTurns, 0);
  assert.equal(ended.activity.oldestOpenSeconds, null);
  assert.equal(ended.activity.state, 'unknown');
  assert.deepEqual(notify(ended, false), []);
});

test('limits alert on transitions, with headroom to rearm', () => {
  const notify = budgetNotifier();
  const run = (v) => notify(view([point(now, v)], { hourly: 100 }), false).map((x) => x.state);
  assert.deepEqual([79, 80, 81, 100, 101, 99, 100, 96, 94, 100, 71, 80].map(run), [
    [],
    ['near'],
    [],
    ['reached'],
    [],
    [],
    [],
    [],
    ['below-limit'],
    ['reached'],
    ['clear'],
    ['near'],
  ]);
});

test('synthetic replay goes from normal to near to over and then ages out', () => {
  const report = reporter(options, true);
  const run = (t) => {
    const data = usageDemo(t);
    return report(data, data.now);
  };
  const slow = run(40);
  assert.equal(slow.hour.total, 80000);
  assert.equal(slow.hour.sessions, 1);
  assert.equal(slow.rate.multiple, 1);
  assert.equal(budgetExitCode(slow), 0);
  assert.deepEqual(run(42).alerts, []);
  assert.deepEqual(
    run(43).alerts.map((a) => a.state),
    ['near', 'near', 'spike'],
  );
  assert.deepEqual(run(44).alerts, []);
  const fast = run(45);
  assert.deepEqual(
    fast.alerts.map((a) => a.state),
    ['reached', 'reached'],
  );
  assert.equal(fast.day.sessions, 3);
  assert.equal(fast.hour.total, 160000);
  assert.equal(fast.hour.sessions, 2);
  assert.equal(fast.day.total, 200000);
  assert.equal(fast.rate.multiple, 8);
  assert.equal(fast.rate.recent, 80000);
  assert.equal(fast.rate.median, 10000);
  assert.equal(budgetExitCode(fast), 2);
  assert.deepEqual(run(50).alerts, [{ kind: 'rate', state: 'clear' }]);
  assert.equal(run(105).hour.total, 0);
  assert.equal(run(1485).day.total, 0);
});

test('token arithmetic rejects an unsafe sum', () => {
  assert.throws(() => view([point(now, Number.MAX_SAFE_INTEGER), point(now, 1)]), /safe integer/);
});

test('sparse long-running sessions get a longer reference and one alert per burst', () => {
  const rows = Array.from({ length: 40 }, (_, i) => point(now - (i * 3 + 1) * minute, i < 5 ? 8000 : 1000));
  const v = view(rows);
  assert.deepEqual(
    [v.rate.windowMinutes, v.rate.recent, v.rate.median, v.rate.status],
    [15, 40000, 5000, 'spike'],
  );
  const notify = budgetNotifier();
  const stable = view(samples(60, 200, 0));
  assert.deepEqual(notify(v, false, now), [{ kind: 'rate', state: 'spike' }]);
  assert.deepEqual(notify(stable, false, now + minute), []);
  assert.deepEqual(notify(v, false, now + 4 * minute), []);
  assert.deepEqual(notify(stable, false, now + 5 * minute), []);
  assert.deepEqual(notify(stable, false, now + 10 * minute), [{ kind: 'rate', state: 'clear' }]);
  assert.deepEqual(notify(v, false, now + 11 * minute), [{ kind: 'rate', state: 'spike' }]);
});

test('a brief burst straddling a minute boundary does not cause a spike', () => {
  const rows = [
    ...samples(30),
    point(now - minute, 25000),
    point(now - minute + 1, 24000),
    point(now - 2 * minute, 700),
  ];
  const v = view(rows);
  assert.ok(v.rate.multiple > 40);
  assert.equal(v.rate.status, 'normal');
});

test('a calendar budget re-arms across midnight even if the next poll is already high', () => {
  const notify = budgetNotifier();
  for (const time of [now, now + 1]) {
    const v = view([point(time, 120)], { day: 'utc', daily: 100 }, time);
    assert.deepEqual(notify(v, false, time), [{ kind: 'day', state: 'reached' }]);
  }
});

test('open-turn usage is limited to the last 24 hours and excludes earlier history', () => {
  const other = { provider: 'Codex' };
  const marks = [
    { session, kind: 'start', at: now - 2 * day },
    { session: other, kind: 'start', at: now - hour },
  ];
  const v = view(
    [
      point(now - day - 1, 800),
      point(now - day + 1, 50),
      point(now - hour - 1, 70, 0, other),
      point(now - 1, 20, 0, other),
    ],
    {},
    now,
    marks,
  );
  assert.equal(v.activity.openTurns, 2);
  assert.equal(v.activity.sinceOpen.total, 70);
  assert.equal(v.activity.sinceOpen.cappedAt24h, true);
});

test('one budget episode produces one clear even when use drops in stages', () => {
  const notify = budgetNotifier();
  const run = (used) => notify(view([point(now, used)], { hourly: 100 }), false, now).map((a) => a.state);
  assert.deepEqual([100, 95, 90, 79, 81, 75, 70, 68, 80, 100, 0].map(run), [
    ['reached'],
    [],
    ['below-limit'],
    [],
    [],
    [],
    ['clear'],
    [],
    ['near'],
    ['reached'],
    ['clear'],
  ]);
});

test('a new calendar day clears the prior warning latch even inside the hysteresis band', () => {
  const notify = budgetNotifier();
  const run = (used, t) =>
    notify(view([point(t, used)], { daily: 100, day: 'utc' }, t), false, t).map((x) => x.state);
  assert.deepEqual(run(99, now), ['near']);
  assert.deepEqual(run(79, now + 1), ['clear']);
  assert.deepEqual(run(82, now + 2), ['near']);
});
