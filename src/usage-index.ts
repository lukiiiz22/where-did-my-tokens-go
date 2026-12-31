import type { FileHandle } from 'node:fs/promises';
import { fileIdentity, recentFiles, type Candidate } from './discovery.js';
import { regularFile } from './files.js';
import { readLines } from './profile.js';
import { minute } from './budget.js';
import { combine, maxEntries, retention, UsageLog, type Combined, type Scope } from './usage-log.js';

const maxFiles = 512;
const maxRowBytes = 16 * 1024 * 1024;

type Cursor = {
  log: UsageLog;
  identity: string;
  offset: number;
  prefix: Buffer;
  anchor: Buffer;
  pending: boolean;
  discarding: boolean;
  compressed: boolean;
};

async function read(handle: FileHandle, position: number, size: number) {
  const b = Buffer.allocUnsafe(size);
  const n = (await handle.read(b, 0, size, position)).bytesRead;
  return b.subarray(0, n);
}

async function canAppend(c: Cursor, handle: FileHandle, size: number) {
  return (
    !c.compressed &&
    size >= c.offset &&
    c.prefix.equals(await read(handle, 0, c.prefix.length)) &&
    c.anchor.equals(await read(handle, c.offset - c.anchor.length, c.anchor.length))
  );
}

// The watch cursor stops at the last newline. Rereading an incomplete line on
// the next change avoids retaining up to a partial tool response per file.
async function append(
  c: Cursor,
  handle: FileHandle,
  size: number,
  now: number,
  live: boolean,
  signal?: AbortSignal,
) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let parts: Buffer[] = [],
    length = 0;
  function accept() {
    if (length > maxRowBytes) c.log.issues.oversized++;
    else if (length) {
      try {
        const bytes = parts.length === 1 ? parts[0] : Buffer.concat(parts, length);
        c.log.push(decoder.decode(bytes), now);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        c.log.issues.malformed++;
      }
    }
    parts = [];
    length = 0;
  }
  let pos = c.offset;
  while (pos < size) {
    signal?.throwIfAborted();
    const block = await read(handle, pos, Math.min(128 * 1024, size - pos));
    if (!block.length) throw Error('The session changed during the read.');
    let from = 0;
    if (c.discarding) {
      const newline = block.indexOf(10);
      c.discarding = newline < 0;
      from = c.discarding ? block.length : newline + 1;
      c.offset = pos + from;
    }
    while (from < block.length) {
      const end = block.indexOf(10, from);
      const slice = block.subarray(from, end === -1 ? block.length : end);
      length += slice.length;
      if (length <= maxRowBytes) parts.push(slice);
      if (end === -1) break;
      accept();
      from = end + 1;
      c.offset = pos + from;
    }
    pos += block.length;
  }
  if (!live && length) {
    accept();
    c.offset = pos;
  }
  if (length > maxRowBytes) {
    // The row can no longer be accepted. Advance without rereading a growing
    // binary result, then resume on the next newline.
    c.log.issues.oversized++;
    c.discarding = true;
    c.offset = pos;
  }
  c.pending = length > 0 || c.discarding;
  const n = Math.min(128, c.offset);
  c.prefix = await read(handle, 0, n);
  c.anchor = await read(handle, c.offset - n, n);
}

export function usageIndex(options: Scope & { root?: string; live: boolean }) {
  const discover = recentFiles({ ...options, live: false });
  const files = new Map<string, Cursor>();
  const retired: UsageLog[] = [];
  const capacity = { available: maxEntries };
  let serial = 0,
    pruned = -Infinity,
    cache: Combined | undefined;
  function fresh(compressed: boolean): Cursor {
    return {
      log: new UsageLog(String(++serial), options, capacity),
      identity: '',
      offset: 0,
      prefix: Buffer.alloc(0),
      anchor: Buffer.alloc(0),
      pending: false,
      discarding: false,
      compressed,
    };
  }
  function retire(log: UsageLog) {
    if (log.entries.length || log.marks.length) retired.push(log);
  }
  async function update(file: Candidate, old: Cursor | undefined, now: number, signal?: AbortSignal) {
    if (old && old.identity === file.identity) return old;
    cache = undefined;
    const { handle, stat } = await regularFile(file.path);
    try {
      if (stat.dev + '/' + stat.ino !== file.fileId) throw Error('Session changed during discovery.');
      const prefix = await read(handle, 0, Math.min(stat.size, 4));
      const magic = prefix.length === 4 ? prefix.readUInt32LE(0) : 0;
      const compressed = file.compressed || magic === 0xfd2fb528 || magic >>> 4 === 0x184d2a5;
      const c = old && !compressed && (await canAppend(old, handle, stat.size)) ? old : fresh(compressed);
      if (compressed) {
        const stream = handle.createReadStream({ autoClose: false, signal });
        try {
          await readLines(stream, (row) => c.log.push(row, now), 128 * 1024 * 1024);
        } catch (error) {
          capacity.available += c.log.entries.length + c.log.marks.length;
          throw error;
        }
      } else await append(c, handle, stat.size, now, options.live, signal);
      c.identity = fileIdentity(stat);
      if (old && c !== old) retire(old.log);
      return c;
    } finally {
      await handle.close();
    }
  }

  return async (now = Date.now(), signal?: AbortSignal) => {
    const scan = await discover(now - retention, signal);
    // Either client may be absent on a machine. An explicit missing root is different.
    let skipped = scan.skipped - (!options.root && !options.provider ? scan.missing : 0);
    const active = new Set<string>();
    const cutoff = now - retention;
    let limited = scan.limited,
      pending = 0;
    for (const file of scan.files) {
      signal?.throwIfAborted();
      const key = file.fileId;
      if (active.has(key)) continue;
      if (active.size >= maxFiles) {
        limited = true;
        break;
      }
      active.add(key);
      try {
        const c = await update(file, files.get(key), now, signal);
        if (c.pending) pending++;
        files.set(key, c);
      } catch {
        signal?.throwIfAborted();
        skipped++;
      }
    }
    for (const [key, c] of files)
      if (!active.has(key)) {
        retire(c.log);
        files.delete(key);
        cache = undefined;
      }
    if (now < pruned) cache = undefined;
    if (now - pruned >= minute || now < pruned) {
      for (const c of files.values()) if (c.log.prune(cutoff)) cache = undefined;
      for (let i = retired.length - 1; i >= 0; i--) {
        const log = retired[i];
        if (log.prune(cutoff)) cache = undefined;
        if (!log.entries.length) {
          capacity.available += log.marks.length;
          retired.splice(i, 1);
          cache = undefined;
        }
      }
      pruned = now;
    }
    if (
      !cache ||
      cache.coverage.future ||
      cache.coverage.skipped !== skipped ||
      cache.coverage.limited !== limited
    )
      cache = combine(
        [...retired, ...Array.from(files.values(), (c) => c.log)],
        { files: active.size, retained: retired.length, limited, skipped, pending },
        now,
      );
    return cache;
  };
}
