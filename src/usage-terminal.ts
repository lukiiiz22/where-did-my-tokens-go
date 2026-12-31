import { budgetCommands } from './commands.js';
import { stdin, stdout } from 'node:process';
import { once } from 'node:events';
import { budgetExitCode, summaries, type Summary, type UsageOptions } from './usage.js';
import type { BudgetAlert } from './budget.js';

type Command = UsageOptions & {
  json: boolean;
  markdown: boolean;
  check: boolean;
  alertsOnly: boolean;
  bell: boolean;
};
const fmt = (n: number) => n.toLocaleString('en-US');
function time(s: number, roundUp = false) {
  if (roundUp && s >= 60) s = Math.ceil(s / 60) * 60;
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  const rest = Math.floor(s / 60) % 60;
  return Math.floor(s / 3600) + 'h' + (rest ? ' ' + rest + 'm' : '');
}
const dayLabel = (view: Summary) =>
  ({ rolling: 'Last 24h', local: 'Today (local)', utc: 'Today (UTC)' })[view.day.mode];
const units = (s: Summary) => (s.basis === 'total' ? 'total tokens' : 'fresh input tokens');
function scaled(n: number) {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'b';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'm';
  if (n >= 10000) return (n / 1000).toFixed(1) + 'k';
  return fmt(n);
}

function amount(s: Summary, kind: 'hour' | 'day') {
  const section = s[kind],
    b = section.budget;
  const label = kind === 'hour' ? 'Last 60m' : dayLabel(s);
  const count = section.sessions;
  const labelCount = count + ' session' + (count === 1 ? '' : 's');
  if (!b) return label.padEnd(15) + fmt(section[s.basis]) + '   ·   ' + labelCount;
  const percent = Math.floor((100 * b.used) / b.limit);
  const level = b.state === 'reached' ? 'LIMIT' : b.state === 'near' ? 'NEAR' : '';
  return (
    label.padEnd(15) +
    fmt(b.used) +
    ' / ' +
    fmt(b.limit) +
    '   ' +
    percent +
    '%  ' +
    level +
    '  ·  ' +
    labelCount
  );
}

function rateLine(s: Summary) {
  const r = s.rate;
  if (r.status === 'off') return 'Rate alerts off';
  if (r.status === 'quiet')
    return s.basis === 'fresh'
      ? 'No fresh input recorded in the last 5 min'
      : 'No usage recorded in the last 5 min';
  if (r.median === null) return 'Learning normal pace · ' + r.samples + ' of 3 active 5m periods';
  return (
    (r.status === 'spike' ? 'SPIKE · ' : '') +
    r.multiple +
    'x the usual pace · ' +
    fmt(r.recent) +
    ' in ' +
    r.windowMinutes +
    'm vs ' +
    fmt(r.median) +
    ' median'
  );
}

function coverageLine(s: Summary) {
  const c = s.coverage;
  const flags = [
    c.skipped && c.skipped + ' skipped',
    c.pending && c.pending + ' pending',
    c.limited && 'scan limit',
    c.dropped && c.dropped + ' dropped',
    c.undated && c.undated + ' undated',
    c.future && c.future + ' future',
    c.unkeyed && c.unkeyed + ' without IDs',
    c.malformed + c.invalidUsage + c.oversized &&
      c.malformed + c.invalidUsage + c.oversized + ' invalid or oversized',
    c.resets + c.omittedBaseline && 'counter gaps',
    c.uncertain && 'mixed usage',
    c.retained && c.retained + ' retained',
  ].filter(Boolean);
  const status = !c.matched
    ? s.scope === 'current'
      ? 'No matching local Codex rollout'
      : 'No matching logs'
    : !c.timed
      ? 'No timed usage evidence'
      : c.partial
        ? 'Partial coverage'
        : c.matched + ' matched file' + (c.matched === 1 ? '' : 's');
  return [status, ...flags].join(' · ');
}

function message(s: Summary, a: BudgetAlert) {
  if (a.kind === 'rate') return a.state === 'spike' ? rateLine(s) : 'Rate spike no longer observed';
  if (a.kind === 'coverage') return coverageLine(s);
  const label = a.kind === 'hour' ? 'Hourly' : 'Daily';
  const b = s[a.kind].budget!;
  if (a.state === 'clear') return label + ' budget alert cleared';
  if (a.state === 'below-limit')
    return label + ' usage below limit · ' + fmt(b.used) + ' / ' + fmt(b.limit) + ' ' + units(s);
  return (
    label +
    ' budget ' +
    (a.state === 'near' ? 'near limit' : 'reached') +
    ' · ' +
    fmt(b.used) +
    ' / ' +
    fmt(b.limit) +
    ' ' +
    units(s)
  );
}

