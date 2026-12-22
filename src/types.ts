// Values derived from transcript strings must use fixed labels before export.
export type Provider = 'Codex' | 'Claude Code';
export type Tool = 'Shell' | 'Exec' | 'Edit' | 'Read' | 'Write' | 'Search' | 'Web' | 'Agent' | 'Tool';
export type Mark = { kind: 'reset' | 'prompt' | 'compact'; line: number };
export type Counters = { fresh: number; read: number; write: number; out: number };
export type Usage = Counters & { line: number; kind: 'response' | 'message' | 'last' | 'delta' };
export type Totals = Counters & { input: number; total: number };
export type Sources = { selected: 'responses' | 'snapshots'; responses: Totals; snapshots: Totals };
export type Quality = {
  malformed: number;
  invalidUsage: number;
  duplicateUsage: number;
  suppressed: number;
  resets: number;
  noId: number;
  skippedResults: number;
  duplicateResults: number;
  omittedBaseline: number;
};
export type Result = { line: number; segment: number; tool: Tool; text: string; issuedAfter?: number };
export type Step = Omit<Result, 'text' | 'issuedAfter'> & {
  size: number;
  repeat: number;
  closest: number | null;
};
export type Pair = { i: number; j: number; shared: number };
export type Loop = { start: number; end: number; period: number; score: number };
export type Severity = 'info' | 'review' | 'alert';
export type Finding = Loop & {
  level: Severity;
  kind: 'short' | 'cycle' | 'progress' | 'batch';
  firstLine: number;
  matchLine: number;
  lastLine: number;
  firstPair: { from: Tool; to: Tool; shared: number; onlyFirst: number; onlySecond: number };
};
export type Scan = { count: number; findings: Finding[]; limited: number; truncated: boolean };
export type Matrix = {
  steps: Step[];
  common: number[][];
  lines: number;
  repeated: number;
  pairs: Pair[];
  offset: number;
  loops: Loop[];
};
export type Profile = {
  version: 2;
  diagnostics: (Diagnostic & { level: Severity })[];
  coverage: Coverage;
  demo?: 'steady' | 'loop';
  scan: Scan;
  sources: Sources | null;
  provider: Provider;
  quality: Quality;
  events: Usage[];
  marks: Mark[];
  totals: Totals;
  matrix: Matrix;
};

// Values are counts, lengths or rounded percentages, never raw arguments.
export type Diagnostic = {
  firstLine: number;
  lastLine: number;
} & (
  | { kind: 'retry' | 'reread' | 'compaction'; count: number }
  | { kind: 'large'; chars: number }
  | { kind: 'growth' | 'cache'; before: number; after: number; phase?: 'startup' | 'recovery' }
);
export type Observation = {
  provider: Provider | undefined;
  line: number;
  scan: Scan;
  totals: Totals;
  observed: number;
  lastResult: number;
  lastBoundary: number;
  sources: Sources | null;
  quality: Quality;
  diagnostics: (Diagnostic & { level: Severity })[];
  coverage: Coverage;
};

export type Check = {
  kind: Diagnostic['kind'] | 'cycle';
  status: 'ran' | 'partial' | 'skipped';
  checked: number;
  reason?:
    | 'results'
    | 'incomplete'
    | 'status'
    | 'literal'
    | 'reads'
    | 'compactions'
    | 'identity'
    | 'windows'
    | 'mixed'
    | 'deltas'
    | 'usage';
};
export type ToolEvidence = {
  desktop: number;
  arrays: number;
  failures: number;
  known: number;
  reads: number;
  unclassified: number;
  comparable: number;
  empty: number;
};
export type Coverage = {
  checks: Check[];
  tools: ToolEvidence;
  usageSource: 'responses' | 'snapshots' | 'none';
};
