import { type FileHandle } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { regularFile, hasCode } from './files.js';
import { createProfiler } from './profile.js';
import { limits } from './metrics.js';
import { demoRows } from './demo.js';
import { describeDiagnostic } from './diagnostics.js';
import type { Observation } from './types.js';

export type Reading = {
  reason: 'start' | 'append' | 'reset';
  state: Observation;
};

async function readAt(handle: FileHandle, offset: number, bytes: number) {
  const buf = Buffer.alloc(bytes);
  const result = await handle.read(buf, 0, bytes, offset);
  return buf.subarray(0, result.bytesRead);
}

// Keep incomplete UTF-8 and incomplete rows across polls, including the initial read.
export function follow(path: string) {
  if (/\.zst$/i.test(path)) throw Error('Watch a plain JSONL file. Open compressed archives as a report.');
  let identity = '',
    offset = 0,
    head: Uint8Array = new Uint8Array(),
    anchor: Uint8Array = new Uint8Array(),
    partial = '';
  let profiler = createProfiler(),
    decoder = new TextDecoder('utf-8', { fatal: true });
  return async (signal?: AbortSignal): Promise<Reading | undefined> => {
    const { handle, stat } = await regularFile(path);
    try {
      const file = stat.dev + '/' + stat.ino;
      const initial = !identity;
      const changed =
        file !== identity ||
        stat.size < offset ||
        (head.length > 0 && !(await readAt(handle, 0, head.length)).equals(head)) ||
        (anchor.length > 0 && !(await readAt(handle, offset - anchor.length, anchor.length)).equals(anchor));
      if (changed) {
        profiler = createProfiler();
        decoder = new TextDecoder('utf-8', { fatal: true });
        offset = 0;
        partial = '';
        anchor = head = new Uint8Array();
      }
      identity = file;

      if (offset === 0 && stat.size >= 4) {
        const prefix = await readAt(handle, 0, 4);
        if (prefix.length < 4) return;
        const word = prefix.readUInt32LE(0);
        if (word === 0xfd2fb528 || word >>> 4 === 0x184d2a5)
          throw Error('Watch a plain JSONL file. Open compressed archives as a report.');
      }
      let complete = false;
      while (offset < stat.size && !signal?.aborted && (offset > 0 || stat.size >= 4)) {
        const bytes = await readAt(handle, offset, Math.min(65536, stat.size - offset));
        if (!bytes.length) break;
        const lines = (partial + decoder.decode(bytes, { stream: true })).split('\n');
        partial = lines.pop()!;
        if (partial.length > limits.lineChars) throw Error('A JSONL row exceeds 16 Mi characters.');
        for (const row of lines) {
          profiler.push(row);
          complete = true;
        }
        if (head.length < 128) head = Buffer.concat([head, bytes.subarray(0, 128 - head.length)]);
        offset += bytes.length;
        anchor = Buffer.concat([anchor, bytes.subarray(-128)]).subarray(-128);
      }
      if (signal?.aborted || (!changed && !complete)) return;
      return { reason: initial ? 'start' : changed ? 'reset' : 'append', state: profiler.observe() };
    } finally {
      await handle.close();
    }
  };
}

export type Notice = { kind: string; firstLine: number; lastLine: number; message: string };
export function notifier() {
  let lastLine = 0;
  // Only keep identities for findings still visible in the bounded summary.
  let delivered = new Set<string>();
  return ({ state: s, reason }: Reading) => {
    const baseline = reason !== 'append';
    if (baseline) {
      delivered.clear();
      lastLine = 0;
    }
    const next = new Set<string>();
    const alerts: Notice[] = [];
    const emit = (notice: Notice, active: boolean) => {
      const id = notice.kind + '/' + notice.firstLine;
      next.add(id);
      if (!delivered.has(id) && notice.lastLine > lastLine && (!baseline || active)) alerts.push(notice);
    };
    for (const d of s.diagnostics) {
      if (d.kind === 'retry' || d.kind === 'compaction') {
        emit(
          { kind: d.kind, firstLine: d.firstLine, lastLine: d.lastLine, message: describeDiagnostic(d) },
          d.lastLine === s.lastResult && d.lastLine > s.lastBoundary,
        );
      }
    }
    for (const run of s.scan.findings) {
      if (run.kind !== 'cycle') continue;
      if (
        s.diagnostics.some(
          (d) => d.kind === 'retry' && d.firstLine <= run.lastLine && d.lastLine >= run.firstLine,
        )
      )
        continue;
      emit(
        {
          kind: 'cycle',
          firstLine: run.firstLine,
          lastLine: run.lastLine,
          message:
            'Possible loop · period ' +
            run.period +
            ' · compare JSONL lines ' +
            run.firstLine +
            ' and ' +
            run.matchLine +
            '. Check for progress.',
        },
        run.end === s.scan.count - 1 && run.lastLine > s.lastBoundary,
      );
    }
    delivered = next;
    lastLine = s.line;
    return alerts;
  };
}

export async function* readings(
  path: string | undefined,
  interval: number,
  signal: AbortSignal,
): AsyncGenerator<Reading | 'waiting'> {
  if (path === undefined) {
    const profiler = createProfiler();
    const rows = demoRows();
    let start = true;
    for (const row of rows) {
      if (signal.aborted) return;
      profiler.push(JSON.stringify(row));
      if (row.payload.type === 'function_call_output') {
        yield { reason: start ? 'start' : 'append', state: profiler.observe() };
        start = false;
        await delay(interval, undefined, { signal });
      }
    }
    return;
  }
  const poll = follow(path);
  let waiting = false,
    opened = false;
  while (!signal.aborted) {
    try {
      const reading = await poll(signal);
      opened = true;
      if (reading) yield reading;
      waiting = false;
    } catch (error) {
      if (!opened || !hasCode(error, 'ENOENT')) throw error;
      if (!waiting) yield 'waiting';
      waiting = true;
    }
    await delay(interval, undefined, { signal });
  }
}
