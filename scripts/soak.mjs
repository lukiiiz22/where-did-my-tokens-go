// Real-time test for one long Codex turn. No API, model calls or user logs.
// Run npm run build, then node scripts/soak.mjs 60 for one hour.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const minutes = Number(process.argv[2] ?? 1);
if (!Number.isInteger(minutes) || minutes < 1 || minutes > 2880) throw Error('Choose 1 to 2880 minutes.');
const root = mkdtempSync(join(tmpdir(), 'wdmtg-turn-'));
const id = '10000000-0000-4000-8000-000000000004';
const dir = join(root, 'sessions');
const path = join(dir, 'rollout-demo-' + id + '.jsonl');
const cli = fileURLToPath(new URL('../bin/wdmtg.js', import.meta.url));
const minute = 60000,
  start = Date.now();
let input = 0,
  cached = 0,
  output = 0;
const ledger = [];
function row(t, type, payload) {
  return JSON.stringify({ type, timestamp: new Date(t).toISOString(), payload }) + '\n';
}
function usage(n) {
  return { input_tokens: n * 9, cached_input_tokens: n * 7, output_tokens: n };
}
function receipt(t, n) {
  const record = usage(n);
  input += record.input_tokens;
  cached += record.cached_input_tokens;
  output += record.output_tokens;
  const response = row(t, 'token_usage_record', {
    thread_id: id,
    response_id: 'example-' + ledger.length,
    usage: record,
  });
  const snapshot = row(t + 1, 'event_msg', {
    type: 'token_count',
    info: {
      last_token_usage: record,
      total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output },
    },
  });
  ledger.push({ t, n });
  return response + (ledger.length % 7 === 0 ? response : '') + snapshot;
}

function matches(snapshot, now) {
  if (!snapshot) return false;
  const sum = (after) => ledger.reduce((total, e) => total + (e.t > after && e.t <= now ? e.n : 0), 0);
  const current = sum(Math.max(start - 30000, now - 1440 * minute));
  return (
    snapshot.scope === 'current' &&
    snapshot.coverage.files === 1 &&
    !snapshot.coverage.partial &&
    snapshot.hour.total === sum(now - 60 * minute) * 10 &&
    snapshot.day.total === sum(now - 1440 * minute) * 10 &&
    snapshot.activity.openTurns === 1 &&
    snapshot.activity.sinceOpen?.fresh === current * 2 &&
    snapshot.activity.sinceOpen?.total === current * 10
  );
}

let worker,
  exited,
  latest,
  failure,
  stopping = false;
const counters = { samples: 0, frames: 0, pauses: 0, gaps: 0, delayedPolls: 0, spikes: 0, limits: 0 };
const stop = new AbortController();
const end = () => stop.abort();
process.once('SIGINT', end);
process.once('SIGTERM', end);
try {
  mkdirSync(dir);
  let seed = row(start - 70 * minute, 'session_meta', { id });
  for (let i = 65; i >= 1; i--) seed += receipt(start - i * minute - 20000, 100);
  appendFileSync(path, seed + row(start - 30000, 'event_msg', { type: 'task_started' }));
  // A more recent, unrelated session must never be opened by --current.
  appendFileSync(
    join(dir, 'unrelated.jsonl'),
    row(start, 'token_usage_record', { thread_id: 'other', usage: usage(1000000) }),
  );
  worker = spawn(
    process.execPath,
    [cli, 'watch', '--current', '--json', '--hourly', '90k', '--daily', '1m', '--interval', '3000'],
    {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: root,
        CODEX_HOME: root,
        CLAUDE_CONFIG_DIR: join(root, 'other'),
        CODEX_THREAD_ID: id,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  exited = once(worker, 'exit');
  worker.on('exit', () => {
    if (!stopping) {
      failure = Error('Monitor exited early.');
      end();
    }
  });
  createInterface({ input: worker.stdout }).on('line', (line) => {
    try {
      assert.ok(!line.includes(id) && !line.includes(root));
      latest = JSON.parse(line);
      counters.frames++;
      for (const a of latest.alerts) {
        if (a.state === 'spike') counters.spikes++;
        if (a.state === 'reached') counters.limits++;
      }
    } catch (err) {
      failure = err;
      end();
    }
  });
  const until = start + minutes * minute;
  let last = -1;
  while (Date.now() < until && !stop.signal.aborted) {
    const elapsed = Math.floor((Date.now() - start) / minute);
    if (elapsed <= last) {
      await delay(250, undefined, { signal: stop.signal });
      continue;
    }
    if (elapsed > last + 1) counters.gaps += elapsed - last - 1;
    last = elapsed;
    const now = Date.now(),
      tick = elapsed % 90;
    if (tick < 65 || tick >= 75) {
      const mark = elapsed % 37 === 0 ? row(now - 1500, 'compacted', {}) : '';
      appendFileSync(path, mark + receipt(now - 1000, tick >= 15 && tick < 23 ? 800 : 100));
    } else counters.pauses++;
    // The budget clock must keep moving during host sleep. The verifier
    // must give the child a chance to poll after waking. Count actual
    // attempts instead of expiring the whole wait while both are paused.
    const converged = () => matches(latest, Date.now()) && (tick !== 73 || latest.activity.state === 'quiet');
    for (let attempt = 0; attempt < 72 && !stop.signal.aborted && !converged(); attempt++) {
      const before = Date.now();
      await delay(250, undefined, { signal: stop.signal });
      if (Date.now() - before > 3000) counters.delayedPolls++;
    }
    if (stop.signal.aborted) break;
    assert.ok(converged(), 'Usage did not converge at minute ' + elapsed);
    counters.samples++;
    if (elapsed % 15 === 0) console.log('Minute', elapsed, JSON.stringify(counters));
    await delay(Math.max(1, Math.min(until, start + (elapsed + 1) * minute) - Date.now()), undefined, {
      signal: stop.signal,
    });
  }
} catch (error) {
  if (!stop.signal.aborted) throw error;
} finally {
  stopping = true;
  if (worker && worker.exitCode === null) worker.kill('SIGINT');
  if (exited) {
    const [code, signal] = await exited;
    if (!failure && !stop.signal.aborted && (code !== 0 || signal))
      failure = new Error('The test monitor did not exit cleanly.');
  }
  rmSync(root, { recursive: true, force: true });
}
if (failure) throw failure;
counters.gaps = Math.max(counters.gaps, minutes - counters.samples);
if (stop.signal.aborted) throw Error('Run interrupted.');
console.log(
  'Complete',
  JSON.stringify({ ...counters, elapsedSeconds: Math.round((Date.now() - start) / 1000) }),
);
