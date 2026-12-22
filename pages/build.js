import assert from 'node:assert/strict';
import { readFile, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { demoRows } from '../lib/demo.js';
import { createProfiler } from '../lib/profile.js';
import { notifier } from '../lib/watch.js';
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
// Replay one synthetic result at a time through the same alert rules as the CLI.
function replay(rows) {
  const profiler = createProfiler();
  const notify = notifier();
  const totals = [];
  const alerts = [];
  for (const row of rows) {
    profiler.push(JSON.stringify(row));
    if (row.payload.type !== 'function_call_output') continue;
    const state = profiler.observe();
    const notices = notify({ reason: totals.length ? 'append' : 'start', state });
    totals.push(state.totals.total);
    for (const notice of notices) {
      const run = state.scan.findings.find((r) => r.kind === notice.kind && r.firstLine === notice.firstLine);
      assert.ok(run);
      alerts.push({
        result: state.scan.count,
        start: run.start + 1,
        period: run.period,
        firstLine: run.firstLine,
        matchLine: run.matchLine,
      });
    }
  }
  assert.deepEqual(alerts, [{ result: 24, start: 13, period: 4, firstLine: 40, matchLine: 52 }]);
  assert.equal(totals.length, 48);
  assert.equal(totals[23], 514272);
  assert.equal(totals.at(-1), 1718616);
  return { totals, alert: alerts[0] };
}

const data = {
  shuffled: sample(shuffled, 4, 119),
  periodic: sample(original, 31, 41),
  replay: replay(original),
};
assert.equal(data.shuffled.loops.length, 0);
assert.deepEqual(
  data.periodic.loops.map(({ start, end, period }) => [start, end, period]),
  [[12, 47, 4]],
);
const read = (name) => readFile(new URL(name, import.meta.url), 'utf8');
const { version } = JSON.parse(await read('../package.json'));
const note = await read('example.md');
assert.doesNotMatch(note, /<\/script/i);
const styles = await read('replay.css');
const script = await read('replay.js');
assert.doesNotMatch(script, /<\/script/i);
const html = (await read('index.html'))
  .replace('/* REPLAY_STYLES */', () => styles)
  .replace('/* REPLAY_SCRIPT */', () => script)
  .replace(/\s*__REPORT__\s*/, () => note)
  .replaceAll('{{VERSION}}', version)
  .replace('__DATA__', () => JSON.stringify(data).replaceAll('<', '\\u003c'));
const dir = new URL('../dist/pages/', import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(new URL('index.html', dir), html);
await copyFile(new URL('preview.png', import.meta.url), new URL('preview.png', dir));
await copyFile(new URL('../docs/watch-demo.gif', import.meta.url), new URL('watch-demo.gif', dir));
