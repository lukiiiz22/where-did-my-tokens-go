import { counters, createSnapshotDecoder } from './accounting.js';
import { hour, type Charge, type Mark, type Series, type SessionRef } from './budget.js';
import { projectLabel } from './project-label.js';
import type { Counters, Provider } from './types.js';

export type Scope = {
  provider?: Provider;
  filter?: string;
  thread?: string;
  onProjects?: (labels: string[]) => void;
};
type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const id = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 256 ? v : undefined);

// Only an explicit offset makes a timestamp portable. A copied file's mtime
// must never move a historical charge into the current hour.
export function eventTime(v: unknown) {
  if (
    typeof v !== 'string' ||
    v.length > 48 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v)
  )
    return NaN;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return NaN;
  if (+v.slice(8, 10) > 28) {
    const end = new Date(Date.UTC(+v.slice(0, 4), +v.slice(5, 7), 0));
    if (+v.slice(8, 10) > end.getUTCDate()) return NaN;
  }
  return t;
}

type Source = { provider: Provider; key: string; ref: SessionRef };
type Entry = { source: Source; key?: string; data: Charge; snapshot: boolean; originalAt?: number };
type Boundary = { source: Source; at: number; kind: Mark['kind'] };
export const retention = 26 * hour; // Includes a 25-hour local day and a guard band for reconciliation.
export const maxEntries = 300_000;
export type Capacity = { available: number };

const issues = () => ({
  malformed: 0,
  invalidUsage: 0,
  undated: 0,
  unkeyed: 0,
  duplicateUsage: 0,
  omittedBaseline: 0,
  resets: 0,
  oversized: 0,
  dropped: 0,
});

// One cursor per file. Keep numerical observations, short opaque keys and the
// latest client context. Never retain tool results or message text.
export class UsageLog {
  entries: Entry[] = [];
  marks: Boundary[] = [];
  issues = issues();
  matched = false;
  private source?: Source;
  private project = false;
  private filter?: string;
  private snapshot?: ReturnType<typeof createSnapshotDecoder>;
  private time = NaN;
  private keep = false;

  constructor(
    private fallback: string,
    private scope: Scope,
    private capacity: Capacity,
  ) {
    this.filter = scope.filter?.toLowerCase();
  }

  prune(before: number) {
    const old = this.entries.length + this.marks.length;
    if (this.entries.some((x) => (x.originalAt ?? x.data.at) < before))
      this.entries = this.entries.filter((x) => (x.originalAt ?? x.data.at) >= before);
    // Keep a start outside the window only if no newer lifecycle message
    // closed it. A persistent turn can run for longer than a day.
    const previous = new Map<string, Boundary>();
    this.marks = this.marks.filter((x) => {
      if (x.at >= before) return true;
      const session = x.source.provider + '/' + x.source.key;
      if (x.kind !== 'compact' && (previous.get(session)?.at ?? -Infinity) <= x.at) previous.set(session, x);
      return false;
    });
    for (const mark of previous.values()) if (mark.kind === 'start') this.marks.push(mark);
    const freed = old - this.entries.length - this.marks.length;
    this.capacity.available += freed;
    return freed > 0;
  }

  private reserve() {
    if (this.capacity.available <= 0) {
      this.issues.dropped++;
      return false;
    }
    this.capacity.available--;
    return true;
  }

  private charge(data: Counters | null, key?: string, snapshot = false) {
    if (!this.keep) return;
    if (!data) {
      this.issues.invalidUsage++;
      return;
    }
    if (!Number.isFinite(this.time)) {
      this.issues.undated++;
      return;
    }
    if (!snapshot && !key) this.issues.unkeyed++;
    if (this.reserve())
      this.entries.push({
        source: this.source!,
        key,
        data: { ...data, at: this.time, session: this.source!.ref },
        snapshot,
      });
  }

