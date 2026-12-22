import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, utimesSync } from 'node:fs';
import { sessionIndex } from '../lib/discovery.js';

const cli = fileURLToPath(new URL('../bin/wdmtg.js', import.meta.url));
const stringify = (rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
const meta = { type: 'session_meta', payload: { id: 'private-id', cwd: '/private/place/alpha' } };
const codex = (n) =>
  stringify([
    meta,
    { type: 'token_usage_record', payload: { usage: { input_tokens: n, output_tokens: 2 } } },
  ]);
const claude = stringify([
  {
    type: 'assistant',
    sessionId: 'private-claude',
    cwd: 'C:\\private\\zulu',
    message: {
      id: 'private-request',
      usage: { input_tokens: 990, output_tokens: 10 },
    },
  },
]);
const opts = { sort: 'recent', limit: 10, live: false };
const archive = Buffer.from(
  'KLUv/QRYTQIAIgQPFpC1bRRqpVk2g+193767CzYToTjPm0HBWmvg1hOBsKPjXnNc2a/sBTWQcE9ejhZ5Lg1EfSYByrfnJr4KAwA2GUnVUFqYZbNvIaA=',
  'base64',
);
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'wdmtg-test-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const env = { ...process.env, CODEX_HOME: join(root, 'local'), CLAUDE_CONFIG_DIR: join(root, 'other') };
  const exec = (args) =>
    spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', timeout: 5000 });
  const save = (rel, data, time = 1) => {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
    utimesSync(file, 1700000000 + time, 1700000000 + time);
    return file;
  };
  save('local/sessions/2026/01/private-codex.jsonl', codex(30), 2);
  save('other/projects/work/private-claude.ndjson', claude);
  const index = sessionIndex();
  const get = async (args) => (await index({ ...opts, root, ...args })).sessions;
  return { root, exec, save, get };
}

test('client roots, explicit directory isolation and private JSON listing', (t) => {
  const { root, exec, save } = fixture(t);
  save('outside/private.jsonl', codex(2000), 3);
  const listing = exec(['list', '--json']);
  assert.equal(listing.status, 0, listing.stderr);
  assert.doesNotMatch(listing.stdout, /private|alpha|zulu|2026|modified|path|identity/);
  assert.deepEqual(
    JSON.parse(listing.stdout).sessions.map((s) => s.tokens),
    [32, 1000],
  );
  assert.match(exec(['list', '--filter', 'ALPh']).stdout, /alpha/);
  assert.match(exec(['list', '--filter', 'ZULU']).stdout, /zulu/);
  const latest = (...args) => JSON.parse(exec(['--latest', '--json', ...args]).stdout).totals.total;
  assert.equal(latest(), 32);
  assert.equal(latest('--provider', 'claude'), 1000);
  assert.equal(latest('--root', join(root, 'outside')), 2002);
  assert.equal(exec(['--latest', '--root', join(root, 'missing')]).status, 1);
  assert.match(exec([]).stdout, /Choose a local session/);
});

test('picker sorting, cache invalidation, supported extensions and symlinks', async (t) => {
  const { root, save, get } = fixture(t);
  const path = save('latest.jsonl', codex(1), 3);
  save('node_modules/sample.jsonl', codex(8888), 4);
  save('.hidden/a.jsonl', codex(8888), 5);
  save('no.json', codex(8888), 6);
  symlinkSync(path, join(root, 'symlink.jsonl'));
  symlinkSync(join(root, 'local'), join(root, 'linked'));
  assert.deepEqual(
    (await get()).map((s) => s.tokens),
    [3, 32, 1000],
  );
  assert.deepEqual(
    (await get({ sort: 'tokens', limit: 1 })).map((s) => s.tokens),
    [1000],
  );
  assert.deepEqual(
    (await get({ sort: 'project' })).map((s) => s.project),
    ['alpha', 'alpha', 'zulu'],
  );
  assert.deepEqual(await get({ root: join(root, 'linked') }), []);
  save('latest.jsonl', codex(12345), 8);
  assert.equal((await get())[0].tokens, 12347);
  rmSync(path);
  assert.equal((await get())[0].tokens, 32);
});

test('choose a supported report for --latest, include starting sessions for watch and skip archives there', async (t) => {
  const { root, save, get, exec } = fixture(t);
  save('archive.jsonl.zst', archive, 4);
  save('unsupported.jsonl', '{}\n', 5);
  save('pending.jsonl', stringify([meta]), 6);
  assert.equal((await get({ live: true, provider: 'Codex' }))[0].status, 'Starting');
  assert.deepEqual(
    (await get({ live: true })).map((s) => s.tokens),
    [null, 32, 1000],
  );
  const report = exec(['--root', root, '--latest', '--json']);
  assert.equal(report.status, 0, report.stderr);
  assert.equal(JSON.parse(report.stdout).totals.total, 45);
  assert.equal((await get()).find((s) => s.compressed).watchable, false);
});

test('limit the search window, sanitize project labels and validate CLI arguments', async (t) => {
  const { root, save, get, exec } = fixture(t);
  for (let i = 0; i < 24; i++)
    save('item-' + i + '.jsonl', codex(i).replace('alpha', 'project\\u001b[31m\\n'), 10 + i);
  assert.equal((await get({ sort: 'tokens', limit: 1 }))[0].tokens, 25);
  assert.equal((await get({ sort: 'tokens', limit: 26 }))[0].tokens, 1000);
  assert.doesNotMatch((await get())[0].project, /[\x1b\n]/);
  for (const args of [
    ['--limit', '0'],
    ['--limit', '51'],
    ['--root', ''],
    ['--provider', 'other'],
    ['--latest', '--sort', 'project'],
    ['--demo', '--root', root],
    ['watch', '--demo', '--interval', '1'],
    ['list', '--markdown'],
    ['watch', '-'],
    ['watch', '--demo', '--latest'],
  ]) {
    assert.equal(exec(args).status, 1, args.join(' '));
  }
});

test('newer empty files are skipped by --latest and large sessions retain their client filter', async (t) => {
  const { save, get } = fixture(t);
  const file = save('large.jsonl', codex(25), 4);
  const { appendFileSync } = await import('node:fs');
  const chunk = ' '.repeat(1048575) + '\n';
  for (let i = 0; i < 32; i++) appendFileSync(file, chunk);
  save('initializing.jsonl', '', 5);
  for (const live of [false, true]) {
    const top = (await get({ live, latest: true, provider: 'Codex', limit: 1 }))[0];
    assert.equal(top.path, file);
    assert.equal(top.status, 'Over 32 MiB');
    assert.equal(top.tokens, null);
  }
});
