# Where Did My Tokens Go?

**Find the moment your coding agent started repeating itself.** Inspect a Codex or Claude Code session on your own machine. See where input grew, how much was cached, and whether different commands kept returning the same text.

[**Try the interactive demo**](https://lukiiiz22.github.io/where-did-my-tokens-go/) · [**Download the offline viewer**](https://github.com/lukiiiz22/where-did-my-tokens-go/releases/latest/download/wdmtg.html) · [How the numbers work](docs/method.md)

![The synthetic loop demo. Bright diagonals begin at tool result 13 and recur every four results.](docs/preview.png)

## Try it in a minute

Can you spot a four-step pattern when both sessions have exactly the same token counts? [Try the two synthetic traces](https://lukiiiz22.github.io/where-did-my-tokens-go/). The online demo uses synthetic data only.

Open the downloaded HTML file in a modern browser. Switch between **Loop demo** and **Steady demo**. Both contain 48 synthetic tool results. One repeats a four-step sequence from result 13 through 48. Click a bright cell to compare two results, or select a usage bar to find its line in the original transcript.

Choose **Open JSONL** to inspect one of your own files. The viewer reads the file locally. Use the arrow keys to explore the charts. Select **Share image** to save a summary as a PNG.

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
| Which part should I inspect? | Select a pair to see its source line numbers. Compare that interval with the nearest usage records in your original file. |

The sample is synthetic. Real transcripts can omit events, include inherited history or contain multiple updates to one response. Repeated output may reflect a legitimate verification step. **A repeated-line percentage cannot tell you how many tokens were wasted or how much of your plan was charged.**

## Privacy and scope

- No runtime dependencies, server, model calls, telemetry or automatic directory scan.
- Reports and PNGs omit raw prompts, tool arguments, returned text, arbitrary tool names, account identifiers and source paths. Summaries still reveal patterns, counts and line positions. Review before sharing.
- The browser accepts a single file up to 128 MiB. Use the streaming CLI for larger files. The overlap matrix covers a bounded recent window. Token totals cover supported observations across the file.
- This is an early preview. Check the [counting rules and limitations](docs/method.md) when comparing against another tool.

## Contribute

Run `npm test` for the parser, detector, privacy and CLI tests. For a mismatch, share a **minimal synthetic example**, the tool version, expected result and observed result. Keep real session files and private details out of issues and pull requests.

[MIT license](LICENSE)
