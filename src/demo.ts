import type { Profile } from './types.js';
import { createProfiler } from './profile.js';

// Generate synthetic rollouts rather than hard-coding the chart. Each fixture
// passes through the same parsers, counters and recurrence detector as a file.
export function demoRows(name = 'loop') {
  if (!['loop', 'steady'].includes(name)) throw Error('Unknown demo.');
  const rows: { type: string; payload: Record<string, unknown> }[] = [];
  const emit = (value: (typeof rows)[number]) => rows.push(value);
  const item = (payload: Record<string, unknown>) => emit({ type: 'response_item', payload });
  emit({ type: 'event_msg', payload: { type: 'user_message' } });
  for (let i = 0; i < 48; i++) {
    const loop = name === 'loop' && i >= 12;
    const group = loop ? i % 4 : i;
    const size = 36 + ((group * 17) % 42);
    const lines = Array.from({ length: size }, (_, j) => {
      const tag = j < 4 ? 'common' : loop && j < size * 0.86 ? 'read-' + group : 'step-' + i;
      return 'Synthetic output fragment ' + tag + ' / row ' + j;
    });
    const input = 6900 + i * (loop ? 1120 : 480) + ((i * 1579) % 5100);
    const cached = Math.floor(input * ((loop ? 0.35 : 0.84) + ((i * 7) % 12) * 0.01));
    const output = 480 + ((i * 313) % 1080);
    emit({
      type: 'token_usage_record',
      payload: {
        response_id: 'demo' + i,
        usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output },
      },
    });
    const id = String(i);
    item({ type: 'function_call', name: loop || i % 5 ? 'exec_command' : 'apply_patch', call_id: id });
    item({ type: 'function_call_output', call_id: id, output: lines.join('\n') });
  }
  return rows;
}

export function demoProfile(name = 'loop'): Profile {
  if (name !== 'loop' && name !== 'steady') throw Error('Unknown demo.');
  const profiler = createProfiler();
  for (const row of demoRows(name)) profiler.push(JSON.stringify(row));
  return { ...profiler.finish(), demo: name };
}
