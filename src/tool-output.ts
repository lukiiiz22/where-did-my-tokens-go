import type { Tool } from './types.js';

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function parseObject(value: string) {
  if (value.trimStart()[0] !== '{') return;
  try {
    const parsed: unknown = JSON.parse(value);
    if (object(parsed)) return parsed;
  } catch {
    // Plain tool output can start with a literal brace.
  }
}

// A read can be a group of literal commands. Compare the complete call and
// result as one unit. Never evaluate a script, substitute variables or run it.
function literalCommand(input: unknown) {
  if (typeof input !== 'string') return object(input) ? (input.cmd ?? input.command) : undefined;
  const args = parseObject(input);
  if (args) return args.cmd ?? args.command;
  const source = input.trim();
  // Accept only a whole executor invocation. A command embedded in a larger
  // program does not establish that its output represents a single read.
  const prefix = /^(?:text\(\(?\s*)?(?:await\s+)?tools\.exec_command\(\s*\{\s*["']?cmd["']?\s*:\s*/;
  const helper = /^(?:await\s+)?eval\(load\(["'][\w.-]+["']\)\)\(\s*/;
  const start = prefix.exec(source) ?? helper.exec(source);
  if (!start) return source;
  const quote = source[start[0].length];
  if (!quote || !['"', "'", '`'].includes(quote)) return;
  const end = source.indexOf(quote, start[0].length + 1);
  if (end < 0) return;
  const tail = source.slice(end + 1);
  const suffix = helper.test(source)
    ? /^(?:\s*,\s*\d+){0,2}\s*\);?$/
    : /^(?:\s*,\s*(?:max_output_tokens|yield_time_ms)\s*:\s*\d+){0,2}\s*\}\s*\)(?:\)?\.output)?\)?;?$/;
  if (suffix.test(tail)) return source.slice(start[0].length + 1, end);
}

export function literalRead(input: unknown): boolean {
  if (typeof input === 'string' && input.length > 8192) return false;
  const command = literalCommand(input);
  if (typeof command !== 'string' || command.length > 8192 || /[&|<>`$()\\]/.test(command)) return false;
  const commands = command
    .split(/[;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return (
    commands.length > 0 &&
    commands.every((line) => {
      const read =
        /^(?:(?:cat|Get-Content)|(?:head|tail)(?:\s+-(?:n\s*)?\d+)?|sed\s+-n\s+['"]?\d+(?:,\d+)?p['"]?)\s+(?:--\s+)?(.+)$/.exec(
          line,
        );
      if (!read) return false;
      // Restrict operands to literal file names. Reject redirects, globs and options.
      return /^(?:[\w./@][\w./@+-]*|"[^"]+"|'[^']+')(?:[ \t]+(?:[\w./@][\w./@+-]*|"[^"]+"|'[^']+'))*$/.test(
        read[1],
      );
    })
  );
}

export type Outcome = 'failed' | 'ok' | 'unknown' | 'pending';
type Part = { text: string; outcome: Outcome };

function unwrap(text: string, executor: boolean): Part {
  const value = parseObject(text);
  if (value && typeof value.output === 'string') {
    const meta = object(value.metadata) ? value.metadata : undefined;
    // The outer executor can succeed while a nested command exits nonzero.
    // Printed JSON may itself contain an exit_code and output. Require
    // executor metadata for serialized results, unlike native status fields.
    const command =
      executor && (typeof value.wall_time_seconds === 'number' || typeof value.chunk_id === 'string');
    if (meta || command) {
      const code = command ? value.exit_code : meta?.exit_code;
      const known = executor && typeof code === 'number' && Number.isSafeInteger(code);
      return {
        text: value.output,
        outcome: known
          ? code === 0
            ? 'ok'
            : 'failed'
          : command && 'session_id' in value
            ? 'pending'
            : 'unknown',
      };
    }
  }
  const status =
    executor &&
    /^(?:Chunk ID: [^\n]+\n)?Wall time: [^\n]+\nProcess exited with code (-?\d+)(?:\r?\n|$)/.exec(
      text.slice(0, 512),
    );
  if (status)
    return {
      text: text.slice(status[0].length).replace(/^(?:Original token count: \d+\r?\n)?Output:\r?\n/, ''),
      outcome: Number(status[1]) === 0 ? 'ok' : 'failed',
    };
  return { text, outcome: 'unknown' };
}

const header =
  /^Script (completed|failed|running with cell ID [\w-]+)\r?\nWall time[: ]+\d+(?:\.\d+)? seconds?\r?\nOutput:\r?\n/;

export function extractOutput(body: unknown, tool: Tool, isError?: boolean) {
  const desktop = tool === 'Exec';
  const executor = desktop || tool === 'Shell';
  const chunks = Array.isArray(body) ? body : [body];
  const parts = chunks.map((v: unknown) =>
    typeof v === 'string'
      ? v
      : object(v) && typeof v.text === 'string'
        ? v.text
        : object(v) && typeof v.output === 'string'
          ? v.output
          : '',
  );
  const raw = parts.join('\n');
  let failed = isError === true,
    known = isError === false,
    pending = false,
    running = false;
  const results: string[] = [];
  for (const [i, part] of parts.entries()) {
    const chunk: unknown = chunks[i];
    if (executor && object(chunk)) {
      const code = object(chunk.metadata) ? chunk.metadata.exit_code : chunk.exit_code;
      if (typeof code === 'number' && Number.isSafeInteger(code)) {
        known = true;
        failed ||= code !== 0;
      }
    }
    const wrapper = desktop && i === 0 ? header.exec(part) : null;
    if (wrapper) {
      failed ||= wrapper[1] === 'failed';
      running = wrapper[1].startsWith('running');
    }
    if ((!executor && tool !== 'Tool') || isError !== undefined) {
      if (part) results.push(part);
      continue;
    }
    const parsed = unwrap(wrapper ? part.slice(wrapper[0].length) : part, executor);
    failed ||= parsed.outcome === 'failed';
    pending ||= parsed.outcome === 'pending';
    known ||= parsed.outcome === 'ok';
    if (parsed.text) results.push(parsed.text);
  }
  const outcome: Outcome = running
    ? 'pending'
    : failed
      ? 'failed'
      : pending
        ? 'pending'
        : known
          ? 'ok'
          : 'unknown';
  const text = results.join('\n');
  // Keep the measured Desktop result size even when removing transport metadata for comparisons.
  return {
    text: text.trim() ? text : '',
    outcome,
    size: desktop ? raw.length : text.length,
    received: !!raw.trim() || (executor && known),
  };
}
