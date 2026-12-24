import { activityTracker, type Activity } from './activity.js';
import { sessionCommands } from './commands.js';
import { coverageSummary, describeCheck } from './coverage.js';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { type Selection, sessionIndex } from './discovery.js';
import { readings, notifier, type Reading, type Notice } from './watch.js';
import { describeDiagnostic } from './diagnostics.js';
import { describeFinding } from './summary.js';
import type { Observation } from './types.js';

const fmt = (n: number) => n.toLocaleString('en-US');
const tty = !!(stdin.isTTY && stdout.isTTY);
const color = (n: number, s: string) =>
  stdout.isTTY && process.env.NO_COLOR === undefined ? '\x1b[' + n + 'm' + s + '\x1b[0m' : s;
const title = (name: string) => color(96, 'wdmtg') + '   /   ' + name;

export function showSessionCommands() {
  console.log('\nWatch your latest local session · Run one command below. Press Q to quit.');
  for (const { label, command } of sessionCommands) {
    console.log('\n' + color(96, label));
    console.log(command);
  }
}

type Listing = Awaited<ReturnType<ReturnType<typeof sessionIndex>>>;
function table(data: Listing, sort: Selection['sort']) {
  const { sessions, candidates, skipped, window, limited } = data;
  const wide = (stdout.columns ?? 100) >= 92;
  const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n));
  console.log('\n' + title('Sessions') + '   ·   ' + sort + '   ·   local only');
  console.log(
    'Showing ' +
      sessions.length +
      ' · newest ' +
      window +
      ' of ' +
      candidates +
      ' candidates' +
      (limited ? ' (traversal limit)' : '') +
      (skipped ? ' · ' + skipped + ' skipped locations' : ''),
  );
  if (!sessions.length) {
    console.log('No matching sessions. Use --root DIR or open one JSONL file directly.');
    return;
  }
  console.log(
    color(
      90,
      ' #   CLIENT       UPDATED UTC    ' + (wide ? 'PROJECT            ' : '') + 'TOKENS       SIGNAL',
    ),
  );
  for (const [i, s] of sessions.entries()) {
    const number = String(i + 1).padStart(2);
    const when = new Date(s.modified).toISOString().slice(5, 16).replace('T', ' ');
    const hint = (s.compressed ? 'ZST · ' : '') + s.status;
    console.log(
      number +
        '   ' +
        pad(s.provider ?? '—', 13) +
        pad(when, 15) +
        (wide ? pad(s.project, 19) : '') +
        pad(s.tokens == null ? '—' : fmt(s.tokens), 13) +
        color(/loop|failure|compaction/i.test(hint) ? 93 : 37, hint),
    );
    if (!wide && s.project !== '—') console.log('     ' + s.project);
  }
}

export async function list(options: Selection, json: boolean) {
  const data = await sessionIndex()(options);
  if (!json) return table(data, options.sort);
  const { sessions, ...counts } = data;
  // Do not include session IDs, timestamps, paths or project names in exports.
  console.log(
    JSON.stringify({
      ...counts,
      sessions: sessions.map(({ provider, results, tokens, status, compressed, watchable }) => ({
        provider,
        results,
        tokens,
        status,
        compressed,
        watchable,
      })),
    }),
  );
}

