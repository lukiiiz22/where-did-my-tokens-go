#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { mkdir, writeFile, lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { readProfile } from '../lib/profile.js';
import { demoProfile } from '../lib/demo.js';
import { describeFinding, describePair, reviewNote } from '../lib/summary.js';
import { buildReport } from '../lib/report.js';

const help = `Where Did My Tokens Go?   ·   wdmtg

  wdmtg session.jsonl                       Inspect one local transcript
  wdmtg session.jsonl.zst --markdown       Print a review note for a compressed log
  wdmtg session.jsonl --html report.html    Write a standalone interactive report
  wdmtg - --json                            Read JSONL from stdin and print aggregate JSON
  wdmtg --demo [loop|steady]                Try a synthetic trace without any account

  -o, --html FILE     Create a new offline HTML report
      --force         Replace a regular .html file in demo mode only
      --markdown      Print a Markdown note without transcript text
      --json          Write machine-readable metrics to stdout
  -h, --help          Show usage

Supports Codex rollouts and Claude Code transcripts. Only the chosen file is read.`;

const fmt = (n) => n.toLocaleString('en-US');
const percent = (n, d) => (d ? ((n / d) * 100).toFixed(1) + '%' : 'n/a');
function printReport(profile) {
  const { provider, demo, totals, events, matrix, quality } = profile;
  const { steps, lines, repeated, offset } = matrix;
  const { scan, sources } = profile;
  console.log('wdmtg   /   ' + provider + (demo ? '   /   synthetic ' + demo : ''));
  if (sources)
    console.log(
      'Mixed usage sources · showing ' +
        sources.selected +
        ' only · responses ' +
        fmt(sources.responses.total) +
        ' · snapshots ' +
        fmt(sources.snapshots.total) +
        ' · coverage uncertain',
    );
  if (events.length) {
    console.log('\n' + fmt(totals.total) + ' tokens · ' + fmt(events.length) + ' usage observations');
    console.log(
      '  Input        ' + fmt(totals.input) + '   (' + percent(totals.read, totals.input) + ' cache reads)',
    );
    console.log(
      '  Fresh        ' +
        fmt(totals.fresh) +
        '   Cached  ' +
        fmt(totals.read) +
        '   Cache writes  ' +
        fmt(totals.write),
    );
    console.log('  Output       ' + fmt(totals.out));
    const peak = events.reduce((p, e) => (e.fresh + e.write > p.fresh + p.write ? e : p));
    console.log(
      '  Peak input excluding cache reads   ' + fmt(peak.fresh + peak.write) + ' at JSONL line ' + peak.line,
    );
  } else console.log('\nNo supported usage records. Token totals unknown.');
  if (steps.length) {
    console.log(
      '\n' +
        steps.length +
        ' tool results' +
        (offset ? ' (' + offset + ' earlier results outside the window)' : ''),
    );
    console.log(
      '  Repeated long lines   ' + fmt(repeated) + ' / ' + fmt(lines) + '   ' + percent(repeated, lines),
    );
    console.log('  Scanned ' + fmt(scan.count) + ' results across the session.');
    if (!scan.findings.length) console.log('  No periodic run meets the threshold.');
    for (const run of scan.findings) {
      console.log('  ' + describeFinding(run));
      console.log('    ' + describePair(run));
      if (run.kind === 'cycle') console.log('    Mean similarity ' + percent(run.score, 1));
    }
    if (scan.limited) console.log('  Some long-distance comparisons exceeded the text buffer.');
    if (scan.truncated) console.log('  Showing a selection of the longest non-overlapping findings.');
    for (const { i, j, shared } of matrix.pairs)
      console.log(
        '  Matrix pair · lines ' +
          steps[j].line +
          ' and ' +
          steps[i].line +
          ' · ' +
          shared +
          ' shared long lines',
      );
  } else console.log('\nNo comparable tool results.');
  const notes = Object.entries(quality)
    .filter(([, n]) => n)
    .map(([k, n]) => k + '=' + n);
  if (notes.length) console.log('\nParser notes   ' + notes.join('  '));
  console.log('\nOverlap alone cannot establish wasted tokens or charges.');
}

async function main() {
  const { values: flags, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      demo: { type: 'boolean' },
      html: { type: 'string', short: 'o' },
      force: { type: 'boolean' },
      json: { type: 'boolean' },
      markdown: { type: 'boolean' },
    },
  });
  if (flags.help || (!positionals.length && !flags.demo && !process.argv.slice(2).length)) {
    console.log(help);
    return;
  }
  if (flags.markdown && flags.json) throw Error('Choose either --markdown or --json.');
  const [path] = positionals;
  if (positionals.length > 1 || (!flags.demo && !path)) throw Error('Choose one file, stdin (-), or --demo.');
  if (flags.force && !flags.html) throw Error('--force requires --html.');
  if (flags.html !== undefined && !/\.html$/i.test(flags.html))
    throw Error('Choose an output ending in .html.');
  if (flags.html && flags.force && !flags.demo) throw Error('--force is limited to synthetic demos.');
  let profile;
  if (flags.demo) profile = demoProfile(path);
  else if (path === '-') profile = await readProfile(process.stdin);
  else {
    if (!(await lstat(path)).isFile()) throw Error('Choose a regular file or pipe input with -.');
    profile = await readProfile(createReadStream(path));
  }
  if (flags.html) {
    const page = await buildReport(profile);
    await mkdir(dirname(flags.html), { recursive: true });
    if (flags.force) {
      const info = await lstat(flags.html).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (info && (!info.isFile() || info.nlink !== 1)) throw Error('Refusing to replace a linked file.');
    }
    await writeFile(flags.html, page, { flag: flags.force ? 'w' : 'wx', mode: 0o600 });
    console.error('Offline report written to ' + flags.html);
  }
  if (flags.json) console.log(JSON.stringify(profile));
  else if (flags.markdown) process.stdout.write(reviewNote(profile));
  else printReport(profile);
}
main().catch((error) => {
  const safe = {
    EEXIST: 'Output already exists. Choose a new name.',
    ENOENT: 'File or directory not found.',
    EACCES: 'Permission denied.',
    EISDIR: 'Expected a file.',
    EPERM: 'Permission denied.',
  };
  console.error('wdmtg: ' + (safe[error.code] || error.message));
  process.exitCode = 1;
});
