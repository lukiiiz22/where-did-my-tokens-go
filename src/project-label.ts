export function projectLabel(cwd: string) {
  const last = cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  return (
    last
      .replace(/[^\p{L}\p{N}_. -]/gu, '_')
      .slice(0, 40)
      .trim() || '—'
  );
}
