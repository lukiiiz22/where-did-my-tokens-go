import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appendFileSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { usageIndex } from '../lib/usage-index.js';
import { combine, eventTime, maxEntries, retention, UsageLog } from '../lib/usage-log.js';
import { budgetExitCode, reporter } from '../lib/usage.js';
import { day, hour, minute } from '../lib/budget.js';

const now = Date.now() - 1000;
const iso = (t) => new Date(t).toISOString();
const options = { basis: 'total', day: 'rolling', hourly: 1000, spike: 3 };
const sample = (id, n = 100, t = now, stream = 'test') => ({
  type: 'token_usage_record',
  timestamp: iso(t),
  payload: {
    response_id: id,
    thread_id: stream,
    usage: { input_tokens: n, output_tokens: 10, cached_input_tokens: 10 },
  },
});
const snap = (total, at = now, last = undefined) => ({
  timestamp: iso(at),
  type: 'event_msg',
  payload: {
    type: 'token_count',
    info: {
      total_token_usage: { input_tokens: total, output_tokens: 0 },
      last_token_usage: last === undefined ? null : { input_tokens: last, output_tokens: 0 },
    },
  },
});
const message = (id, n, t = now) => ({
  type: 'assistant',
  timestamp: iso(t),
  sessionId: 'private-claude',
  cwd: '/sensitive/top-secret',
  message: {
    id,
    usage: { input_tokens: 5, cache_read_input_tokens: 20, cache_creation_input_tokens: 4, output_tokens: n },
    content: 'sample-private-body',
  },
});
const line = (x) => JSON.stringify(x) + '\n';
function fixture(t, settings = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wdmtg-meter-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const p = (name) => join(root, name);
  const save = (name, ...events) => writeFileSync(p(name), events.map(line).join(''));
  const poll = usageIndex({ root, live: true, ...settings });
  const report = reporter(options);
  const scan = async (time = now) => report(await poll(time), time);
  return { root, p, save, scan, poll };
}

test('parse timestamps with offsets and reject unsupported local or impossible dates', () => {
  assert.equal(eventTime('2026-12-31T19:00:00.123456-05:00'), Date.parse('2027-01-01T00:00:00.123Z'));
  for (const t of [
    '2026-02-29T09:00:00Z',
    '2026-12-31T11:00:00',
    '2026-01-01',
    1,
    {},
    false,
    null,
    undefined,
  ])
    assert.ok(Number.isNaN(eventTime(t)));
});

test('both providers, forks, hard links and streamed messages are counted once without exporting raw data', async (t) => {
  const { p, save, scan } = fixture(t);
  save('a.jsonl', sample('same', 100, now - 1), sample('b', 300, now - hour, 'private-second'));
  copyFileSync(p('a.jsonl'), p('copy.ndjson'));
  linkSync(p('a.jsonl'), p('link.jsonl'));
  save('fork.jsonl', sample('same', 100, now, 'private-fork'), sample('unique', 130, now, 'private-fork'));
  save('c.jsonl', message('same', 1), message('same', 13), message('same', 5));
  save('unsupported.jsonl', { type: 'unknown' });
  mkdirSync(p('.hidden'));
  save('.hidden/d.jsonl', sample('hidden', 9000));
  symlinkSync(p('.hidden/d.jsonl'), p('skip.jsonl'));
  const v = await scan();
  assert.equal(v.hour.total, 110 + 140 + 42);
  assert.equal(v.hour.fresh, 90 + 120 + 5);
  assert.equal(v.hour.write, 4);
  assert.equal(v.day.total, 110 + 140 + 42 + 310);
  assert.equal(v.hour.sessions, 3);
  assert.equal(v.day.sessions, 4);
  assert.equal(v.coverage.duplicateUsage, 5);
  assert.equal(v.coverage.partial, false);
  assert.equal(budgetExitCode(v), 0);
  assert.doesNotMatch(
    JSON.stringify(v),
    /private|[a-z0-9]+\.jsonl|same|sensitive|secret|202\d-|test|thread_id/,
  );
});

test('select a single Codex timeline before window filtering, even if the matching snapshot lands later', async (t) => {
  const { save, scan } = fixture(t);
  save(
    'c.jsonl',
    { type: 'session_meta', payload: { id: 'test' } },
    sample('r1', 90, now - hour),
    snap(100, now - hour + 1, 100),
    sample('r2', 50, now - 100),
    snap(160, now),
  );
  const s = await scan();
  assert.equal(s.hour.total, 60);
  assert.equal(s.day.total, 160);
  assert.equal(s.coverage.mixed, 1);
  assert.equal(s.coverage.partial, false);
});

