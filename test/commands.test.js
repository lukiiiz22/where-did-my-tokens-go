import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { monitor } from '../lib/terminal.js';

const cli = fileURLToPath(new URL('../bin/wdmtg.js', import.meta.url));
const codex = 'npx where-did-my-tokens-go watch --latest --provider codex';
const claude = 'npx where-did-my-tokens-go watch --latest --provider claude';
const commands = (output) => output.split(/\r?\n/).filter((line) => line.startsWith('npx '));

test('only human-readable demo reports end with both watch commands', () => {
  function report(args, input = '') {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', input });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  for (const args of [['--demo'], ['--demo', 'steady']]) {
    const output = report(args);
    assert.deepEqual(commands(output), [codex, claude]);
    assert.ok(output.trimEnd().endsWith(claude));
  }
  assert.doesNotThrow(() => JSON.parse(report(['--demo', '--json'])));
  assert.doesNotMatch(report(['--demo', '--markdown']), /npx where-did-my-tokens-go/);
  const input = '{"type":"token_usage_record","payload":{"usage":{"input_tokens":3,"output_tokens":1}}}';
  assert.doesNotMatch(report(['-'], input), /npx where-did-my-tokens-go/);
});

test('a completed live demo keeps the commands out of its JSON stream', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  await monitor(undefined, 1, false);
  assert.equal(lines.filter((line) => line.startsWith('DEMO')).length, 48);
  assert.deepEqual(commands(lines.join('\n')), [codex, claude]);
  assert.equal(lines.at(-1), claude);
  lines.length = 0;
  await monitor(undefined, 1, true);
  assert.equal(lines.length, 48);
  for (const line of lines) assert.equal(JSON.parse(line).type, 'snapshot');
});

test('the replay pairs each Copy button with its exact, selectable command', async () => {
  await import('../pages/build.js');
  const html = await readFile(new URL('../dist/pages/index.html', import.meta.url), 'utf8');
  const rows = [
    ...html.matchAll(
      /<code id="(command[^"]*)">(.*?)<\/code>\s*<button [^>]*aria-label="Copy (.*?) command" aria-describedby="\1">/g,
    ),
  ];
  assert.deepEqual(
    rows.map(([, , command, label]) => [label, command.replace(/<\/?span>/g, '')]),
    [
      ['Demo', 'npx where-did-my-tokens-go watch --demo'],
      ['Codex', codex],
      ['Claude Code', claude],
    ],
  );
  assert.equal(new Set(rows.map((match) => match[1])).size, 3);
});

test('budget examples use explicit scope and convert untrusted limits to whole tokens', async () => {
  const { budgetCommands } = await import('../lib/commands.js');
  assert.deepEqual(budgetCommands('total'), {
    sample: 'npx where-did-my-tokens-go watch --all --demo',
    live: 'npx where-did-my-tokens-go watch --all',
  });
  assert.equal(
    budgetCommands('fresh', '120k', '2.1M').live,
    'npx where-did-my-tokens-go watch --all --basis fresh --hourly 120000 --daily 2100000',
  );
  assert.throws(() => budgetCommands('total', '22 extra'), /budget/);
});

test('the published replay uses the CLI engine at every minute with a separate cache-aware comparison', async () => {
  await import('../pages/build.js');
  const html = await readFile(new URL('../dist/pages/index.html', import.meta.url), 'utf8');
  const { pace } = JSON.parse(
    html.match(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/)[1],
  );
  for (const basis of ['total', 'fresh']) {
    const replay = pace[basis];
    assert.equal(replay.frames.length, 46);
    assert.equal(replay.firstSpike, basis === 'total' ? 43 : -1);
    const args = ['usage', '--demo', '--json', '--basis', basis];
    const run = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const { day, hour, rate } = JSON.parse(run.stdout);
    const goal = replay.frames.at(-1);
    assert.equal(goal.tokens, hour[basis]);
    assert.equal(goal.day, day[basis]);
    assert.equal(goal.multiple, rate.multiple);
    assert.equal(goal.multiple, basis === 'total' ? 8 : 2);
    assert.equal(day[basis], basis === 'total' ? 200000 : 28000);
    assert.equal(replay.hourly, hour.budget.limit);
    assert.equal(replay.daily, day.budget.limit);
  }
  assert.doesNotMatch(html, /\b(?:fetch|sendBeacon|WebSocket|XMLHttpRequest)\s*\(|<script src=/);
});
