import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createProfiler, readProfile } from '../lib/profile.js';
import { demoProfile } from '../lib/demo.js';
import { similarity } from '../lib/metrics.js';
import { reviewNote } from '../lib/summary.js';
import { buildReport } from '../lib/report.js';

function profile(...rows) {
  const reader = createProfiler();
  for (const row of rows) reader.push(typeof row === 'string' ? row : JSON.stringify(row));
  return reader.finish();
}
const u = (input_tokens, cached_input_tokens = 0, output_tokens = 0) => ({
  input_tokens,
  cached_input_tokens,
  output_tokens,
});
const record = (response_id, usage) => ({ type: 'token_usage_record', payload: { usage, response_id } });
const count = (total_token_usage, last_token_usage) => ({
  type: 'event_msg',
  payload: { type: 'token_count', info: { total_token_usage, last_token_usage } },
});
const item = (payload) => ({ type: 'response_item', payload });
const result = (call_id, output) => item({ type: 'function_call_output', call_id, output });
const message = (id, usage) => ({ type: 'assistant', message: { id, usage } });
const lines = (prefix, n = 10) =>
  Array.from({ length: n }, (_, i) => prefix + ' some comparable long synthetic text ' + i).join('\n');

test('Codex input includes reads and writes, output already includes reasoning', () => {
  const p = profile(
    record('1', { ...u(100, 60, 10), cache_write_input_tokens: 15, reasoning_output_tokens: 6 }),
  );
  assert.deepEqual(p.totals, { fresh: 25, read: 60, write: 15, out: 10, input: 100, total: 110 });
});

test('response IDs and legacy twins cannot double count', () => {
  const p = profile(record('1', u(50)), count(u(50), u(50)), record('1', u(50)), record('2', u(50)));
  assert.equal(p.totals.total, 100);
  assert.equal(p.quality.suppressed, 1);
  assert.equal(p.quality.duplicateUsage, 1);
});

test('malformed response does not end legacy parsing', () => {
  const p = profile(record('1', {}), count(u(150), u(25)), count(u(200)), record('2', u(100)), count(u(300)));
  assert.equal(p.totals.total, 175);
  assert.equal(p.quality.invalidUsage, 1);
});

test('an inherited cumulative baseline is excluded and an unchanged snapshot ignored', () => {
  const p = profile(
    count(u(1000, 200, 60)),
    count(u(1100, 250, 70)),
    count(u(1100, 250, 70), u(100, 50, 10)),
  );
  assert.equal(p.totals.total, 110);
  assert.equal(p.totals.read, 50);
  assert.equal(p.quality.omittedBaseline, 1);
  assert.equal(p.quality.duplicateUsage, 1);
});

test('counter rollback becomes a fresh baseline, not a negative delta', () => {
  const p = profile(count(u(90)), count(u(100)), count(u(10)), count(u(14)));
  assert.equal(p.totals.total, 14);
  assert.equal(p.quality.resets, 1);
});

test('last-only events are not counted twice when consecutively repeated', () => {
  const p = profile(count(null, u(20)), count(null, u(20)), count(null, u(22)));
  assert.equal(p.totals.total, 42);
});

test('Claude final message replaces intermediate usage and all input categories count', () => {
  const first = {
    input_tokens: 10,
    output_tokens: 1,
    cache_read_input_tokens: 80,
    cache_creation_input_tokens: 10,
  };
  const p = profile(message('x', first), message('x', { ...first, output_tokens: 25 }), message('x', first));
  assert.deepEqual(p.totals, { fresh: 10, read: 80, write: 10, out: 25, input: 100, total: 125 });
  assert.equal(p.events.length, 1);
});

test('Claude fallback IDs dedupe requests but distinct messages remain distinct', () => {
  const msg = message(null, u(20));
  const p = profile({ ...msg, requestId: 'abc' }, { ...msg, requestId: 'abc' }, msg, msg);
  assert.equal(p.totals.total, 60);
  assert.equal(p.quality.noId, 2);
});

test('Claude tool blocks and Codex wrapped output are parsed as text', () => {
  const p = profile(
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'abc', name: 'Read' }] } },
    {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'abc', content: [{ type: 'text', text: lines('a') }] }],
      },
    },
  );
  assert.equal(p.matrix.steps[0].tool, 'Read');
  assert.equal(p.matrix.lines, 10);
  const q = profile(result('1', JSON.stringify({ output: lines('a'), metadata: {} })));
  assert.equal(q.matrix.lines, 10);
});

