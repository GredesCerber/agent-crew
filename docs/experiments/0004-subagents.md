# Experiment 0004: do subagents help an agent on a task? (#276)

- **Date:** 2026-12-31. **Host:** Claude Code 2.1.354, headless (`claude -p`), Windows. **Main model:** `claude-opus-5-6` (the first probe also `sonnet`).
- **Result:** on these tasks, asking for subagents made runs slower and more expensive and changed no outcome. Unprompted, the agent never started one.

## Setup
`0004-subagents/` generates one codebase (about 220 files, 15k lines, 40 modules) and ten tasks on it: nine inject a defect into some modules, `event-map` asks for a map. A judge checks behaviour. Three variants:

- **unprompted:** subagent tool allowed, plain prompt;
- **asked:** tool allowed, and the prompt also says to split the work among subagents in parallel and check their results;
- **denied:** tool removed, plain prompt.

Runs used `--setting-sources project,local --strict-mcp-config`, so no user instructions, user agents or MCP servers. Built-in agents stayed available. "asked" and "denied" alternated, 2 at a time; the "unprompted" runs were made in separate batches, not alternated with them. The CLI version, the `model: sonnet` calls and the effort setting below were read from the CLI, the session transcripts and the environment; the data file does not record them.

## Results (10 tasks, main model Opus)
| variant | runs | passed | runs with subagents | time, mean / median | cost, mean (CLI estimate) | input tokens, mostly cache | output tokens |
|---|---|---|---|---|---|---|---|
| unprompted | 10 | 10 | 0 | 92 s / 88 s | $0.99 | 0.80M | 9.4k |
| asked | 20 | 20 | 20 (74 subagents) | 139 s / 140 s | $2.12 | 2.58M | 38.5k |
| denied | 20 | 20 | 0 | 96 s / 97 s | $1.10 | 0.76M | 11.4k |

"asked" against "denied": about 1.45x the time, 1.9x the cost, 3.4x the input tokens. Mean time per task was higher with "asked" in 9 of 10 tasks (ratios 1.15 to 2.35); in `config-limits` "asked" was 7% faster (0.93). No task flipped between pass and fail.

Five more "asked" runs on five of the tasks (`asked-extra` in the data) repeated the picture: 143 s and $2.37 on average.

Before these: 4 pilot launches on a 30-line fixture (Sonnet, with the operator's own configuration, #276; 2 had the tool denied) and one `sonnet` probe on `audit-trail`; none of the three that offered the tool started a subagent. In all: 60 scored launches. 14 more were cut off by a network outage, recorded as host errors (the `hostError` path of #277), not scored, and repeated.

## Limits of the conclusion
- **Ceiling:** every run passed, so the data cannot show that subagents improve or worsen quality. Only time and cost differ.
- **Subagents ran on Sonnet.** Opus itself passed `model: sonnet` in the Agent calls that were inspected, and setting `CLAUDE_CODE_SUBAGENT_MODEL=opus` for the five extra runs did not change that. "Opus delegating to Opus" was not measured.
- **"asked" is two changes:** delegation and an instruction to check the results. The check is part of the extra time and cost.
- One generated codebase of one shape, independent fixes per module, two runs per task for "asked" and "denied", one for "unprompted". Nothing here speaks about much larger codebases, long sessions with a full context, research across unrelated sources, other hosts or other models.
- Two runs shared the machine; the reasoning effort was the operator's (medium).

## For crew
No change to a role, skill or adapter follows. A prompt that orders delegation for work of this size would cost more without a measured gain.

## Repeat it
```bash
node docs/experiments/0004-subagents/selftest.mjs
node docs/experiments/0004-subagents/run.mjs --model opus --variants asked,without --runs 2
node docs/experiments/0004-subagents/run.mjs --model opus --variants with --runs 1
```

`run.mjs` needs the `hostError` adapter method from #277 (pull request #280): on a checkout without it the script stops at the start. It starts real, paid agent sessions. In the data and the script the variants are named `with` (unprompted), `asked` and `without` (denied). No run's tool calls named the harness files, which hold the answers (`peeked: false`).
