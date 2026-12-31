import { minute, type Day } from './budget.js';
import { combine, UsageLog } from './usage-log.js';

export const demoMinutes = [5, 10, 15, 20, 25, 30, 35, 40, 41, 42, 43, 44, 45];

export function demoStart(day: Day) {
  return day === 'local' ? new Date(2026, 0, 14, 12).getTime() : Date.UTC(2026, 0, 14, 12);
}

// Two Codex sessions use the same total. The second finishes eight times
// faster. An earlier Claude Code run still counts toward the daily budget.
export function usageDemo(elapsed: number, mode: Day = 'rolling') {
  const start = demoStart(mode);
  const now = start + elapsed * minute;
  const capacity = { available: 1000 };
  const log = (i: number) => new UsageLog(String(i), {}, capacity);
  const claude = log(0),
    first = log(1),
    second = log(2);
  const push = (dest: UsageLog, t: number, row: unknown) => {
    if (t <= elapsed)
      dest.push(
        JSON.stringify({ ...(row as object), timestamp: new Date(start + t * minute).toISOString() }),
        now,
      );
  };
  push(claude, -120, {
    type: 'assistant',
    sessionId: 'sample',
    message: {
      id: 'sample',
      usage: {
        input_tokens: 8000,
        cache_read_input_tokens: 24000,
        cache_creation_input_tokens: 4000,
        output_tokens: 4000,
      },
    },
  });
  for (const [target, id, offset, duration, tokens] of [
    [first, 'slow', 0, 40, 2000],
    [second, 'fast', 40, 5, 16000],
  ] as const) {
    push(target, offset, { type: 'session_meta', payload: { id } });
    push(target, offset, { type: 'event_msg', payload: { type: 'task_started' } });
    for (let i = 0; i < duration; i++) {
      push(target, offset + i + 0.5, {
        type: 'token_usage_record',
        payload: {
          response_id: id + i,
          usage: {
            input_tokens: tokens * 0.9,
            cached_input_tokens: tokens * (id === 'slow' ? 0.7 : 0.85),
            output_tokens: tokens * 0.1,
          },
        },
      });
    }
    push(target, offset + duration, { type: 'event_msg', payload: { type: 'task_complete' } });
  }
  return {
    now,
    ...combine(
      elapsed > 40 ? [claude, first, second] : [claude, first],
      { files: elapsed > 40 ? 3 : 2, skipped: 0, limited: false, pending: 0, retained: 0 },
      now,
    ),
  };
}