test('sets collapse repeated lines inside one tool result, duplicate call IDs are omitted', () => {
  const p = profile(
    result('a', lines('one') + '\n' + lines('one')),
    result('a', lines('two')),
    result('b', lines('one', 5)),
  );
  assert.equal(p.matrix.lines, 15);
  assert.equal(p.matrix.repeated, 5);
  assert.equal(p.quality.duplicateResults, 1);
  assert.equal(similarity(p.matrix, 0, 1), 0.5);
});

test('non-consecutive identical results remain useful without IDs', () => {
  const p = profile(result(null, lines('a')), result(null, lines('b')), result(null, lines('a')));
  assert.equal(p.matrix.steps[2].closest, 0);
  assert.equal(p.matrix.repeated, 10);
});

test('detects period 4 in the generated trace with correct boundaries', () => {
  const p = demoProfile();
  const [loop] = p.matrix.loops;
  assert.deepEqual([loop.start, loop.end, loop.period], [12, 47, 4]);
  assert.equal(p.matrix.loops.length, 1);
  assert.equal(p.matrix.repeated, 1476);
  assert.equal(p.totals.total, 1718616);
  assert.deepEqual(p.scan.findings[0].firstPair, {
    from: 'Shell',
    to: 'Shell',
    shared: 31,
    onlyFirst: 5,
    onlySecond: 5,
  });
  assert.equal(demoProfile('steady').matrix.loops.length, 0);
});

test('detects three cycles for periods 2–12 and accepts six identical results', () => {
  for (let k = 1; k <= 12; k++) {
    const p = profile(
      ...Array.from({ length: Math.max(6, 3 * k) }, (_, i) => result(String(i), lines('item' + (i % k)))),
    );
    assert.equal(p.scan.findings[0].period, k);
    assert.equal(p.matrix.loops[0].period, k);
  }
});

test('short coincidences, insignificant outputs and prompts do not create loops', () => {
  const rows = Array.from({ length: 6 }, (_, i) => result(i + '', lines('a')));
  assert.equal(profile(...rows.slice(0, 5)).matrix.loops.length, 0);
  assert.equal(profile(...rows.map((_, i) => result(String(i), lines('a', 4)))).matrix.loops.length, 0);
  for (const boundary of [
    { type: 'event_msg', payload: { type: 'user_message' } },
    { type: 'compacted' },
    'bad row',
  ]) {
    assert.equal(profile(...rows.slice(0, 3), boundary, ...rows.slice(3)).matrix.loops.length, 0);
  }
});

test('retention limits affect only the matrix, never usage totals', () => {
  const rows = Array.from({ length: 155 }, (_, i) => [
    record('r' + i, u(20)),
    result(String(i), lines('tag' + i)),
  ]).flat();
  const p = profile(...rows);
  assert.equal(p.totals.total, 3100);
  assert.equal(p.matrix.steps.length, 128);
  assert.equal(p.matrix.offset, 27);
  assert.equal(p.matrix.steps[0].line, 56);
});

test('invalid JSON, empty tool output, invalid counters are explicit', () => {
  const p = profile('bad json', result('z', ''), record('r', u(5, 10)), record('r2', u(20)));
  assert.deepEqual([p.quality.malformed, p.quality.skippedResults, p.quality.invalidUsage], [1, 1, 1]);
  assert.equal(p.events[0].line, 4);
  assert.throws(() => profile('[]'), /No supported/);
});

test('mixed providers or sessions rejected', () => {
  assert.throws(() => profile(message('1', u(5)), record('2', u(6))), /Mixed/);
  assert.throws(
    () => profile(...['a', 'b'].map((id) => ({ type: 'session_meta', payload: { id } }))),
    /Mixed/,
  );
});

test('Unicode across every byte boundary, CRLF and final row without newline', async () => {
  const rows = [result('a', lines('Café → 📊')), result('b', lines('Café → 📊'))];
  const buf = Buffer.from(rows.map((v) => JSON.stringify(v)).join('\r\n'));
  const parsed = await readProfile(Array.from(buf, (b) => Uint8Array.of(b)));
  assert.deepEqual(parsed, profile(...rows));
});

