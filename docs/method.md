# How wdmtg counts

Single-session CLI reports and the offline viewer share the same TypeScript parser and overlap detector. The cross-session monitor shares their token normalization and decodes time-stamped records separately. Demos use synthetic data. No network requests or inference calls are needed.

## Usage observations

### Codex

- A top-level `token_usage_record` with valid `payload.usage` is a per-response observation. Repeated response IDs count once. Unidentified records remain distinct and are flagged.
- Legacy `event_msg` events with `payload.type = token_count` use adjacent differences of `info.total_token_usage`. Unchanged snapshots count zero. A decrease in any normalized category starts a new baseline and breaks a potential loop. That interval is omitted.
- If the first cumulative snapshot also includes `last_token_usage` bounded by it, only that latest amount counts. Otherwise the initial cumulative value is excluded to avoid charging the observed session for inherited history. A single cumulative snapshot without other evidence cannot establish a delta.
- When only the last usage is present, adjacent identical values are collapsed. Two genuine requests with identical counters could be conflated. A delta may span multiple requests.
- Input is split into reported cache reads, cache writes if present, and the remaining fresh input. The parser assumes both cache fields are included in input. Invalid or negative observations are skipped. Reasoning is already included in output. No separate reasoning or total field is added.

**Mixed sources** · Since v0.2.0 the reader builds the two timelines independently. When both have measurable usage, `sources` holds the two subtotals and the name of the selected timeline. Only the selected observations contribute to the chart and total. The default is per-response data. The snapshot timeline wins only when all these conditions hold.

1. It contains at least one cumulative delta, with no reset, omitted initial baseline or standalone last-only reading.
2. It equals or exceeds the response subtotal in every category and has a larger total.

For example, a 100-token response and a snapshot reporting the same 100 tokens yield 100 in either order. If a later snapshot reaches 150 and meets the conditions above, the viewer shows 150 and keeps the response subtotal of 100 visible. Matching numbers cannot prove shared identity. Either stream may omit activity. A mixed-source warning always accompanies the selection.

