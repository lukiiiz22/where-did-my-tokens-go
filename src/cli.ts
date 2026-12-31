import { describeCheck, coverageSummary } from './coverage.js';
import { tokenLimit } from './commands.js';
import { runUsage } from './usage-terminal.js';
import { analyzeFile } from './files.js';
import { sessionIndex, type Selection } from './discovery.js';
import { list, pick, monitor, showSessionCommands } from './terminal.js';
import type { Profile } from './types.js';
import { describeDiagnostic } from './diagnostics.js';
import { mkdir, writeFile, lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { readProfile } from './profile.js';
import { demoProfile } from './demo.js';
import { describeFinding, describePair, reviewNote } from './summary.js';
import { buildReport } from './report.js';

const help = `Where Did My Tokens Go?   ·   wdmtg

  wdmtg                            Choose a local session or try a live demo
  wdmtg list                       List recent Codex and Claude Code sessions
  wdmtg usage                      Summarize recent usage across sessions
  wdmtg usage --current            Inspect this local Codex thread from its shell
  wdmtg watch --current            Follow this thread and its open turn
  wdmtg usage --demo               Try two synthetic runs at different speeds
  wdmtg watch --all                Follow current and new sessions together
  wdmtg watch --all --demo         Replay a synthetic restart and rate spike
  wdmtg --latest                   Inspect the most recent matching session
  wdmtg session.jsonl              Inspect a single transcript
  wdmtg watch [FILE]               Follow a plain JSONL file, or choose one
  wdmtg watch --latest             Follow the newest matching plain session
  wdmtg watch --demo               Replay a synthetic loop in real time
  wdmtg --demo [loop|steady]       Run a synthetic report
  wdmtg - --json                   Read JSONL or Zstandard from stdin

Budget options (usage, watch --all or watch --current)
  --hourly N              Rolling 60-minute token budget, e.g. 500k
  --daily N               Daily token budget, e.g. 2m (rolling 24h by default)
  --day MODE              rolling, local or utc
  --basis METRIC          total (includes cache reads) or fresh (new input)
  --spike FACTOR          Sustained rate multiplier, 2–100 or off (default 3)
  --check                 usage only, exit 2 at a limit or 3 for incomplete data
  --alerts-only           Live budgets, print only alert transitions
  --bell                  Live budgets, ring on new alerts

Other options
  --root DIR              Discover only under this directory
  --provider NAME         Limit discovery to codex or claude
  --filter TEXT           Filter recent projects by name
  --sort KEY              recent, tokens or project
  --limit N               Show up to N sessions (1–50, default 10)
  --interval MS           Watch interval in milliseconds (100–60000)
  --json                  Output JSON, or JSON Lines when watching
  --markdown              Print a Markdown review note
  -o, --html FILE         Write a new standalone HTML report
  --force                 Replace a regular .html file in demo mode only
  -v, --version           Print the installed version
  -h, --help              Show this help

Limits are advisory. Only your wrapper can decide to skip the next run.
Discovery is opt-in. File reports read one chosen log. No uploads.`;

const fmt = (n: number) => n.toLocaleString('en-US');
const percent = (n: number, d: number) => (d ? ((n / d) * 100).toFixed(1) + '%' : 'n/a');
function printReport(profile: Profile) {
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
    console.log(
      '\nFresh input ' +
        fmt(totals.fresh) +
        ' · Cache writes ' +
        fmt(totals.write) +
        ' · Output ' +
        fmt(totals.out),
    );
    console.log('  ' + fmt(totals.total) + ' tokens · ' + fmt(events.length) + ' usage observations');
    console.log(
      '  Input        ' + fmt(totals.input) + '   (' + percent(totals.read, totals.input) + ' cache reads)',
    );
    console.log('  Cache reads  ' + fmt(totals.read));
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
  if (profile.diagnostics.length) {
    console.log('\nDiagnostics');
    for (const diagnostic of profile.diagnostics.slice(0, 8))
      console.log('  ' + describeDiagnostic(diagnostic));
  }
  console.log('\n' + coverageSummary(profile.coverage));
  for (const check of profile.coverage.checks) console.log('  ' + describeCheck(check));
  const evidence = profile.coverage.tools;
  if (evidence.desktop)
    console.log(
      '  Desktop exec · ' + fmt(evidence.desktop) + ' results · ' + fmt(evidence.arrays) + ' arrays',
    );
  if (evidence.failures) console.log('  Explicit failures across all tools · ' + fmt(evidence.failures));
  const notes = Object.entries(quality)
    .filter(([, n]) => n)
    .map(([k, n]) => k + '=' + n);
  if (notes.length) console.log('\nParser notes   ' + notes.join('  '));
  console.log('\nOverlap alone cannot establish wasted tokens or charges.');
  if (demo) showSessionCommands();
}

function numberOption(value: string | undefined, fallback: number, min: number, max: number, name: string) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < min || n > max)
    throw Error(name + ' must be between ' + min + ' and ' + max + '.');
  return n;
}

