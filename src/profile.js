import { limits, compareResults, findLoops, sumUsage } from './metrics.js';

const valid = (value) => Number.isSafeInteger(value) && value >= 0;
const fields = ['fresh', 'read', 'write', 'out'];
const usableId = (id) => typeof id === 'string' && id.length > 0;
const toolTypes = new Map([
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

function counters(u, claude = false) {
  if (!u || !valid(u.input_tokens) || !valid(u.output_tokens)) return null;
  const read = (claude ? u.cache_read_input_tokens : u.cached_input_tokens) ?? 0;
  const write = (claude ? u.cache_creation_input_tokens : u.cache_write_input_tokens) ?? 0;
  const fresh = claude ? u.input_tokens : u.input_tokens - read - write;
  const out = u.output_tokens; // reasoning is already part of output
  if (![read, write, fresh, read + write + fresh + out].every(valid)) return null;
  return { fresh, read, write, out };
}

function extractText(body) {
  if (typeof body === 'string' && body.trimStart().startsWith('{')) {
    try {
      const value = JSON.parse(body);
      if (value?.metadata && typeof value.output === 'string') return value.output;
    } catch {
      /* Shell output may begin with a literal brace. */
    }
  }
  if (Array.isArray(body)) {
    return body
      .map((v) => (typeof v === 'string' ? v : typeof v?.text === 'string' ? v.text : ''))
      .join('\n');
  }
  return typeof body === 'string' ? body : '';
}

export function createProfiler() {
  const events = [];
  const results = [];
  const marks = [];
  const responseIds = new Map(),
    tools = new Map(),
    completed = new Set();
  let provider,
    session,
    line = 0,
    segment = 0,
    retained = 0,
    resultCount = 0;
  let last = null,
    useRecords = false,
    lastOnly = null;
  const quality = {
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

  function identify(name, id) {
    if ((provider && name !== provider) || (session && usableId(id) && session !== id)) {
      throw Error('Mixed sessions detected. Open one transcript at a time.');
    }
    provider = name;
    if (usableId(id)) session = id;
  }

  function boundary(kind) {
    marks.push({ kind, line });
    segment++;
  }

  function record(usage, kind, id) {
    if (!usage) {
      quality.invalidUsage++;
      return;
    }
    if (id && responseIds.has(id)) {
      quality.duplicateUsage++;
      const prior = responseIds.get(id);
      // Claude may stream multiple copies of a message. Keep the most
      // complete update, never sum intermediate estimates for the same ID.
      if (kind === 'message' && usage.out >= prior.out) Object.assign(prior, usage);
      return;
    }
    if (events.length >= limits.records)
      throw Error('More than 20,000 usage records. Use a shorter transcript.');
    const event = { line, kind, ...usage };
    events.push(event);
    if (id) responseIds.set(id, event);
  }

  function legacy(info) {
    if (!info) return; // empty rate limit ping
    if (useRecords) {
      quality.suppressed++;
      return;
    }
    const total = counters(info.total_token_usage);
    const recent = counters(info.last_token_usage);
    if (!total) {
      if (!recent) {
        quality.invalidUsage++;
        return;
      }
      if (lastOnly && fields.every((k) => recent[k] === lastOnly[k])) {
        quality.duplicateUsage++;
        return;
      }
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
    const delta = Object.fromEntries(fields.map((k) => [k, total[k] - previous[k]]));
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

  function toolStart(id, name) {
    if (usableId(id)) tools.set(id, toolTypes.get(name) ?? 'Tool');
  }

  function toolEnd(id, body) {
    if (usableId(id) && completed.has(id)) {
      quality.duplicateResults++;
      return;
    }
    const text = extractText(body);
    if (!text.trim() || text.length > limits.retainedChars) {
      quality.skippedResults++;
      segment++;
      return;
    }
    if (usableId(id)) completed.add(id);
    resultCount++;
    retained += text.length;
    results.push({ text, line, tool: tools.get(id) ?? 'Tool', segment });
    tools.delete(id);
    while (results.length > limits.results || retained > limits.retainedChars) {
      retained -= results.shift().text.length;
    }
  }

  function ingest(row) {
    if (!row || typeof row !== 'object') {
      quality.malformed++;
      return;
    }
    const p = row.payload;
    if (row.type === 'session_meta') identify('Codex', p?.id);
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
      useRecords = true;
      if (!usableId(p.response_id)) quality.noId++;
      record(u, 'response', usableId(p.response_id) ? p.response_id : null);
    }
    if (row.type === 'event_msg' && p) {
      identify('Codex');
      if (p.type === 'token_count') legacy(p.info);
      if (p.type === 'user_message') boundary('prompt');
    }
    if (row.type === 'response_item' && p) {
      identify('Codex');
      if (['function_call', 'custom_tool_call'].includes(p.type)) toolStart(p.call_id, p.name);
      if (['function_call_output', 'custom_tool_call_output'].includes(p.type)) toolEnd(p.call_id, p.output);
    }
    if (row.type === 'system' && row.subtype === 'compact_boundary') {
      identify('Claude Code', row.sessionId);
      boundary('compact');
    }
    if ((row.type === 'assistant' || row.type === 'user') && row.message) {
      identify('Claude Code', row.sessionId);
      const { usage, content, id } = row.message;
      if (row.type === 'assistant' && usage) {
        const key = usableId(id) ? id : usableId(row.requestId) ? row.requestId : null;
        if (!key) quality.noId++;
        record(counters(usage, true), 'message', key);
      }
      const blocks = Array.isArray(content) ? content : [];
      if (row.type === 'user' && !blocks.some((v) => v?.type === 'tool_result')) boundary('prompt');
      for (const block of blocks) {
        if (block?.type === 'tool_use') toolStart(block.id, block.name);
        if (block?.type === 'tool_result') toolEnd(block.tool_use_id, block.content);
      }
    }
  }

  function push(text) {
    line++;
    if (text.length > limits.lineChars) throw Error('A JSONL row exceeds 16 Mi characters.');
    if (!text.trim()) return;
    let row;
    try {
      row = JSON.parse(text.trim());
    } catch {
      quality.malformed++;
      segment++;
      return;
    }
    ingest(row);
  }

  function finish() {
    if (!events.length && !results.length)
      throw Error('No supported token usage or text tool results in this file.');
    const matrix = compareResults(results);
    return {
      version: 1,
      provider,
      quality,
      events,
      marks,
      totals: sumUsage(events),
      matrix: { ...matrix, offset: resultCount - results.length, loops: findLoops(matrix) },
    };
  }
  return { push, finish };
}

// Both CLI and browser use this single streaming path. The limit applies to
// a logical line, independent of the byte boundaries of the UTF-8 stream.
export async function readProfile(chunks) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const profiler = createProfiler();
  let rest = '';
  for await (const chunk of chunks) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
    rest = lines.pop();
    if (rest.length > limits.lineChars) throw Error('A JSONL row exceeds 16 Mi characters.');
    for (const line of lines) profiler.push(line);
  }
  rest += decoder.decode();
  if (rest) profiler.push(rest);
  return profiler.finish();
}
