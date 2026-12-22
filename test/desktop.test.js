import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProfiler } from '../lib/profile.js';
import { notifier } from '../lib/watch.js';
import { buildReport } from '../lib/report.js';
import { reviewNote } from '../lib/summary.js';
import { literalRead } from '../lib/tool-output.js';

const item = (payload) => ({ type: 'response_item', payload });
const start = (id, input = 'private-command', name = 'exec') =>
  item({ type: 'custom_tool_call', call_id: id, name, input });
const end = (id, output) => item({ type: 'custom_tool_call_output', call_id: id, output });
const header = (status = 'completed', seconds = 1) =>
  'Script ' + status + '\nWall time ' + seconds + ' seconds\nOutput:\n';
const text = (text) => ({ type: 'input_text', text });
const output = (id, code = 1, value = 'private text') =>
  text(JSON.stringify({ chunk_id: 'private-' + id, wall_time_seconds: id, exit_code: code, output: value }));
const ids = [1, 2, 3];
const parse = (rows) => {
  const p = createProfiler();
  for (const r of rows) p.push(JSON.stringify(r));
  return p;
};
const calls = (result, input, name) =>
  ids.flatMap((i) => [start(String(i), input, name), end(String(i), result(i))]);
const check = (s, k) => s.coverage.checks.find((c) => c.kind === k);
const inspect = (rows) => parse(rows).observe();

