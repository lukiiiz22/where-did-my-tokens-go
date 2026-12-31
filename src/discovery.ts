import { projectLabel } from './project-label.js';
import type { Stats } from 'node:fs';
import { lstat, opendir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { hasCode, previewFile } from './files.js';
import type { Observation, Provider } from './types.js';
import { descriptions } from './diagnostics.js';

export type Candidate = {
  path: string;
  modified: number;
  size: number;
  identity: string;
  fileId: string;
  compressed: boolean;
};
type Summary = {
  project: string;
  provider?: Provider;
  results: number;
  tokens: number | null;
  status: string;
  watchable: boolean;
};
export type Session = Candidate & Summary;
export type Selection = {
  root?: string;
  provider?: Provider;
  limit: number;
  sort: 'recent' | 'tokens' | 'project';
  filter?: string;
  live: boolean;
  latest?: boolean;
};

type Search = Pick<Selection, 'root' | 'provider' | 'live'> & { thread?: string };

function roots(options: Search) {
  if (options.root) return [resolve(options.root)];
  const dirs: string[] = [];
  if (options.provider !== 'Claude Code')
    dirs.push(join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions'));
  if (options.provider !== 'Codex')
    dirs.push(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'));
  return dirs;
}

export function fileIdentity(info: Stats) {
  return [info.dev, info.ino, info.ctimeMs, info.size].join('/');
}
function candidate(path: string, info: Stats, compressed: boolean): Candidate {
  return {
    path,
    compressed,
    modified: info.mtimeMs,
    size: info.size,
    identity: fileIdentity(info),
    fileId: info.dev + '/' + info.ino,
  };
}
function newest(a: Candidate, b: Candidate) {
  return b.modified - a.modified || a.path.localeCompare(b.path);
}

// Only inspect file metadata during traversal. Never follow a directory symlink.
async function collect(options: Search, since = -Infinity, dirs?: Map<string, string>, signal?: AbortSignal) {
  const files: Candidate[] = [];
  let visited = 0,
    skipped = 0,
    limited = false;
  const maxEntries = 50000;
  async function walk(dir: string, depth: number) {
    if (depth > 12 || visited >= maxEntries) {
      limited = true;
      return;
    }
    signal?.throwIfAborted();
    const info = await lstat(dir);
    if (!info.isDirectory()) return;
    dirs?.set(dir, fileIdentity(info));
    for await (const entry of await opendir(dir)) {
      signal?.throwIfAborted();
      if (++visited > maxEntries) {
        limited = true;
        break;
      }
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const path = join(dir, entry.name);
      try {
        if (entry.isDirectory()) {
          await walk(path, depth + 1);
          continue;
        }
        if (!entry.isFile() || !/\.(?:jsonl|ndjson)(?:\.zst)?$/i.test(entry.name)) continue;
        if (options.thread) {
          // An agent self-check must not open the latest log from a different thread.
          const name = entry.name.toLowerCase().replace(/\.(?:jsonl|ndjson)(?:\.zst)?$/, '');
          if (
            name !== options.thread &&
            !(name.startsWith('rollout-') && name.endsWith('-' + options.thread))
          )
            continue;
        }
        const compressed = /\.zst$/i.test(entry.name);
        if (options.live && compressed) continue;
        const info = await lstat(path);
        if (info.isFile() && info.mtimeMs >= since) files.push(candidate(path, info, compressed));
      } catch {
        signal?.throwIfAborted();
        skipped++;
      }
    }
  }
  let missing = 0;
  for (const root of roots(options)) {
    try {
      await walk(root, 0);
    } catch (error) {
      signal?.throwIfAborted();
      if (hasCode(error, 'ENOENT')) {
        missing++;
        dirs?.set(root, 'missing');
      }
      skipped++;
    }
  }
  files.sort(newest);
  return { files, skipped, limited, missing, visited };
}

// Large histories should not cost a full directory walk on every idle poll.
// New names change a parent directory, so they trigger an immediate rescan.
// A cold file resumed in place is picked up by the next full pass.
export function recentFiles(options: Search) {
  type Scan = Awaited<ReturnType<typeof collect>>;
  let cache: { scan: Scan; dirs: Map<string, string>; at: number } | undefined;
  async function refresh(prior: NonNullable<typeof cache>, since: number, signal?: AbortSignal) {
    for (const [path, identity] of prior.dirs) {
      signal?.throwIfAborted();
      try {
        const dir = await lstat(path);
        if (!dir.isDirectory() || fileIdentity(dir) !== identity) return;
      } catch (error) {
        if (identity !== 'missing' || !hasCode(error, 'ENOENT')) return;
      }
    }
    const files: Candidate[] = [];
    for (const file of prior.scan.files) {
      signal?.throwIfAborted();
      try {
        const stat = await lstat(file.path);
        if (!stat.isFile()) return;
        if (stat.mtimeMs >= since) files.push(candidate(file.path, stat, file.compressed));
      } catch {
        return;
      }
    }
    return { ...prior.scan, files: files.sort(newest) };
  }
  return async (since: number, signal?: AbortSignal) => {
    if (cache && since >= cache.at && since - cache.at < 60000) {
      const update = await refresh(cache, since, signal);
      if (update) return update;
    }
    const dirs = new Map<string, string>();
    const scan = await collect(options, since, dirs, signal);
    cache =
      scan.visited > 128 && !scan.limited && scan.skipped === scan.missing
        ? { scan, dirs, at: since }
        : undefined;
    return scan;
  };
}

function statusOf(profile: Observation) {
  const high = profile.diagnostics.find((d) => d.level === 'alert');
  if (high) return descriptions[high.kind];
  if (profile.scan.findings.some((f) => f.level === 'alert')) return 'Possible loop';
  const review = profile.diagnostics.find((d) => d.level === 'review');
  if (review) return descriptions[review.kind];
  const finding = profile.scan.findings[0];
  if (finding)
    return { cycle: 'Possible loop', short: 'Short repeat', batch: 'Overlap', progress: 'Progress' }[
      finding.kind
    ];
  const info = profile.diagnostics[0];
  if (info?.kind === 'growth') return info.phase === 'startup' ? 'Session startup' : 'Context recovery';
  if (profile.coverage.checks.every((c) => c.status === 'skipped')) return 'Limited data';
  return profile.sources ? 'Mixed sources' : 'No flags';
}

const maxPreviewBytes = 32 * 1024 * 1024;
async function summarize(file: Candidate): Promise<Summary> {
  const summary: Summary = {
    project: '—',
    tokens: null,
    results: 0,
    status: 'Unavailable',
    watchable: false,
  };
  if (!file.size) return { ...summary, status: 'Empty', watchable: !file.compressed };
  try {
    const profile = await previewFile(file.path, {
      maxBytes: maxPreviewBytes,
      onProvider: (name) => {
        summary.provider = name;
      },
      onProject: (cwd) => {
        summary.project = projectLabel(cwd);
      },
    });
    if (!profile.provider) return summary;
    return {
      ...summary,
      provider: profile.provider,
      results: profile.scan.count,
      tokens: profile.observed ? profile.totals.total : null,
      status: profile.observed || profile.scan.count ? statusOf(profile) : 'Starting',
      watchable: !file.compressed,
    };
  } catch (error) {
    if (error instanceof Error && error.message === 'large')
      return { ...summary, status: 'Over 32 MiB', watchable: !file.compressed };
    return { ...summary, provider: undefined };
  }
}

// Cache only small summaries for the lifetime of the terminal picker.
export function sessionIndex() {
  const cache = new Map<string, { identity: string; summary: Summary }>();
  return async (options: Selection) => {
    const { files, skipped, limited } = await collect(options);
    const count = Math.max(options.limit, 24);
    const pool = files.slice(0, count);
    const active = new Set(pool.map((f) => f.path));
    for (const key of cache.keys()) if (!active.has(key)) cache.delete(key);
    const sessions: Session[] = [];
    for (const file of pool) {
      const existing = cache.get(file.path);
      const summary = existing?.identity === file.identity ? existing.summary : await summarize(file);
      cache.set(file.path, { identity: file.identity, summary });
      if (options.provider && options.provider !== summary.provider) continue;
      if (options.live && !summary.watchable) continue;
      if (options.latest && !summary.provider) continue;
      if (
        options.latest &&
        !options.live &&
        summary.tokens == null &&
        !summary.results &&
        summary.status !== 'Over 32 MiB'
      )
        continue;
      if (options.filter && !summary.project.toLowerCase().includes(options.filter.toLowerCase())) continue;
      sessions.push({ ...file, ...summary });
      if (sessions.length >= options.limit && options.sort === 'recent') break;
    }
    if (options.sort === 'tokens') sessions.sort((a, b) => (b.tokens ?? -1) - (a.tokens ?? -1));
    if (options.sort === 'project') sessions.sort((a, b) => a.project.localeCompare(b.project));
    return {
      sessions: sessions.slice(0, options.limit),
      candidates: files.length,
      window: pool.length,
      skipped,
      limited,
    };
  };
}
