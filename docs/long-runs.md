# Monitoring long-running agents

An agent can exit successfully, restart and keep using tokens. Keep the monitor outside the restart loop so you can see the combined usage. The commands below require Node.js 20 or newer. The [interactive example](https://lukiiiz22.github.io/where-did-my-tokens-go/) needs no logs.

## Start with a snapshot

```sh
npx https://github.com/lukiiiz22/where-did-my-tokens-go/releases/download/v0.4.0/where-did-my-tokens-go-0.4.0.tgz usage
npx https://github.com/lukiiiz22/where-did-my-tokens-go/releases/download/v0.4.0/where-did-my-tokens-go-0.4.0.tgz usage --provider codex --basis fresh
npx https://github.com/lukiiiz22/where-did-my-tokens-go/releases/download/v0.4.0/where-did-my-tokens-go-0.4.0.tgz usage --filter my-project --markdown
```

`usage` reads supported recent logs in the Codex sessions and Claude Code projects directories. It groups observations by client and logical session. You can restrict the scan to a directory with `--root DIR`, or use `--filter TEXT` to match the final directory name recorded in the log. Matching ignores case. A name can match several projects. Project filters operate on metadata after opening a file.

The total includes fresh input, cache reads, cache writes when available, and output. Switching to `--basis fresh` changes the budget and spike calculations while retaining the other counters. A cache-heavy spike can look very different on these two scales. Neither is a subscription or billing meter.

## Keep watching across restarts

```sh
npx https://github.com/lukiiiz22/where-did-my-tokens-go/releases/download/v0.4.0/where-did-my-tokens-go-0.4.0.tgz watch --all --hourly 1m --daily 5m
```

This example warns at 800,000 tokens and reaches the hourly limit at 1,000,000. The daily limit is 5,000,000. For an unbudgeted view, omit both flags. New sessions join automatically. Concurrent usage counts toward the same selected budget. To look for a repeated command inside one session, use `watch --latest --provider codex` or `watch --latest --provider claude`.

| Option | Meaning |
| --- | --- |
| `--hourly N` | Rolling 60 minutes. A restart or a change of date leaves the window intact. |
| `--daily N` | Rolling 24 hours by default. `--day local` uses midnight in your machine's time zone. `--day utc` uses UTC midnight. |
| `--basis total` or `--basis fresh` | Choose the counters used for limits and rate comparisons. |
| `--spike 3` | Warn on a sustained threefold increase. Choose an integer from 2 through 100 or use `off`. |
| `--interval 5000` | Poll every 5 seconds. Accepted values are 100 through 60,000 milliseconds. |
| `--alerts-only` | Print alert changes instead of refreshing the dashboard. Combine with `--json` for scripts. |
| `--bell` | Emit a terminal bell on new alerts. Whether it makes a sound depends on your terminal. |

Use a positive whole count or a decimal suffix (`k`, `m` or `b`). For example, `1.5m` means 1,500,000 tokens. The terminal estimates when a reached budget will drop below the limit **if no more usage arrives**. Alerts fire when a limit first reaches 80% or 100%. A little headroom prevents repeated alerts as old events leave the window. Falling below 95% after reaching a limit produces `below-limit` if the warning is still active. Falling below 75% clears the warning with a single `clear`. Neither recovery rings the bell.

Press **D** in the full-screen monitor to see up to five top sessions ranked by hourly usage. This view can show local project names. Press **D** again to hide them before sharing your screen. Names are omitted from the exit summary, pipes, JSON and Markdown.

Press **Q** in the full-screen monitor or **Ctrl+C** in a pipeline. Stopping the monitor leaves the agent untouched. No background service is installed.

## Codex Persistent mode

[OpenAI describes Persistent mode](https://learn.chatgpt.com/docs/long-running-work?surface=app) as a way to keep working through a task in one turn. While the app displays Resting, the model uses no tokens. It can use tokens again when it checks for changes. A missing log update can also mean a long tool call, delayed logging or an unsupported client. The monitor reports quiet periods without diagnosing a stalled task.

From a command running **inside the target local Codex thread**, try this one-shot check.

```sh
npx https://github.com/lukiiiz22/where-did-my-tokens-go/releases/download/v0.4.0/where-did-my-tokens-go-0.4.0.tgz usage --current --json
```

`--current` uses [the thread ID in the shell environment](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/exec-server/README.md) to narrow discovery before opening files. It checks the ID inside the log as well. It never falls back to the newest session. If the environment lacks `CODEX_THREAD_ID`, use `usage --provider codex` from a separate terminal. `watch --current` follows only the matching thread and needs to remain running.

An **open turn** is a recorded turn start with no later recorded end or abort. The dashboard shows its age and the usage logged since the start, limited to the most recent 24 hours. With several open turns the age refers to the oldest one and usage is summed. An unclosed start is not proof that the agent is still running. The tool does not infer whether Persistent mode is enabled. It cannot see cloud-only activity, a remote machine's files or histories that have no supported local JSONL representation. A child agent with its own thread needs `watch --all` for combined coverage.

## Open several logs offline

Open the [standalone viewer](https://github.com/lukiiiz22/where-did-my-tokens-go/releases/latest/download/wdmtg.html) and choose **Budgets**. A synthetic sample shows how a restart affects the two windows. Choose **Open JSONL** to replace it with your own selection. You can also drop multiple logs anywhere in the viewer. To return to single-session inspection, choose a single-session tab before opening one file.

- **Last record** ends the windows at the latest counted observation. Use it to review older logs.
- **When opened** ends the windows at import time. The snapshot stays fixed until you open the files again.
- Optional limits apply to the selected metric and files. **Download usage JSON** exports the current aggregate snapshot without raw text, paths, IDs or absolute timestamps.

A selection can contain up to 64 files and 128 MiB combined, both before and after decoding. The reader runs locally in a worker with a 60-second timeout. It never scans your directories. A malformed or unsupported file can leave coverage incomplete. Use the CLI for continuous monitoring.

## Check before another run

Use a single snapshot in a wrapper. For a repeatable unattended command, install a reviewed version once, for example `npm install -g https://github.com/lukiiiz22/where-did-my-tokens-go/releases/download/v0.4.0/where-did-my-tokens-go-0.4.0.tgz`. This example calls the installed `wdmtg` binary. Save it in a shell script and pass the command to run as arguments.

```sh
#!/bin/sh
if wdmtg usage --provider codex --hourly 1m --daily 5m --check; then
  exec "$@"
else
  status=$?
  case "$status" in
    2) echo "Token budget reached. Skipping this run." >&2 ;;
    3) echo "Check the local logs before starting another run." >&2 ;;
    *) echo "Could not check the budget." >&2 ;;
  esac
  exit "$status"
fi
```

| Exit | Meaning with `usage --check` |
| --- | --- |
| 0 | Timed evidence was available, no reported coverage gaps, and all configured budgets were below their limits. |
| 1 | Invalid options or a command failure. |
| 2 | At least one observed amount reached a limit. This takes precedence over incomplete coverage. |
| 3 | No usable timed evidence or incomplete coverage. Treat this as an unknown result. |

`--check` requires at least one explicit limit. It never blocks solely because of a spike. The check is advisory and cannot reserve tokens, stop a running process, prevent two wrappers from starting at once or compensate for delayed or missing logs. On a fresh installation there may be no evidence yet. Inspect the first run manually.

## How the spike detector works

The monitor compares the latest five minutes with the median of active five-minute periods in the preceding hour. A period needs activity in at least three of its five one-minute bins. Sparse workloads can instead use 15-minute periods and three-minute bins against the preceding two hours. The monitor needs three qualifying reference periods before it can report a spike.

A spike requires the chosen multiplier, at least 200 tokens per minute averaged over the window and at least three substantial bins. One large write followed by tiny updates should not be enough. A quiet five minutes clears the signal. Sustained lower activity also re-arms it. A rise can reflect useful parallel work, a larger context or cache reuse. Check the work before interrupting it.

The [synthetic replay](https://lukiiiz22.github.io/where-did-my-tokens-go/) uses a 40-minute run at 2,000 tokens per minute and a five-minute run at 16,000. The threefold alert first appears at minute 43. The hourly budget is crossed at minute 45. An earlier Claude Code session contributes another 40,000 to the rolling day.

| Demo result at minute 45 | All tokens | Fresh input |
| --- | ---: | ---: |
| Last 5 minutes | 80,000 | 4,000 |
| Typical 5 minutes | 10,000 | 2,000 |
| Increase | 8× | 2× |
| Last 60 minutes | 160,000 | 20,000 |
| Last 24 hours | 200,000 | 28,000 |

Reproduce either view with `wdmtg usage --demo` or `wdmtg usage --demo --basis fresh`. The live demo accelerates synthetic time. Its illustrative limits never carry over to real sessions.

## Read the machine output

`usage --json` returns one version 1 usage object. `watch --all --json` emits newline-delimited snapshots on meaningful changes, including expirations. Each contains the current windows, rate, recorded activity, client breakdown, up to five leading sessions without names, coverage and newly triggered or cleared alerts. Do not sum snapshots. The individual-session report format is unchanged.

Read [the accounting rules and coverage limits](method.md#cross-session-usage) before using these counters for automation. Keep private logs, prompts and local paths off public issue trackers.

## Validate the detector

From a checkout, run `npm ci --ignore-scripts`, `npm test` and `npm run verify:budgets`. The [window check](../scripts/verify-budgets.mjs) compares 12,096 window totals with an independent record of seven simulated days. It includes 28 monitor starts, 1,206 duplicate reports, overlapping clients and a 25-hour local day.

The [rate check](../scripts/verify-rates.mjs) replays 100 seeded cases at each of six nominal reporting intervals, from 15 to 180 seconds. Each case has a 90-minute history and 15 minutes of evaluation. The multiplier changes tokens per report. Actual observed rates also depend on the spacing of those reports.

| Synthetic workload | Cases with a spike notification / 600 |
| --- | ---: |
| Steady traffic | 0 |
| Variable request sizes | 1 |
| One-minute burst | 0 |
| Resuming after a pause with a brief burst | 0 |
| 4× tokens per report | 590 |
| 8× tokens per report | 600 |

These are deterministic examples under the default settings. They do not estimate accuracy on real sessions. The missed 4× cases used the two sparsest schedules. If your agent logs very infrequently, a fixed budget can still warn you when there is too little evidence for a rate comparison.

For a wall-clock check, run `npm run build` followed by `node scripts/soak.mjs 60` in the checkout. The argument is the duration in minutes. The script gives `watch --current` an isolated directory, a synthetic thread and an unrelated file. It compares the monitor's windows and open-turn totals with the data it generated. Longer runs include pauses, compactions and repeat reports. The script removes its temporary files when it finishes. It does not call a model.
