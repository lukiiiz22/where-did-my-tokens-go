import { createDiagnostics, usageDiagnostics, callKey } from './diagnostics.js';
import type { Observation } from './types.js';
import type { Usage, Result, Counters, Mark, Profile, Quality, Provider, Tool } from './types.js';

import { limits, compareResults, sumUsage } from './metrics.js';
import { createScanner } from './scan.js';
import { Decompress } from './vendor/fzstd.js';
import { selectUsage } from './accounting.js';

type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const valid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const fields = ['fresh', 'read', 'write', 'out'] as const;
const usableId = (id: unknown): id is string => typeof id === 'string' && id.length > 0;
const toolTypes = new Map<string, Tool>([
  ['exec_command', 'Shell'],
  ['shell', 'Shell'],
  ['shell_command', 'Shell'],
  ['Bash', 'Shell'],
  ['write_stdin', 'Shell'],
  ['apply_patch', 'Edit'],
  ['Read', 'Read'],
  ['Edit', 'Edit'],
  ['Write', 'Write'],
  ['MultiEdit', 'Edit'],
  ['Grep', 'Search'],
  ['Glob', 'Search'],
  ['WebSearch', 'Web'],
  ['WebFetch', 'Web'],
  ['Agent', 'Agent'],
  ['Task', 'Agent'],
]);

function counters(u: unknown, claude = false): Counters | null {
  if (!object(u) || !valid(u.input_tokens) || !valid(u.output_tokens)) return null;
  const read = (claude ? u.cache_read_input_tokens : u.cached_input_tokens) ?? 0;
  const write = (claude ? u.cache_creation_input_tokens : u.cache_write_input_tokens) ?? 0;
  if (!valid(read) || !valid(write)) return null;
  const fresh = claude ? u.input_tokens : u.input_tokens - read - write;
  const out = u.output_tokens; // reasoning is already part of output
  if (![read, write, fresh, read + write + fresh + out].every(valid)) return null;
  return { fresh, read, write, out };
}

function extractText(body: unknown, shell: boolean) {
  if (typeof body === 'string' && body.trimStart().startsWith('{')) {
    try {
      const value: unknown = JSON.parse(body);
      if (shell && object(value) && object(value.metadata) && typeof value.output === 'string') {
        const exit = value.metadata.exit_code;
        return {
          text: value.output,
          failed: typeof exit === 'number' && Number.isInteger(exit) && exit !== 0,
        };
      }
      if (object(value) && value.metadata && typeof value.output === 'string')
        return { text: value.output, failed: false };
    } catch {
      /* Shell output may begin with a literal brace. */
    }
  }
  if (Array.isArray(body)) {
    return {
      failed: false,
      text: body
        .map((v: unknown) =>
          typeof v === 'string' ? v : object(v) && typeof v.text === 'string' ? v.text : '',
        )
        .join('\n'),
    };
  }
  const text = typeof body === 'string' ? body : '';
  const status =
    shell &&
    /^(?:Chunk ID: [^\n]+\n)?Wall time: [^\n]+\nProcess exited with code (-?\d+)(?:\r?\n|$)/.exec(
      text.slice(0, 512),
    );
  return { text, failed: !!status && Number(status[1]) !== 0 };
}