export async function main(version: string) {
  const { values: f, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      demo: { type: 'boolean' },
      latest: { type: 'boolean' },
      all: { type: 'boolean' },
      current: { type: 'boolean' },
      hourly: { type: 'string' },
      daily: { type: 'string' },
      day: { type: 'string' },
      basis: { type: 'string' },
      spike: { type: 'string' },
      check: { type: 'boolean' },
      'alerts-only': { type: 'boolean' },
      bell: { type: 'boolean' },
      html: { type: 'string', short: 'o' },
      force: { type: 'boolean' },
      json: { type: 'boolean' },
      markdown: { type: 'boolean' },
      root: { type: 'string' },
      provider: { type: 'string' },
      limit: { type: 'string' },
      sort: { type: 'string' },
      filter: { type: 'string' },
      interval: { type: 'string' },
    },
  });
  if (f.version) {
    console.log(version);
    return;
  }
  if (f.help || (!process.argv.slice(2).length && (!process.stdin.isTTY || !process.stdout.isTTY))) {
    console.log(help);
    return;
  }
  if (f.markdown && f.json) throw Error('Choose either --markdown or --json.');
  if (f.force && (!f.html || !f.demo)) throw Error('--force requires --demo and --html.');
  if (f.html !== undefined && !/\.html$/i.test(f.html)) throw Error('Choose an output ending in .html.');
  const aggregate = positionals[0] === 'usage' || (positionals[0] === 'watch' && (f.all || f.current));
  if (aggregate) {
    if (
      positionals.length !== 1 ||
      f.latest ||
      f.html !== undefined ||
      f.force ||
      f.limit !== undefined ||
      f.sort !== undefined
    )
      throw Error('Budget views do not accept a file, --latest, --limit, --sort or --html.');
    const live = positionals[0] === 'watch';
    let thread: string | undefined;
    if (f.current) {
      if (f.demo || f.all || f.provider !== undefined || f.filter !== undefined || f.root !== undefined)
        throw Error('Use --current by itself to scope the scan to this Codex thread.');
      thread = process.env.CODEX_THREAD_ID?.toLowerCase();
      if (!thread || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(thread))
        throw Error(
          'No valid CODEX_THREAD_ID. Run --current in a local Codex shell or choose usage --provider codex.',
        );
    }
    if (!live && (f.all || f.interval !== undefined || f['alerts-only'] || f.bell))
      throw Error('Use watch --all or watch --current for live options.');
    if (live && (f.markdown || f.check)) throw Error('Use usage for --check or --markdown.');
    if (f.demo && (f.provider !== undefined || f.root !== undefined || f.filter !== undefined))
      throw Error('Choose a demo or local sessions separately.');
    if (f.root !== undefined && !f.root.trim()) throw Error('Choose a non-empty discovery directory.');
    if (f.filter !== undefined && !f.filter.trim()) throw Error('Choose a non-empty project filter.');
    if (f.provider !== undefined && f.provider !== 'codex' && f.provider !== 'claude')
      throw Error('Choose codex or claude.');
    const basis = f.basis ?? 'total',
      day = f.day ?? 'rolling';
    if (basis !== 'total' && basis !== 'fresh') throw Error('Choose total or fresh for --basis.');
    if (day !== 'rolling' && day !== 'local' && day !== 'utc')
      throw Error('Choose rolling, local or utc for --day.');
    const hourly = tokenLimit(f.hourly),
      daily = tokenLimit(f.daily);
    if (f.check && !hourly && !daily) throw Error('Choose --hourly or --daily for --check.');
    return runUsage({
      live,
      demo: !!f.demo,
      json: !!f.json,
      markdown: !!f.markdown,
      check: !!f.check,
      alertsOnly: !!f['alerts-only'],
      bell: !!f.bell,
      root: f.root,
      filter: f.filter,
      thread,
      provider:
        thread || f.provider === 'codex' ? 'Codex' : f.provider === 'claude' ? 'Claude Code' : undefined,
      interval: numberOption(f.interval, f.demo ? 550 : 5000, 100, 60000, '--interval'),
      spike: f.spike === 'off' ? null : numberOption(f.spike, 3, 2, 100, '--spike'),
      hourly,
      daily,
      basis,
      day,
    });
  }
  if (
    f.all ||
    f.current ||
    f.check ||
    f.bell ||
    f['alerts-only'] ||
    [f.hourly, f.daily, f.basis, f.spike, f.day].some((v) => v !== undefined)
  )
    throw Error('Choose usage, watch --all or watch --current for budget options.');
  const command = !f.demo || positionals[0] === 'watch' ? positionals[0] : undefined;
  let watch = command === 'watch';
  const browse = command === 'list';
  if (watch || browse) positionals.shift();
  let file = positionals[0],
    html = f.html;
  const demo = f.demo;
  const discovery =
    f.root !== undefined ||
    f.filter !== undefined ||
    f.provider !== undefined ||
    f.sort !== undefined ||
    f.limit !== undefined;
  if (
    positionals.length > 1 ||
    (browse && (file || f.latest || demo)) ||
    (f.latest && (file || demo)) ||
    ((file || demo) && discovery)
  )
    throw Error('Choose a file, demo or discovery options separately.');
  if ((watch || browse) && (f.markdown || html))
    throw Error('Use --markdown or --html with a single report.');
  if (f.interval !== undefined && !watch) throw Error('--interval requires watch.');
  if (f.root !== undefined && !f.root.trim()) throw Error('Choose a non-empty discovery directory.');
  if (f.provider !== undefined && !['codex', 'claude'].includes(f.provider))
    throw Error('Choose codex or claude.');
  const sort = f.sort ?? 'recent';
  if (sort !== 'recent' && sort !== 'project' && sort !== 'tokens')
    throw Error('Choose recent, project or tokens.');
  if (f.latest && sort !== 'recent') throw Error('--latest uses recent order.');
  const options: Selection = {
    root: f.root,
    sort,
    live: watch,
    filter: f.filter,
    limit: numberOption(f.limit, 10, 1, 50, '--limit'),
    provider: f.provider === 'codex' ? 'Codex' : f.provider === 'claude' ? 'Claude Code' : undefined,
  };
  const interval = numberOption(f.interval, demo ? 220 : 1000, 100, 60000, '--interval');
  if (browse) return list(options, !!f.json);
  if (f.latest) {
    const data = await sessionIndex()({ ...options, latest: true, limit: 1 });
    const choice = data.sessions[0];
    if (!choice) throw Error('No matching session found. Try --root DIR or a file path.');
    file = choice.path;
  } else if (!file && !demo) {
    if (f.json || f.markdown || html) throw Error('Choose a file, --latest or --demo.');
    const choice = await pick(options, !watch && !discovery);
    if (!choice) return;
    if (choice.action === 'demo') return monitor(undefined, 220, false);
    file = choice.path;
    watch = choice.action === 'watch';
    if (choice.action === 'html') html = 'wdmtg-' + Date.now() + '.html';
  }
  if (watch) {
    if ((demo && file) || file === '-') throw Error('Watch one local file or use watch --demo.');
    return monitor(demo ? undefined : file, interval, !!f.json);
  }
  const profile = demo
    ? demoProfile(file)
    : file === '-'
      ? await readProfile(process.stdin)
      : await analyzeFile(file);
  if (html) {
    const page = await buildReport(profile);
    await mkdir(dirname(html), { recursive: true });
    if (f.force) {
      const info = await lstat(html).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (info && (!info.isFile() || info.nlink !== 1)) throw Error('Refusing to replace a linked file.');
    }
    await writeFile(html, page, { flag: f.force ? 'w' : 'wx', mode: 0o600 });
    console.error('Offline report written to ' + html);
  }
  if (f.json) console.log(JSON.stringify(profile));
  else if (f.markdown) process.stdout.write(reviewNote(profile));
  else printReport(profile);
}
