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
  assert.deepEqual(profile.diagnostics, [
    { kind: 'retry', level: 'alert', firstLine: 2, lastLine: 6, count: 3 },
  ]);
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
  assert.deepEqual(diagnostics(same), [
    { kind: 'reread', level: 'review', firstLine: 2, lastLine: 6, count: 3 },
  ]);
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
    { kind: 'compaction', level: 'alert', firstLine: 2, lastLine: 8, count: 2 },
  ]);
  assert.deepEqual(diagnostics(sequence(large, reset)), []);
  assert.deepEqual(diagnostics(sequence('OK', compact)), []);
});

test('growth and cache changes require sustained observations and reset at prompts', () => {
  const rising = [10000, 12000, 14000, 16000, 19000].map((n) => usage(n));
  const drop = [800, 800, 800, 200, 200, 200].map((n) => usage(10000, n * 10));
  assert.deepEqual(diagnostics(rising), [
    {
      kind: 'growth',
      level: 'info',
      phase: 'startup',
      firstLine: 1,
      lastLine: 5,
      before: 10000,
      after: 19000,
    },
  ]);
  assert.deepEqual(diagnostics(drop), [
    { kind: 'cache', level: 'review', firstLine: 1, lastLine: 6, before: 80, after: 20 },
  ]);
  for (const group of [rising, drop])
    assert.deepEqual(diagnostics([...group.slice(0, 2), prompt, ...group.slice(2)]), []);
  assert.deepEqual(diagnostics([80, 80, 80, 20, 20, 20].map((n) => usage(100, n))), []);
  assert.deepEqual(diagnostics([1000, 3200, 4300, 4200, 12000].map((n) => usage(n))), []);
  const snapshot = {
    type: 'event_msg',
    payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 80, output_tokens: 12 } } },
  };
  const mixed = parse([...rising, snapshot]).finish();
  assert.deepEqual(mixed.diagnostics, diagnostics(rising));
  assert.deepEqual(
    mixed.coverage.checks.find((c) => c.kind === 'growth'),
    { kind: 'growth', checked: 1, status: 'partial', reason: 'mixed' },
  );
  assert.deepEqual(mixed.totals, parse(rising).finish().totals);
});

test('large replies use UTF-16 length, cap recent evidence and do not interrupt a user', () => {
  const input = Array.from({ length: 66 }, (_, i) => end(String(i), 'x'.repeat(32768)));
  const state = parse(input).observe();
  assert.equal(state.diagnostics.length, 64);
  assert.deepEqual(state.diagnostics[0], {
    kind: 'large',
    level: 'review',
    firstLine: 66,
    lastLine: 66,
    chars: 32768,
  });
  assert.deepEqual(notifier()({ state, reason: 'start' }), []);
  assert.deepEqual(diagnostics([end('a', 'x'.repeat(32767))]), []);
});

test('the first ten observations at startup and following compaction retain quieter growth evidence', () => {
  const growth = [10000, 12000, 14000, 16000, 19000].map((v) => usage(v));
  const events = [...growth, { type: 'compacted' }, ...growth, ...Array(5).fill(usage(5000)), ...growth];
  const state = parse(events).observe();
  assert.deepEqual(
    state.diagnostics.map((d) => [d.kind, d.level, d.phase, d.firstLine, d.lastLine]),
    [
      ['growth', 'review', undefined, 17, 21],
      ['growth', 'info', 'recovery', 7, 11],
      ['growth', 'info', 'startup', 1, 5],
    ],
  );
  assert.deepEqual(notifier()({ state, reason: 'append' }), []);
  assert.deepEqual(diagnostics([...growth.slice(0, 2), { type: 'compacted' }, ...growth.slice(2)]), []);
  assert.equal(state.coverage.checks.find((c) => c.kind === 'growth').checked, 12);
});
test('coverage distinguishes no usage, no qualifying windows, partial data and selected cumulative deltas', () => {
  const check = (s, k) => s.coverage.checks.find((c) => c.kind === k);
  const empty = parse([]).observe();
  assert.equal(empty.coverage.checks.length, 7);
  assert.ok(empty.coverage.checks.every((c) => c.status === 'skipped' && c.reason));
  assert.equal(check(empty, 'growth').reason, 'usage');
  assert.equal(check(empty, 'retry').reason, 'status');
  assert.equal(check(empty, 'reread').reason, 'reads');
  assert.equal(check(empty, 'compaction').reason, 'compactions');
  const low = parse(Array(8).fill(usage(1000))).finish();
  assert.equal(check(low, 'cache').reason, 'windows');
  assert.deepEqual(check(low, 'growth'), { kind: 'growth', checked: 4, status: 'ran' });
  const snapshots = Array.from({ length: 8 }, (_, i) => ({
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: { input_tokens: i * 10000, output_tokens: 10 * i } },
    },
  }));
  const mixed = parse([usage(1000), ...snapshots]).finish();
  assert.equal(mixed.coverage.usageSource, 'snapshots');
  assert.equal(mixed.sources.selected, 'snapshots');
  assert.equal(mixed.totals.total, 70070);
  assert.deepEqual(check(mixed, 'growth'), {
    kind: 'growth',
    checked: 0,
    status: 'skipped',
    reason: 'deltas',
  });
  assert.equal(check(mixed, 'cache').reason, 'deltas');
  const partial = parse([...ids.flatMap((id) => failure(id)), end('extra', 'unmatched')]).finish();
  assert.deepEqual(check(partial, 'retry'), {
    kind: 'retry',
    checked: 3,
    status: 'partial',
    reason: 'status',
  });
  assert.equal(check(partial, 'large').status, 'ran');
  assert.equal(partial.diagnostics.length, 1);
});
