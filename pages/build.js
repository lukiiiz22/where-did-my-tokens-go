import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { readFile, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { demoCommand, sessionCommands } from '../lib/commands.js';
import { reporter } from '../lib/usage.js';
import { usageDemo } from '../lib/usage-demo.js';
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

// Every slider stop is computed by the same code that drives watch --all.
function pace(basis) {
  const report = reporter({ basis, day: 'rolling', spike: 3 }, true);
  const frames = Array.from({ length: 46 }, (_, minute) => {
    const data = usageDemo(minute);
    const { hour, day, rate } = report(data, data.now);
    return {
      tokens: hour[basis],
      day: day[basis],
      state: hour.budget.state,
      status: rate.status,
      recent: rate.recent,
      median: rate.median,
      multiple: rate.multiple,
    };
  });
  const firstSpike = frames.findIndex((f) => f.status === 'spike');
  assert.equal(firstSpike, basis === 'total' ? 43 : -1);
  assert.equal(frames[45].multiple, basis === 'total' ? 8 : 2);
  assert.equal(frames[40].tokens, basis === 'total' ? 80000 : 16000);
  assert.equal(frames[45].tokens, basis === 'total' ? 160000 : 20000);
  const final = usageDemo(45);
  const { hour, day } = report(final, final.now);
  return {
    firstSpike,
    frames,
    hourly: hour.budget.limit,
    daily: day.budget.limit,
  };
}

const data = {
  shuffled: sample(shuffled, 4, 119),
  periodic: sample(original, 31, 41),
  replay: replay(original),
  pace: { total: pace('total'), fresh: pace('fresh') },
};
assert.equal(data.shuffled.loops.length, 0);
assert.deepEqual(
  data.periodic.loops.map(({ start, end, period }) => [start, end, period]),
  [[12, 47, 4]],
);
const read = (name) => readFile(new URL(name, import.meta.url), 'utf8');
const { name, version } = JSON.parse(await read('../package.json'));
const distribution = process.argv.includes('--release-archive')
  ? `https://github.com/lukiiiz22/${name}/releases/download/v${version}/${name}-${version}.tgz`
  : name;

const note = await read('example.md');
assert.doesNotMatch(note, /<\/script/i);
const styles = (await read('replay.css')) + '\n' + (await read('pace.css'));
const paceScript = await build({
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['pages/pace.js'],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  write: false,
  charset: 'utf8',
});
const script = (await read('replay.js')) + '\n' + paceScript.outputFiles[0].text;
const hero = (await read('pace.html')).replaceAll('{{DISTRIBUTION}}', distribution);
assert.doesNotMatch(script, /<\/script/i);

// Render the commands as selectable text even when the Clipboard API is unavailable.
function commandRow({ id, label, command }) {
  const suffix = id === 'demo' ? '' : '-' + id;
  // Keep the leading dashes with each option without adding characters to the clipboard.
  const text = command.replace(/--\S+/g, '<span>$&</span>');
  return `<div class="command">
    <strong>${label}</strong>
    <code id="command${suffix}">${text}</code>
    <button type="button" id="copy${suffix}" title="${command}" aria-label="Copy ${label} command" aria-describedby="command${suffix}">
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" aria-hidden="true">
        <rect x="7" y="7" width="10.5" height="11" rx="1.5" />
        <path d="M4.5 13H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v.5" />
      </svg>
      <span>Copy</span><b>${label}</b>
    </button>
  </div>`;
}

const html = (await read('index.html'))
  .replace('<!-- PACE_SECTION -->', () => hero)
  .replace('<!-- COMMAND_ROWS -->', () => [demoCommand, ...sessionCommands].map(commandRow).join('\n'))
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
