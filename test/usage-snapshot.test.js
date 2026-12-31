import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { buildReport } from '../lib/report.js';
import { demoProfile } from '../lib/demo.js';
import { selectionBytes, snapshotFiles, sampleSnapshot } from '../lib/usage-snapshot.js';

const hour = 3600000;
const clock = Date.UTC(2024, 11, 31, 15);
const line = (event) => JSON.stringify(event) + '\n';
const sample = (at, id = 'private-response') => ({
  timestamp: new Date(at).toISOString(),
  type: 'token_usage_record',
  payload: {
    thread_id: 'private-thread',
    response_id: id,
    usage: { input_tokens: 80, cached_input_tokens: 65, output_tokens: 20 },
  },
});
const claude = {
  timestamp: new Date(clock - 5000).toISOString(),
  type: 'assistant',
  sessionId: 'secret-session',
  cwd: '/private/example',
  message: {
    id: 'hidden-id',
    usage: { input_tokens: 20, cache_read_input_tokens: 100, output_tokens: 5 },
    content: 'secret-text',
  },
};
const forbid = /private|secret|hidden-id|2024-|response_id|timestamp|sessionId|\.jsonl/;
test('the synthetic snapshot shows a spike in all tokens and a lower fresh input rate', () => {
  const { sample, latest } = sampleSnapshot();
  assert.equal(sample, true);
  assert.deepEqual([latest.total.rate.multiple, latest.total.rate.status], [8, 'spike']);
  assert.deepEqual([latest.fresh.rate.multiple, latest.fresh.rate.status], [2, 'normal']);
  assert.equal(latest.total.day.sessions, 3);
  assert.equal(latest.fresh.hour.fresh, 20000);
});

test('a later copy cannot move the history forward or contribute twice to the local snapshot', async () => {
  const files = [
    new Blob([line(sample(clock)), line(sample(clock - hour - 20, 'private-second'))]),
    new Blob([line(claude)]),
    new Blob([line(sample(clock + hour * 30))]),
  ];
  const result = await snapshotFiles(files, clock + hour * 45);
  assert.equal(result.sample, false);
  assert.equal(result.latest.total.hour.total, 225);
  assert.equal(result.latest.total.day.total, 325);
  assert.equal(result.latest.fresh.hour.fresh, 35);
  assert.equal(result.latest.coverage.duplicateUsage, 1);
  assert.equal(result.opened.total.hour.total, 0);
  assert.equal(result.opened.total.day.total, 0);
  assert.doesNotMatch(JSON.stringify(result), forbid);
});

test('import rejects empty, unsupported and oversized selections and marks missing evidence', async () => {
  const empty = new Blob(['{}\n']);
  const source = new Blob([line(sample(clock))]);
  await assert.rejects(snapshotFiles([], clock), /fileCount/);
  await assert.rejects(snapshotFiles(Array(65).fill(empty), clock), /fileCount/);
  await assert.rejects(snapshotFiles([empty], clock), /noTimedUsage/);
  await assert.rejects(snapshotFiles([{ size: selectionBytes }, source], clock), /large/);
  const result = await snapshotFiles([empty, source], clock);
  assert.equal(result.latest.coverage.partial, true);
  assert.equal(result.latest.coverage.skipped, 1);
});

test('an offline worker emits only a compact numeric multi-file snapshot, with no source fields', async () => {
  const html = await buildReport(demoProfile());
  const [, program] = html.match(/<script id="program" type="module">([\s\S]*?)<\/script>/);
  const messages = [];
  const self = { postMessage: (m) => messages.push(structuredClone(m)) };
  runInNewContext(program, { self, TextDecoder });
  const a = new Blob([line(sample(clock))]),
    b = new Blob([line(claude)]);
  await self.onmessage({ data: [a, b] });
  await self.onmessage({ data: [new Blob(['{}'])] });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].snapshot.latest.total.hour.total, 225);
  assert.deepEqual(messages[1], { error: 'noTimedUsage' });
  assert.doesNotMatch(JSON.stringify(messages), forbid);
  assert.ok(JSON.stringify(messages).length < 16000);
});
