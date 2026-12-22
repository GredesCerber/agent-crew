# Status

Updated: 2026-12-23, Claude

## Goal
Reach 1.0: crew usable by a team that did not build it. 1.0 needs three things (ROADMAP "Next before 1.0"): every advertised host proven in a full loop ([#184](https://github.com/GredesCerber/agent-crew/issues/184)), a smaller command surface (ADR 0002, [#202](https://github.com/GredesCerber/agent-crew/issues/202)–[#208](https://github.com/GredesCerber/agent-crew/issues/208)) and a passed outside-team rehearsal (`docs/REHEARSAL.md`). No new features before 1.0 (see Decisions).

## In progress
- [#134](https://github.com/GredesCerber/agent-crew/issues/134), taken over from Codex on 2026-12-23: the worker starts the crew MCP server for each Codex run itself, so project trust and `gh` in the sandbox no longer matter. Checked live with gpt-6-luna; its PR follows.
- The sandbox repo `GredesCerber/crew-sandbox-184` (private) still exists; the human deletes it, then its trust entry in `~/.codex/config.toml` goes too.
- [#178](https://github.com/GredesCerber/agent-crew/issues/178): draft PR [#190](https://github.com/GredesCerber/agent-crew/pull/190) wires this source checkout for Claude Code web (a SessionStart hook that runs `npm link`, a project `.mcp.json` that starts the MCP server from the checkout). The committed `.claude/settings.json` grants nothing and sets no `CREW_AGENT`. Stays draft until a real Claude Code web session shows its agent id in `crew doctor` and lists the crew MCP tools.
- Draft PR [#106](https://github.com/GredesCerber/agent-crew/pull/106) for [#104](https://github.com/GredesCerber/agent-crew/issues/104): the Claude Code cloud-session report. Its three findings are already fixed (#108, #126, #127); the text still calls them open.

## Done recently
- 2026-12-23 [#183](https://github.com/GredesCerber/agent-crew/issues/183): a five-minute tour in both READMEs with output of a real 0.26.0 run. PR [#214](https://github.com/GredesCerber/agent-crew/pull/214), started by Codex. Unreleased.
- 2026-12-22 [#202](https://github.com/GredesCerber/agent-crew/issues/202): `crew help` shows the 12 daily names, `crew help advanced` the rest (`src/core/help.js`, ADR 0002 step 1). Unreleased.
- 2026-12-22 [#237](https://github.com/GredesCerber/agent-crew/issues/237): each test file has a temp folder of its own and removes it; tests stay off npm.
- 2026-12-22 0.26.0 released (npm `latest`, [GitHub Release](https://github.com/GredesCerber/agent-crew/releases/tag/v0.26.0)): everything below down to 0.25.0. PR [#235](https://github.com/GredesCerber/agent-crew/pull/235). Existing projects run `crew upgrade --apply`, then `crew adapters build`.
- 2026-12-22 [#230](https://github.com/GredesCerber/agent-crew/issues/230): a review that may be the author's own under another name does not count (`src/core/reviewer.js`, one rule for `crew pr review`, crew-guard and the queue; people review with `--person`). 96 old PRs replayed, no result changed.
- 2026-12-22 [#224](https://github.com/GredesCerber/agent-crew/issues/224): Codex and Antigravity without a window. The claim returns the task text, `crew adapters build` writes allow rules for `agy -p` (crew MCP tools only, used only with `--settings`), `crew doctor` shows Codex config lines that work. Checked live with the smallest Antigravity model.
- 2026-12-22 [#223](https://github.com/GredesCerber/agent-crew/issues/223): a task claimed in the terminal and continued over MCP runs under two names; `lease_lost`, `not_owner` and `crew check` now name both and say how to finish. Codex passes `CREW_WORKTREES` to the MCP server.
- 2026-12-22 [#225](https://github.com/GredesCerber/agent-crew/issues/225), [#226](https://github.com/GredesCerber/agent-crew/issues/226), [#227](https://github.com/GredesCerber/agent-crew/issues/227): crew-guard names who really merges, no screenshot hint for non-UI files, loop papercuts (order commit, check, pr open everywhere). PR [#229](https://github.com/GredesCerber/agent-crew/pull/229).
- 2026-12-21 [#184](https://github.com/GredesCerber/agent-crew/issues/184): experiment 0003 (`docs/experiments/0003-hosts-full-loop.md`): the full loop with the smallest model of each host (Claude Haiku, Codex gpt-6-luna, Antigravity CLI hydrogen-low) in a sandbox repo; three tasks went claim → PR → cross-vendor review → merge. The loop holds; host setup and the shell/MCP identity split break it (#223, #224).
- 2026-12-21 [#221](https://github.com/GredesCerber/agent-crew/issues/221): `crew pr open` no longer turns on auto-merge when no review is required unless `review.auto_merge: true`, and the queue leaves such PRs to the human. Reported by the employee-feedback session. PR [#222](https://github.com/GredesCerber/agent-crew/pull/222).
- 2026-12-21 [#137](https://github.com/GredesCerber/agent-crew/issues/137): `crew check` warns when Windows refuses to kill a timed-out step's process tree. PR [#213](https://github.com/GredesCerber/agent-crew/pull/213).
- 2026-12-19 0.25.0 released (npm `latest`, [GitHub Release](https://github.com/GredesCerber/agent-crew/releases/tag/v0.25.0)): everything below down to 0.24.0. PR [#218](https://github.com/GredesCerber/agent-crew/pull/218).
- 2026-12-19 [#215](https://github.com/GredesCerber/agent-crew/issues/215): README.ru.md matches README.md again (redone from main; draft PR #174 closed as superseded). PR [#216](https://github.com/GredesCerber/agent-crew/pull/216).
- 2026-12-19 [#211](https://github.com/GredesCerber/agent-crew/issues/211): the Codex quota reader treats `rate_limit_reached_type` as a reason, not a window name, raises only the busier window to 100%, reads only the `codex` limit, and an invalid `quota_stop_percent` turns the check off with a log line. Found by the post-merge advisor review of #197. PR [#212](https://github.com/GredesCerber/agent-crew/pull/212).
- 2026-12-19 [#187](https://github.com/GredesCerber/agent-crew/issues/187): `docs/REHEARSAL.md`, the checklist for the outside-team rehearsal (2–4 people, two or more hosts, five tasks in ten working days, the maintainer only observes; pass = first loop within 48 h, 4/5 loops, no maintainer interventions). PR [#201](https://github.com/GredesCerber/agent-crew/pull/201).
- 2026-12-19 [#186](https://github.com/GredesCerber/agent-crew/issues/186): ADR 0002 accepted (`docs/adr/0002-consolidation.md`): 12 names in the default `crew help`, the rest under `crew help advanced`, three folds with one-release aliases (`digest` → `status digest`, `factory` → `flow --factory`, `labels sync` → `github labels`), MCP stays. Follow-ups #202–#208. PR [#200](https://github.com/GredesCerber/agent-crew/pull/200).
- 2026-12-19 [#197](https://github.com/GredesCerber/agent-crew/issues/197): `crew worker` reads the remaining subscription quota before each claim (Codex from its local session logs, Claude from an optional status-line snapshot) and stops with `quota_low` at `worker.quota_stop_percent` (default 5); unknown quota proceeds. PR [#199](https://github.com/GredesCerber/agent-crew/pull/199).
- 2026-12-18 [#196](https://github.com/GredesCerber/agent-crew/issues/196): `crew worker` recognises a Claude or Codex usage-limit exit, releases the task with the reset time, does not count a failure and stops with `usage_limit`. PR [#198](https://github.com/GredesCerber/agent-crew/pull/198).
- 2026-12-18 [#181](https://github.com/GredesCerber/agent-crew/issues/181): the offline replay protects committed generated files like the live guard. PR [#193](https://github.com/GredesCerber/agent-crew/pull/193).
- 2026-12-18 [#180](https://github.com/GredesCerber/agent-crew/issues/180), [#179](https://github.com/GredesCerber/agent-crew/issues/179), [#182](https://github.com/GredesCerber/agent-crew/issues/182), [#172](https://github.com/GredesCerber/agent-crew/issues/172): roadmap to 0.24; `--help` per command and unknown flags are an error; full SHA in `head_moved`; Codex trust read from the repository root.
- 2026-12-15 0.24.0 released (npm `latest`): the subtraction release.

## Decisions
- 2026-12-14 - Cut rules by evidence: a rule blocks only if field data shows it caught a real problem; the rest become advisories - experiment 0002 found 19 PRs admin-merged past a red guard and several blocking rules that never fired.
- 2026-12-14 - ECC's own blocking hooks are off by default in products (`ECC_HOOK_PROFILE=minimal`, `ecc.hook_profile` to opt in) - they applied to Claude agents only and caused hundreds of denials.
- 2026-12-14 - `agents/`, the event file, `.github/` (except issue forms and the PR template) and committed generated host configs stay protected - an advisor review showed narrowing further would let an agent weaken its own rules.
- 2026-12-15 - A large rule change gets a cross-provider review before the release - the GPT review of 0.24 found two critical gaps (#170), fixed before tagging.
- 2026-12-18 - MCP stays alongside the CLI - it is the only way crew runs inside the Codex Windows sandbox and the reliable source of a session's agent id; the 35 tools cost about 4k tokens of context.
- 2026-12-18 - Repository wiring for agents does not widen what they may do without a prompt - a committed `.claude/settings.json` applies to every local session too (PR #190 review).
- 2026-12-18 - No new features before 1.0 unless one gives a big boost - with the author as the only user the project kept growing; "done" is an outside team passing the loop. New ideas become issues for after 1.0.
- 2026-12-19 - Usage limits are the worker's concern, not a separate tool - the quota reader moved into crew (#196, #197); the orchestration-router repository that held the first version is being archived.
- 2026-12-22 - The MCP server never acts under a task folder's pinned name - a running worker or another session could then be impersonated, and the `Agent:` trailer would lie about the vendor; the error explains the way out instead (#223).
- 2026-12-22 - No `command(...)` allow rules for Antigravity, crew MCP tools only - such a rule compares only the start of the line and lets a chained command run outside the sandbox (#224).
- 2026-12-22 - A review needs names that show two agents: on one machine, one vendor with a model missing on either side is treated as one agent; a worker's `-w<pid>` name is its own agent (its terminal and MCP server share it). An agent that lies on purpose is out of scope (#230).

## Next steps
1. Bring the projects that use crew to 0.26.0, solo ones first: until then their `crew pr open` still turns on auto-merge (#221).
2. [#241](https://github.com/GredesCerber/agent-crew/issues/241): PR diff and review notes over MCP, so Codex and Antigravity can review and fix where `gh` is blocked. Small: [#242](https://github.com/GredesCerber/agent-crew/issues/242) (the task text in the terminal output of a claim).
3. [#203](https://github.com/GredesCerber/agent-crew/issues/203): the 30-day usage recount, not before 2027-01-10; #204–#208 wait for it.
4. Find the outside team and schedule the rehearsal from `docs/REHEARSAL.md`.
5. Verify #178 in a real Claude Code web session, then decide PR #190; decide draft PR #106.

## Open questions
- [#185](https://github.com/GredesCerber/agent-crew/issues/185): may `crew commit` / `crew pr open` accept a non-task branch? A GPT-6.3 Astra analysis (2026-12-18) recommends keeping the refusal: zero `not_task_branch` refusals in 584 local metric events, and relaxing it widens what agents can do. Instead, a small task to make the refusal message explain how to get back to the task. Waiting for the maintainer.
- Who is the outside team, and which repository?
- Merge PR #106 as an experiment record, or close it?

## Gotchas
- Codex on Windows: shell `crew` cannot run inside the Codex sandbox (its sandbox user cannot execute global npm packages, and `gh` there may answer HTTP 401 even when it works on the host). crew works through the `crew_*` MCP tools, which Codex loads only for a trusted project. Codex records trust on the repository root. Never copy credentials into the sandbox. `codex exec` waits for stdin: pass `< /dev/null` in POSIX shells.
- Delegating a task to `codex exec` from a Claude session works well this way: claim the task as `codex/<model>`, run `codex exec --sandbox workspace-write -C <worktree>` with a brief that forbids git, gh and crew commit/pr, then the Claude session reviews the diff and runs `crew check`, `crew commit` and `crew pr open`. The sandbox has no network.
- Source checkout: there are no dependencies and no package lock, so `npm ci` exits with `EUSAGE`. Use `npm link` from the checkout. A globally installed `crew` from npm can lag behind main (it stamps its own version into PR bodies).
- Antigravity without a window: `agy -p <prompt> --mode auto --settings .agents/plugins/crew/headless-settings.json --add-dir <task folders>` (docs/AGENT-SETUP.md). Never add `command(...)` allow rules: only the start of the line is compared, and a chained command runs outside the sandbox. `--output-format stream-json` shows what was denied. The older `agentapi new-conversation` starts an agent with no workspace that works in the caller's current folder: never run it from this repository.
- A full `npm test` is heavy; run `crew check` for several branches one after another, not in parallel, or timing tests fail spuriously. Other projects' test runs on the same machine can exhaust memory (`gh` then fails with "cannot allocate memory").
- Parallel PRs all add CHANGELOG lines: after each merge the next branch needs a rebase; merge them one at a time.
- `crew pr merge` removes the merged task's worktree. An agent still working in that folder has to start its next task from a fresh claim.
- Running `crew pr open --summary ...` again on an open PR rewrites its "What was done" section with the new summary.
- In PowerShell, .NET calls such as `[IO.File]::WriteAllText('docs/x.md', ...)` resolve a relative path against the process folder, not the current location: a task-worktree edit can land in the main checkout. Use absolute paths.