export type Choice = { action: 'open' | 'watch' | 'html'; path: string } | { action: 'demo' };
export async function pick(options: Selection, confirm: boolean): Promise<Choice | undefined> {
  if (!tty) throw Error('Choose a session path or use --latest. Run wdmtg list to browse.');
  const index = sessionIndex();
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    if (confirm) {
      console.log('\n' + title('Where Did My Tokens Go?') + '\n');
      console.log('Analyze recent Codex and Claude Code logs on this machine. No uploads.');
      console.log('Only local summaries are kept while the picker is open.');
      const choice = (await rl.question('Find local sessions? [y/N]   D = synthetic live demo   '))
        .trim()
        .toLowerCase();
      if (choice === 'd') return { action: 'demo' };
      if (choice !== 'y' && choice !== 'yes') return;
    }
    let current = options;
    for (;;) {
      const data = await index(current);
      table(data, current.sort);
      if (!data.sessions.length && !current.filter) return;
      console.log(
        color(
          90,
          'Number = ' +
            (options.live ? 'watch' : 'inspect') +
            '   W 2 = watch   H 2 = save HTML   F text = filter   S = sort   R = refresh   Q = quit',
        ),
      );
      const cmd = (await rl.question('Choose › ')).trim();
      if (!cmd || /^q$/i.test(cmd)) return;
      if (/^r$/i.test(cmd)) continue;
      if (/^f(?:\s|$)/i.test(cmd)) {
        current = { ...current, filter: cmd.slice(1).trim() };
        continue;
      }
      if (/^s$/i.test(cmd)) {
        current = {
          ...current,
          sort: current.sort === 'recent' ? 'tokens' : current.sort === 'tokens' ? 'project' : 'recent',
        };
        continue;
      }
      const match = /^([wh]?)\s*(\d+)$/i.exec(cmd);
      const file = match && data.sessions[Number(match[2]) - 1];
      if (!file) {
        console.log('Choose a number from this list.');
        continue;
      }
      const key = match[1].toLowerCase();
      const action = key === 'h' ? 'html' : key === 'w' || options.live ? 'watch' : 'open';
      if (action === 'watch' && !file.watchable) {
        console.log('Choose a readable, uncompressed log to watch.');
        continue;
      }
      return { action, path: file.path };
    }
  } finally {
    rl.close();
  }
}

function totals(s: Observation) {
  return (
    (s.observed ? fmt(s.totals.total) + ' tokens' : 'Usage unknown') +
    '  ·  ' +
    fmt(s.scan.count) +
    (s.scan.count === 1 ? ' result  ·  L' : ' results  ·  L') +
    s.line
  );
}
function activityLines(a: Activity, demo: boolean) {
  const u = a.sinceStart;
  const label = a.baseline === 'start' ? 'Since watch' : 'Since reset (' + a.baseline + ')';
  const rate = a.tokensPerSecond === null ? 'Measuring…' : fmt(a.tokensPerSecond) + ' tokens/s';
  return [
    label +
      ' · +' +
      fmt(u.fresh) +
      ' fresh · +' +
      fmt(u.write) +
      ' cache writes · +' +
      fmt(u.out) +
      ' output',
    '+' +
      fmt(u.read) +
      ' cache reads · +' +
      fmt(u.total) +
      ' total · +' +
      fmt(a.delta.total) +
      ' last update',
    (demo ? 'Replay · ' : '') +
      'Last ' +
      fmt(a.windowMs / 1000) +
      's · +' +
      fmt(a.recent.total) +
      ' total · ' +
      rate,
  ];
}

function draw(
  s: Observation,
  a: Activity,
  details: boolean,
  notice: Notice | undefined,
  demo: boolean,
  waiting: boolean,
) {
  const out = [
    title(demo ? 'LIVE DEMO' : 'LIVE') +
      '  ·  ' +
      (s.provider ?? 'Waiting for a session') +
      '   ' +
      color(90, 'Local only'),
    '',
    ...(s.observed ? activityLines(a, demo) : ['Waiting for usage records…']),
    color(90, 'Session · ' + totals(s)),
  ];
  if (waiting) out.push('Waiting for the session file to return…');
  if (s.sources) out.push('Mixed usage · ' + s.sources.selected + ' only · coverage uncertain');
  if (s.quality.malformed || s.quality.skippedResults || s.quality.invalidUsage)
    out.push('Some records were skipped. Check a full report.');
  out.push('', notice ? color(93, notice.message) : color(96, 'Watching for repeated activity…'));
  const items = s.diagnostics
    .filter((d) => !notice || d.kind !== notice.kind || d.firstLine !== notice.firstLine)
    .map((d) => ({ level: d.level, text: describeDiagnostic(d) }));
  const findings = s.scan.findings
    .filter((f) => !notice || f.kind !== notice.kind || f.firstLine !== notice.firstLine)
    .map((f) => ({ level: f.level, text: describeFinding(f) }));
  const order = { alert: 0, review: 1, info: 2 };
  if (items.length || findings.length) out.push(color(90, 'Session evidence'));
  out.push(
    ...[...items, ...findings]
      .sort((a, b) => order[a.level] - order[b.level])
      .slice(0, details ? (stdout.rows >= 32 ? 4 : 1) : 2)
      .map((v) => v.text),
  );
  out.push('', coverageSummary(s.coverage));
  if (details) {
    const { tools, checks } = s.coverage;
    out.push(...checks.map((c) => '  ' + describeCheck(c)));
    out.push(
      '  Desktop exec ' + fmt(tools.desktop) + ' · explicit failures across all tools ' + fmt(tools.failures),
    );
  }
  out.push('', color(90, 'D details    I dismiss alert    Q quit   ·   Repetition can be intentional.'));
  stdout.write('\x1b[H\x1b[J' + out.join('\n') + '\n');
}

