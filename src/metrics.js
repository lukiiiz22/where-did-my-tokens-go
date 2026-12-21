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

export function comparableLines(text) {
  const unique = new Set();
  for (const match of text.matchAll(/[^\n]+/g)) {
    const value = match[0].trim();
    if (value.length >= limits.minChars) unique.add(value);
  }
  return unique;
}

// Compare *sets* within each result. Repeated lines in one log dump do not
// constitute evidence that an agent has fetched anything twice.
export function compareResults(results) {
  const postings = new Map();
  const steps = [];
  const common = results.map(() => Array(results.length).fill(0));
  let lines = 0;
  for (const [i, { text, line, tool, segment }] of results.entries()) {
    const unique = comparableLines(text);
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
  const pairs = [];
  for (let i = 1; i < steps.length; i++) {
    for (let j = 0; j < i; j++) {
      const shared = common[i][j];
      if (shared < 5 || steps[j].segment !== steps[i].segment) continue;
      pairs.push({ i, j, shared });
    }
  }
  pairs.sort((a, b) => b.shared - a.shared || a.i - b.i);
  return { steps, common, lines, repeated: lines - postings.size, pairs: pairs.slice(0, 3) };
}

export function similarity(matrix, i, j) {
  const intersection = matrix.common[i][j];
  return intersection / (matrix.steps[i].size + matrix.steps[j].size - intersection || 1);
}
