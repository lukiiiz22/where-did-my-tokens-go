# Where Did My Tokens Go?

See how fast **Codex** and **Claude Code** use tokens across sessions. Set rolling budgets, spot sudden increases and inspect repeated tool output. All analysis runs locally. No API keys or uploads.

[**Try the interactive replay**](https://lukiiiz22.github.io/where-did-my-tokens-go/) · [Watch your own session](#watch-your-own-session) · [Long-running agents](docs/long-runs.md) · [Offline HTML viewer](https://github.com/lukiiiz22/where-did-my-tokens-go/releases/latest/download/wdmtg.html)

Try a synthetic restart with Node.js 20 or newer. This command installs the [v0.4.0 GitHub release](https://github.com/lukiiiz22/where-did-my-tokens-go/releases/tag/v0.4.0) and reads no session files. Use the same archive URL for the budget commands while the npm release is pending.

```sh
npx https://github.com/lukiiiz22/where-did-my-tokens-go/releases/download/v0.4.0/where-did-my-tokens-go-0.4.0.tgz watch --all --demo
```

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/pace.png">
  <img src="docs/pace.gif" alt="Two synthetic Codex runs each use 80,000 tokens. The second runs in 5 minutes instead of 40. The rate alert fires at minute 43 and the hourly budget is crossed at minute 45.">
</picture>

**Same 80,000 tokens per run, 8× the pace.** The first run takes 40 minutes. The second takes 5. The two sessions together cross a 150,000-token hourly budget. Switch to **Fresh input** in the replay and the increase is only 2×. Cache reads explain much of the difference.

## Monitor long runs

Get a snapshot of the last hour and the last 24 hours across local sessions.

```sh
npx https://github.com/lukiiiz22/where-did-my-tokens-go/releases/download/v0.4.0/where-did-my-tokens-go-0.4.0.tgz usage
```

Keep one monitor open across agent restarts. Replace the example budgets with your own token counts. Press **D** for the top sessions and local project names, or **Q** to quit.

```sh
npx https://github.com/lukiiiz22/where-did-my-tokens-go/releases/download/v0.4.0/where-did-my-tokens-go-0.4.0.tgz watch --all --hourly 1m --daily 5m
```

| What you want to know | What to use |
| --- | --- |
| How much new input did the agent send? | Add `--basis fresh` to measure budgets and rate changes on fresh input alone. The default includes cache reads, writes and output. |
| What has this Codex thread used? | Run `npx https://github.com/lukiiiz22/where-did-my-tokens-go/releases/download/v0.4.0/where-did-my-tokens-go-0.4.0.tgz usage --current` **inside a local Codex shell**. See open-turn age, recent compactions and usage since the recorded start, capped at 24 hours. |
| Can my wrapper launch another run? | Use `usage --check --hourly 1m --daily 5m`. Exit 2 means a budget was reached. Exit 3 means there was insufficient evidence to clear the check. |
| How can I watch overnight? | Add `--alerts-only --json` to `watch --all` for changes in alert state, or `--bell` for a terminal bell. |
| How can I narrow the scope? | Add `--provider codex`, `--provider claude`, `--filter project` or `--root DIR`. |

Limits are advisory. Your agent keeps running unless your own wrapper decides otherwise. The monitor uses time-stamped records and reports coverage gaps. Token counts cannot establish cost, remaining plan quota or whether the agent made progress.

[Read the long-run guide](docs/long-runs.md) for a wrapper example, calendar days, rate thresholds and the limits of local logs. From a clone of this repository, run `npm ci --ignore-scripts && npm run build` and use `node bin/wdmtg.js` in place of `npx where-did-my-tokens-go`.

## Inspect a possible loop

```sh
npx where-did-my-tokens-go watch --demo
```

When the demo finishes, the terminal shows a command for each provider. You can also [copy a command from the replay](https://lukiiiz22.github.io/where-did-my-tokens-go/#terminal). Copying a command does not read any files. Run it in a terminal to start monitoring.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/watch-demo.png">
  <img src="docs/watch-demo.gif" alt="The wdmtg terminal replay flags a possible four-step loop at tool result 24 and points to JSONL lines 40 and 52.">
</picture>

**The pattern starts at #13. The first alert arrives at #24.** By then the agent has completed three passes through a four-step sequence. The same run continues to #48 without another alert. This v0.3.0 recording pauses briefly at the first alert and the end.

## Watch your own session

Choose your provider to watch its most recently modified local session. Press **Q** to quit.

**Codex**

```sh
npx where-did-my-tokens-go watch --latest --provider codex
```

**Claude Code**

```sh
npx where-did-my-tokens-go watch --latest --provider claude
```

To pick a different session, run `npx where-did-my-tokens-go` and press **Y** to find recent sessions. Enter **W 1** to follow the first one. Pressing Enter at the initial prompt exits without scanning your logs.

**Since watch** separates new fresh input, cache reads, cache writes and output from the session history. The recent rate includes cache reads and covers up to the last 60 seconds. It measures how quickly the log reports tokens. A large cached request can move it sharply.

Press **D** for details, **I** to dismiss an alert or **Q** to quit. Check coverage shows which rules ran, had only partial evidence or were skipped. An unknown command outcome cannot establish a failed retry.

- **Info** covers parallel work, rising progress counters and early input growth at startup or after compaction.
- **Review** points to short repeats, unchanged reads, large outputs, later input growth and falling cache reads.
- **Alert** calls attention to a possible loop, repeated failure or repeated work across compactions. The monitor never stops or modifies your agent.

| In the picker | What happens |
| --- | --- |
| `2` | Inspect session 2 in the terminal. |
| `W 2` | Watch that session as its file grows. |
| `H 2` | Save a new offline HTML report in the current directory. |
| `F project`, `F` | Filter by project name or clear the filter. |
| `S`, `R`, `Q` | Cycle through sort orders, refresh the list or quit. |

## Inspect the evidence offline

[Compare two synthetic sessions](https://lukiiiz22.github.io/where-did-my-tokens-go/#compare) with identical token counts and the same tool results in a different order. Can you spot the four-step loop?

[Download the standalone HTML viewer](https://github.com/lukiiiz22/where-did-my-tokens-go/releases/latest/download/wdmtg.html) and open it in your browser. It starts in English and can switch to Simplified Chinese offline.

- Choose **Open JSONL** to inspect one session, including a `.jsonl.zst` archive.
- Choose **Budgets** for a synthetic restart or drop multiple files to check their combined usage. Compare **Total tokens** with **Fresh input** and set optional limits. Reopen files to refresh the snapshot.

![The offline viewer shows cache reads, input and output tokens alongside a matrix of repeated results.](docs/preview.png)

In **Loop demo**, compare JSONL lines 40 and 52. The two results share 31 distinct long lines. Use the arrow keys to explore the charts, then **Save review note** for an English Markdown summary or **Share image** for a PNG.

## CLI reference

Use any of these commands with [the npm package](https://www.npmjs.com/package/where-did-my-tokens-go). For a shorter command, install with `npm install -g where-did-my-tokens-go` and replace `npx where-did-my-tokens-go` with `wdmtg`.

```sh
npx where-did-my-tokens-go list --sort tokens --limit 5
npx where-did-my-tokens-go list --provider claude --filter project
npx where-did-my-tokens-go --latest --html reports/latest.html
npx where-did-my-tokens-go watch ./session.jsonl --interval 1500 --json
npx where-did-my-tokens-go ./session.jsonl --json
npx where-did-my-tokens-go ./session.jsonl.zst --markdown > review.md
npx where-did-my-tokens-go - --json < ./session.jsonl
```

To run a specific build from GitHub, copy the link to its `.tgz` archive from [Releases](https://github.com/lukiiiz22/where-did-my-tokens-go/releases) and use that URL as the package argument to `npx`.

**Discovery** reads recent files under `$CODEX_HOME/sessions` and `$CLAUDE_CONFIG_DIR/projects`, defaulting to `~/.codex/sessions` and `~/.claude/projects`. Use `--root DIR` to restrict discovery to a directory of your choice. Sorting and filtering apply to a recent window. See [discovery limits](docs/method.md#discovery-and-live-monitoring).

**Single-session watch** follows one plain UTF-8 JSONL file. It counts a row when its newline arrives. `watch --latest` chooses a file once and stays on that path. Use a report for compressed files and for a final row without a newline. `watch --json` writes newline-delimited snapshots. A single report with `--json` writes one JSON object.

## Read the evidence

| Question | Where to look |
| --- | --- |
| When did usage spike? | The timeline stacks cache reads, cache writes when reported, fresh input and output in file order. Gold lines indicate a compaction marker or a counter reset. |
| Which responses account for the most tokens? | The flame graph allocates width by observed tokens, then breaks each observation down by category. |
| Did the tools keep returning the same thing? | Both axes of the matrix follow the same sequence of tool results. Parallel bright diagonals can reveal repeated work. |
| Which part should I inspect? | Start with the line numbers above the charts. Pick a pair under **Most shared lines** to see how much the two results overlap. |
| What changed? | **Diagnostics** shows the evidence for repeated errors, unchanged reads, returns after compaction, large outputs, rising input and falling cache reads. Select a line range to inspect the last matching observation when available. |
| How much could be checked? | Open **Check coverage** to see the available results or windows for each rule. Codex Desktop can return multiple blocks for one call. A completed script can still contain a failed command. |
| Is every repetition a loop? | Identical short replies, calls issued before earlier results returned, and rising progress counters have separate labels. Check the preceding action before interpreting a retry. |
| Why are there two token totals? | Some Codex files mix per-response and cumulative usage. The viewer shows both subtotals and selects one timeline. Its coverage can be incomplete. |

The sample is synthetic. Real transcripts can omit events, include inherited history or contain multiple updates to one response. Repeated output may reflect a legitimate verification step. **A repeated-line percentage cannot tell you how many tokens were wasted or how much of your plan was charged.**

## Privacy and scope

- The downloaded HTML works offline. The CLI has no runtime dependencies to install separately. `npx` downloads the package when needed. Analysis stays on your machine.
- A file report or demo skips discovery. `usage` and `watch --all` explicitly request a multi-file scan. The picker and text listings show local project names and modification times. Pressing **D** in a multi-session monitor can also display project names. Avoid sharing terminal screenshots with private details. No session index is written to disk.
- HTML, JSON, Markdown and PNG exports omit raw prompts, tool arguments, returned text, arbitrary tool names, account identifiers and source paths. Summaries still reveal patterns, counts and line positions. Review before sharing.
- The single-session scanner checks the full sequence of accepted results. The overlap matrix and its percentage cover up to the last 128 results. Earlier matches keep their source line numbers.
- The browser accepts up to 64 selected files and 128 MiB combined, on disk and after decompression. Use the streaming CLI for larger sessions.
- This is an early preview. Check the [counting rules and limitations](docs/method.md) when comparing against another tool.

## Contribute

The core and CLI use strict TypeScript. The browser worker and CLI share the same parser, scanner and diagnostic rules. From a checkout, build with Node.js 20 or newer.

```sh
npm ci --ignore-scripts
npm test
npm run verify:budgets
npm run demo
npm run pages
node bin/wdmtg.js watch --demo
```

`npm test` builds the CLI and viewer before running the tests. `npm run verify:budgets` checks seven simulated days against an independent reference, including restarts and a 25-hour day. It also runs [3,600 synthetic rate scenarios](docs/long-runs.md#validate-the-detector). `npm run demo` creates `dist/wdmtg.html` and `npm run pages` builds the synthetic comparison in `dist/pages/`.

For a mismatch, share a **minimal synthetic example**, the tool version, expected result and observed result. Keep real session files and private details out of issues and pull requests.

[MIT license](LICENSE)
