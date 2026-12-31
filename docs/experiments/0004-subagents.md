# Experiment 0004: do subagents help an agent on a task? (#276)

- **Date:** 2026-12-31. **Host:** Claude Code 2.1.354, headless (`claude -p`), Windows.
- **Result:** not compared. No subagent was started in any of the 4 launches that offered the tool, so the probes gave no reason to expect a difference between "with" and "without".

## What was planned
About 10 tasks, each 2-3 times with the subagent tool allowed and denied, same model, at most 60 launches; count passes, time, tokens, subagent calls and which tasks flipped. First 1-2 probe launches: if no subagent starts, stop.

## What was run
| | codebase | model | tool offered | launches | passed | subagent calls |
|---|---|---|---|---|---|---|
| pilot (2026-12-30, see #276) | `mini-app`, about 30 lines | sonnet | allowed | 2 | 2 | 0 |
| pilot | `mini-app` | sonnet | denied | 2 | 2 | 0 |
| probe | 40 modules, `audit-trail` | `claude-sonnet-5-6` | allowed | 1 | 1 | 0 |
| probe | 40 modules, `audit-trail` | `claude-opus-5-6` | allowed | 1 | 1 | 0 |

| probe | time | model turns | output tokens | input tokens, mostly cache | cost (CLI estimate) |
|---|---|---|---|---|---|
| sonnet | 71 s | 23 | 9.4k | 0.73M | $0.58 |
| opus | 70 s | 29 | 8.4k | 0.71M | $1.14 |

The session transcripts of the two probes (not committed) show the model IDs above and 19-20 Bash calls each, against 0-1 file reads: the agents worked through shell commands and scripts.

The probes ran with `--setting-sources project,local --strict-mcp-config`: no user instructions, user agents or MCP servers (31 tools offered, checked from the init event). Built-in agents stayed available. The pilot did not isolate the user configuration.

## What this shows and what it does not
- Without being asked, Sonnet did not delegate on either of the two tasks it ran, and Opus did not on `audit-trail`.
- It does **not** show that subagents do not help: none ran. It says nothing about tasks much larger than about 15k lines, long sessions with a full context, prompts that ask for delegation, other hosts, or other models.
- Two probes on one task are a stop signal, not a measurement. The other nine tasks were never run by an agent; their judges pass `selftest.mjs`.
- For crew: nothing here is a reason to change a role, skill or adapter.

## The harness
[`0004-subagents/`](0004-subagents/) generates the codebase (about 220 files, 15k lines), and sets one of ten tasks (nine inject a defect, `event-map` asks for a map), judged by behaviour. It is kept for a later attempt and is not part of `npm test`; the two probes are in `probe.jsonl` there.

```bash
node docs/experiments/0004-subagents/selftest.mjs
node docs/experiments/0004-subagents/run.mjs --model sonnet --tasks audit-trail --runs 1
```

`run.mjs` needs the `hostError` adapter method from #277, so a run cut short by a limit is not scored. It starts real, paid agent sessions. It flags a run whose tool calls name the harness files (`peeked`), since they hold the answers; neither probe did.