  push(line: string, now: number) {
    if (!line.trim()) return;
    let row;
    try {
      row = JSON.parse(line) as unknown;
    } catch {
      this.issues.malformed++;
      return;
    }
    if (!object(row)) {
      this.issues.malformed++;
      return;
    }
    const p = object(row.payload) ? row.payload : undefined;
    if (typeof row.type !== 'string') return;
    const claude = row.type === 'assistant' || row.type === 'user' || row.type === 'system';
    if (
      !claude &&
      !['session_meta', 'turn_context', 'compacted', 'event_msg', 'token_usage_record'].includes(row.type)
    )
      return;
    const provider: Provider = claude ? 'Claude Code' : 'Codex';
    if (this.scope.provider && this.scope.provider !== provider) return;

    const sid = claude
      ? id(row.sessionId)
      : row.type === 'session_meta'
        ? id(p?.id)
        : (id(p?.thread_id) ?? id(p?.session_id));
    const key = sid
      ? 'id:' + sid
      : this.source?.provider === provider
        ? this.source.key
        : 'file:' + this.fallback;
    if (this.source?.provider !== provider || this.source.key !== key) {
      if (this.source?.provider !== provider || !this.source.key.startsWith('file:')) this.project = false;
      this.source = { provider, key, ref: { provider } };
      this.snapshot = undefined;
    }
    const cwd = claude ? row.cwd : p?.cwd;
    if (typeof cwd === 'string' && (this.filter || this.scope.onProjects)) {
      const name = projectLabel(cwd);
      if (this.filter) this.project = name.toLowerCase().includes(this.filter);
      if (this.scope.onProjects && (!this.filter || this.project)) this.source.ref.project = name;
    }
    const matches = !this.filter || this.project;
    if (this.scope.thread && (provider !== 'Codex' || key.toLowerCase() !== 'id:' + this.scope.thread))
      return;
    if (matches) this.matched = true;
    const at = (this.time = eventTime(row.timestamp));
    this.keep = matches && (!Number.isFinite(at) || at >= now - retention);
    let mark: Mark['kind'] | undefined;
    if (claude) {
      if (row.type === 'assistant' && object(row.message) && row.message.usage)
        this.charge(counters(row.message.usage, true), id(row.message.id) ?? id(row.requestId));
      if (row.type === 'system' && row.subtype === 'compact_boundary') mark = 'compact';
    } else if (row.type === 'token_usage_record') {
      this.charge(counters(p?.usage), id(p?.response_id));
    } else if (row.type === 'event_msg' && p) {
      if (p.type === 'token_count' && p.info) {
        // Advance the cumulative baseline even across changes of project or
        // outside the reporting window. Only the resulting delta is filtered.
        this.snapshot ??= createSnapshotDecoder(
          this.issues,
          (u) => this.charge(u, undefined, true),
          () => {},
        );
        this.snapshot.push(p.info, this.keep);
      }
      if (p.type === 'task_started' || p.type === 'turn_started') mark = 'start';
      if (p.type === 'task_complete' || p.type === 'turn_complete' || p.type === 'turn_aborted') mark = 'end';
    } else if (row.type === 'compacted') mark = 'compact';
    if (mark && matches && Number.isFinite(at) && (this.keep || mark !== 'compact') && this.reserve())
      this.marks.push({ source: this.source, kind: mark, at });
  }
}

type Group = { ref: SessionRef; responses: Entry[]; snapshots: Entry[] };
const byTime = (a: { at: number }, b: { at: number }) => a.at - b.at;

