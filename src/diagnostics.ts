import type { Outcome } from './tool-output.js';
import type { Diagnostic, Mark, Result, Usage, Severity, ToolEvidence } from './types.js';

export const descriptions = {
  retry: 'Repeated failure',
  reread: 'Unchanged read',
  compaction: 'Repeated after compaction',
  large: 'Large tool result',
  growth: 'Input growth',
  cache: 'Cache read drop',
};

export function severity(d: Diagnostic): Severity {
  if (d.kind === 'retry' || d.kind === 'compaction') return 'alert';
  if (d.kind === 'growth' && d.phase) return 'info';
  return 'review';
}

export function describeDiagnostic(d: Diagnostic): string {
  let detail: string;
  switch (d.kind) {
    case 'retry':
      detail = d.count + ' consecutive failures for the same call. Check the error before retrying.';
      break;
    case 'reread':
      detail = d.count + ' identical reads. Check whether the full file is needed.';
      break;
    case 'compaction':
      detail = 'The same result returned across ' + d.count + ' compactions. Check what state survived.';
      break;
    case 'large':
      detail = d.chars + ' UTF-16 units. Consider narrowing the output.';
      break;
    case 'growth':
      detail =
        'Input rose from ' +
        d.before +
        ' to ' +
        d.after +
        ' tokens over five observations. ' +
        (d.phase === 'recovery'
          ? 'Context may be rebuilding after compaction.'
          : d.phase === 'startup'
            ? 'The session may still be gathering context.'
            : 'Inspect recent additions.');
      break;
    case 'cache':
      detail =
        'Cache reads fell from ' +
        d.before +
        '% to ' +
        d.after +
        '% of input. Check for changes to the shared prefix.';
      break;
  }
  const location = d.firstLine === d.lastLine ? 'L' + d.firstLine : 'L' + d.firstLine + '–' + d.lastLine;
  const label =
    d.kind === 'growth' && d.phase
      ? d.phase === 'startup'
        ? 'Session startup'
        : 'Context recovery after compaction'
      : descriptions[d.kind];
  return severity(d).toUpperCase() + ' · ' + label + ' · ' + location + ' · ' + detail;
}

type Sample = {
  key: string;
  text: string;
  index: number;
  first: number;
  epoch: number;
  hits: number;
  transitions: number;
};

// Keys are used for local equality only. Never attach them to serialized findings.
export function callKey(name: unknown, input: unknown): string | undefined {
  if (typeof name !== 'string' || !name || name.length > 128 || input == null) return;
  if (typeof input !== 'object' && typeof input !== 'string') return;
  if (typeof input === 'string' && !input.trim()) return;
  try {
    const value = typeof input === 'string' ? input : JSON.stringify(input);
    if (value.length <= 8192) return JSON.stringify([name, value]);
  } catch {
    /* Deeply nested input cannot establish equality. */
  }
}

