import { describeCheck } from './coverage.js';
import { describeDiagnostic } from './diagnostics.js';
import type { Profile, Finding } from './types.js';
import { sumUsage } from './metrics.js';

export const findingNames = {
  cycle: 'Possible loop',
  short: 'Repeated short output',
  progress: 'Repeated output with progress',
  batch: 'Calls issued before earlier results returned',
};
export function describeFinding(run: Finding) {
  const span = '#' + (run.start + 1) + '–#' + (run.end + 1);
  return (
    run.level.toUpperCase() +
    ' · ' +
    findingNames[run.kind] +
    ' ' +
    span +
    ' · period ' +
    run.period +
    ' · JSONL lines ' +
    run.firstLine +
    '–' +
    run.lastLine
  );
}

export function describePair({ firstLine, matchLine, firstPair }: Finding) {
  const { from, to, shared, onlyFirst, onlySecond } = firstPair;
  const location =
    firstLine === matchLine ? 'results on line ' + firstLine : 'lines ' + firstLine + ' and ' + matchLine;
  const counts = shared
    ? ' Of the distinct long lines, ' +
      shared +
      ' appear in both results, ' +
      onlyFirst +
      ' only in the first and ' +
      onlySecond +
      ' only in the second.'
    : '';
  return 'Inspect ' + location + ' (' + from + ' → ' + to + ').' + counts;
}

// Construct notes from a fixed set of measurements. Keep the transcript,
// including any user-controlled tool names and descriptions, out of exports.
export function reviewNote(profile: Profile) {
  const { matrix, scan, sources, totals, events } = profile;
  const data = profile.demo ? 'Synthetic demo' : 'Local transcript';
  const rows = ['## ' + profile.provider + ' session review', '', data + ' · Where Did My Tokens Go?', ''];
  rows.push(
    events.length
      ? '- Observed tokens ' +
          totals.total +
          ' (input ' +
          totals.input +
          ', including ' +
          totals.read +
          ' cache reads, and ' +
          totals.out +
          ' output).'
      : '- No measurable token usage.',
  );
  if (events.length) rows.push('- Fresh input ' + totals.fresh + ', cache writes ' + totals.write + '.');
  if (sources)
    rows.push(
      '- Mixed usage sources. Showing ' +
        sources.selected +
        ' only. Response subtotal ' +
        sources.responses.total +
        ', snapshot subtotal ' +
        sources.snapshots.total +
        '. Coverage is uncertain.',
    );
  rows.push(
    '- Scanned ' +
      scan.count +
      ' accepted tool results. The matrix contains the last ' +
      matrix.steps.length +
      '.',
  );
  if (matrix.lines)
    rows.push('- Repeated long lines in the matrix ' + matrix.repeated + ' / ' + matrix.lines + '.');
  const { skippedResults, malformed, invalidUsage, omittedBaseline, resets } = profile.quality;
  if (
    scan.limited ||
    scan.truncated ||
    skippedResults ||
    malformed ||
    invalidUsage ||
    omittedBaseline ||
    resets
  )
    rows.push('- Some comparisons, inputs or findings were omitted. Check the local viewer for limits.');
  if (profile.diagnostics.length) {
    rows.push('', '### Diagnostics', '');
    for (const diagnostic of profile.diagnostics.slice(0, 8))
      rows.push('- ' + describeDiagnostic(diagnostic));
  }
  rows.push('', '### Check coverage', '', ...profile.coverage.checks.map((c) => '- ' + describeCheck(c)));
  rows.push('', '### Evidence', '');
  for (const run of scan.findings.slice(0, 5)) {
    rows.push('- ' + describeFinding(run) + '. ' + describePair(run));
    if (run.kind === 'cycle')
      rows.push('  - Mean long-line similarity ' + (100 * run.score).toFixed(1) + '%.');
    const nearby = events.filter((e) => e.line >= run.firstLine && e.line <= run.lastLine);
    if (nearby.length)
      rows.push(
        '  - ' +
          sumUsage(nearby).total +
          ' tokens in ' +
          nearby.length +
          ' usage records between these result rows.',
      );
  }
  if (scan.findings.length > 5)
    rows.push('- ' + (scan.findings.length - 5) + ' more findings in the viewer.');
  if (!scan.findings.length) rows.push('No recurring sequence met the detection thresholds.');
  if (matrix.pairs.length) {
    rows.push('', '### Results to compare in the matrix', '');
    for (const { i, j, shared } of matrix.pairs)
      rows.push(
        '- Lines ' +
          matrix.steps[j].line +
          ' and ' +
          matrix.steps[i].line +
          ' share ' +
          shared +
          ' distinct long lines.',
      );
  }
  rows.push(
    '',
    'Repetition can be intentional. Nearby usage does not establish billing, wasted tokens or which tool caused a spike. Review counts and line positions before sharing.',
    '',
  );
  return rows.join('\n');
}