export function dashboard(s: Summary) {
  const { hour: h, day: d, activity: a, rate } = s;
  const activity =
    a.lastUsageSecondsAgo === null
      ? 'No timed usage in these windows'
      : (a.state === 'quiet' ? 'Quiet · ' : '') + 'Last usage ' + time(a.lastUsageSecondsAgo) + ' ago';
  const out = [
    'wdmtg   /   ' +
      (s.demo
        ? 'SYNTHETIC DEMO'
        : s.scope === 'current'
          ? 'CURRENT CODEX THREAD'
          : s.scope === 'filtered'
            ? 'FILTERED SESSIONS'
            : 'ALL SESSIONS') +
      '   ·   ' +
      units(s),
    '',
    amount(s, 'hour'),
    amount(s, 'day'),
  ];
  for (const [name, b] of [
    ['Hourly', h.budget],
    ['Daily', d.budget],
  ] as const) {
    if (b?.belowInSeconds != null)
      out.push(name + ' · below limit in ' + time(b.belowInSeconds, true) + ' if usage stops');
  }
  out.push('', rateLine(s));
  const peak = Math.max(...rate.lastHour5m);
  if (peak)
    out.push(
      rate.lastHour5m.map((n) => (!n ? '·' : '▁▂▃▄▅▆▇█'[Math.ceil((8 * n) / peak) - 1])).join(' ') +
        '   60m ago → now · 5m each',
    );
  out.push(
    activity + (a.oldestOpenSeconds === null ? '' : ' · Oldest unclosed turn ' + time(a.oldestOpenSeconds)),
  );
  if (a.sinceOpen)
    out.push(
      'Since open turn start' +
        (a.openTurns > 1 ? 's' : '') +
        ' · ' +
        fmt(a.sinceOpen[s.basis]) +
        ' ' +
        units(s) +
        (a.sinceOpen.cappedAt24h ? ' (last 24h)' : ''),
    );
  if (a.compactionsLastHour || a.turnStartsLastHour)
    out.push(
      'Last hour · ' + a.turnStartsLastHour + ' turn starts · ' + a.compactionsLastHour + ' compactions',
    );
  out.push('', '               Fresh        Cache read    Cache write   Output');
  for (const [label, w] of [
    ['Last 60m', h],
    [dayLabel(s), d],
  ] as const)
    out.push(label.padEnd(15) + [w.fresh, w.read, w.write, w.out].map((n) => scaled(n).padEnd(13)).join(''));
  if (s.clients.length) {
    out.push('', 'Client         Last 60m      ' + dayLabel(s));
    for (const c of s.clients)
      out.push(c.provider.padEnd(15) + scaled(c.hour[s.basis]).padEnd(14) + scaled(c.day[s.basis]));
  }
  out.push('', coverageLine(s), 'Local log usage only · Limits are advisory. No agent is stopped.');
  return out;
}

function printDemoNext(basis: Summary['basis']) {
  console.log('\nWatch local sessions · Add --hourly or --daily to set a limit. Q quits.');
  console.log(budgetCommands(basis).live);
}

function writeReport(view: Summary, options: Command) {
  if (options.json) console.log(JSON.stringify(view));
  else if (options.markdown)
    console.log(
      '## ' +
        (view.demo ? 'Synthetic demo' : 'Local session usage') +
        '\n\n```text\n' +
        dashboard(view).join('\n') +
        '\n```',
    );
  else {
    console.log(dashboard(view).join('\n'));
    if (view.demo) printDemoNext(view.basis);
  }
}

