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
