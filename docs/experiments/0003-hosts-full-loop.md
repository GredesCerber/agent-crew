# Experiment 0003: the full crew loop on Claude, Codex and Antigravity

- **Issue:** [#184](https://github.com/GredesCerber/agent-crew/issues/184).
- **Date:** 2026-12-21.
- **crew:** 0.25.0 from npm (`latest`), Windows 11, Node 26.
- **Sandbox:** a throwaway private repo made by `crew up <name> --repo <owner>/<name> --hosts 'claude,codex,antigravity'` (stack
  `web-fastapi`, free plan, so `main` is not protected). A human created it and deletes it after this
  experiment, so its issues and PRs are named here, not linked.
- **Models:** the smallest of each host, on purpose: Claude Haiku (Claude Code subagent), Codex `gpt-6-luna`
  (`codex exec`), Antigravity CLI `agy` with `gemini-4-hydrogen-low`. The point was to see whether the loop holds with
  the cheapest agents a team might run.
- **Status:** done. Every finding that is a bug is an issue (links below).

## Setup

1. `crew up` created the repo, the labels, the workflows and a digest issue. The PRD (`docs/prd.md`) had three tasks:
   T1 a Node skeleton (`risk:high`, `skeleton: true`), T2 a research note on how Codex ran the loop, T3 the same for
   Antigravity.
2. `crew kickoff` (dry run) printed the revision. The human approved it with a `crew:prd-approved` comment on the
   `crew:prd-approval` issue. `crew kickoff --apply --skip_discovery` created the three issues and pushed the plan.
3. Each host got the same brief: read AGENTS.md and the issue, `crew task claim`, do the task, `crew check`,
   `crew commit`, `crew pr open`, stop. Reviews went to another vendor through `crew pr review`; the operator
   (Claude Opus) merged with `crew pr merge --expected-head` after the cross-vendor approval and green CI.

The operator's brief itself had one mistake: it gave the order check → commit → pr open. crew needs a check of the
committed HEAD, so `pr open` refused once for Codex and once for Antigravity. The docs disagree with each other on the
order too (finding 26).

## Result

| Task | Author (host, model) | PR | Reviews | Merged |
|---|---|---|---|---|
| T1 skeleton | Claude Code, Haiku | sandbox PR 6 | Codex: `changes` without reading the PR, then `approve` | yes |
| T2 Codex note | Codex, gpt-6-luna | sandbox PR 7 | Claude Haiku: `changes`, `changes`, `approve` | yes |
| T3 Antigravity note | Antigravity CLI, hydrogen-low | sandbox PR 8 (opened by the operator) | Claude Haiku: `approve` | yes |

All three tasks went claim → PR → cross-vendor review → merge, and T2 also went through two fix rounds. Claude needed
no help. Codex needed the project trusted once. Antigravity needed four runs, an allow list, and the operator to open
its PR.

## Claude Code (Haiku)

**What worked.** The whole author loop through the shell `crew` in about 100 seconds, no command refused: claim,
code, `crew check` (verified, one real test), `crew commit`, `crew check`, `crew pr open`. As a reviewer (PR #7
three times, PR #8 once) Haiku read the diff with `gh`, checked it against the issue's criteria, and recorded pinned
verdicts. Both `changes` verdicts on PR #7 were correct: a placeholder instead of the command list, then a "pending"
entry and two bullets glued by a literal `\n`.

**What refused or confused it.**
- `crew pr open` asked for before/after screenshots for `web/hello.js` and `web/package.json` (finding 6).
- `risk:high` says a different agent writes the tests (finding 7); `crew task claim` did not object and the agent could not tell
  whether the rule applies to a skeleton.
- The acceptance step was skipped ("no tests yet in tests/acceptance") (finding 8), next to the rule that acceptance tests come in
  the first commit.
- The review skill asks for per-item verdicts with file:line evidence; `crew pr review` takes one note. The reviewer
  had to fetch the head SHA for `--expected-head` with `gh pr view`.
- crew-guard told the reviewer "auto-merge will merge the PR itself" on a PR without auto-merge (finding 27).
- Claude subagents had no `crew_*` MCP tools; the shell route worked fine.

## Codex (gpt-6-luna)

**What worked.** With the project trusted, the crew MCP server loaded and the author loop ran through `crew_*`
tools: claim, check, commit, pr open, and two fix rounds handed out by `crew_task_next`. The second review of PR #6
was correct.

**What refused or confused it.**
- First run: the project was not trusted, so `.codex/config.toml` (the MCP server) was ignored, and shell `gh` got
  HTTP 401 inside the sandbox. The agent stopped without changes. `crew up` does say "confirm trust for the
  project" for an interactive `codex`, but `codex exec` has no trust prompt. `crew doctor` reports an untrusted
  project, but advised a flag that does not exist (finding 5, corrected 2026-12-22).
- The MCP route ran as `codex@<host>` while the shell had `CREW_AGENT=codex/gpt-6-luna`, and it ignored
  `CREW_WORKTREES` (worktree under `<repo>.worktrees/`) (finding 10).
- As a reviewer it could not read the PR: sandboxed `gh` answered HTTP 401, and no `crew_*` tool returns a diff. It recorded `changes` with
  the note "could not retrieve the PR", and crew accepted that verdict as a real one (findings 17, 18). The second try
  used `git diff` against refs from an older fetch, because `git fetch` was denied (`.git/FETCH_HEAD`).
- On a fix hand-out, `crew_task_next` did not include the reviewer's note, so the first fix was a guess (finding 23).
- `docs/STATUS.md` is missing in a new product; `rg` is not installed; the sandbox cannot read the global git ignore
  file (a warning on every `git status`).

## Antigravity CLI (`agy`, gemini-4-hydrogen-low)

**What worked.** Once allowed, it claimed the task, wrote an accurate note, ran `crew check` and `crew commit` in the
shell (after a failed MCP attempt, below), and its note lists every failure below. Its PR merged after a Claude review.

**What refused or confused it.**
- The first attempt went through `agentapi` and the desktop app; the CLI `agy` is the right entry point.
- In print mode every terminal command and MCP call without an allow rule is denied silently; `--mode auto` does not
  allow them. Session-only rules (`--settings`, `command(crew task)` and so on, no `--dangerously-skip-permissions`)
  fixed that (finding 9). **Correction, 2026-12-22:** do not copy these rules. A `command(...)` rule compares only the
  start of the line, so a command chained after it runs too, outside the sandbox. #224 ships rules for the crew MCP
  tools only, and with them the same model opened its PR by itself.
- Rules match the start of the command line, so the brief's `$env:CREW_AGENT=...; crew ...` never matched. Setting the
  environment before starting `agy` fixed it (finding 13).
- Inside its terminal sandbox `gh` cannot read its own config ("Access is denied"). The agent re-ran commands with
  `BypassSandbox: true` without asking. `crew pr open` needed that unsandboxed run and the rules denied it, so the
  operator opened PR #8 under the agent's identity (finding 25).
- It claimed through the shell and then tried to commit through MCP; the MCP server runs as `gemini@<host>`, so `crew_commit`
  answered `lease_lost` (finding 20). `crew_commit` takes the message as `m`, not `message` (finding 21).

## Findings and issues

| # | Finding | Issue |
|---|---|---|
| 1 | `--hosts claude,codex,antigravity` unquoted is split by PowerShell | [#227](https://github.com/GredesCerber/agent-crew/issues/227) |
| 2 | `crew task --help` (a command group) has no help | [#227](https://github.com/GredesCerber/agent-crew/issues/227) |
| 3 | kickoff points at a `crew:prd-approval` issue that only the board creates | [#227](https://github.com/GredesCerber/agent-crew/issues/227) |
| 4 | the board's Discovery tab stayed on "Loading…" once; the board later exited with code 4 | not reproduced, no issue |
| 5, 9, 13, 19, 22, 25 | `crew up` leaves Codex untrusted and Antigravity without allow rules; `gh` fails in both sandboxes | [#224](https://github.com/GredesCerber/agent-crew/issues/224), [#134](https://github.com/GredesCerber/agent-crew/issues/134) |
| 6 | UI screenshot warning for `package.json` and plain modules | [#226](https://github.com/GredesCerber/agent-crew/issues/226) |
| 10, 20 | shell crew and the MCP server are different agents: `lease_lost`, `CREW_WORKTREES` ignored | [#223](https://github.com/GredesCerber/agent-crew/issues/223) |
| 11, 17, 23, 24 | sandboxed `gh` in Codex on Windows answers HTTP 401; no MCP tool for a PR diff or the review note | [#134](https://github.com/GredesCerber/agent-crew/issues/134) (comment) |
| 12 | no `docs/STATUS.md` in a new product | [#227](https://github.com/GredesCerber/agent-crew/issues/227) |
| 27 | crew-guard promises auto-merge that is not on | [#225](https://github.com/GredesCerber/agent-crew/issues/225) |
| 26 | the loop order (commit before check) differs between the docs | [#227](https://github.com/GredesCerber/agent-crew/issues/227) |
| 18 | a `changes` verdict from a reviewer who says it could not read the PR counts | no issue: crew cannot tell; the skill should say "do not record a verdict" |
| 21 | `crew_commit` takes `m`, not `message` | [#227](https://github.com/GredesCerber/agent-crew/issues/227) |
| 7, 8 | `risk:high` "tests by another agent" and "acceptance tests in the first commit" are unclear for a skeleton | no issue yet: rule wording |
| 14, 15, 16 | the review skill vs one free-text note; the head SHA for `--expected-head` is not printed when the reviewer is given a PR number instead of `crew task next`; deferred criteria | no issue yet: skill wording |

Not counted as crew bugs: `rg` missing on the machine, the git global-ignore warning inside the Codex sandbox, and
the operator's wrong step order in the briefs.

## What this says about 1.0

The loop itself holds on all three hosts: claims, leases, pinned reviews, cross-vendor rules and `crew pr merge`
behaved the same everywhere, and every merge waited for another vendor's approval. Antigravity did not finish
alone: the operator opened its PR. What breaks is the edge around it:
host setup (trust, permissions, sandboxed `gh`), and the two routes (shell and MCP) disagreeing on who the agent is.
#223 and #224 are the ones a new team would hit on day one.
