import type { Usage, Quality, Sources } from './types.js';
import { sumUsage } from './metrics.js';

const categories = ['fresh', 'read', 'write', 'out'] as const;

// The two Codex streams can overlap without a common identifier. Preserve
// both subtotals and select one intact timeline. Never add them by arrival
// order or claim that two equal amounts identify the same request.
export function selectUsage(
  responses: Usage[],
  snapshots: Usage[],
  quality: Quality,
  hasStandaloneSnapshots: boolean,
): { events: Usage[]; sources: Sources | null } {
  if (!responses.length || !snapshots.length) {
    return { events: responses.length ? responses : snapshots, sources: null };
  }
  const primary = sumUsage(responses),
    secondary = sumUsage(snapshots);
  const preferSnapshots =
    !hasStandaloneSnapshots &&
    !quality.resets &&
    !quality.omittedBaseline &&
    snapshots.some((e) => e.kind === 'delta') &&
    secondary.total > primary.total &&
    categories.every((key) => secondary[key] >= primary[key]);
  const selected = preferSnapshots ? 'snapshots' : 'responses';
  if (!preferSnapshots) quality.suppressed = snapshots.length;
  return {
    events: preferSnapshots ? snapshots : responses,
    sources: { selected, responses: primary, snapshots: secondary },
  };
}
