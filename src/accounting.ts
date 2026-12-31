import type { Usage, Quality, Sources, Counters } from './types.js';
import { sumUsage } from './metrics.js';

const categories = ['fresh', 'read', 'write', 'out'] as const;

// The two Codex streams can overlap without a common identifier. Preserve
// both subtotals and select one intact timeline. Never add them by arrival
// order or claim that two equal amounts identify the same request.
export function selectUsage(
  responses: Usage[],
  snapshots: Usage[],
  quality: Quality,
  hasStandaloneSnapshots: boolean,
): { events: Usage[]; sources: Sources | null } {
  if (!responses.length || !snapshots.length) {
    return { events: responses.length ? responses : snapshots, sources: null };
  }
  const primary = sumUsage(responses),
    secondary = sumUsage(snapshots);
  const preferSnapshots =
    !hasStandaloneSnapshots &&
    !quality.resets &&
    !quality.omittedBaseline &&
    snapshots.some((e) => e.kind === 'delta') &&
    secondary.total > primary.total &&
    categories.every((key) => secondary[key] >= primary[key]);
  const selected = preferSnapshots ? 'snapshots' : 'responses';
  if (!preferSnapshots) quality.suppressed = snapshots.length;
  return {
    events: preferSnapshots ? snapshots : responses,
    sources: { selected, responses: primary, snapshots: secondary },
  };
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const valid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function counters(u: unknown, claude = false): Counters | null {
  if (!object(u) || !valid(u.input_tokens) || !valid(u.output_tokens)) return null;
  const read = (claude ? u.cache_read_input_tokens : u.cached_input_tokens) ?? 0;
  const write = (claude ? u.cache_creation_input_tokens : u.cache_write_input_tokens) ?? 0;
  if (!valid(read) || !valid(write)) return null;
  const fresh = claude ? u.input_tokens : u.input_tokens - read - write;
  const out = u.output_tokens; // reasoning is already part of output
  if (![read, write, fresh, read + write + fresh + out].every(valid)) return null;
  return { fresh, read, write, out };
}

// Stateful per file. The first cumulative total can include history from a previous session.
export function createSnapshotDecoder(
  quality: Pick<Quality, 'invalidUsage' | 'duplicateUsage' | 'resets' | 'omittedBaseline'>,
  record: (value: Counters, kind: 'last' | 'delta') => void,
  onReset: () => void,
) {
  let last: Counters | null = null,
    lastOnly: Counters | null = null,
    standalone = false;

  function push(info: unknown, track = true) {
    if (!info) return; // empty rate limit ping
    if (!object(info)) {
      if (track) quality.invalidUsage++;
      return;
    }
    const total = counters(info.total_token_usage);
    const recent = counters(info.last_token_usage);
    if (!total) {
      if (!recent) {
        if (track) quality.invalidUsage++;
        return;
      }
      if (lastOnly && categories.every((k) => recent[k] === lastOnly?.[k])) {
        if (track) quality.duplicateUsage++;
        return;
      }
      standalone = true;
      record(recent, 'last');
      lastOnly = recent;
      last = null;
      return;
    }
    const previous = last;
    last = total;
    lastOnly = null;
    if (!previous) {
      // A log may begin partway through an existing thread. Only include
      // the first observation if we also have per-request evidence.
      if (recent && categories.every((k) => recent[k] <= total[k])) record(recent, 'last');
      else if (track && categories.some((k) => total[k] > 0)) quality.omittedBaseline++;
      return;
    }
    const delta: Counters = { ...total };
    for (const k of categories) delta[k] -= previous[k];
    if (categories.some((k) => delta[k] < 0)) {
      if (track) quality.resets++;
      onReset();
      return;
    }
    if (categories.every((k) => delta[k] === 0)) {
      if (track) quality.duplicateUsage++;
      return;
    }
    record(delta, 'delta');
  }

  return {
    push,
    get standalone() {
      return standalone;
    },
  };
}