export async function monitor(path: string | undefined, interval: number, json: boolean) {
  const screen = tty && !json;
  const stop = new AbortController();
  const quit = () => stop.abort();
  const notices = notifier();
  const tracker = activityTracker();
  let timer: ReturnType<typeof setInterval> | undefined;
  let waiting = false;
  let details = false,
    latest: Reading | undefined,
    notice: Notice | undefined;
  const redraw = () => {
    if (screen && latest)
      draw(latest.state, tracker.snapshot(performance.now()), details, notice, !path, waiting);
  };
  function key(data: Buffer) {
    const command = data.toString().toLowerCase();
    if (command === 'q' || command === '\x03' || command === '\x04') return quit();
    if (command === 'd') details = !details;
    if (command === 'i') notice = undefined;
    redraw();
  }
  const previousRaw = stdin.isRaw;
  process.once('SIGINT', quit);
  process.once('SIGTERM', quit);
  try {
    if (screen) {
      timer = setInterval(redraw, 1000);
      stdin.setRawMode(true);
      stdin.on('data', key);
      stdin.resume();
      stdout.write('\x1b[?1049h\x1b[?25l' + title('Reading local session…'));
    }
    for await (const reading of readings(path, interval, stop.signal)) {
      if (reading === 'waiting') {
        waiting = true;
        if (screen) {
          redraw();
          continue;
        }
        console.log(json ? '{"type":"waiting"}' : 'Waiting for the session file to return…');
        continue;
      }
      waiting = false;
      latest = reading;
      const activity = tracker.update(reading, performance.now());
      const alerts = notices(reading);
      if (reading.reason === 'reset' || (notice && notice.lastLine <= reading.state.lastBoundary))
        notice = undefined;
      if (alerts.length) notice = alerts[0];
      if (screen) {
        redraw();
        continue;
      }
      if (json) {
        console.log(JSON.stringify({ type: 'snapshot', ...reading, activity, alerts }));
        continue;
      }
      const s = reading.state;
      console.log(
        (path ? 'LIVE' : 'DEMO') +
          ' · ' +
          reading.reason +
          ' · ' +
          (s.provider ?? 'Waiting') +
          ' · ' +
          totals(s) +
          (s.sources ? ' · mixed usage, coverage uncertain' : ''),
      );
      if (s.observed) console.log(activityLines(activity, !path).join('\n'));
      console.log(coverageSummary(s.coverage));
      for (const alert of alerts) console.log(alert.message);
    }
  } catch (error) {
    if (!stop.signal.aborted) throw error;
  } finally {
    clearInterval(timer);
    process.off('SIGINT', quit);
    process.off('SIGTERM', quit);
    if (screen) {
      stdin.off('data', key);
      stdin.setRawMode(previousRaw);
      stdin.pause();
      stdout.write('\x1b[?25h\x1b[?1049l');
      const summary = path ? 'Watch ended' : stop.signal.aborted ? 'Demo stopped' : 'Demo complete';
      if (latest) console.log(title(summary) + ' · ' + totals(latest.state));
      if (latest?.state.observed)
        console.log(activityLines(tracker.snapshot(performance.now()), !path).join('\n'));
      if (notice) console.log(notice.message);
    }
  }
  // Print only after leaving the alternate screen so the commands stay visible.
  if (path === undefined && !json && !stop.signal.aborted) showSessionCommands();
}
