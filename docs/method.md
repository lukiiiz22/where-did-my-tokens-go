# How wdmtg counts

The same JavaScript parser and overlap detector run in the CLI and the offline viewer. Demos generate synthetic Codex-shaped events through that parser. No network requests or inference calls are needed.

## Usage observations

### Codex

- A top-level `token_usage_record` with valid `payload.usage` is a per-response observation. The first usable record switches the reader from legacy events to response records for the rest of the file. Repeated response IDs count once. Unidentified records remain distinct and are flagged.
- Earlier `event_msg` events with `payload.type = token_count` use adjacent differences of `info.total_token_usage`. Unchanged snapshots count zero. A decrease in any normalized category starts a new baseline and breaks a potential loop. That interval is omitted.
- If the first cumulative snapshot also includes `last_token_usage` bounded by it, only that latest amount counts. Otherwise the initial cumulative value is excluded to avoid charging the observed session for inherited history. A single cumulative snapshot without other evidence cannot establish a delta.
- When only the last usage is present, adjacent identical values are collapsed. Two genuine requests with identical counters could be conflated. A delta may span multiple requests. Mixed logs can undercount if response records stop halfway through or overcount if legacy twins precede their response records.
- Input is split into reported cache reads, cache writes if present, and the remaining fresh input. The parser assumes both cache fields are included in input. Invalid or negative observations are skipped. Reasoning is already included in output. No separate reasoning or total field is added.

References include the [Codex protocol definition](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs) and a [report of repeated usage snapshots](https://github.com/openai/codex/issues/14489).

### Claude Code

Assistant `message.usage` follows the [Claude input categories](https://platform.claude.com/docs/en/build-with-claude/prompt-caching). Sum fresh input, cache reads and cache creation, then add output. For repeated message IDs, the copy with the highest output replaces earlier values. Ties use the latest observation. Its position remains the first seen line. A request ID is a fallback only when a message ID is missing. Records without either identity remain distinct and are flagged.

Usage observations need non-negative safe integers for input and output. Missing cache categories default to zero. Provider fields, log availability and native accounting can change. These counters do not measure billing, active context size or remaining subscription quota.

## Repeated tool output

Codex function and custom tool outputs and Claude user tool-result blocks supply the text. Only supported text segments count. Each tool call ID contributes at most one accepted result. Tool names are restricted to a small fixed vocabulary. Images and empty results are skipped.

1. Retain up to the last 128 accepted results and 8 Mi UTF-16 units, removing earlier whole results first. An individual result over that size is skipped.
2. Split on line breaks, trim both ends, keep lines of at least 24 UTF-16 units, and deduplicate within each result. A line is repeated if an earlier result in this window contained it. The repeated fraction uses the sum of within-result set sizes as its denominator.
3. For sets A and B, the cell intensity follows Jaccard similarity, the size of the intersection divided by the size of the union. Empty pairs score zero. The muted diagonal marks self-comparisons. Selecting a usage observation highlights the nearest result by line distance and its earlier match with the most shared lines, preferring the latest tie.
4. For each lag from 1 to 12, require consecutive matches with at least five shared lines and similarity of at least 0.60. A run must cover at least six results and three full periods. The longest non-overlapping runs win, with shorter periods breaking ties. Recognized user prompts, compaction, malformed JSON, skipped results and counter resets break a run. The matrix still allows visual comparisons across boundaries.
5. The orange span covers usage records whose source rows fall between the first and last matched result rows, inclusive. Calls may be concurrent. Timing proximity does not establish attribution. A fixed test suite or repeated boilerplate can trigger a candidate.

For example, consider trimmed result sets of 10 lines and 8 lines with 7 shared. The cell score is 7 / 11. The second result's repeat fraction is 7 / 8. The two-result window has 7 / 18 repeats. None of these quantities are token counts.

## Display and limits

- Timeline bars show observations in file order. On dense traces, each bucket shows the highest total in that bucket. Use arrow keys for individual records. The flame graph shows the session, then observations sized by token count, then their token categories. It is an accounting hierarchy, not a reconstructed execution stack.
- The browser caps file size at 128 MiB. Both readers cap a row at 16 Mi UTF-16 units and the profile at 20,000 accepted usage observations. The CLI streams UTF-8 and keeps the recent tool window plus counters, IDs and markers. It does not automatically join split sessions or subagent files.
- A report contains fixed labels, numeric counters, row positions, compact markers and similarity counts. The browser does not save input files. Opening another file replaces the current local analysis. A saved report may still reveal behavior and frequency, so share only after review.
