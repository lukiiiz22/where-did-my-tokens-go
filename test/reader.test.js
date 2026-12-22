import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readProfile } from '../lib/profile.js';
import { buildReport } from '../lib/report.js';
import { demoProfile } from '../lib/demo.js';

// A single synthetic record encoded by zstd so the suite runs without a system codec.
const text = Buffer.from(
  '{"type":"token_usage_record","payload":{"usage":{"input_tokens":42,"output_tokens":3}}}\n',
);
const compressed = Buffer.from(
  'KLUv/QRYTQIAIgQPFpC1bRRqpVk2g+193767CzYToTjPm0HBWmvg1hOBsKPjXnNc2a/sBTWQcE9ejhZ5Lg1EfSYByrfnJr4KAwA2GUnVUFqYZbNvIaA=',
  'base64',
);
const singles = (buf) => Array.from(buf, (b) => Uint8Array.of(b));

test('raw and compressed streams agree across arbitrary chunk boundaries', async () => {
  const expected = await readProfile([text]);
  assert.equal(expected.totals.total, 45);
  assert.deepEqual(await readProfile(singles(compressed)), expected);
  for (let i = 0; i <= compressed.length; i++)
    assert.deepEqual(await readProfile([compressed.subarray(0, i), compressed.subarray(i)]), expected);
  const skip = Buffer.from([0x50, 0x2a, 0x4d, 0x18, 1, 0, 0, 0, 0]);
  const twice = Buffer.concat([skip, compressed, compressed]);
  assert.equal((await readProfile(singles(twice))).totals.total, 90);
});

test('reject truncated Zstandard frames and cap decoded bytes for both formats', async () => {
  for (const input of [compressed, text]) {
    await assert.rejects(readProfile([input], { maxBytes: text.length - 1 }), /large/);
    assert.equal((await readProfile([input], { maxBytes: text.length })).totals.total, 45);
  }
  for (const n of [4, 18, compressed.length - 5, compressed.length - 1]) {
    await assert.rejects(readProfile([compressed.subarray(0, n)]), /Zstandard/);
  }
  await assert.rejects(readProfile([compressed, compressed.subarray(0, 4)]), /Zstandard/);
});

test('the offline file reader can run as a classic worker without a DOM or network', async () => {
  const html = await buildReport(demoProfile());
  const [, program] = html.match(/<script id="program" type="module">([\s\S]*?)<\/script>/);
  const messages = [];
  const self = { postMessage: (m) => messages.push(structuredClone(m)) };
  runInNewContext(program, { self, TextDecoder });
  for (const data of [text, compressed, compressed.subarray(0, 40)])
    await self.onmessage({ data: new Blob([data]) });
  const profile = await readProfile([text]);
  assert.deepEqual(messages, [{ profile }, { profile }, { error: 'badZstd' }]);
  assert.doesNotMatch(program, /Synthetic output fragment read-1 \/ row 3|<script/);
});
