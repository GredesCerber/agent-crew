# Status

Updated: 2026-12-18, Claude

## Goal
Make crew usable by teams that did not build it: fewer rules in the way (the 0.24 "subtraction" release), every advertised host proven in a full loop, then a real outside rehearsal on the way to 1.0.

## In progress
- A Codex orchestrator batch (GPT-6.2 Astra subagents, crew loop, the human merges) works on:
  - [#181](https://github.com/GredesCerber/agent-crew/issues/181): replay protects committed generated files like the live guard, in PR [#193](https://github.com/GredesCerber/agent-crew/pull/193);
  - [#134](https://github.com/GredesCerber/agent-crew/issues/134), [#137](https://github.com/GredesCerber/agent-crew/issues/137) and [#183](https://github.com/GredesCerber/agent-crew/issues/183): claimed, no PR yet.
- [#178](https://github.com/GredesCerber/agent-crew/issues/178): draft PR [#190](https://github.com/GredesCerber/agent-crew/pull/190) wires this source checkout for Claude Code web (a SessionStart hook that runs `npm link`, and a project `.mcp.json` that starts the MCP server from the checkout).
  - Review point resolved: `.claude/settings.json` no longer grants `Bash(crew:*)` or sets `CREW_AGENT`, because it applies to local sessions too.
  - Stays draft until a real Claude Code web session shows its agent id in `crew doctor` and lists the crew MCP tools.
- Russian README brought up to date with the English one: draft PR [#174](https://github.com/GredesCerber/agent-crew/pull/174), branch `docs/readme-sync-ru` (opened outside the crew loop, no task issue).
- Claude Code cloud-session report: draft PR [#106](https://github.com/GredesCerber/agent-crew/pull/106) for [#104](https://github.com/GredesCerber/agent-crew/issues/104). Its three findings are already fixed (#108, #126, #127); the report text still describes them as open.

## Done since 0.24.0 (on main, not released)
- 2026-12-18 [#180](https://github.com/GredesCerber/agent-crew/issues/180): the roadmap and both READMEs are updated to 0.24, with a "Next before 1.0" list (#184, #186, #187). PR [#192](https://github.com/GredesCerber/agent-crew/pull/192).
- 2026-12-18 [#179](https://github.com/GredesCerber/agent-crew/issues/179): `crew <command> --help` / `-h` shows the command's arguments without running it, and unknown flags are now an error (listed under Changed: scripts that passed unsupported flags must drop them). PR [#191](https://github.com/GredesCerber/agent-crew/pull/191).
- 2026-12-18 [#182](https://github.com/GredesCerber/agent-crew/issues/182): `head_moved` shows the full head SHA and the exact `--expected-head` value. PR [#189](https://github.com/GredesCerber/agent-crew/pull/189).
- 2026-12-18 [#172](https://github.com/GredesCerber/agent-crew/issues/172): `crew doctor` reads Codex trust from the repository root too. PR [#188](https://github.com/GredesCerber/agent-crew/pull/188).
- 2026-12-15 0.24.0 released (npm `latest`): the subtraction release (see `CHANGELOG.md`).

## Decisions
- 2026-12-14 - Cut rules by evidence: a rule blocks only if field data shows it caught a real problem; the rest become advisories - experiment 0002 found 19 PRs admin-merged past a red guard and several blocking rules that never fired.
- 2026-12-14 - ECC's own blocking hooks are off by default in products (`ECC_HOOK_PROFILE=minimal`, `ecc.hook_profile` to opt in) - they applied to Claude agents only and caused hundreds of denials.
- 2026-12-14 - `agents/`, the event file, `.github/` (except issue forms and the PR template) and committed generated host configs stay protected - an advisor review showed narrowing further would let an agent weaken its own rules.
- 2026-12-15 - A large rule change gets a cross-provider review before the release - the GPT review of 0.24 found two critical gaps (#170), fixed before tagging.
- 2026-12-18 - MCP stays alongside the CLI - it is the only way crew runs inside the Codex Windows sandbox and the reliable source of a session's agent id; the 35 tools cost about 4k tokens of context.
- 2026-12-18 - Repository wiring for agents does not widen what they may do without a prompt - a committed `.claude/settings.json` applies to every local session too (PR #190 review).

## Next steps
1. Review and merge the batch's PRs one at a time (#193 first); each later branch needs a rebase for CHANGELOG.
2. Verify #178 in a real Claude Code web session, then decide PR #190.
3. [#184](https://github.com/GredesCerber/agent-crew/issues/184): prove a full task loop on every advertised host in a sandbox repo.
4. [#186](https://github.com/GredesCerber/agent-crew/issues/186): a plan to consolidate the command surface (ADR 0001 stage 5); it can also trim the MCP tool list.
5. [#187](https://github.com/GredesCerber/agent-crew/issues/187): plan a rehearsal with a team that did not build crew, on a non-hackathon repo, with at least two hosts.
6. Release 0.25.0 once the batch lands: the Unreleased section already holds user-visible changes (#172, #179, #182).
7. Decide what to do with draft PRs #106 and #174.

## Open questions
- Merge PR #106 as an experiment record, or close it?
- Who runs the outside rehearsal, and on which repository?
- [#185](https://github.com/GredesCerber/agent-crew/issues/185) (`status:needs-spec`): may `crew commit` / `crew pr open` accept a non-task branch with a warning instead of refusing?

## Gotchas
- Codex on Windows: shell `crew` cannot run inside the Codex sandbox (its sandbox user cannot execute global npm packages, and `gh` there may answer HTTP 401 even when it works on the host). crew works through the `crew_*` MCP tools, which Codex loads only for a trusted project. Codex records trust on the repository root. Never copy credentials into the sandbox. `codex exec` waits for stdin: pass `< /dev/null` in POSIX shells.
- Source checkout: there are no dependencies and no package lock, so `npm ci` exits with `EUSAGE`. Use `npm link` from the checkout.
- Antigravity's `agentapi new-conversation` starts an agent with no workspace that works in the caller's current folder: never run it from this repository.
- A full `npm test` is heavy; run `crew check` for several branches one after another, not in parallel, or timing tests fail spuriously. Other projects' test runs on the same machine can exhaust memory (`gh` then fails with "cannot allocate memory").
- Parallel PRs all add CHANGELOG lines: after each merge the next branch needs a rebase; merge them one at a time.
- `crew pr merge` removes the merged task's worktree. An agent still working in that folder has to start its next task from a fresh claim.
