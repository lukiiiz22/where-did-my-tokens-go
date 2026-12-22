import type { Check, Coverage, Mark, Quality, Scan, Sources, ToolEvidence, Usage } from './types.js';
import { descriptions, type usageDiagnostics } from './diagnostics.js';

export function coverage(
  tools: ToolEvidence,
  scan: Scan,
  quality: Quality,
  marks: Mark[],
  events: Usage[],
  sources: Sources | null,
  windows: ReturnType<typeof usageDiagnostics>,
): Coverage {
  const checks: Check[] = [];
  const incomplete = !!(quality.skippedResults || quality.malformed);
  function add(
    kind: Check['kind'],
    checked: number,
    minimum: number,
    missing: Check['reason'],
    limited?: Check['reason'],
  ) {
    if (checked < minimum) checks.push({ kind, checked, status: 'skipped', reason: missing });
    else if (limited) checks.push({ kind, checked, status: 'partial', reason: limited });
    else checks.push({ kind, checked, status: 'ran' });
  }
  const comparable = scan.count - tools.empty;
  const gaps = incomplete ? 'incomplete' : undefined;
  add('cycle', comparable, 6, 'results', scan.limited || scan.truncated || tools.empty ? 'incomplete' : gaps);
  add('retry', tools.known, 3, 'status', tools.known < scan.count ? 'status' : gaps);
  add('reread', tools.reads, 3, 'reads', tools.unclassified ? 'literal' : gaps);
  if (marks.filter((m) => m.kind === 'compact').length < 2)
    checks.push({ kind: 'compaction', checked: 0, status: 'skipped', reason: 'compactions' });
  else add('compaction', tools.comparable, 3, 'identity', tools.comparable < scan.count ? 'identity' : gaps);
  add('large', scan.count, 1, 'results', gaps);
  for (const kind of ['growth', 'cache'] as const) {
    const reason = !events.length ? 'usage' : windows.deltas ? 'deltas' : 'windows';
    const limited = windows.deltas
      ? 'deltas'
      : sources
        ? 'mixed'
        : quality.invalidUsage || quality.malformed
          ? 'incomplete'
          : undefined;
    add(kind, windows[kind], 1, reason, limited);
  }
  const snapshot = events[0]?.kind === 'delta' || events[0]?.kind === 'last';
  return {
    checks,
    tools: { ...tools },
    usageSource: !events.length ? 'none' : snapshot ? 'snapshots' : 'responses',
  };
}

const reasons: Record<NonNullable<Check['reason']>, string> = {
  results: 'too few usable results',
  incomplete: 'incomplete records or comparisons',
  status: 'need call ID, arguments and status',
  literal: 'only named reads or literal commands',
  reads: 'need three comparable reads',
  compactions: 'need two compactions',
  identity: 'need call and 120–65,536 units',
  windows: 'too few inputs or input tokens',
  mixed: 'mixed sources, one timeline',
  deltas: 'cumulative changes excluded',
  usage: 'no usable usage records',
};

export function describeCheck(c: Check) {
  const name = c.kind === 'cycle' ? 'Possible loop' : descriptions[c.kind];
  const unit = c.kind === 'growth' || c.kind === 'cache' ? 'windows' : 'results';
  return (
    name + ' · ' + c.status + ' · ' + c.checked + ' ' + unit + (c.reason ? ' · ' + reasons[c.reason] : '')
  );
}

export function coverageSummary(c: Coverage) {
  const count = (key: Check['status']) => c.checks.filter((check) => check.status === key).length;
  return (
    'Checks · ' + count('ran') + ' ran · ' + count('partial') + ' partial · ' + count('skipped') + ' skipped'
  );
}
