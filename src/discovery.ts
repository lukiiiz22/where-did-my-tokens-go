import { lstat, opendir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { previewFile } from './files.js';
import type { Observation, Provider } from './types.js';
import { descriptions } from './diagnostics.js';

type Candidate = { path: string; modified: number; size: number; identity: string; compressed: boolean };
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

function roots(options: Selection) {
  if (options.root) return [resolve(options.root)];
  const dirs: string[] = [];
  if (options.provider !== 'Claude Code')
    dirs.push(join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions'));
  if (options.provider !== 'Codex')
    dirs.push(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'));
  return dirs;
}

// Only inspect file metadata during traversal. Never follow a directory symlink.
async function collect(options: Selection) {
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
    if (!(await lstat(dir)).isDirectory()) return;
    for await (const entry of await opendir(dir)) {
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
        const compressed = /\.zst$/i.test(entry.name);
        if (options.live && compressed) continue;
        const info = await lstat(path);
        if (!info.isFile()) continue;
        files.push({
          path,
          compressed,
          modified: info.mtimeMs,
          size: info.size,
          identity: [info.dev, info.ino, info.ctimeMs, info.size].join('/'),
        });
      } catch {
        skipped++;
      }
    }
  }
  for (const root of roots(options)) {
    try {
      await walk(root, 0);
    } catch {
      skipped++;
    }
  }
  files.sort((a, b) => b.modified - a.modified || a.path.localeCompare(b.path));
  return { files, skipped, limited };
}

function label(cwd: string) {
  const last = cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  return (
    last
      .replace(/[^\p{L}\p{N}_. -]/gu, '_')
      .slice(0, 40)
      .trim() || '—'
  );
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
        summary.project = label(cwd);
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