export function createProfiler(onProject?: (cwd: string) => void, onProvider?: (name: Provider) => void) {
  const responses: Usage[] = [],
    snapshots: Usage[] = [];
  const scanner = createScanner();
  const checks = createDiagnostics();
  const results: Result[] = [];
  const marks: Mark[] = [];
  const pendingKeys = new Map<string, string>();
  const responseIds = new Map<string, Usage>(),
    tools = new Map<string, { tool: Tool; issuedAfter: number }>(),
    completed = new Set<string>();
  let provider: Provider | undefined,
    session: string | undefined,
    line = 0,
    segment = 0,
    retained = 0,
    resultCount = 0;
  let last: Counters | null = null,
    lastOnly: Counters | null = null,
    hasStandaloneSnapshots = false;
  const quality: Quality = {
    malformed: 0,
    invalidUsage: 0,
    duplicateUsage: 0,
    suppressed: 0,
    resets: 0,
    noId: 0,
    skippedResults: 0,
    duplicateResults: 0,
    omittedBaseline: 0,
  };

  function identify(name: Provider, id?: unknown) {
    if ((provider && name !== provider) || (session && usableId(id) && session !== id)) {
      throw Error('Mixed sessions detected. Open one transcript at a time.');
    }
    if (!provider) onProvider?.(name);
    provider = name;
    if (usableId(id)) session = id;
  }

  function boundary(kind: Mark['kind']) {
    marks.push({ kind, line });
    checks.boundary(kind);
    segment++;
  }

  function record(usage: Counters | null, kind: Usage['kind'], id?: string | null) {
    if (!usage) {
      quality.invalidUsage++;
      return;
    }
    if (id && responseIds.has(id)) {
      quality.duplicateUsage++;
      const prior = responseIds.get(id)!;
      // Claude may stream multiple copies of a message. Keep the most
      // complete update, never sum intermediate estimates for the same ID.
      if (kind === 'message' && usage.out >= prior.out) Object.assign(prior, usage);
      return;
    }
    const events = kind === 'delta' || kind === 'last' ? snapshots : responses;
    if (events.length >= limits.records)
      throw Error('More than 20,000 usage records. Use a shorter transcript.');
    const event = { line, kind, ...usage };
    events.push(event);
    if (id) responseIds.set(id, event);
  }

  function legacy(info: unknown) {
    if (!info) return; // empty rate limit ping
    if (!object(info)) {
      quality.invalidUsage++;
      return;
    }
    const total = counters(info.total_token_usage);
    const recent = counters(info.last_token_usage);
    if (!total) {
      if (!recent) {
        quality.invalidUsage++;
        return;
      }
      if (lastOnly && fields.every((k) => recent[k] === lastOnly?.[k])) {
        quality.duplicateUsage++;
        return;
      }
      hasStandaloneSnapshots = true;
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
      if (recent && fields.every((k) => recent[k] <= total[k])) record(recent, 'last');
      else if (fields.some((k) => total[k] > 0)) quality.omittedBaseline++;
      return;
    }
    const delta: Counters = { ...total };
    for (const k of fields) delta[k] -= previous[k];
    if (fields.some((k) => delta[k] < 0)) {
      quality.resets++;
      boundary('reset');
      return;
    }
    if (fields.every((k) => delta[k] === 0)) {
      quality.duplicateUsage++;
      return;
    }
    record(delta, 'delta');
  }

  function toolStart(id: unknown, name: unknown, input: unknown) {
    if (usableId(id) && !tools.has(id) && !completed.has(id)) {
      const key = callKey(name, input);
      if (key) {
        pendingKeys.set(id, key);
        if (pendingKeys.size > 128) pendingKeys.delete(pendingKeys.keys().next().value!);
      }
      tools.set(id, {
        tool: typeof name === 'string' ? (toolTypes.get(name) ?? 'Tool') : 'Tool',
        issuedAfter: resultCount,
      });
    }
  }

  function toolEnd(id: unknown, body: unknown, isError = false) {
    if (usableId(id) && completed.has(id)) {
      quality.duplicateResults++;
      return;
    }
    const call = usableId(id) ? tools.get(id) : undefined;
    const key = usableId(id) ? pendingKeys.get(id) : undefined;
    if (usableId(id)) pendingKeys.delete(id);
    const { text, failed } = extractText(body, call?.tool === 'Shell');
    if (!text.trim() || text.length > limits.retainedChars) {
      quality.skippedResults++;
      checks.boundary();
      segment++;
      return;
    }
    if (usableId(id)) completed.add(id);
    resultCount++;
    retained += text.length;
    const result: Result = {
      text,
      line,
      tool: call?.tool ?? 'Tool',
      segment,
      issuedAfter: call?.issuedAfter,
    };
    scanner.push(result);
    checks.push(result, resultCount - 1, key, failed || isError);
    results.push(result);
    if (usableId(id)) tools.delete(id);
    while (results.length > limits.results || retained > limits.retainedChars) {
      retained -= results.shift()!.text.length;
    }
  }

  function ingest(row: unknown) {
    if (!object(row)) {
      quality.malformed++;
      checks.boundary();
      segment++;
      return;
    }
    const p = object(row.payload) ? row.payload : undefined;
    if (row.type === 'session_meta') identify('Codex', p?.id);
    if (onProject) {
      const cwd = row.type === 'session_meta' || row.type === 'turn_context' ? p?.cwd : row.cwd;
      if (typeof cwd === 'string' && cwd) {
        onProject(cwd);
        onProject = undefined;
      }
    }
    if (row.type === 'compacted') {
      identify('Codex');
      boundary('compact');
    }
    if (row.type === 'token_usage_record') {
      identify('Codex');
      const u = counters(p?.usage);
      if (!u) {
        quality.invalidUsage++;
        return;
      }
      if (!usableId(p?.response_id)) quality.noId++;
      record(u, 'response', usableId(p?.response_id) ? p.response_id : null);
    }
    if (row.type === 'event_msg' && p) {
      identify('Codex');
      if (p.type === 'token_count') legacy(p.info);
      if (p.type === 'user_message') boundary('prompt');
    }
    if (row.type === 'response_item' && p) {
      identify('Codex');
      if (p.type === 'function_call' || p.type === 'custom_tool_call')
        toolStart(p.call_id, p.name, p.arguments ?? p.input);
      if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output')
        toolEnd(p.call_id, p.output);
    }
    if (row.type === 'system' && row.subtype === 'compact_boundary') {
      identify('Claude Code', row.sessionId);
      boundary('compact');
    }
    if ((row.type === 'assistant' || row.type === 'user') && object(row.message)) {
      identify('Claude Code', row.sessionId);
      const { usage, content, id } = row.message;
      if (row.type === 'assistant' && usage) {
        const key = usableId(id) ? id : usableId(row.requestId) ? row.requestId : null;
        if (!key) quality.noId++;
        record(counters(usage, true), 'message', key);
      }
      const blocks: Fields[] = Array.isArray(content) ? content.filter(object) : [];
      if (row.type === 'user' && !blocks.some((v) => v?.type === 'tool_result')) boundary('prompt');
      for (const block of blocks) {
        if (block?.type === 'tool_use') toolStart(block.id, block.name, block.input);
        if (block?.type === 'tool_result') toolEnd(block.tool_use_id, block.content, block.is_error === true);
      }
    }
  }

  function push(text: string) {
    line++;
    if (text.length > limits.lineChars) throw Error('A JSONL row exceeds 16 Mi characters.');
    if (!text.trim()) return;
    let row: unknown;
    try {
      row = JSON.parse(text.trim());
    } catch {
      quality.malformed++;
      checks.boundary();
      segment++;
      return;
    }
    ingest(row);
  }

  function state() {
    const snapshotQuality = { ...quality };
    const { events, sources } = selectUsage(responses, snapshots, snapshotQuality, hasStandaloneSnapshots);
    const diagnostics = checks.entries();
    if (!sources) diagnostics.push(...usageDiagnostics(events, marks));
    diagnostics.sort((a, b) => b.lastLine - a.lastLine);
    return {
      quality: snapshotQuality,
      events,
      sources,
      diagnostics,
      totals: sumUsage(events),
      scan: scanner.finish(),
    };
  }

  // Do not build the quadratic display matrix on every poll.
  function observe(): Observation {
    const { events, ...data } = state();
    return {
      ...data,
      provider,
      line,
      observed: events.length,
      lastResult: results.at(-1)?.line ?? 0,
      lastBoundary: marks.at(-1)?.line ?? 0,
    };
  }

  function finish(): Profile {
    const data = state();
    const { events, scan } = data;
    if (!provider || (!events.length && !results.length))
      throw Error('No supported token usage or text tool results in this file.');
    const matrix = compareResults(results);
    const offset = resultCount - results.length;
    const loops = scan.findings
      .filter((run) => run.kind === 'cycle' && run.start >= offset)
      .map(({ start, end, period, score }) => ({ start: start - offset, end: end - offset, period, score }));
    return {
      version: 2,
      ...data,
      provider,
      marks,
      matrix: { ...matrix, offset, loops },
    };
  }
  return { push, finish, observe };
}