References include the [Codex protocol definition](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs) and a [report of repeated usage snapshots](https://github.com/openai/codex/issues/14489).

### Claude Code

Assistant `message.usage` follows the [Claude input categories](https://platform.claude.com/docs/en/build-with-claude/prompt-caching). Sum fresh input, cache reads and cache creation, then add output. For repeated message IDs, the copy with the highest output replaces earlier values. Ties use the latest observation. Its position remains the first seen line. A request ID is a fallback only when a message ID is missing. Records without either identity remain distinct and are flagged.

Usage observations need non-negative safe integers for input and output. Missing cache categories default to zero. Provider fields, log availability and native accounting can change. These counters do not measure billing, active context size or remaining subscription quota.

## Repeated tool output

Codex function and custom tool outputs and Claude user tool-result blocks supply the text. Only supported text segments count. Each tool call ID contributes at most one accepted result. Tool names are restricted to a small fixed vocabulary. Images alone and empty results without failure evidence are skipped. A recorded executor envelope can carry a status even when its text is empty. These results retain a position in the sequence. Empty text cannot match another result.

### Full-session scan

As each accepted result arrives, the scanner compares it with up to 12 preceding results in the same segment. It keeps a rolling text budget of 8 Mi UTF-16 units. A single result above that size is skipped. Recognized prompts, compaction, malformed JSON, skipped results and counter resets break runs. Line numbers are one-based and count physical rows, including blank ones. Two tool results can share a row.

- **Possible loop** · Each pair at a fixed distance shares at least five distinct long lines and has a Jaccard similarity of at least 0.60. The run must contain at least six results and span at least three complete periods. A distance of four therefore needs at least twelve results.
- **Repeated short output** · When there are fewer than five distinct long lines, three adjacent identical results after trimming can still flag an error or status message. The comparison uses the full trimmed text locally. Only measurements leave the reader.
- **Overlapping calls** · If the later call in a matching pair was issued before the earlier result returned, its output can reflect parallel work. Missing call IDs limit this check.
- **Repeated output with progress** · A matching pair with an increasing counter and the same total may be polling. The reader recognizes a limited set of English line prefixes such as `Finished 3 of 12`, `Progress: 50%` and `Step 2/5`. A timestamp alone supplies no such evidence. Call overlap takes precedence.

Each run requires consecutive pairs of the same kind. All kinds require three full periods. The longest non-overlapping candidates win, with shorter periods breaking ties. The report keeps up to 64 findings. The Markdown summary includes the first five. The initial pair retains its row numbers, tool categories and distinct long-line counts even when it leaves the matrix. A change to the order or a single inserted result can break a run. Repeated boilerplate and tests can create a match even when work is progressing.

### Recent matrix

The matrix retains up to 128 accepted results within 8 Mi UTF-16 units, evicting earlier whole results first. Its percentage applies only to that window. The matrix can compare across segment boundaries. **Most shared lines** lists up to three pairs in the same segment with at least five long lines in common.

Both the scanner and matrix split text on newlines, trim each line and keep a set of distinct lines of at least 24 UTF-16 units per result. Cell brightness follows the size of the intersection divided by the size of the union. Empty pairs score zero. The diagonal is muted. A line contributes to the repeated count when any earlier result in the window contains it. The denominator is the sum of the set sizes.

For example, consider results with 10 and 8 distinct long lines, 7 of them shared. Cell similarity is 7 / 11. The second result repeats 7 / 8 of its own lines. The window has 7 / 18 repeated lines. These fractions measure text overlap.

## Usage and chart selection

- The timeline follows file order. Dense traces display the largest observation per bucket. Use arrow keys for individual records. The flame graph groups the session into observations sized by token count, then token categories.
- Selecting a usage observation highlights the nearest result by row distance and its earlier match with the most shared lines, preferring the latest tie. Observations before a truncated matrix have no linked cell.
- Orange spans cover usage observations between the first and last matched result rows, inclusive. Calls can be concurrent. Nearby usage cannot establish attribution, wasted tokens or charges.

## Discovery and live monitoring

- The interactive launcher asks before discovery. Selecting a discovery command such as `list`, `--latest` or `watch` without a file requests discovery directly. A file path, standard input or a synthetic demo bypasses discovery.
- Discovery inspects metadata for up to 50,000 entries and descends at most 12 levels. It skips hidden entries, `node_modules` and symlink entries. It considers `.jsonl` and `.ndjson` with optional `.zst` suffixes. Watch excludes archives. Recency uses file modification time. A recent window includes the newest 24 candidates, or the requested limit if higher (up to 50). Sorting and filtering operate inside this window.
- Previews process up to 32 MiB of decoded data per candidate. Larger files have no preview totals. Use the file path for a full report. The picker caches summaries in memory and refreshes files whose metadata changed. The terminal can show a sanitized final directory component from the log and the file modification time. JSON listings omit both and the path.
- Single-session watch reads new bytes in chunks, holding incomplete UTF-8 and unfinished rows until a newline arrives. It checks the file identity, size and small samples at the beginning and previous end. It resets after detected replacement or truncation. After a temporarily missing file reappears it tries the same path. An in-place rewrite that preserves the checked bytes can go undetected. Reopen a rewritten log for an authoritative scan.
- Each single-session `watch --json` line is a snapshot with `reason` (`start`, `append` or `reset`), aggregate `state`, observed `activity` and new `alerts`, or a single `{"type":"waiting"}` message when a previously opened path disappears. Snapshots are cumulative. Do not add their totals together. The display matrix is calculated only for full reports.
- `activity.delta` describes the latest update, `sinceStart` the change since the current baseline and `recent` the last 60 seconds or less. Each splits fresh input, cache reads, cache writes and output. The initial file is the baseline. A detected rotation, switch between measured timelines, counter reset or downward correction discards earlier samples and starts a new baseline. The `baseline` field records why. The first usage appended to an empty log counts.
- `tokensPerSecond` divides recent total tokens, including cache reads, by the observed `windowMs` in seconds. It is unavailable before one second or without usage. `elapsedMs` measures time since the baseline. The terminal refreshes the window while idle. JSON and piped output emit on file updates. Bursty writes and poll intervals affect this rate. It measures observed throughput, independent of model generation speed or billing. Synthetic runs reflect replay speed.
- Opening a log alerts only on a qualifying run at its current end. A continuing run is identified by kind and first row. Repeated failures take precedence over an overlapping loop. An alert asks you to review the evidence. It cannot tell whether the agent is stuck.

## Cross-session usage

`usage`, `watch --all` and `watch --current` use a separate, time-based ledger. They read usage counters and turn markers without building the overlap matrix. To inspect actual repeated output, run a single-session report.

- **Clock.** A charge requires an ISO timestamp with a UTC designator or numeric offset. Rolling windows exclude the left endpoint and include the instant of the check. Calendar days include midnight. File modification time only narrows discovery. It never determines when tokens count. Delayed writes are assigned to their recorded event times. Future-dated and untimed charges are excluded and flagged.
- **Session identity.** When present, Codex thread IDs and Claude session IDs group charges. Files without an identity receive a local handle. Response and message IDs are deduplicated within each provider across files, including copies and forks. The earliest recorded time is retained. Claude message updates retain the counters with the greatest output, with later updates breaking ties. Unidentified responses remain separate and mark coverage partial.
- **Overlapping sources.** Per-response Codex records take precedence for a session before time filtering, even when related snapshots arrive later. This favors stable identities across forks. Legacy-only sessions use the single-file counter rules. Across copies of the same session, legacy samples with the same timestamp and counters are collapsed. Equal cumulative deltas in a single stream still count separately. Incomplete or out-of-order streams can undercount. A missing ID, timestamp, cumulative baseline or a detected reset can make a budget unreliable.
- **Coverage.** Both default roots are optional when scanning all clients. Active files are selected from up to 50,000 entries and 12 directory levels. The newest 512 distinct files modified within 26 hours are considered. In large trees, new names trigger a rescan. A cold file resumed in place can take up to one minute plus a poll interval to appear. The monitor tracks up to 300,000 usage observations and turn markers. Exceeding a scan or retention limit marks coverage partial.
- **Reading.** Plain files are streamed. Live scans count lines after a newline. Pending rows are visible immediately. When a pending row is the only coverage gap, the live alert waits 15 seconds to avoid notifying on a normal split write. Snapshots also accept a complete final line. A plain row over 16 MiB is skipped and reported. Zstandard files are read as snapshots with a 128 MiB decoded limit. A changing archive can be skipped until readable. A modified file is checked against its inode, prefix and previous end. Edits preserving those samples can be missed.
- **Restarts.** A running monitor keeps recent observations from removed or rotated files in memory. Restarting the monitor rebuilds them from the logs still present. A deleted file cannot be recovered. Duplicate detection is limited by the available identifiers, the time window and the retained data. No on-disk usage database is created.
- **Rate.** With fewer than six qualifying five-minute history samples, an available 15-minute reference with at least three samples takes priority. A substantial bin accounts for at least one tenth of current usage and reaches the multiplier times one fifth of the reference median. After a spike, one quiet five-minute window or five minutes below 80% of the trigger rate re-arms alerts. Budgets re-arm below 75% and 95% after their respective 80% and 100% notifications.
- **Output.** The interactive detail view can show local project labels. The usage schema reports relative ages, counters, fixed labels and coverage. It omits absolute timestamps, paths, names, thread IDs and raw content. Aggregated results can still reveal patterns of activity. See [the long-run guide](long-runs.md) for examples and exit codes.

## Diagnostic rules

All checks run locally on the same accepted records used by the CLI and offline viewer. No model, API key or network connection is required. The table describes the current thresholds.

Codex Desktop `exec` and `functions.exec` calls can return strings or arrays. The parser joins text blocks, strips recognized script headers and extracts the output of supported command envelopes before comparing content. A script failure header or an explicit nonzero command exit counts as failure. Several failed blocks in one result count once. A completed script alone cannot prove command success. Pending executions, printed error words and arbitrary JSON without an executor envelope cannot establish a failed retry. For Desktop the large-result check measures the original joined text, including transport metadata.

| Signal | Evidence | Suggested check |
| --- | --- | --- |
| Repeated failure | At least three consecutive sequential calls with the same name and arguments, each with an explicit failure. Supported signals include Claude `is_error`, a nonzero shell `metadata.exit_code` or a nonzero exit code in a recognized shell output header. | Inspect the first error before trying again. |
| Unchanged read | At least three sequential matching file reads with matching arguments and identical returned text in one segment. | Reuse an earlier range when the source has not changed. |
| Repeated after compaction | The same call and identical result of at least 120 UTF-16 units appear in at least three distinct stretches separated by context compaction. | Check which details the summary retained. |
| Large tool result | An accepted result contains at least 32,768 UTF-16 units. This length is independent of tokenization. | Limit the file range or filter the output. |
| Input growth | Five strictly increasing input observations with a positive starting value, at least 8,192 extra tokens and a final value at least 1.5 times the first. | Inspect recent additions to context. |
| Cache read drop | Two consecutive groups of three observations each include at least 4,096 input tokens. The earlier cache share is at least 60% and the later share drops by at least 35 percentage points. Shares use aggregate reads divided by aggregate input, rounded to whole percentages. | Look for changes in the shared prefix. |

Call matching requires recorded arguments. It compares the serialized form locally, so even a change in key order can break a match. At most 128 pending call keys are kept. Arguments longer than 8,192 UTF-16 units are skipped for this check. Read and compaction checks keep up to 16 recent keys, compare results up to 65,536 UTF-16 units and look back at most 16 accepted results per match. Recognized edits or writes clear that history. The reader recognizes named `Read` calls and a narrow subset of literal `cat`, `head`, `tail`, `sed -n` and `Get-Content` commands. Simple groups of reads count as one call. It can recognize a literal command argument in certain executor and helper invocations. This is a heuristic. It never runs scripts, resolves variables or reads referenced files. Pipes, redirects, computed arguments and combined read/write commands fall outside this check.

Usage checks operate on the selected timeline after deduplication. Mixed sources limit coverage. The two timelines are never joined. Cumulative deltas, prompts, compactions and counter resets break consecutive windows. Recognized Codex prompt boundaries include user messages and task starts. Overlapping windows of the same kind and phase keep the latest qualifying measurements.

Growth ending within the first ten selected observations of a session or after compaction carries `phase: startup` or `phase: recovery`. These observations may reflect context gathering. They remain visible as `info`, alongside increasing progress counters and concurrent calls. Later growth, cache drops, short repeats, unchanged reads and large results receive `review`. Only possible loops, consecutive failed retries and repetition across compactions receive `alert` and can trigger live notifications.

The additive `coverage` field records the selected usage source, tool evidence and seven checks. `checked` counts eligible results or qualifying observation windows, including overlapping windows. A check can run without a match. `partial` means the check ran on limited evidence. `skipped` means the minimum evidence was unavailable. Both include a reason. Failure counts cover individual tool results. Retry comparisons additionally require an identified call and an explicit outcome. Unclassified executor calls limit read detection. Only results with eligible text and matching metadata can establish repeated work across compactions.

The JSON `diagnostics` array contains up to 64 tool signals and 32 usage signals. Text and Markdown reports show up to eight. All include source line numbers. Some results may predate the displayed matrix.

## Files, limits and exports

- Single-file reports and the offline viewer detect Zstandard by its frame signature, including on stdin. They bundle [fzstd 0.1.1](https://github.com/101arrowz/fzstd) with [its MIT license and local changes](../src/vendor/fzstd.js). The reader accepts windows up to 128 MiB. It cannot use external dictionaries and does not verify frame checksums. For files that require a different decoder, pipe the decoded JSONL into `node bin/wdmtg.js -`.
- Browser imports run in a local worker, with a 60-second timeout and a 128 MiB cap on each of the file and decoded data. The limit applies to the combined selection in **Budgets**. Its worker accepts up to 64 files and 300,000 observations and markers, reconciles the selection before comparing clock windows and only returns aggregate views. A failed import leaves the previous view visible with an error. The CLI streams UTF-8. In single-session mode, both readers limit one JSONL row to 16 Mi UTF-16 units and each usage timeline to 20,000 accepted observations. IDs and markers require additional memory. Single-file reports never join other sessions or subagent files automatically.
- JSON schema version 2 adds `sources` and `scan`. The latter includes accepted result count, full-session findings, a `limited` count of history evictions due to text size and a `truncated` flag for candidate limits. Finding indices are zero-based across the session. `matrix.loops` contains only possible loops wholly inside the window, with indices relative to `matrix.offset`. Add one to a global result index to obtain its on-screen number.
- The browser does not save input files. Successful imports replace the current local analysis. Exports contain fixed labels, numeric measurements and row positions. Even a summary may reveal activity patterns. Review it before sharing.