test('cumulative logs use an older baseline and never move past usage forward on a touch', async (t) => {
  const { p, save, scan } = fixture(t);
  save('c.jsonl', snap(700, now - 2 * day), snap(910, now - hour), snap(1000, now - 10), snap(1000, now - 5));
  const s = await scan();
  assert.equal(s.hour.total, 90);
  assert.equal(s.day.total, 300);
  assert.equal(s.coverage.duplicateUsage, 1);
  assert.equal(s.coverage.partial, false);
  utimesSync(p('c.jsonl'), new Date(), new Date());
  assert.equal((await scan()).day.total, 300);
  appendFileSync(p('c.jsonl'), line(snap(50)) + line(snap(100)));
  const next = await scan();
  assert.equal(next.hour.total, 140);
  assert.equal(next.coverage.resets, 1);
  assert.equal(next.coverage.partial, true);
});

test('match project changes on the active turn and the selected provider only', async (t) => {
  const { save, scan } = fixture(t, { filter: 'garden', provider: 'Codex' });
  save(
    'a.jsonl',
    { type: 'session_meta', payload: { id: 'test', cwd: '/private/old' } },
    sample('r1', 500),
    { type: 'turn_context', payload: { cwd: '/private/Garden' } },
    sample('r2', 200),
    { type: 'turn_context', payload: { cwd: '/private/another' } },
    sample('r3', 600),
  );
  save('b.jsonl', { ...message('id', 5), cwd: '/private/Garden' });
  assert.equal((await scan()).hour.total, 210);
});

test('invalid timestamps, invalid counters, unkeyed data and future records are explicit coverage gaps', async (t) => {
  const { save, scan, p } = fixture(t);
  save(
    'ok.jsonl',
    { ...sample('no-clock'), timestamp: 'not-a-date' },
    { type: 'token_usage_record' },
    sample(null),
    sample('from-the-future', 50, now + minute),
  );
  appendFileSync(p('ok.jsonl'), '{bad row with sensitive data\n');
  const v = await scan();
  assert.equal(v.hour.total, 110);
  assert.equal(v.coverage.future, 1);
  assert.equal(v.coverage.undated, 1);
  assert.equal(v.coverage.invalidUsage, 1);
  assert.equal(v.coverage.unkeyed, 1);
  assert.equal(v.coverage.malformed, 1);
  assert.equal(budgetExitCode(v), 3);
  assert.equal((await scan(now + minute)).hour.total, 170);
});

test('watch handles split UTF-8, new directories and a restart without a refund', async (t) => {
  const { root, save, scan, p } = fixture(t);
  assert.equal(budgetExitCode(await scan()), 3);
  const bytes = Buffer.from(line({ ...sample('r1', 590), extra: 'split-\u{1f512}' }));
  const cut = bytes.indexOf(0xf0) + 1;
  writeFileSync(p('current.jsonl'), bytes.subarray(0, cut));
  assert.equal((await scan()).coverage.pending, 1);
  appendFileSync(p('current.jsonl'), bytes.subarray(cut, -1));
  assert.equal((await scan()).day.total, 0);
  appendFileSync(p('current.jsonl'), '\n');
  const first = await scan();
  assert.equal(first.hour.total, 600);
  assert.equal(first.coverage.partial, false);
  renameSync(p('current.jsonl'), p('moved.ndjson'));
  mkdirSync(p('new'));
  save('new/new.jsonl', sample('r2', 450, now, 'new'));
  const second = await scan();
  assert.equal(second.hour.total, 1060);
  assert.equal(second.hour.sessions, 2);
  assert.equal(budgetExitCode(second), 2);
  const again = reporter(options)(await usageIndex({ root, live: false })(now), now);
  assert.equal(again.hour.total, second.hour.total);
  rmSync(p('moved.ndjson'));
  const third = await scan();
  assert.equal(third.hour.total, 1060);
  assert.equal(third.coverage.retained, 1);
  assert.equal((await scan(now + hour)).hour.total, 0);
  assert.equal((await scan(now + retention + minute)).day.total, 0);
});

test('rewrites and rotations preserve recent identities without double charging', async (t) => {
  const { save, p, scan } = fixture(t);
  save('current.jsonl', sample('first', 100));
  assert.equal((await scan()).hour.total, 110);
  save('current.jsonl', sample('next', 10, now, 'second'));
  assert.equal((await scan()).hour.total, 130);
  renameSync(p('current.jsonl'), p('rotation.log'));
  save('current.jsonl', sample('first', 100), sample('next', 10, now, 'second'));
  assert.equal((await scan()).hour.total, 130);
});

test('large histories exceed the single-report limit and unknown JSON never leaks into summaries', async (t) => {
  const { p, scan } = fixture(t);
  const n = 21_000;
  const rows = Array.from({ length: n }, (_, i) => line(sample('key-' + i, 10, now - i))).join('');
  writeFileSync(p('long.jsonl'), rows);
  const v = await scan();
  assert.equal(v.hour.total, n * 20);
  assert.equal(v.activity.observations, n);
  assert.equal(v.coverage.partial, false);
  assert.equal(budgetExitCode(v), 2);
  assert.equal((await scan(now + hour)).hour.total, 0);
});

