import { measure } from './budget.js';
import { readLines } from './profile.js';
import { combine, maxEntries, UsageLog, type Combined } from './usage-log.js';
import { usageDemo } from './usage-demo.js';

export const selectionMax = 64;
export const selectionBytes = 128 * 1024 * 1024;

function compareBases(data: Combined, now: number) {
  const summarize = (basis: 'total' | 'fresh') =>
    measure(data.series, now, { day: 'rolling', basis, spike: 3 });
  return { total: summarize('total'), fresh: summarize('fresh'), coverage: data.coverage };
}

export function sampleSnapshot() {
  const data = usageDemo(45);
  const latest = compareBases(data, data.now);
  return { sample: true, opened: latest, latest };
}

type LocalFile = { size: number; stream(): AsyncIterable<Uint8Array> };

// File data stays in the local worker. Return only aggregates, including
// separate fixed views for a historical trace and the time it was opened.
export async function snapshotFiles(files: LocalFile[], now: number) {
  if (!files.length || files.length > selectionMax) throw Error('fileCount');
  if (files.reduce((n, f) => n + f.size, 0) > selectionBytes) throw Error('large');
  const capacity = { available: maxEntries };
  const logs: UsageLog[] = [];
  let remaining = selectionBytes;
  for (const file of files) {
    const log = new UsageLog(String(logs.length), {}, capacity);
    remaining -= await readLines(file.stream(), (row) => log.push(row, -Infinity), remaining);
    if (log.issues.dropped) throw Error('tooManyCharges');
    logs.push(log);
  }
  const skipped = logs.filter((log) => !log.entries.some((e) => e.data.at <= now)).length;
  const stats = { files: files.length, skipped, limited: false, pending: 0, retained: 0 };
  const historical = combine(logs, stats, now);
  // A later copy of a response must not move the end of the original trace.
  const end = historical.series.charges.at(-1)?.at;
  if (end === undefined) throw Error('noTimedUsage');
  const latest = compareBases(historical, end);
  // Both clocks use the same reconciled set. Pruning an original before
  // de-duplicating a recent copy would let it appear as new activity.
  return { sample: false, latest, opened: compareBases(historical, now) };
}
