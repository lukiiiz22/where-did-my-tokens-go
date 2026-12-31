import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/wdmtg.js', import.meta.url));
const thread = '12345678-90ab-4cde-ffff-100000000001';
const other = '12345678-90ab-4cde-ffff-100000000002';
const stamp = (ms = 0) => new Date(Date.now() - 100 - ms).toISOString();
const line = (row) => JSON.stringify(row) + '\n';
function charge(n, id = 'private-response', thread_id = thread, ms = 0) {
  return line({
    type: 'token_usage_record',
    timestamp: stamp(ms),
    payload: {
      response_id: id,
      thread_id,
      usage: { input_tokens: n, cached_input_tokens: 10, output_tokens: 10 },
    },
  });
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'wdmtg-private-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    CODEX_HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'unavailable'),
    CODEX_THREAD_ID: thread,
    NO_COLOR: '1',
  };
  const sessions = join(root, 'sessions');
  const log = (id = thread) => join(sessions, 'rollout-2026-09-23-' + id + '.jsonl');
  mkdirSync(sessions);
  const exec = (args, status = 0) => {
    const r = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', timeout: 6000 });
    assert.equal(r.status, status, args.join(' ') + ' ' + r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /private|12345678-90ab|session_meta|sensitive|\.jsonl|\x1b\[/i);
    return r.stdout;
  };
  return { exec, env, log, sessions };
}

test('the Codex self-check isolates a thread, even with a newer file and an inherited history', (t) => {
  const { exec, log } = fixture(t);
  const start = line({ type: 'event_msg', timestamp: stamp(10000), payload: { type: 'task_started' } });
  writeFileSync(
    log(),
    line({ type: 'session_meta', payload: { id: thread, cwd: '/sensitive/private' } }) +
      charge(100, 'old', thread, 60000) +
      start +
      charge(50, 'now') +
      charge(200, 'separate', other),
  );
  writeFileSync(log(other), charge(4000, 'other', other));
  const v = JSON.parse(exec(['usage', '--current', '--json']));
  assert.equal(v.scope, 'current');
  assert.equal(v.coverage.files, 1);
  assert.equal(v.hour.total, 170);
  assert.equal(v.activity.openTurns, 1);
  assert.equal(v.activity.sinceOpen.total, 60);
  assert.equal(v.activity.sinceOpen.cappedAt24h, false);
  assert.match(exec(['usage', '--current']), /CURRENT CODEX THREAD/);
  assert.equal(JSON.parse(exec(['usage', '--json'])).hour.total, 4390);
});

test('a missing or mismatched Codex thread never falls back to another session', (t) => {
  const { exec, log, env } = fixture(t);
  writeFileSync(log(), charge(500, 'other', other));
  writeFileSync(log(other), charge(100, 'work', other));
  const s = JSON.parse(exec(['usage', '--current', '--hourly', '1k', '--check', '--json'], 3));
  assert.equal(s.coverage.matched, 0);
  assert.equal(s.hour.total, 0);
  env.CODEX_THREAD_ID = '../../private';
  exec(['usage', '--current'], 1);
  delete env.CODEX_THREAD_ID;
  exec(['usage', '--current'], 1);
});

test('--check distinguishes limits, insufficient evidence and CLI errors', (t) => {
  const { exec, log } = fixture(t);
  const args = ['usage', '--hourly', '1k', '--check', '--json'];
  const status = (n) => JSON.parse(exec(args, n));
  assert.equal(status(3).activity.state, 'unknown');
  writeFileSync(log(), line({ type: 'session_meta', payload: { id: thread } }));
  assert.equal(status(3).coverage.timed, false);
  writeFileSync(log(), charge(900));
  assert.equal(status(0).hour.budget.state, 'near');
  appendFileSync(log(), charge(80, 'next'));
  assert.equal(status(2).hour.budget.used, 1000);
  assert.equal(JSON.parse(exec([...args, '--basis', 'fresh'])).hour.budget.used, 960);
  writeFileSync(log(), '{invalid\n' + charge(20));
  assert.equal(status(3).coverage.malformed, 1);
  exec(['usage', '--check'], 1);
});

test('a demo never reads a local session, and only requested budgets affect --check', (t) => {
  const { exec, log } = fixture(t);
  writeFileSync(log(), charge(8000000));
  const report = JSON.parse(exec(['usage', '--demo', '--hourly', '1m', '--check', '--json']));
  assert.equal(report.hour.total, 160000);
  assert.equal(report.day.budget, null);
  assert.equal(report.demo, true);
  assert.match(exec(['usage', '--demo']), /8x the usual pace/);
  const note = exec(['usage', '--demo', '--markdown']);
  assert.match(note, /Synthetic demo/);
  assert.doesNotMatch(note, /npx|Watch local/);
});

test('invalid cross-session flags never silently broaden discovery or change a file report', (t) => {
  const { exec } = fixture(t);
  for (const args of [
    ['usage', '--html', 'view.html'],
    ['usage', '--all'],
    ['usage', '--latest'],
    ['usage', '--current', '--demo'],
    ['usage', '--current', '--root', '.'],
    ['usage', '--demo', '--provider', 'claude'],
    ['usage', '--interval', '200'],
    ['usage', '--basis', 'output'],
    ['usage', '--day', 'weekly'],
    ['usage', '--spike', '1'],
    ['usage', '--hourly', '0'],
    ['usage', '--daily', 'x'],
    ['usage', '--filter', '  '],
    ['usage', '--bell'],
    ['usage', '--alerts-only'],
    ['usage', '--json', '--markdown'],
    ['usage', '--sort', 'recent'],
    ['usage', '--limit', '2'],
    ['--demo', '--hourly', '20'],
    ['watch', '--current', '--all'],
    ['watch', '--all', '--check'],
    ['watch', '--all', '--latest'],
    ['watch', '--all', '--markdown'],
    ['watch', '--all', 'some-path'],
    ['watch', '--hourly', '50'],
    ['list', '--spike', '3'],
  ])
    exec(args, 1);
});

test(
  'a live monitor emits a new limit once across a restart, then stops cleanly',
  { timeout: 12000 },
  async (t) => {
    const { env, log } = fixture(t);
    writeFileSync(log(), charge(800));
    const proc = spawn(
      process.execPath,
      [cli, 'watch', '--all', '--hourly', '1k', '--json', '--alerts-only', '--interval', '100'],
      { env },
    );
    t.after(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL');
    });
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    const next = async () => {
      const { value } = await lines.next();
      assert.doesNotMatch(value, /private|12345678-90ab|sensitive|\.jsonl|\x1b/);
      return JSON.parse(value);
    };
    const first = await next();
    assert.equal(first.hour.budget.state, 'near');
    assert.deepEqual(first.alerts, [{ kind: 'hour', state: 'near' }]);
    appendFileSync(log(), charge(800));
    writeFileSync(log(other), charge(200, 'new', other));
    const v = await next();
    assert.deepEqual(v.alerts, [{ kind: 'hour', state: 'reached' }]);
    assert.equal(v.hour.total, 1020);
    assert.equal(v.hour.sessions, 2);
    const done = once(proc, 'exit');
    proc.kill('SIGINT');
    assert.deepEqual(await done, [0, null]);
  },
);