export type ScanStats = {
  files: number;
  skipped: number;
  limited: boolean;
  pending: number;
  retained: number;
};
export function combine(logs: Iterable<UsageLog>, stats: ScanStats, now: number) {
  const counts = issues();
  const groups: Record<Provider, Map<string, Group>> = { Codex: new Map(), 'Claude Code': new Map() };
  const charges: Charge[] = [],
    marks: Mark[] = [];
  const knownMarks = new Set<string>();
  // If timestamps differ, expire all copies together. Otherwise re-reading
  // a fork after the original leaves memory can make an old charge reappear.
  const copies = new Map<string, number>();
  let matched = 0,
    future = 0,
    mixed = 0,
    uncertain = 0;
  function session(source: Source) {
    const table = groups[source.provider];
    let group = table.get(source.key);
    if (!group) {
      group = { ref: source.ref, responses: [], snapshots: [] };
      table.set(source.key, group);
    }
    return group;
  }
  for (const log of logs) {
    if (log.matched) matched++;
    for (const key of Object.keys(counts) as (keyof typeof counts)[]) counts[key] += log.issues[key];
    for (const u of log.entries) {
      if (u.data.at > now) {
        future++;
        continue;
      }
      const group = session(u.source);
      if (u.snapshot) group.snapshots.push(u);
      else group.responses.push(u);
    }
    for (const m of log.marks) {
      if (m.at > now) {
        future++;
        continue;
      }
      const key = m.source.provider + '/' + m.source.key + '/' + m.kind + '/' + m.at;
      if (knownMarks.has(key)) continue;
      knownMarks.add(key);
      marks.push({ at: m.at, kind: m.kind, session: session(m.source).ref });
    }
  }
  for (const table of Object.values(groups)) {
    // IDs are provider-scoped. A fork can copy history from a different
    // session, so reconcile across the whole provider, not just each file.
    const keyed = new Map<string, number>();
    copies.clear();
    for (const sessionKey of Array.from(table.keys()).sort()) {
      const group = table.get(sessionKey)!;
      // Select one stream before filtering by time. Snapshot clocks often lag.
      if (group.responses.length && group.snapshots.length) {
        mixed++;
        const amount = (entries: Entry[]) =>
          entries.reduce((sum, { data }) => sum + data.fresh + data.read + data.write + data.out, 0);
        if (
          group.snapshots.length > group.responses.length ||
          amount(group.snapshots) > amount(group.responses)
        )
          uncertain++;
      }
      const selected = group.responses.length ? group.responses : group.snapshots;
      const snapshotKeys = new Map<string, Source>();
      for (const { data, key, snapshot, source } of selected) {
        if (snapshot) {
          const fingerprint = [data.at, data.fresh, data.read, data.write, data.out].join('/');
          // Two real cumulative deltas in the same millisecond may be equal.
          // Only collapse copies across separate streams of this session.
          const other = snapshotKeys.get(fingerprint);
          if (other && other !== source) {
            counts.duplicateUsage++;
            continue;
          }
          snapshotKeys.set(fingerprint, source);
        }
        const pos = key ? keyed.get(key) : undefined;
        if (pos !== undefined) {
          counts.duplicateUsage++;
          const previous = charges[pos];
          if (key && data.at !== previous.at) copies.set(key, Math.min(data.at, previous.at));
          const first = data.at < previous.at;
          const update =
            group.ref.provider === 'Claude Code'
              ? data.out > previous.out || (data.out === previous.out && data.at >= previous.at)
              : first;
          if (first || update)
            charges[pos] = {
              ...(update ? data : previous),
              at: first ? data.at : previous.at,
              session: first ? group.ref : previous.session,
            };
          continue;
        }
        if (key) keyed.set(key, charges.length);
        // Most records belong to a single file. Reuse the numerical charge
        // rather than cloning the entire day each time a log grows.
        data.session = group.ref;
        charges.push(data);
      }
    }
    if (copies.size) {
      for (const group of table.values())
        for (const row of group.responses) {
          if (row.key && copies.has(row.key)) row.originalAt = copies.get(row.key);
        }
    }
  }
  const series: Series = { charges: charges.sort(byTime), marks: marks.sort(byTime) };
  const partial = !!(
    stats.skipped ||
    stats.limited ||
    counts.invalidUsage ||
    counts.malformed ||
    counts.undated ||
    counts.unkeyed ||
    counts.oversized ||
    counts.dropped ||
    counts.resets ||
    counts.omittedBaseline ||
    future ||
    uncertain
  );
  const coverage = {
    ...stats,
    matched,
    timed: charges.length > 0,
    ...counts,
    mixed,
    uncertain,
    future,
    pendingOnly: stats.pending > 0 && !partial,
    partial: partial || stats.pending > 0,
  };
  return { series, coverage };
}
export type Combined = ReturnType<typeof combine>;
