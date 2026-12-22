import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  writeFileSync,
  appendFileSync,
  renameSync,
  symlinkSync,
  rmSync,
  utimesSync,
} from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoRows, demoProfile } from '../lib/demo.js';
import { createProfiler } from '../lib/profile.js';
import { follow, notifier } from '../lib/watch.js';

function session(t) {
  const root = mkdtempSync(join(tmpdir(), 'wdmtg-live-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, 'private-file.jsonl');
}
const record = (input_tokens, id = 'private-id') =>
  JSON.stringify({
    type: 'token_usage_record',
    payload: { response_id: id, usage: { input_tokens, output_tokens: 1 } },
  }) + '\n';
const result = (id, output) =>
  JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', call_id: id, output } });

test('reading all live prefixes preserves the full report and alerts once when the fourth step repeats three times', () => {
  const p = createProfiler(),
    notify = notifier(),
    alerts = [];
  for (const row of demoRows()) {
    p.push(JSON.stringify(row));
    const state = p.observe();
    assert.deepEqual(p.observe(), state);
    assert.equal('matrix' in state, false);
    for (const alert of notify({ reason: state.line === 1 ? 'start' : 'append', state }))
      alerts.push([state.scan.count, alert.kind, alert.firstLine]);
  }
  assert.deepEqual(alerts, [[24, 'cycle', 40]]);
  assert.deepEqual({ ...p.finish(), demo: 'loop' }, demoProfile());
  assert.equal(notifier()({ reason: 'start', state: p.observe() }).length, 1);
  p.push(JSON.stringify({ type: 'event_msg', payload: { type: 'user_message' } }));
  assert.deepEqual(notifier()({ reason: 'start', state: p.observe() }), []);
});

test('retries take priority over the same loop and a new prompt can surface a new alert', () => {
  const p = createProfiler(),
    notify = notifier(),
    alerts = [];
  const lines = Array.from({ length: 6 }, (_, n) => 'private error record long enough to compare ' + n).join(
    '\n',
  );
  for (let i = 0; i < 12; i++) {
    if (i === 7) p.push(JSON.stringify({ type: 'event_msg', payload: { type: 'user_message' } }));
    const call_id = String(i);
    p.push(
      JSON.stringify({
        type: 'response_item',
        payload: { type: 'function_call', name: 'exec_command', call_id, arguments: 'private' },
      }),
    );
    p.push(result(call_id, JSON.stringify({ output: lines, metadata: { exit_code: 2 } })));
    alerts.push(...notify({ state: p.observe(), reason: i ? 'append' : 'start' }));
  }
  assert.deepEqual(
    alerts.map((a) => a.kind),
    ['retry', 'retry'],
  );
  assert.doesNotMatch(JSON.stringify(alerts), /private/);
});

test('neutral overlap, progress and short responses do not trigger alerts', () => {
  const base = Array.from({ length: 6 }, (_, i) => 'Same long status line in every sample ' + i).join('\n');
  for (const kind of ['batch', 'progress', 'short']) {
    const p = createProfiler();
    if (kind === 'batch')
      for (let i = 0; i < 8; i++)
        p.push(
          JSON.stringify({ type: 'response_item', payload: { type: 'function_call', call_id: String(i) } }),
        );
    for (let i = 0; i < 8; i++)
      p.push(
        result(
          String(i),
          kind === 'short' ? 'OK' : kind === 'batch' ? base : base + '\nProgress: ' + i + '%',
        ),
      );
    const state = p.observe();
    assert.equal(state.scan.findings[0].kind, kind);
    assert.deepEqual(notifier()({ reason: 'start', state }), []);
  }
});

test('watch reads appended bytes once across split UTF-8, incomplete lines and file touches', async (t) => {
  const path = session(t),
    poll = follow(path);
  const first = Buffer.from(record(12, 'private-\u{1f512}'));
  const split = first.indexOf(0xf0) + 2;
  writeFileSync(path, first.subarray(0, split));
  assert.equal((await poll()).state.observed, 0);
  appendFileSync(path, first.subarray(split, -1));
  assert.equal(await poll(), undefined);
  appendFileSync(path, '\n' + record(150, 'second') + '{bad\n');
  const update = await poll();
  assert.equal(update.reason, 'append');
  assert.equal(update.state.quality.malformed, 1);
  assert.equal(update.state.totals.total, 164);
  assert.equal(await poll(), undefined);
  utimesSync(path, new Date(), new Date(Date.now() + 10000));
  assert.equal(await poll(), undefined);
  appendFileSync(path, record(150, 'second'));
  assert.equal((await poll()).state.totals.total, 164);
  assert.doesNotMatch(JSON.stringify(update), /private/);
});

test('truncation, replacement, rotation and a new prefix reset usage and partial rows', async (t) => {
  const path = session(t),
    poll = follow(path);
  writeFileSync(path, record(101) + '{"unfinished":');
  assert.equal((await poll()).state.totals.total, 102);
  for (const value of [7, 711, 311]) {
    writeFileSync(path, record(value));
    const update = await poll();
    assert.equal(update.reason, 'reset');
    assert.equal(update.state.totals.total, value + 1);
    assert.equal(update.state.quality.malformed, 0);
  }
  renameSync(path, path + '.old');
  await assert.rejects(poll(), { code: 'ENOENT' });
  writeFileSync(path, record(1000));
  const next = await poll();
  assert.equal(next.reason, 'reset');
  assert.equal(next.state.totals.total, 1001);
  writeFileSync(path, '');
  assert.equal((await poll()).state.totals.total, 0);
});

test('refuse archives, non-regular files, symlinks and unsupported encodings', async (t) => {
  const path = session(t);
  assert.throws(() => follow(path + '.zst'), /plain JSONL/);
  writeFileSync(path, Buffer.from([0x28, 0xb5, 0x2f, 0xfd]));
  await assert.rejects(follow(path)(), /plain JSONL/);
  await assert.rejects(follow(join(path, '..'))(), /regular file/);
  symlinkSync(path, path + '.link');
  await assert.rejects(follow(path + '.link')(), /regular file/);
  writeFileSync(path, Buffer.from([255, 255, 255, 255]));
  await assert.rejects(follow(path)(), { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' });
});

test(
  'watch --json recovers a rotated session without leaking paths, then exits cleanly on SIGINT',
  { timeout: 10000 },
  async (t) => {
    const path = session(t);
    writeFileSync(path, record(60));
    const cli = fileURLToPath(new URL('../bin/wdmtg.js', import.meta.url));
    const child = spawn(process.execPath, [
      cli,
      'watch',
      '--latest',
      '--root',
      join(path, '..'),
      '--interval',
      '100',
      '--json',
    ]);
    t.after(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const read = async () => {
      const { value } = await lines.next();
      assert.doesNotMatch(value, /private|\x1b/);
      return JSON.parse(value);
    };
    const first = await read();
    assert.equal(first.reason, 'start');
    assert.equal(first.activity.sinceStart.total, 0);
    assert.equal(first.activity.tokensPerSecond, null);
    appendFileSync(path, record(70, 'next'));
    const next = await read();
    assert.equal(next.state.totals.total, 132);
    assert.equal(next.activity.delta.total, 71);
    assert.equal(next.activity.sinceStart.total, 71);
    assert.equal(next.state.coverage.usageSource, 'responses');
    renameSync(path, path + '.old');
    assert.equal((await read()).type, 'waiting');
    writeFileSync(path, record(5));
    const fresh = await read();
    assert.equal(fresh.reason, 'reset');
    assert.equal(fresh.state.totals.total, 6);
    assert.equal(fresh.activity.baseline, 'reset');
    assert.equal(fresh.activity.sinceStart.total, 0);
    const done = once(child, 'exit');
    child.kill('SIGINT');
    assert.deepEqual(await done, [0, null]);
  },
);
