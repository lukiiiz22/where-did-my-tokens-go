import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/wdmtg.js', import.meta.url));
const exec = (args, input = '') => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', input });
const synthetic = JSON.stringify({
  type: 'token_usage_record',
  payload: {
    response_id: 'private-test-id',
    usage: { input_tokens: 10, cached_input_tokens: 5, output_tokens: 1 },
  },
});

test('stdin piped to JSON omits transcript IDs', () => {
  const r = exec(['-', '--json'], synthetic);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).totals.total, 11);
  assert.ok(!r.stdout.includes('private-test-id'));
});

test('demo gives a quick result without needing a transcript', () => {
  assert.match(exec(['--demo']).stdout, /period 4/);
  assert.match(exec(['--demo', 'steady']).stdout, /No periodic/);
  assert.equal(exec(['--demo', 'unknown']).status, 1);
  assert.match(exec([]).stdout, /Usage|usage|transcript/);
});

test('file to standalone HTML, existing file and overwrite guards', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wdmtg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'private-demo.jsonl'),
    out = join(dir, 'reports', 'view.html');
  writeFileSync(input, synthetic);
  const r = exec([input, '-o', out, '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).totals.input, 10);
  const html = readFileSync(out, 'utf8');
  assert.match(html, /startViewer\(/);
  assert.doesNotMatch(html, /private-demo|private-test-id/);
  assert.equal(exec([input, '--html', out]).status, 1);
  assert.equal(exec([input, '--html', out, '--force']).status, 1);
  assert.equal(exec([input, '--html', input]).status, 1);
  assert.equal(readFileSync(out, 'utf8'), html);
  assert.equal(readFileSync(input, 'utf8'), synthetic);
});

test('errors fail closed without echoing malformed content', () => {
  for (const args of [['-'], ['--force'], ['--not-an-option'], ['.']]) {
    const r = exec(args, 'PRIVATE_TEST_INPUT');
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.stderr, /PRIVATE_TEST_INPUT/);
  }
});

test('Markdown goes to stdout without transcript data and is exclusive with JSON', () => {
  const result = exec(['-', '--markdown'], synthetic);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Observed tokens 11/);
  assert.doesNotMatch(result.stdout, /private-test-id/);
  assert.match(exec(['--demo', '--markdown']).stdout, /Synthetic demo[\s\S]+Inspect lines 40 and 52/);
  assert.equal(exec(['-', '--markdown', '--json'], synthetic).status, 1);
});
