# Where Did My Tokens Go?

**Find the moment your coding agent started repeating itself.** Inspect a Codex or Claude Code session on your own machine. See where input grew, how much was cached, and whether different commands kept returning the same text.

[**Try the interactive demo**](https://lukiiiz22.github.io/where-did-my-tokens-go/) · [**Download the offline viewer**](https://github.com/lukiiiz22/where-did-my-tokens-go/releases/latest/download/wdmtg.html) · [How the numbers work](docs/method.md)

![The synthetic loop demo. Bright diagonals begin at tool result 13 and recur every four results.](docs/preview.png)

## Try it in a minute

Can you spot a four-step pattern when both sessions have exactly the same token counts? [Try the two synthetic traces](https://lukiiiz22.github.io/where-did-my-tokens-go/). The online demo uses synthetic data only.

Open the downloaded HTML file in a modern browser. Switch between **Loop demo** and **Steady demo**. Both contain 48 synthetic tool results. One repeats a four-step sequence from result 13 through 48. Click a bright cell to compare two results, or select a usage bar to find its line in the original transcript.

Choose **Open JSONL** for one `.jsonl` or `.jsonl.zst` session. The downloaded viewer analyzes it locally. Use the arrow keys to explore the charts. **Save review note** exports an English Markdown summary with line numbers. **Share image** saves a PNG.

**What to check first** · In the Loop demo, compare JSONL lines 40 and 52. They share 31 distinct long lines. The same pattern continues every four results. In your own trace, check whether the later call could use the earlier answer and whether anything changed in between.

The viewer always opens in English. Use the language menu to switch to Simplified Chinese for the current session. Both languages work offline.

## Use the CLI

With Node.js 20 or newer, run directly from a checkout. No install step or API key is needed.

```sh
git clone https://github.com/lukiiiz22/where-did-my-tokens-go.git
cd where-did-my-tokens-go
node bin/wdmtg.js --demo
node bin/wdmtg.js --demo steady
npm run demo
```

The last command creates `dist/wdmtg.html`. For your own session, substitute a path to one transcript.

```sh
node bin/wdmtg.js ./session.jsonl
node bin/wdmtg.js ./session.jsonl --html reports/session.html
node bin/wdmtg.js ./session.jsonl --json
node bin/wdmtg.js ./session.jsonl.zst --markdown > review.md
node bin/wdmtg.js - --json < ./session.jsonl
```

To put `wdmtg` on your PATH, optionally run `npm link` from the checkout. The CLI reads only the file or stdin you choose. Reports from personal files require a new output path.

**Where to look** · Codex CLI commonly writes rollouts under `~/.codex/sessions/` and Claude Code writes transcripts under `~/.claude/projects/`. A custom home directory, client or retention setting may change what's available. Choose the conversation you want to inspect.

## Read the evidence

| Question | Where to look |
| --- | --- |
| When did usage spike? | The timeline stacks cache reads, cache writes when reported, fresh input and output in file order. Gold lines indicate a compaction marker or a counter reset. |
| Which responses account for the most tokens? | The flame graph allocates width by observed tokens, then breaks each observation down by category. |
| Did the tools keep returning the same thing? | Both axes of the matrix follow the same sequence of tool results. Parallel bright diagonals can reveal repeated work. |
| Which part should I inspect? | Start with the line numbers above the charts. Pick a pair under **Most shared lines** to see how much the two results overlap. |
| Is every repetition a loop? | Identical short replies, calls issued before earlier results returned, and rising progress counters have separate labels. Check the preceding action before interpreting a retry. |
| Why are there two token totals? | Some Codex files mix per-response and cumulative usage. The viewer shows both subtotals and selects one timeline. Its coverage can be incomplete. |

The sample is synthetic. Real transcripts can omit events, include inherited history or contain multiple updates to one response. Repeated output may reflect a legitimate verification step. **A repeated-line percentage cannot tell you how many tokens were wasted or how much of your plan was charged.**

## Privacy and scope

- No package installation, server, model calls, telemetry or automatic directory scan. The offline viewer and CLI include an MIT-licensed [Zstandard decoder](src/vendor/fzstd.js).
- HTML, JSON, Markdown and PNG exports omit raw prompts, tool arguments, returned text, arbitrary tool names, account identifiers and source paths. Summaries still reveal patterns, counts and line positions. Review before sharing.
- The scanner checks the full sequence of accepted results. The overlap matrix and its percentage cover up to the last 128 results. Earlier matches keep their source line numbers.
- The browser accepts up to 128 MiB both on disk and after decompression. Use the streaming CLI for larger sessions.
- This is an early preview. Check the [counting rules and limitations](docs/method.md) when comparing against another tool.

## Contribute

Run `npm test` for the parser, detector, offline reader, privacy and CLI tests. Run `npm run pages` to build the synthetic comparison in `dist/pages/`. For a mismatch, share a **minimal synthetic example**, the tool version, expected result and observed result. Keep real session files and private details out of issues and pull requests.

[MIT license](LICENSE)
