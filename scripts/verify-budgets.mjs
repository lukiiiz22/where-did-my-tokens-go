// Accelerated integration check, separate from the wall-clock monitor.
// The oracle knows the intended traffic, never the contents of the files.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { usageIndex } from '../lib/usage-index.js';
import { reporter } from '../lib/usage.js';

process.env.TZ = 'America/New_York';
const minute = 60000;
const base = Date.UTC(2026, 9, 30);
const root = mkdtempSync(join(tmpdir(), 'wdmtg-week-'));
const source = join(root, 'rollouts');
const records = [];
const stamp = (t) => new Date(t).toISOString();
const reports = ['rolling', 'utc', 'local'].map((day, i) =>
  reporter({
    day,
    basis: i === 1 ? 'fresh' : 'total',
    hourly: 160000,
    daily: 2000000,
    spike: 3,
  }),
);
const checks = { polls: 0, windows: 0, records: 0, duplicates: 0, spikes: 0, restarts: 0 };
function emit(at, session, fresh, read, write, out, claude, repeat) {
  const key = 'example-' + records.length;
  const path = join(source, session + '.jsonl');
  const row = claude
    ? {
        type: 'assistant',
        sessionId: session,
        message: {
          id: key,
          usage: {
            input_tokens: fresh,
            cache_read_input_tokens: read,
            cache_creation_input_tokens: write,
            output_tokens: out,
          },
        },
      }
    : {
        type: 'token_usage_record',
        payload: {
          response_id: key,
          thread_id: session,
          usage: {
            input_tokens: fresh + read + write,
            cached_input_tokens: read,
            cache_write_input_tokens: write,
            output_tokens: out,
          },
        },
      };
  const line = JSON.stringify({ ...row, timestamp: stamp(at) }) + '\n';
  appendFileSync(path, line.repeat(repeat ? 2 : 1));
  utimesSync(path, at / 1000, at / 1000);
  records.push({ at, fresh, read, write, out, total: fresh + read + write + out, session });
  if (repeat) checks.duplicates++;
}
function verify(data, now, after, basis) {
  const current = records.filter((r) => r.at > after && r.at <= now);
  for (const key of ['total', 'fresh', 'read', 'write', 'out']) {
    const expected = current.reduce((n, r) => n + r[key], 0);
    assert.equal(data[key], expected, stamp(now) + ' ' + key);
  }
  assert.equal(data.sessions, new Set(current.map((r) => r.session)).size);
  assert.equal(data.budget.used, data[basis]);
  assert.equal(data.budget.state === 'reached', data[basis] >= data.budget.limit);
  checks.windows++;
}
try {
  mkdirSync(source);
  let scan;
  // Includes the 25-hour fall-back day in New York. Use the known UTC
  // midnight offsets for this week to check the product's local-date math.
  for (let i = 0; i < 7 * 24 * 60; i += 5) {
    const now = base + i * minute;
    if (i % 360 === 0) {
      scan = usageIndex({ root, live: true });
      checks.restarts++;
    }
    for (let j = 0; j < 5; j++) {
      const m = i - 4 + j;
      if (m < 0 || m % 180 >= 155) continue;
      const at = base + m * minute;
      const factor = m % 180 >= 75 && m % 180 < 85 ? 8 : 1;
      emit(
        at,
        'codex-' + Math.floor(m / 90),
        factor * 450,
        factor * 1500,
        0,
        factor * 50,
        false,
        m % 11 === 0,
      );
      if (m % 3 === 0) emit(at, 'claude-' + Math.floor(m / 130), 80, 310, 35, 25, true, m % 7 === 0);
    }
    if (i > 0 && i % 90 === 0) {
      const old = join(source, 'codex-' + (i / 90 - 1) + '.jsonl');
      renameSync(old, old.replace('.jsonl', '.ndjson'));
    }
    const data = await scan(now);
    for (const report of reports) {
      const result = report(data, now);
      assert.equal(result.coverage.partial, false);
      const utc = now - (now % 86400000);
      const offset = now < Date.UTC(2026, 10, 1, 6) ? 4 : 5;
      const localDate = new Date(now - offset * 3600000);
      const localMidnight = Date.UTC(
        localDate.getUTCFullYear(),
        localDate.getUTCMonth(),
        localDate.getUTCDate(),
      );
      const local = localMidnight + (localMidnight <= Date.UTC(2026, 10, 1) ? 4 : 5) * 3600000;
      const after = { rolling: now - 86400000, utc: utc - 1, local: local - 1 }[result.day.mode];
      verify(result.hour, now, now - 3600000, result.basis);
      verify(result.day, now, after, result.basis);
      if (result.day.mode === 'rolling' && result.rate.status === 'spike') checks.spikes++;
    }
    checks.polls++;
  }
  checks.records = records.length;
  assert.ok(checks.spikes > 0);
  console.log('Seven simulated days passed, including a 25-hour local day.');
  console.log(JSON.stringify(checks));
} finally {
  rmSync(root, { recursive: true, force: true });
}