test('plain snapshots accept a final JSON object, and valid Zstandard archives use the same parser', async (t) => {
  const { p, scan } = fixture(t, { live: false });
  writeFileSync(p('one.jsonl'), JSON.stringify(sample('plain')));
  const row = Buffer.from(line(sample('compressed', 20)));
  assert.ok(row.length < 256);
  // RFC 8878 single-segment frame, one raw block.
  const header = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x20, row.length, 0, 0, 0]);
  header.writeUIntLE((row.length << 3) | 1, 6, 3);
  writeFileSync(p('two.jsonl.zst'), Buffer.concat([header, row]));
  const s = await scan();
  assert.equal(s.hour.total, 140);
  assert.equal(s.coverage.pending, 0);
  assert.equal(s.coverage.partial, false);
  writeFileSync(p('broken.jsonl.zst'), Buffer.concat([header, row.subarray(0, 5)]));
  const b = await scan();
  assert.equal(b.coverage.skipped, 1);
  assert.equal(b.coverage.partial, true);
});

test('one open turn can predate the retention window, close after a pause and survive compactions', async (t) => {
  const { p, save, scan } = fixture(t);
  const marker = (type, at) => ({ type: 'event_msg', timestamp: iso(at), payload: { type } });
  save(
    'turn.jsonl',
    { type: 'session_meta', payload: { id: 'test' } },
    marker('task_started', now - 40 * hour),
    sample('warm', 170, now - hour),
    { type: 'compacted', timestamp: iso(now - 1000) },
  );
  const old = await scan();
  assert.equal(old.activity.oldestOpenSeconds, 40 * 3600);
  assert.equal(old.activity.compactionsLastHour, 1);
  assert.equal(old.activity.state, 'quiet');
  appendFileSync(p('turn.jsonl'), line(marker('task_complete', now + 1)));
  assert.equal((await scan(now + 2)).activity.openTurns, 0);
});

test('row limits cap allocation and become visible in the exit code', () => {
  const capacity = { available: 2 };
  const data = new UsageLog('private', {}, capacity);
  for (let i = 0; i < 5; i++) data.push(line(sample(String(i))), now);
  const v = reporter(options)(
    combine([data], { files: 1, retained: 0, skipped: 0, pending: 0, limited: false }, now),
    now,
  );
  assert.equal(v.coverage.dropped, 3);
  assert.equal(v.hour.total, 220);
  assert.equal(budgetExitCode(v), 3);
  data.prune(now + 1);
  assert.equal(capacity.available, 2);
  assert.ok(maxEntries > 20000);
});

test('a large history notices newly created logs immediately and revisits a cold file', async (t) => {
  const { save, p, scan } = fixture(t);
  for (let i = 0; i < 135; i++) {
    const name = i + '.jsonl';
    save(name, sample(String(i), 200, now - 2 * day));
    utimesSync(p(name), new Date(now - 2 * day), new Date(now - 2 * day));
  }
  assert.equal((await scan()).day.total, 0);
  save('active.jsonl', sample('new', 90));
  assert.equal((await scan(now + 1000)).day.total, 100);
  appendFileSync(p('17.jsonl'), line(sample('reactivated', 100)));
  assert.equal((await scan(now + minute + 1000)).hour.total, 210);
});

test('coverage reports skipped rows and does not let one huge result hide later usage', async (t) => {
  const { p, scan } = fixture(t);
  writeFileSync(p('large.jsonl'), 'x'.repeat(16 * 1024 * 1024 + 1) + '\n' + line(sample('after')));
  const v = await scan();
  assert.equal(v.hour.total, 110);
  assert.equal(v.coverage.oversized, 1);
  assert.equal(budgetExitCode(v), 3);
});

test('opt-in project labels follow hourly rank and never enter an exported snapshot', async (t) => {
  let labels = [];
  const settings = {
    onProjects: (values) => {
      labels = values;
    },
  };
  const { save, poll } = fixture(t, settings);
  save(
    'old.jsonl',
    { type: 'session_meta', payload: { id: 'old', cwd: '/sensitive/alpha' } },
    sample('first', 400, now - hour, 'old'),
  );
  save(
    'recent.jsonl',
    { type: 'session_meta', payload: { id: 'new', cwd: '/sensitive/beta\x1b[1m' } },
    sample('second', 100, now, 'new'),
  );
  const result = reporter({ ...options, ...settings })(await poll(now), now);
  assert.deepEqual(labels, ['beta__1m', 'alpha']);
  assert.equal(result.top[0].hour, 110);
  assert.doesNotMatch(JSON.stringify(result), /alpha|beta|sensitive|first|second|\x1b/);
});

