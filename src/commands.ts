// The CLI and the static site offer the same commands. Keep them independent
// of the user's environment so a demo never needs to look for local logs.
const watch = 'npx where-did-my-tokens-go watch';

export const demoCommand = { id: 'demo', label: 'Demo', command: watch + ' --demo' };
export const sessionCommands = [
  { id: 'codex', label: 'Codex', command: watch + ' --latest --provider codex' },
  { id: 'claude', label: 'Claude Code', command: watch + ' --latest --provider claude' },
] as const;

export function demoLimits(basis: 'total' | 'fresh') {
  return basis === 'total' ? { hourly: 150000, daily: 200000 } : { hourly: 30000, daily: 40000 };
}

export function tokenLimit(value: string | undefined) {
  if (value === undefined) return undefined;
  const m = /^(\d+)(?:\.(\d{1,3}))?([kmb]?)$/i.exec(value);
  if (!m) throw Error('Choose a positive token budget, such as 250000, 250k or 1.5m.');
  const units: { [name: string]: number } = { '': 1, k: 1000, m: 1000000, b: 1000000000 };
  const factor = units[m[3].toLowerCase()];
  const n = Number(m[1]) * factor + Number((m[2] ?? '').padEnd(3, '0')) * (factor / 1000);
  if (!Number.isSafeInteger(n) || n < 1) throw Error('The budget must be a positive whole number of tokens.');
  return n;
}

// Validate before assembling any command. A value from a web input must
// never turn into a shell argument other than a positive integer.
export function budgetCommands(basis: 'total' | 'fresh', hourly?: string, daily?: string) {
  const flag = basis === 'fresh' ? ' --basis fresh' : '';
  const h = tokenLimit(hourly),
    d = tokenLimit(daily);
  return {
    sample: watch + ' --all --demo' + flag,
    live: watch + ' --all' + flag + (h ? ' --hourly ' + h : '') + (d ? ' --daily ' + d : ''),
  };
}
