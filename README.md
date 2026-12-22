# Where Did My Tokens Go?

**Catch a coding agent repeating itself while it runs.** Watch a local Codex or Claude Code session, find the first repeated result and inspect nearby token usage. No API key, server or telemetry.

[**Try the interactive demo**](https://lukiiiz22.github.io/where-did-my-tokens-go/) · [**Download the offline viewer**](https://github.com/lukiiiz22/where-did-my-tokens-go/releases/latest/download/wdmtg.html) · [How the numbers work](docs/method.md)

Run the local picker with Node.js 20 or newer. Press **D** to try the live demo without reading any sessions.

```sh
npx where-did-my-tokens-go
```

![The synthetic loop demo. Bright diagonals begin at tool result 13 and recur every four results.](docs/preview.png)

## Try it in a minute

Can you spot a four-step pattern when both sessions have exactly the same token counts? [Try the two synthetic traces](https://lukiiiz22.github.io/where-did-my-tokens-go/). The online demo uses synthetic data only.

Open the downloaded HTML file in a modern browser. Switch between **Loop demo** and **Steady demo**. Both contain 48 synthetic tool results. One repeats a four-step sequence from result 13 through 48. Click a bright cell to compare two results, or select a usage bar to find its line in the original transcript.

Choose **Open JSONL** for one `.jsonl` or `.jsonl.zst` session. The downloaded viewer analyzes it locally. Use the arrow keys to explore the charts. **Save review note** exports an English Markdown summary with line numbers. **Share image** saves a PNG.

**What to check first** · In the Loop demo, compare JSONL lines 40 and 52. They share 31 distinct long lines. The same pattern continues every four results. In your own trace, check whether the later call could use the earlier answer and whether anything changed in between.

The viewer always opens in English. Use the language menu to switch to Simplified Chinese for the current session. Both languages work offline.

## Watch a session

Try a ten-second replay with **no access to your logs**.

```sh
npx where-did-my-tokens-go watch --demo
```

The first loop alert arrives at result **#24**. By then, results #13–24 form three passes through a four-step sequence. The replay keeps running until #48 without sending the same alert again.

For the interactive picker, omit `watch --demo`. Press **Y** to find local sessions or **D** for the replay. Pressing Enter exits without reading your logs. With no terminal attached, an empty command prints help.

| In the picker | What happens |
| --- | --- |
| `2` | Inspect session 2 in the terminal. |
| `W 2` | Watch that session as its file grows. |
| `H 2` | Save a new offline HTML report in the current directory. |
| `F project`, `F` | Filter by project name or clear the filter. |
| `S`, `R`, `Q` | Cycle through sort orders, refresh the list or quit. |

In the monitor, press **D** for details, **I** to dismiss an alert or **Q** to quit. A possible loop, repeated failed call or return of the same result across compactions can trigger an alert. Short replies, overlapping calls and increasing progress counters stay informational. Nothing stops or modifies your agent.

## CLI reference

Use any of these commands with [the npm package](https://www.npmjs.com/package/where-did-my-tokens-go). For a shorter command, install with `npm install -g where-did-my-tokens-go` and replace `npx where-did-my-tokens-go` with `wdmtg`.

```sh
npx where-did-my-tokens-go list --sort tokens --limit 5
npx where-did-my-tokens-go list --provider claude --filter project
npx where-did-my-tokens-go --latest --html reports/latest.html
npx where-did-my-tokens-go watch --latest --provider codex
npx where-did-my-tokens-go watch ./session.jsonl --interval 1500 --json
npx where-did-my-tokens-go ./session.jsonl --json
npx where-did-my-tokens-go ./session.jsonl.zst --markdown > review.md
npx where-did-my-tokens-go - --json < ./session.jsonl
```

To run the exact v0.3.0 build from GitHub, use the [release archive](https://github.com/lukiiiz22/where-did-my-tokens-go/releases/download/v0.3.0/where-did-my-tokens-go-0.3.0.tgz) as the package argument to `npx`.

**Discovery** reads recent files under `$CODEX_HOME/sessions` and `$CLAUDE_CONFIG_DIR/projects`, defaulting to `~/.codex/sessions` and `~/.claude/projects`. Use `--root DIR` to restrict discovery to a directory of your choice. Sorting and filtering apply to a recent window. See [discovery limits](docs/method.md#discovery-and-live-monitoring).

**Watch** follows one plain UTF-8 JSONL file. It counts a row when its newline arrives. `watch --latest` chooses a file once and stays on that path. Use a report for compressed files and for a final row without a newline. `watch --json` writes newline-delimited snapshots. A single report with `--json` writes one JSON object.

## Read the evidence

| Question | Where to look |
| --- | --- |
| When did usage spike? | The timeline stacks cache reads, cache writes when reported, fresh input and output in file order. Gold lines indicate a compaction marker or a counter reset. |
| Which responses account for the most tokens? | The flame graph allocates width by observed tokens, then breaks each observation down by category. |
| Did the tools keep returning the same thing? | Both axes of the matrix follow the same sequence of tool results. Parallel bright diagonals can reveal repeated work. |
| Which part should I inspect? | Start with the line numbers above the charts. Pick a pair under **Most shared lines** to see how much the two results overlap. |
| What changed? | **Diagnostics** shows the evidence for repeated errors, unchanged reads, returns after compaction, large outputs, rising input and falling cache reads. Select a line range to inspect the last matching observation when available. |
| Is every repetition a loop? | Identical short replies, calls issued before earlier results returned, and rising progress counters have separate labels. Check the preceding action before interpreting a retry. |
| Why are there two token totals? | Some Codex files mix per-response and cumulative usage. The viewer shows both subtotals and selects one timeline. Its coverage can be incomplete. |

The sample is synthetic. Real transcripts can omit events, include inherited history or contain multiple updates to one response. Repeated output may reflect a legitimate verification step. **A repeated-line percentage cannot tell you how many tokens were wasted or how much of your plan was charged.**

## Privacy and scope

- The downloaded HTML works offline. The CLI has no runtime dependencies to install separately. `npx` downloads the package when needed. Analysis stays on your machine.
- A file report or demo skips discovery. The picker and text listings show local project names and modification times. Avoid sharing terminal screenshots with private details. No session index is written to disk.
- HTML, JSON, Markdown and PNG exports omit raw prompts, tool arguments, returned text, arbitrary tool names, account identifiers and source paths. Summaries still reveal patterns, counts and line positions. Review before sharing.
- The scanner checks the full sequence of accepted results. The overlap matrix and its percentage cover up to the last 128 results. Earlier matches keep their source line numbers.
- The browser accepts up to 128 MiB both on disk and after decompression. Use the streaming CLI for larger sessions.
- This is an early preview. Check the [counting rules and limitations](docs/method.md) when comparing against another tool.

## Contribute

The core and CLI use strict TypeScript. The browser worker and CLI share the same parser, scanner and diagnostic rules. From a checkout, build with Node.js 20 or newer.

```sh
npm ci --ignore-scripts
npm test
npm run demo
npm run pages
node bin/wdmtg.js watch --demo
```

`npm test` builds the CLI and viewer before running the tests. `npm run demo` creates `dist/wdmtg.html` and `npm run pages` builds the synthetic comparison in `dist/pages/`.

For a mismatch, share a **minimal synthetic example**, the tool version, expected result and observed result. Keep real session files and private details out of issues and pull requests.

[MIT license](LICENSE)