test('Desktop arrays retain inner exit statuses, remove changing wrappers and deduplicate alerts', async () => {
  const rows = calls((i) => [text(header('completed', i)), output(i, 0), output(i, 1, '')]);
  const p = parse(rows);
  const s = p.observe();
  assert.equal(s.coverage.tools.desktop, 3);
  assert.equal(s.coverage.tools.arrays, 3);
  assert.equal(s.coverage.tools.failures, 3);
  assert.equal(s.coverage.tools.known, 3);
  assert.equal(check(s, 'retry').status, 'ran');
  assert.equal(s.scan.findings[0].level, 'review');
  assert.deepEqual(s.diagnostics, [{ kind: 'retry', level: 'alert', firstLine: 2, lastLine: 6, count: 3 }]);
  const warn = notifier();
  assert.deepEqual(
    warn({ state: s, reason: 'start' }).map((a) => a.kind),
    ['retry'],
  );
  p.push(JSON.stringify(start('4')));
  p.push(JSON.stringify(end('4', [text(header('failed'))])));
  assert.equal(p.observe().diagnostics[0].count, 4);
  assert.deepEqual(warn({ state: p.observe(), reason: 'append' }), []);
  const profile = p.finish();
  const note = reviewNote(profile);
  assert.match(note, /Check coverage/);
  assert.match(note, /ALERT · Repeated failure/);
  assert.doesNotMatch(
    [JSON.stringify(s), JSON.stringify(profile), note, await buildReport(profile)].join('\n'),
    /private-command|private text|private-1/,
  );
});
test('script failure headers, structured status and string envelopes are supported', () => {
  for (const get of [
    () => header('failed'),
    () => [text(header('failed')), text('syntax error')],
    () => [{ output: 'denied', exit_code: 1 }],
    () => [{ output: 'denied', metadata: { exit_code: 1 } }],
    (i) => header() + output(i).text,
  ]) {
    const s = inspect(calls(get, 'run()', 'functions.exec'));
    assert.equal(s.diagnostics[0].kind, 'retry');
    assert.equal(s.coverage.tools.failures, 3);
  }
});
test('empty wrappers, success, pending work, unstructured output and unrelated JSON are not failed retries', () => {
  for (const get of [
    () => [text(header())],
    () => [text(header('running with cell ID 42'))],
    (i) => [text(header('running with cell ID 42')), output(i, 1)],
    () => [text(header()), text(JSON.stringify({ session_id: 1, wall_time_seconds: 1, output: 'waiting' }))],
    () => [text(header()), text('Error: exit_code 1\n' + header('failed'))],
    () => [text(header()), text('{"exit_code":1,"message":"example"}')],
    () => [text(header()), text('{"exit_code":1,"output":"printed fixture"}')],
    (i) => [text(header()), output(i, 0, 'error: process exited with code 1')],
    (i) => [text(header()), output(i, 0, '')],
  ]) {
    const s = inspect(calls(get));
    assert.equal(s.coverage.tools.failures, 0);
    assert.deepEqual(s.diagnostics, []);
    assert.deepEqual(notifier()({ state: s, reason: 'start' }), []);
  }
  const empty = inspect(calls(() => [text(header()), { type: 'input_image' }]));
  assert.equal(empty.coverage.tools.empty, 3);
  assert.equal(check(empty, 'retry').status, 'skipped');
  assert.deepEqual(empty.scan.findings, []);
  assert.deepEqual(inspect(calls(() => [text(header()), text('   ')])).scan.findings, []);
  assert.equal(empty.scan.count, 3);
});
test('parallel calls, changed arguments, prompt boundaries and incomplete statuses cannot form a retry', () => {
  const pair = (i, cmd) => [start(String(i), cmd), end(String(i), [text(header()), output(i)])];
  for (const rows of [
    [...pair(1), ...pair(2, 'different'), ...pair(3)],
    [...pair(1), item({ type: 'message', role: 'user' }), ...pair(2), ...pair(3)],
    [...pair(1), { type: 'event_msg', payload: { type: 'task_started' } }, ...pair(2), ...pair(3)],
    [...pair(1), start('2'), end('2', header()), ...pair(3)],
    [...ids.map((i) => pair(i)[0]), ...ids.map((i) => pair(i)[1])],
    [...pair(1), ...pair(2), end('x', [output(3)])],
  ])
    assert.deepEqual(inspect(rows).diagnostics, []);
});
test('only complete literal read patterns qualify and volatile chunk metadata never enters comparison text', () => {
  for (const input of [
    { cmd: 'cat private-file' },
    '{"command":"tail -n 15 private-file"}',
    "await tools.exec_command({cmd:'head -15 private-file'})",
    "text(await tools.exec_command({cmd:'cat a; cat b', max_output_tokens: 250}))",
    "await eval(load('helper'))(`sed -n '2,7p' private-file; head -n 1 a`,200)",
    'Get-Content "private file"',
  ]) {
    assert.equal(literalRead(input), true);
    const s = inspect(calls((i) => [text(header('completed', i)), output(i, 0)], input));
    assert.equal(s.coverage.tools.reads, 3);
    assert.equal(s.diagnostics[0].kind, 'reread');
    assert.equal(s.diagnostics[0].level, 'review');
    assert.deepEqual(notifier()({ reason: 'start', state: s }), []);
    assert.doesNotMatch(JSON.stringify(s), /private-file|private text/);
  }
  for (const input of [
    'cat a | head',
    'cat a; rm a',
    'cat $path',
    'cat a > b',
    'cat *',
    'echo "cat a"',
    'cat ../a && cat b',
    "tools.exec_command({cmd:'cat a'}); extra()",
    'cat -',
    'sed -i a',
    'cat ' + 'a'.repeat(8192),
  ]) {
    assert.equal(literalRead(input), false);
  }
  const failed = inspect(calls((i) => [text(header()), output(i, 1)], { cmd: 'cat a' }));
  assert.deepEqual(
    failed.diagnostics.map((d) => d.kind),
    ['retry'],
  );
  assert.equal(failed.coverage.tools.reads, 0);
  assert.deepEqual(
    inspect(calls((i) => [text(header()), output(i, 0, 'changed ' + i)], { cmd: 'cat a' })).diagnostics,
    [],
  );
});

test('legacy output without a matching call retains text and leaves status unknown', () => {
  const rows = ids.map((id) =>
    end(
      'unmatched' + id,
      JSON.stringify({ metadata: { exit_code: 1 }, output: 'one long line of original result data' }),
    ),
  );
  const p = parse(rows).finish();
  assert.equal(p.matrix.lines, 3);
  assert.equal(p.coverage.tools.known, 0);
  assert.equal(p.coverage.tools.failures, 0);
  assert.equal(check(p, 'retry').status, 'skipped');
  assert.equal(p.scan.findings[0].kind, 'short');
  assert.equal(p.scan.findings[0].level, 'review');
});
