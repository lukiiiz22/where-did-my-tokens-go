import type { Finding, Result, Scan } from './types.js';
type Sample = Omit<Result, 'text'> & {
  index: number;
  size: number;
  lines: Set<string>;
  exact: string | null;
  progress: ReturnType<typeof progress>;
};
import { limits, comparableLines } from './metrics.js';

const maxLag = 12;
const maxFindings = 64;
const byLength = (a: Finding, b: Finding) =>
  b.end - b.start - (a.end - a.start) || a.period - b.period || a.start - b.start;

// A changing step counter is evidence of progress. A timestamp by itself is not.
function progress(text: string) {
  const m =
    /^[ \t]*(finished|completed|progress|processed|step)[ \t]*(?::[ \t]*)?(\d{1,9})[ \t]*(?:of[ \t]+|\/[ \t]*|(?=%))(\d{1,9}|%)(?=\s|$|[.,])/im.exec(
      text,
    );
  if (!m) return null;
  const value = Number(m[2]),
    total = m[3] === '%' ? 100 : Number(m[3]);
  return value <= total ? { field: m[1].toLowerCase(), value, total } : null;
}

function match(a: Sample | undefined, b: Sample, lag: number) {
  if (!a || !a.size || !b.size || a.segment !== b.segment) return;
  const small = b.lines.size < 5;
  let score,
    shared = 0;
  if (small) {
    if (lag !== 1 || a.exact !== b.exact) return;
    shared = b.lines.size;
    score = 1;
  } else {
    const [x, y] = a.lines.size < b.lines.size ? [a.lines, b.lines] : [b.lines, a.lines];
    if (x.size < 5 || x.size < 0.6 * y.size) return;
    for (const line of x) if (y.has(line)) shared++;
    score = shared / (x.size + y.size - shared);
    if (shared < 5 || score < 0.6) return;
  }
  // Calls issued before a previous result returned cannot be retries of it.
  let kind: Finding['kind'] = 'cycle';
  if (b.issuedAfter != null && b.issuedAfter <= a.index) kind = 'batch';
  else if (
    a.progress &&
    b.progress &&
    a.progress.field === b.progress.field &&
    a.progress.total === b.progress.total &&
    a.progress.value < b.progress.value
  )
    kind = 'progress';
  else if (small) kind = 'short';
  return { kind, score, shared };
}

// Keep rolling comparisons independent of the display matrix. Only indices,
// row positions, scores and fixed classifications survive in the report.
export function createScanner() {
  const recent: Sample[] = [],
    active = Array<Finding | null>(maxLag + 1).fill(null),
    candidates: Finding[] = [];
  let count = 0,
    chars = 0,
    truncated = false,
    limited = 0;
  function qualify(run: Finding): Finding | undefined {
    const span = run.end - run.start + 1;
    if (span < Math.max(3 * run.period, run.kind === 'cycle' ? 6 : 3)) return;
    return { ...run, score: run.score / (span - run.period) };
  }
  function close(period: number) {
    const run = active[period];
    if (!run) return;
    active[period] = null;
    const match = qualify(run);
    if (!match) return;
    candidates.push(match);
    if (candidates.length > maxFindings * 8) {
      candidates.sort(byLength);
      candidates.length = maxFindings * 4;
      truncated = true;
    }
  }
  function push({ text, line, tool, segment, issuedAfter }: Result) {
    if (recent.length && recent.at(-1)?.segment !== segment) {
      recent.length = 0;
      chars = 0;
    }
    while (recent.length && chars + text.length > limits.retainedChars) {
      chars -= recent.shift()!.size;
      limited++;
    }
    const lines = comparableLines(text);
    const item = {
      index: count++,
      line,
      tool,
      segment,
      issuedAfter,
      size: text.length,
      lines,
      exact: lines.size < 5 ? text.trim() : null,
      progress: progress(text),
    };
    for (let lag = 1; lag <= maxLag; lag++) {
      const prev = recent.at(-lag);
      const pair = match(prev, item, lag);
      if (active[lag]?.kind !== pair?.kind) close(lag);
      if (!pair || !prev) continue;
      const run = (active[lag] ??= {
        kind: pair.kind,
        level: pair.kind === 'cycle' ? 'alert' : pair.kind === 'short' ? 'review' : 'info',
        end: item.index,
        lastLine: line,
        start: prev.index,
        period: lag,
        firstLine: prev.line,
        matchLine: line,
        firstPair: {
          from: prev.tool,
          to: tool,
          shared: pair.shared,
          onlyFirst: prev.lines.size - pair.shared,
          onlySecond: lines.size - pair.shared,
        },
        score: 0,
      });
      run.score += pair.score;
      run.end = item.index;
      run.lastLine = line;
    }
    recent.push(item);
    chars += text.length;
    if (recent.length > maxLag) chars -= recent.shift()!.size;
  }
  function finish(): Scan {
    // Observing a growing file must never close or rescore a live run.
    const all = candidates.slice();
    for (const run of active) {
      const match = run && qualify(run);
      if (match) all.push(match);
    }
    let clipped = truncated;
    const findings: Finding[] = [];
    for (const run of all.sort(byLength)) {
      if (findings.some((earlier) => run.start <= earlier.end && run.end >= earlier.start)) continue;
      if (findings.length === maxFindings) {
        clipped = true;
        break;
      }
      findings.push(run);
    }
    return { count, findings, truncated: clipped, limited };
  }
  return { push, finish };
}
