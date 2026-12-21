// The serialized profile contains only numeric measurements and fixed labels.
// No text, IDs, timestamps, paths, model names or free-form tool names cross this boundary.
export const limits = Object.freeze({
  results: 128,
  retainedChars: 8 * 1024 * 1024,
  lineChars: 16 * 1024 * 1024,
  records: 20000,
  minChars: 24,
});

export function sumUsage(events) {
  const sum = { fresh: 0, read: 0, write: 0, out: 0 };
  for (const event of events) {
    for (const key of Object.keys(sum)) sum[key] += event[key];
  }
  const input = sum.fresh + sum.read + sum.write;
  if (!Number.isSafeInteger(input + sum.out)) throw Error('Token totals exceed the safe integer range.');
  return { ...sum, input, total: input + sum.out };
}

// Compare *sets* within each result. Repeated lines in one log dump do not
// constitute evidence that an agent has fetched anything twice.
export function compareResults(results) {
  const postings = new Map();
  const steps = [];
  const common = results.map(() => Array(results.length).fill(0));
  let lines = 0;
  for (const [i, { text, line, tool, segment }] of results.entries()) {
    const unique = new Set();
    for (const match of text.matchAll(/[^\n]+/g)) {
      const value = match[0].trim();
      if (value.length >= limits.minChars) unique.add(value);
    }
    let repeat = 0;
    for (const value of unique) {
      const previous = postings.get(value) ?? [];
      if (previous.length) repeat++;
      for (const j of previous) {
        common[i][j]++;
        common[j][i]++;
      }
      previous.push(i);
      postings.set(value, previous);
    }
    let closest = null;
    for (let j = 0; j < i; j++) {
      if (common[i][j] && (closest === null || common[i][j] >= common[i][closest])) closest = j;
    }
    lines += unique.size;
    steps.push({ line, tool, segment, size: unique.size, repeat, closest });
  }
  return { steps, common, lines, repeated: lines - postings.size };
}

export function similarity(matrix, i, j) {
  const intersection = matrix.common[i][j];
  return intersection / (matrix.steps[i].size + matrix.steps[j].size - intersection || 1);
}

// A candidate needs three complete cycles and six total observations.
// Prefer the shortest period on the same interval. A periodic tool pattern
// is evidence to inspect, not a claim about intent, correctness or savings.
export function findLoops(matrix) {
  const { steps, common } = matrix;
  const runs = [];
  for (let period = 1; period <= Math.min(12, Math.floor(steps.length / 3)); period++) {
    let start = null,
      sum = 0;
    for (let i = period; i <= steps.length; i++) {
      const j = i - period;
      const score =
        i < steps.length && steps[i].segment === steps[j].segment && common[i][j] >= 5
          ? similarity(matrix, i, j)
          : 0;
      if (score >= 0.6) {
        if (start === null) start = j;
        sum += score;
      } else if (start !== null) {
        const span = i - start;
        if (span >= Math.max(6, 3 * period)) {
          runs.push({ start, end: i - 1, period, score: sum / (span - period) });
        }
        start = null;
        sum = 0;
      }
    }
  }
  const kept = [];
  runs.sort((a, b) => b.end - b.start - (a.end - a.start) || a.period - b.period);
  for (const run of runs) {
    if (!kept.some((k) => run.start <= k.end && run.end >= k.start)) kept.push(run);
  }
  return kept;
}