// Detect Zstandard by its frame signature so stdin and files behave alike.
// Handle the first four bytes independently of input chunk boundaries.
type Stream = Iterable<Uint8Array> | AsyncIterable<Uint8Array>;
type ReadOptions = {
  maxBytes?: number;
  onProject?: (cwd: string) => void;
  onProvider?: (name: Provider) => void;
};

export async function readProfile(chunks: Stream, options?: ReadOptions) {
  return (await parseStream(chunks, options)).finish();
}

export async function readObservation(chunks: Stream, options?: ReadOptions) {
  return (await parseStream(chunks, options)).observe();
}

async function parseStream(chunks: Stream, { maxBytes = Infinity, onProject, onProvider }: ReadOptions = {}) {
  const profiler = createProfiler(onProject, onProvider);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let rest = '',
    size = 0;
  function accept(bytes: Uint8Array) {
    size += bytes.length;
    if (size > maxBytes) throw Error('large');
    const rows = (rest + decoder.decode(bytes, { stream: true })).split('\n');
    rest = rows.pop()!;
    if (rest.length > limits.lineChars) throw Error('A JSONL row exceeds 16 Mi characters.');
    for (const row of rows) profiler.push(row);
  }
  const header = new Uint8Array(4);
  let filled = 0,
    unpack: Decompress | undefined;
  function feed(chunk: Uint8Array, final = false) {
    if (!unpack) return accept(chunk);
    try {
      unpack.push(chunk, final);
    } catch (error) {
      if ((object(error) && typeof error.code === 'number') || error instanceof RangeError)
        throw Error('Invalid or unsupported Zstandard stream. Use zstd -dc and pipe to wdmtg -.');
      throw error;
    }
  }
  for await (const chunk of chunks) {
    if (filled < header.length) {
      const used = Math.min(header.length - filled, chunk.length);
      header.set(chunk.subarray(0, used), filled);
      filled += used;
      if (filled < 4) continue;
      const signature = new DataView(header.buffer).getUint32(0, true);
      if (signature === 0xfd2fb528 || signature >>> 4 === 0x184d2a5) unpack = new Decompress(accept);
      feed(header);
      feed(chunk.subarray(used));
    } else feed(chunk);
  }
  if (filled < 4) accept(header.subarray(0, filled));
  if (unpack) feed(new Uint8Array(), true);
  rest += decoder.decode();
  if (rest) profiler.push(rest);
  return profiler;
}