export function createDiagnostics() {
  const entries: Diagnostic[] = [];
  const evidence: ToolEvidence = {
    desktop: 0,
    arrays: 0,
    failures: 0,
    known: 0,
    reads: 0,
    unclassified: 0,
    comparable: 0,
    empty: 0,
  };
  const history = new Map<string, Sample>();
  let epoch = 0;
  let failure: { key: string; first: number; count: number; index: number } | undefined;
  function record(item: Diagnostic) {
    const at = entries.findIndex((e) => e.kind === item.kind && e.firstLine === item.firstLine);
    if (at >= 0) entries.splice(at, 1);
    entries.push(item);
    if (entries.length > 64) entries.shift();
  }
  function boundary(kind?: Mark['kind']) {
    failure = undefined;
    if (kind === 'compact') epoch++;
    else {
      epoch = 0;
      history.clear();
    }
  }
  function push(result: Result, index: number, key: string | undefined, outcome: Outcome, size: number) {
    const { line, text, issuedAfter, tool } = result;
    if (size >= 32768) record({ kind: 'large', firstLine: line, lastLine: line, chars: size });
    const failed = outcome === 'failed';
    if (!text.length) evidence.empty++;
    if (tool === 'Shell' || tool === 'Exec') evidence.unclassified++;
    if (failed) evidence.failures++;
    if (key && issuedAfter != null && (failed || outcome === 'ok')) evidence.known++;
    if (failed && key && issuedAfter != null) {
      if (failure && failure.key === key && issuedAfter > failure.index) {
        failure.count++;
        failure.index = index;
      } else failure = { key, first: line, count: 1, index };
      if (failure.count >= 3)
        record({ kind: 'retry', firstLine: failure.first, lastLine: line, count: failure.count });
    } else failure = undefined;
    if (tool === 'Write' || tool === 'Edit') history.clear();
    if (
      failed ||
      outcome === 'pending' ||
      !text.length ||
      !key ||
      issuedAfter == null ||
      text.length > 65536 ||
      tool === 'Write' ||
      tool === 'Edit'
    ) {
      if (key) history.delete(key);
      return;
    }
    if (text.length >= 120) evidence.comparable++;
    if (tool === 'Read') evidence.reads++;
    const last = history.get(key);
    const match = last && last.text === text && issuedAfter > last.index && index - last.index <= 16;
    const item: Sample = match
      ? {
          ...last,
          index,
          epoch,
          hits: last.hits + 1,
          transitions: last.transitions + Number(last.epoch !== epoch),
        }
      : { key, text, index, first: line, epoch, hits: 1, transitions: 0 };
    history.delete(key);
    history.set(key, item);
    if (history.size > 16) history.delete(history.keys().next().value!);
    if (item.transitions >= 2 && text.length >= 120)
      record({ kind: 'compaction', firstLine: item.first, lastLine: line, count: item.transitions });
    else if (tool === 'Read' && item.hits >= 3 && item.transitions === 0)
      record({ kind: 'reread', firstLine: item.first, lastLine: line, count: item.hits });
  }
  return { boundary, push, evidence, entries: () => entries.slice() };
}

const input = (e: Usage) => e.read + e.write + e.fresh;
function rate(events: Usage[]) {
  const total = events.reduce((n, e) => n + input(e), 0);
  return total >= 4096 ? Math.round((100 * events.reduce((n, e) => n + e.read, 0)) / total) : null;
}

// Evaluate the selected timeline after deduplication, including Claude message updates.
export function usageDiagnostics(events: Usage[], marks: Mark[]) {
  let growth = 0,
    cache = 0,
    deltas = 0;
  let phase: 'startup' | 'recovery' | undefined = 'startup';
  let phaseStart = 0;
  const rows: Diagnostic[] = [];
  let begin = 0,
    mark = 0;
  const emit = (item: Diagnostic) => {
    const previous = rows.findLast(
      (r) =>
        r.kind === item.kind && (r.kind !== 'growth' || item.kind !== 'growth' || r.phase === item.phase),
    );
    if (previous && previous.lastLine >= item.firstLine) {
      // Report the most recent qualifying window, never a synthetic pair of endpoints.
      Object.assign(previous, item);
    } else {
      rows.push(item);
      if (rows.length > 32) rows.shift();
    }
  };
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    while (mark < marks.length && marks[mark].line <= e.line) {
      begin = i;
      const kind = marks[mark++].kind;
      if (kind === 'compact') {
        phaseStart = i;
        phase = 'recovery';
      } else if (kind === 'reset') phase = undefined;
    }
    if (e.kind === 'delta') {
      deltas++;
      begin = i + 1;
      continue;
    }
    if (i - begin >= 4) {
      growth++;
      const window = events.slice(i - 4, i + 1);
      const before = input(window[0]),
        after = input(e);
      if (
        before > 0 &&
        after - before >= 8192 &&
        after >= before * 1.5 &&
        window.every((v, k) => !k || input(v) > input(window[k - 1]))
      )
        emit({
          kind: 'growth',
          firstLine: window[0].line,
          lastLine: e.line,
          before,
          after,
          ...(phase && i - phaseStart < 10 ? { phase } : {}),
        });
    }
    if (i - begin >= 5) {
      const before = rate(events.slice(i - 5, i - 2)),
        after = rate(events.slice(i - 2, i + 1));
      if (before !== null && after !== null) cache++;
      if (before !== null && after !== null && before >= 60 && before - after >= 35)
        emit({ kind: 'cache', firstLine: events[i - 5].line, lastLine: e.line, before, after });
    }
  }
  return { rows, growth, cache, deltas };
}