test('standalone viewer defaults to English and displays the package version', async () => {
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const html = await buildReport(demoProfile('loop'));
  assert.match(html, /<html lang="en">/);
  assert.match(html, /language\.value = ['"]en['"]/);
  assert.match(html, /"open":"Open JSONL"/);
  assert.match(html, /"overlap":"Tool output overlap"/);
  assert.ok(html.includes('wdmtg · ' + version));
  assert.doesNotMatch(html, /navigator\.languages?|\/\* LOCALES \*\//);
});

test('offline translations have matching keys and placeholders', async () => {
  const messages = async (locale) =>
    JSON.parse(await readFile(new URL(`../viewer/locales/${locale}.json`, import.meta.url), 'utf8'));
  const en = await messages('en');
  const translated = await messages('zh-CN');
  const fields = (text) => (text.match(/\{\w+\}/g) ?? []).sort();
  assert.deepEqual(Object.keys(translated).sort(), Object.keys(en).sort());
  for (const [key, text] of Object.entries(en)) {
    assert.ok(translated[key].trim(), key);
    assert.deepEqual(fields(translated[key]), fields(text), key);
  }
});

test('serialized reports contain no supplied strings from the session', async () => {
  const sentinel = 'PRIVATE_SENTINEL_UNIQUE';
  const p = profile(
    item({ type: 'function_call', name: sentinel, call_id: sentinel, arguments: sentinel }),
    result(sentinel, lines(sentinel + '</script>')),
    record(sentinel, { ...u(10), model: sentinel }),
  );
  assert.equal(p.matrix.steps[0].tool, 'Tool');
  const html = await buildReport(p);
  for (const text of [JSON.stringify(p), html, reviewNote(p)]) assert.ok(!text.includes(sentinel));
  assert.doesNotMatch(html, /^import |\/\* (APP|REPORT|STYLE) \*\//m);
  assert.match(html, /default-src 'none'/);
});

test('mixed usage keeps a single timeline in either order, even when records tie', () => {
  const response = record('r', u(100)),
    snapshot = count(u(100), u(100));
  for (const rows of [
    [snapshot, response],
    [response, snapshot],
  ]) {
    const p = profile(...rows);
    assert.equal(p.version, 2);
    assert.equal(p.events.length, 1);
    assert.equal(p.events[0].kind, 'response');
    assert.equal(p.totals.total, 100);
    assert.equal(p.sources.selected, 'responses');
    assert.equal(p.sources.snapshots.total, p.sources.responses.total);
  }
});

test('cumulative stream can extend beyond response records without double counting', () => {
  const p = profile(record('r', u(100)), count(u(100), u(100)), count(u(150), u(50)));
  assert.deepEqual(
    p.events.map((e) => e.kind),
    ['last', 'delta'],
  );
  assert.equal(p.totals.total, 150);
  assert.equal(p.sources.responses.total, 100);
  assert.equal(p.sources.selected, 'snapshots');
  assert.match(reviewNote(p), /snapshot subtotal 150. Coverage is uncertain/);
});

test('do not switch to larger totals with resets, omitted baselines or conflicting categories', () => {
  for (const snapshots of [
    [count(u(50), u(50)), count(u(10)), count(u(300))],
    [count(u(50)), count(u(300))],
    [count(u(50, 40), u(50, 40)), count(u(300, 260))],
    [count(null, u(300))],
    [count(null, u(300)), count(u(25), u(25)), count(u(50))],
  ]) {
    const p = profile(...snapshots, record('r', u(100)));
    assert.equal(p.sources.selected, 'responses');
    assert.equal(p.totals.total, 100);
    assert.ok(p.sources.snapshots.total > p.totals.total);
  }
});

test('the scan retains early findings after the matrix evicts their text', () => {
  const rows = Array.from({ length: 140 }, (_, i) =>
    result(String(i), lines(i < 12 ? 'first' : 'later' + i)),
  );
  const p = profile(...rows);
  assert.equal(p.scan.count, 140);
  assert.equal(p.matrix.offset, 12);
  assert.equal(p.matrix.repeated, 0);
  assert.deepEqual(p.matrix.loops, []);
  assert.deepEqual(p.scan.findings, [
    {
      kind: 'cycle',
      level: 'alert',
      start: 0,
      end: 11,
      period: 1,
      score: 1,
      firstLine: 1,
      matchLine: 2,
      lastLine: 12,
      firstPair: { from: 'Tool', to: 'Tool', shared: 10, onlyFirst: 0, onlySecond: 0 },
    },
  ]);
  assert.match(reviewNote(p), /Inspect lines 1 and 2/);
});

test('three identical small outputs get a separate cue even with no long lines', () => {
  for (const text of ['file missing', 'Error in synthetic build. Try again.']) {
    const rows = Array.from({ length: 3 }, (_, i) => result(String(i), text));
    const p = profile(...rows);
    assert.equal(p.scan.findings[0].kind, 'short');
    assert.deepEqual(p.matrix.loops, []);
    assert.deepEqual(profile(...rows.slice(1)).scan.findings, []);
    assert.deepEqual(profile(...rows.slice(1), result('3', text + '!')).scan.findings, []);
    assert.doesNotMatch(reviewNote(p), /file missing|synthetic build/);
  }
});

test('parallel and sequential calls with identical results give different evidence', () => {
  const calls = Array.from({ length: 6 }, (_, i) =>
    item({ type: 'function_call', name: 'Read', call_id: String(i) }),
  );
  const outputs = calls.map((_, i) => result(String(i), lines('same')));
  const parallel = profile(...calls, ...outputs);
  const serial = profile(...calls.flatMap((call, i) => [call, outputs[i]]));
  assert.equal(parallel.scan.findings[0].kind, 'batch');
  assert.equal(serial.scan.findings[0].kind, 'cycle');
  assert.deepEqual(parallel.matrix.loops, []);
  assert.equal(parallel.matrix.repeated, serial.matrix.repeated);
  const claude = profile(
    {
      type: 'assistant',
      message: { content: calls.map((c) => ({ type: 'tool_use', name: 'Read', id: c.payload.call_id })) },
    },
    {
      type: 'user',
      message: {
        content: outputs.map((c) => ({
          type: 'tool_result',
          tool_use_id: c.payload.call_id,
          content: c.payload.output,
        })),
      },
    },
  );
  assert.equal(claude.scan.findings[0].kind, 'batch');
  assert.equal(claude.scan.findings[0].firstLine, 2);
  assert.equal(claude.scan.findings[0].lastLine, 2);
});

test('increasing counters distinguish likely polling from repeated static progress', () => {
  const poll = (index) =>
    profile(
      ...Array.from({ length: 12 }, (_, i) =>
        result(String(i), lines('poll') + '\nFinished ' + index(i) + ' of 12 stages.'),
      ),
    );
  assert.equal(poll((i) => i + 1).scan.findings[0].kind, 'progress');
  assert.deepEqual(poll((i) => i + 1).matrix.loops, []);
  assert.equal(poll(() => 4).scan.findings[0].kind, 'cycle');
});

test('session boundaries split both short findings and ranked matrix pairs', () => {
  const rows = Array.from({ length: 4 }, (_, i) => result(String(i), 'same'));
  for (const boundary of [
    [{ type: 'event_msg', payload: { type: 'user_message' } }],
    [{ type: 'compacted' }],
    ['{'],
    [result('skip', '')],
    [count(u(5)), count(u(2))],
  ]) {
    const p = profile(...rows.slice(0, 2), ...boundary, ...rows.slice(2));
    assert.deepEqual(p.scan.findings, []);
    assert.deepEqual(profile(result('a', lines('a')), ...boundary, result('b', lines('a'))).matrix.pairs, []);
  }
  const p = profile(...rows.map((_, i) => result(String(i), lines('shared', 5 + i))));
  assert.equal(p.matrix.pairs.length, 3);
  assert.deepEqual(p.matrix.pairs[0], { i: 3, j: 2, shared: 7 });
});

test('bounded findings explicitly flag when some runs were omitted', () => {
  const rows = Array.from({ length: 70 }, (_, i) => [
    ...Array.from({ length: 3 }, () => result(null, 'retry ' + i)),
    { type: 'compacted' },
  ]);
  const p = profile(...rows.flat());
  assert.equal(p.scan.count, 210);
  assert.equal(p.scan.findings.length, 64);
  assert.equal(p.scan.truncated, true);
  assert.match(reviewNote(p), /findings were omitted/);
});