test('capacity gaps are explicit for a large active directory', async (t) => {
  const { save, p, scan } = fixture(t);
  for (let i = 0; i < 515; i++) save('sample' + i + '.jsonl', sample(String(i), 10));
  const v = await scan();
  assert.equal(v.coverage.limited, true);
  assert.equal(v.hour.total, 512 * 20);
  assert.equal(v.coverage.files, 512);
  rmSync(p('sample514.jsonl'));
  assert.ok((await scan(now + 1000)).coverage.limited);
});

test('a pending append does not reuse bytes after in-place truncation', async (t) => {
  const { save, p, scan } = fixture(t);
  appendFileSync(p('growing.jsonl'), '{"type":"token_usage_');
  assert.equal((await scan()).coverage.pending, 1);
  save('growing.jsonl', sample('real', 500));
  const view = await scan();
  assert.equal(view.coverage.pending, 0);
  assert.equal(view.hour.total, 510);
  assert.equal(view.coverage.partial, false);
});

test('equal cumulative deltas in the same millisecond are distinct charges in one stream', async (t) => {
  const { save, scan } = fixture(t);
  const s = [
    { type: 'session_meta', payload: { id: 'recording' } },
    snap(100, now, 100),
    snap(200, now),
    snap(300, now),
  ];
  save('original.jsonl', ...s);
  save('copy.jsonl', ...s);
  const result = await scan();
  assert.equal(result.hour.total, 300);
  assert.equal(result.activity.observations, 3);
  assert.equal(result.coverage.duplicateUsage, 3);
});

test('a delayed duplicate never comes back when the original falls outside retention', async (t) => {
  const { save, scan } = fixture(t);
  save('early.jsonl', sample('one', 130, now - 25 * hour));
  save('recent.jsonl', sample('one', 130, now, 'copy'));
  const before = await scan();
  assert.equal(before.day.total, 0);
  const after = await scan(now + 2 * hour);
  assert.equal(after.day.total, 0);
});

test('mixed evidence with larger snapshot totals marks a budget check incomplete', async (t) => {
  const { save, scan } = fixture(t);
  save(
    'mixed.jsonl',
    { type: 'session_meta', payload: { id: 'test' } },
    sample('r', 100),
    snap(500, now, 500),
  );
  const v = await scan();
  assert.equal(v.hour.total, 110);
  assert.equal(v.coverage.uncertain, 1);
  assert.equal(budgetExitCode(v), 3);
});

test('a split write shows partial coverage immediately and notifies only after it persists', async (t) => {
  const { save, p, poll } = fixture(t);
  const report = reporter({ ...options, live: true });
  const read = async (time) => report(await poll(time), time);
  save('appending.jsonl', sample('ready', 900));
  assert.equal((await read(now)).alerts[0].state, 'near');
  const entry = line(sample('more', 100));
  appendFileSync(p('appending.jsonl'), entry.slice(0, 10));
  const gap = await read(now + 1000);
  assert.equal(gap.coverage.partial, true);
  assert.equal(budgetExitCode(gap), 3);
  assert.deepEqual(gap.alerts, []);
  appendFileSync(p('appending.jsonl'), entry.slice(10));
  assert.deepEqual((await read(now + 3000)).alerts, [{ kind: 'hour', state: 'reached' }]);
  appendFileSync(p('appending.jsonl'), entry.slice(0, 10));
  assert.deepEqual((await read(now + 5000)).alerts, []);
  assert.deepEqual((await read(now + 19999)).alerts, []);
  assert.deepEqual((await read(now + 20000)).alerts, [{ kind: 'coverage', state: 'partial' }]);
  assert.deepEqual((await read(now + 30000)).alerts, []);
  appendFileSync(p('appending.jsonl'), entry.slice(10));
  assert.deepEqual((await read(now + 32000)).alerts, [{ kind: 'coverage', state: 'clear' }]);
});

test('an oversized unclosed row is skipped once, even if the writer appends many more chunks', async (t) => {
  const { p, scan } = fixture(t);
  const file = p('image.jsonl');
  writeFileSync(file, 'x'.repeat(16 * 1024 * 1024 + 1));
  assert.equal((await scan()).coverage.oversized, 1);
  for (let i = 0; i < 3; i++) {
    appendFileSync(file, 'more bytes');
    assert.equal((await scan()).coverage.pending, 1);
  }
  appendFileSync(file, '\n' + line(sample('receipt', 160)));
  const v = await scan();
  assert.equal(v.coverage.oversized, 1);
  assert.equal(v.coverage.malformed, 0);
  assert.equal(v.hour.total, 170);
});
