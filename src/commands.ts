// The CLI and the static site offer the same commands. Keep them independent
// of the user's environment so a demo never needs to look for local logs.
const watch = 'npx where-did-my-tokens-go watch';

export const demoCommand = { id: 'demo', label: 'Demo', command: watch + ' --demo' };
export const sessionCommands = [
  { id: 'codex', label: 'Codex', command: watch + ' --latest --provider codex' },
  { id: 'claude', label: 'Claude Code', command: watch + ' --latest --provider claude' },
] as const;