function draw(s: Summary, projects?: string[]) {
  const color = process.env.NO_COLOR === undefined;
  const width = stdout.columns || 100;
  const height = stdout.rows || 24;
  const footer = projects ? 'D overview   ·   Q quit' : 'D top sessions (local names)   ·   Q quit';
  let rows = dashboard(s);
  if (projects) {
    rows = [
      ...rows.slice(0, 4),
      '',
      rateLine(s),
      '',
      'Top sessions by hourly usage · local project names',
      'Client         Last 60m    ' + dayLabel(s).padEnd(14) + 'Last      Project',
      ...s.top.map(
        (r, i) =>
          r.provider.padEnd(15) +
          scaled(r.hour).padEnd(12) +
          scaled(r.day).padEnd(14) +
          time(r.lastUsageSecondsAgo).padEnd(10) +
          (projects[i] ?? '—'),
      ),
      '',
      coverageLine(s),
    ];
  }
  if (rows.length > height - 2) {
    // Keep warnings visible even in a short split terminal.
    rows = [rows[0], coverageLine(s), ...rows.slice(1).filter((row) => row && row !== coverageLine(s))];
  }
  const body = rows.slice(0, Math.max(1, height - 2)).map((row) => {
    const text = row.trimEnd().slice(0, Math.max(1, width - 1));
    if (!color) return text;
    const shade = /LIMIT|SPIKE|Partial/.test(text) ? 93 : /^wdmtg|→/.test(text) ? 96 : 0;
    return shade ? '\x1b[' + shade + 'm' + text + '\x1b[0m' : text;
  });
  stdout.write('\x1b[H\x1b[J' + body.join('\n') + '\n' + footer.slice(0, width - 1));
}

export async function runUsage(options: Command) {
  const screen = !!(options.live && !options.json && !options.alertsOnly && stdout.isTTY && stdin.isTTY);
  const stop = new AbortController();
  let latest: Summary | undefined;
  let projects: string[] = [];
  let details = false;
  const redraw = () => {
    if (screen && latest) draw(latest, details ? projects : undefined);
  };
  const quit = () => stop.abort();
  const key = (data: Buffer) => {
    const keys = data.toString().toLowerCase();
    if (keys.includes('\x03') || keys.includes('\x04')) return quit();
    if (!/^[dq]+$/.test(keys)) return;
    for (const key of keys) {
      if (key === 'q') return quit();
      details = !details;
      redraw();
    }
  };
  const raw = stdin.isRaw;
  let previous = '';
  const pipeError = (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') process.exitCode = 1;
    quit();
  };
  if (options.live && !screen) stdout.on('error', pipeError);
  process.once('SIGINT', quit);
  process.once('SIGTERM', quit);
  try {
    if (screen) {
      stdout.on('resize', redraw);
      stdin.setRawMode(true);
      stdin.on('data', key);
      stdin.resume();
      stdout.write(
        '\x1b[?1049h\x1b[?25l' + (options.demo ? 'Preparing synthetic replay…' : 'Reading local usage…'),
      );
    }
    const onProjects = screen
      ? (names: string[]) => {
          projects = names;
        }
      : undefined;
    for await (const s of summaries({ ...options, onProjects }, stop.signal)) {
      latest = s;
      if (!options.live) {
        writeReport(s, options);
        if (options.check) process.exitCode = budgetExitCode(s);
        return;
      }
      if (options.bell && s.alerts.some((a) => a.state !== 'clear' && a.state !== 'below-limit'))
        process.stderr.write('\x07');
      if (screen) {
        redraw();
        continue;
      }
      // Keep pipelines quiet while idle. Changes in rate, rolling totals and
      // coverage still produce a frame, even if the input files did not grow.
      const state = JSON.stringify([
        s.hour.total,
        s.day.total,
        s.hour.sessions,
        s.day.sessions,
        s.clients,
        s.rate,
        s.activity.state,
        s.activity.openTurns,
        s.activity.sinceOpen,
        s.activity.observations,
        s.activity.compactionsLastHour,
        s.activity.turnStartsLastHour,
        s.coverage,
      ]);
      if (!s.alerts.length && (options.alertsOnly || state === previous)) continue;
      previous = state;
      const lines = s.alerts.map((a) => message(s, a));
      if (!options.alertsOnly)
        lines.unshift((s.demo ? 'DEMO' : 'USAGE') + ' · ' + amount(s, 'hour') + ' · ' + amount(s, 'day'));
      const line = options.json ? JSON.stringify(s) : lines.join('\n');
      if (!stdout.write(line + '\n')) await once(stdout, 'drain', { signal: stop.signal });
    }
  } catch (error) {
    if (!stop.signal.aborted) throw error;
  } finally {
    if (options.live && !screen) stdout.off('error', pipeError);
    process.off('SIGINT', quit);
    process.off('SIGTERM', quit);
    if (screen) {
      stdout.off('resize', redraw);
      stdin.off('data', key);
      stdin.setRawMode(raw);
      stdin.pause();
      stdout.write('\x1b[?25h\x1b[?1049l');
      if (latest) console.log(dashboard(latest).join('\n'));
    }
  }
  if (options.demo && !options.json && !options.alertsOnly && !stop.signal.aborted)
    printDemoNext(options.basis);
}
