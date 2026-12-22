import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { createProfiler } from '../lib/profile.js';
import { buildReport } from '../lib/report.js';
import { reviewNote } from '../lib/summary.js';
import { notifier } from '../lib/watch.js';

const item = (payload) => ({ type: 'response_item', payload });
const start = (id, cmd = 'private-command') =>
  item({
    type: 'function_call',
    call_id: id,
    name: 'exec_command',
    arguments: JSON.stringify({ cmd }),
  });
const end = (id, output) => item({ type: 'function_call_output', call_id: id, output });
const failure = (id, cmd, code = 1) => [
  start(id, cmd),
  end(id, JSON.stringify({ output: 'private error', metadata: { exit_code: code } })),
];
const read = (id, name = 'Read', text = 'private content', is_error = false) => [
  {
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name, input: { file_path: 'private-path' } }] },
  },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error }] } },
];
const usage = (n, cached = 0) => ({
  type: 'token_usage_record',
  payload: {
    usage: {
      input_tokens: n,
      cached_input_tokens: cached,
      output_tokens: 12,
    },
  },
});
const prompt = { type: 'event_msg', payload: { type: 'user_message' } };
const parse = (rows) => {
  const p = createProfiler();
  for (const row of rows) p.push(JSON.stringify(row));
  return p;
};
const diagnostics = (rows) => parse(rows).finish().diagnostics;
const ids = ['a', 'b', 'c'];

test('consecutive identical failed calls carry row evidence into CLI, HTML, worker and Markdown without private text', async () => {
  const rows = ids.flatMap((id) => failure(id));
  const p = parse(rows);
  const profile = p.finish();
  assert.deepEqual(profile.diagnostics, [{ kind: 'retry', firstLine: 2, lastLine: 6, count: 3 }]);
  const note = reviewNote(profile);
  assert.match(note, /Repeated failure.*L2–6.*3 consecutive/);
  const html = await buildReport(profile);
  const [, program] = html.match(/<script id="program" type="module">([\s\S]*?)<\/script>/);
  const self = {
    postMessage(msg) {
      this.result = structuredClone(msg);
    },
  };
  runInNewContext(program, { self, TextDecoder });
  await self.onmessage({ data: new Blob([rows.map((r) => JSON.stringify(r)).join('\n')]) });
  assert.deepEqual(self.result, { profile });
  assert.doesNotMatch(
    [html, note, JSON.stringify(p.observe()), JSON.stringify(profile)].join('\n'),
    /private-command|private error/,
  );
});

test('shell status needs explicit failure evidence and a sequential matching call', () => {
  const status = 'Chunk ID: xyz\nWall time: 0.3 seconds\nProcess exited with code 1\nOutput:\nprivate error';
  const attempt = (text) => ids.flatMap((id) => [start(id), end(id, text)]);
  assert.equal(diagnostics(attempt(status))[0].kind, 'retry');
  for (const rows of [
    attempt('Failed with error code 1'),
    attempt('Some output\n' + status),
    attempt(status.replace('code 1', 'code 0')),
    [...failure('a'), ...failure('b', 'other'), ...failure('c')],
    [...failure('a'), ...failure('b', undefined, 0), ...failure('c')],
    [...failure('a'), prompt, ...failure('b'), ...failure('c')],
    [...ids.map((id) => start(id)), ...ids.map((id) => end(id, status))],
    ids.flatMap((id) => [
      item({ type: 'function_call', call_id: id, name: 'exec_command' }),
      end(id, status),
    ]),
  ])
    assert.deepEqual(diagnostics(rows), []);
});

test('explicit Claude errors, unchanged reads and writes use different rules', () => {
  const same = ids.flatMap((id) => read(id));
  assert.deepEqual(diagnostics(same), [{ kind: 'reread', firstLine: 2, lastLine: 6, count: 3 }]);
  assert.equal(diagnostics(ids.flatMap((id) => read(id, 'Bash', 'denied', true)))[0].kind, 'retry');
  assert.deepEqual(diagnostics([...read('a'), ...read('b'), ...read('edit', 'Edit'), ...read('c')]), []);
  assert.deepEqual(diagnostics([...read('a'), ...read('b', 'Read', 'changed'), ...read('c')]), []);
  assert.doesNotMatch(JSON.stringify(parse(same).finish()), /private-path|private content/);
});

test('matching tool outputs across two compactions flag lost context only with enough evidence', () => {
  const compact = { type: 'system', subtype: 'compact_boundary' };
  const reset = { type: 'user', message: { content: 'private prompt' } };
  const sequence = (text, middle) => [
    ...read('1', 'Read', text),
    compact,
    ...read('2', 'Read', text),
    middle,
    ...read('3', 'Read', text),
  ];
  const large = 'x'.repeat(120);
  assert.deepEqual(diagnostics(sequence(large, compact)), [
    { kind: 'compaction', firstLine: 2, lastLine: 8, count: 2 },
  ]);
  assert.deepEqual(diagnostics(sequence(large, reset)), []);
  assert.deepEqual(diagnostics(sequence('OK', compact)), []);
});

test('growth and cache changes require sustained observations and reset at prompts', () => {
  const rising = [10000, 12000, 14000, 16000, 19000].map((n) => usage(n));
  const drop = [800, 800, 800, 200, 200, 200].map((n) => usage(10000, n * 10));
  assert.deepEqual(diagnostics(rising), [
    { kind: 'growth', firstLine: 1, lastLine: 5, before: 10000, after: 19000 },
  ]);
  assert.deepEqual(diagnostics(drop), [{ kind: 'cache', firstLine: 1, lastLine: 6, before: 80, after: 20 }]);
  for (const group of [rising, drop])
    assert.deepEqual(diagnostics([...group.slice(0, 2), prompt, ...group.slice(2)]), []);
  assert.deepEqual(diagnostics([80, 80, 80, 20, 20, 20].map((n) => usage(100, n))), []);
  assert.deepEqual(diagnostics([1000, 3200, 4300, 4200, 12000].map((n) => usage(n))), []);
  const snapshot = {
    type: 'event_msg',
    payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 80, output_tokens: 12 } } },
  };
  assert.deepEqual(diagnostics([...rising, snapshot]), []);
});

test('large replies use UTF-16 length, cap recent evidence and do not interrupt a user', () => {
  const input = Array.from({ length: 66 }, (_, i) => end(String(i), 'x'.repeat(32768)));
  const state = parse(input).observe();
  assert.equal(state.diagnostics.length, 64);
  assert.deepEqual(state.diagnostics[0], { kind: 'large', firstLine: 66, lastLine: 66, chars: 32768 });
  assert.deepEqual(notifier()({ state, reason: 'start' }), []);
  assert.deepEqual(diagnostics([end('a', 'x'.repeat(32767))]), []);
});
