import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityTracker } from '../lib/activity.js';
import { sumUsage } from '../lib/metrics.js';

function reading(
  fresh,
  read = 0,
  write = 0,
  out = 0,
  { source = 'responses', resets = 0, reason = 'append' } = {},
) {
  return {
    reason,
    state: {
      totals: sumUsage([{ fresh, read, write, out }]),
      coverage: { usageSource: source },
      quality: { resets },
    },
  };
}
const zero = sumUsage([]);

test('the watch clock excludes history and idle time rolls samples out of the last minute', () => {
  const track = activityTracker();
  const first = track.update(reading(2000, 90000, 10, 300, { reason: 'start' }), 3100);
  assert.deepEqual(first.delta, zero);
  assert.deepEqual(first.sinceStart, zero);
  assert.equal(first.tokensPerSecond, null);
  const next = track.update(reading(2005, 90080, 12, 313), 3600);
  assert.deepEqual(next.delta, { fresh: 5, read: 80, write: 2, out: 13, input: 87, total: 100 });
  assert.deepEqual(next.sinceStart, next.recent);
  assert.equal(next.tokensPerSecond, null);
  assert.equal(track.snapshot(5100).tokensPerSecond, 50);
  const same = track.update(reading(2005, 90080, 12, 313), 6100);
  assert.deepEqual(same.delta, zero);
  assert.equal(same.sinceStart.total, 100);
  const latest = track.update(reading(2015, 90080, 12, 333), 31100);
  assert.equal(latest.sinceStart.total, 130);
  assert.equal(latest.recent.total, 130);
  const rolling = track.snapshot(63600);
  assert.equal(rolling.windowMs, 60000);
  assert.equal(rolling.elapsedMs, 60500);
  assert.equal(rolling.recent.total, 30);
  assert.equal(rolling.tokensPerSecond, 0.5);
  const idle = track.snapshot(100000);
  assert.equal(idle.tokensPerSecond, 0);
  assert.deepEqual(idle.recent, zero);
  assert.deepEqual(idle.sinceStart, latest.sinceStart);
});

test('file rotation, timeline switches, corrected counters and reset events start a clean baseline', () => {
  const track = activityTracker();
  track.update(reading(20, 10), 0);
  assert.equal(track.update(reading(100, 10), 1000).delta.total, 80);
  for (const [i, [reason, event]] of [
    ['source', reading(9000, 9999, 0, 0, { source: 'snapshots' })],
    ['source', reading(10, 200)],
    ['correction', reading(9, 300)],
    ['counters', reading(30, 380, 0, 0, { resets: 1 })],
    ['reset', reading(2000, 500, 0, 0, { reason: 'reset' })],
  ].entries()) {
    const next = track.update(event, 2000 + i * 1000);
    assert.equal(next.baseline, reason);
    assert.equal(next.elapsedMs, 0);
    assert.equal(next.tokensPerSecond, null);
    for (const k of ['delta', 'recent', 'sinceStart']) assert.deepEqual(next[k], zero);
  }
  assert.equal(track.update(reading(2000, 500, 0, 50), 7000).tokensPerSecond, 50);
});

test('a log opened before its first usage record can count the first observed request', () => {
  const track = activityTracker();
  track.update(reading(0, 0, 0, 0, { reason: 'start', source: 'none' }), 0);
  assert.equal(track.snapshot(2000).tokensPerSecond, null);
  const next = track.update(reading(2, 10, 0, 4), 4000);
  assert.equal(next.sinceStart.total, 16);
  assert.equal(next.tokensPerSecond, 4);
});
