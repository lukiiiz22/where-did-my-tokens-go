import assert from 'node:assert/strict';
import { readFile, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { demoRows } from '../lib/demo.js';
import { createProfiler } from '../lib/profile.js';
import { similarity } from '../lib/metrics.js';

// Both traces use the same multiset of outputs and identical usage observations.
const original = demoRows();
const shuffled = structuredClone(original);
const outputs = shuffled.filter((row) => row.payload.type === 'function_call_output');
let seed = 42;
for (let i = outputs.length - 1; i > 12; i--) {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  const j = 12 + Math.floor((seed / 4294967296) * (i - 11));
  const a = outputs[i].payload,
    b = outputs[j].payload;
  [a.output, b.output] = [b.output, a.output];
}

function sample(rows, expectedCommon, expectedUnion) {
  const profiler = createProfiler();
  const text = rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
  for (const row of rows) profiler.push(JSON.stringify(row));
  const { totals, matrix } = profiler.finish();
  const { common, steps, loops } = matrix;
  assert.deepEqual([totals.total, steps.length, matrix.repeated, matrix.lines], [1718616, 48, 1476, 2466]);
  assert.equal(common[12][16], expectedCommon);
  assert.equal(steps[12].size + steps[16].size - common[12][16], expectedUnion);
  const similarities = common.map((row, i) => row.map((_, j) => Number(similarity(matrix, i, j).toFixed(4))));
  return { common, steps: steps.map(({ size }) => ({ size })), similarities, text, loops };
}
const data = { shuffled: sample(shuffled, 4, 119), periodic: sample(original, 31, 41) };
assert.equal(data.shuffled.loops.length, 0);
assert.deepEqual(
  data.periodic.loops.map(({ start, end, period }) => [start, end, period]),
  [[12, 47, 4]],
);
const read = (name) => readFile(new URL(name, import.meta.url), 'utf8');
const { version } = JSON.parse(await read('../package.json'));
const note = await read('example.md');
assert.doesNotMatch(note, /<\/script/i);
const html = (await read('index.html'))
  .replace(/\s*__REPORT__\s*/, () => note)
  .replaceAll('{{VERSION}}', version)
  .replace('__DATA__', () => JSON.stringify(data).replaceAll('<', '\\u003c'));
const dir = new URL('../dist/pages/', import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(new URL('index.html', dir), html);
await copyFile(new URL('preview.png', import.meta.url), new URL('preview.png', dir));
