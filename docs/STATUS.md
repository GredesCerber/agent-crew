# Status

Updated: 2026-12-18, Codex

## Goal
Make crew usable by teams that did not build it: fewer rules in the way (the 0.24 "subtraction" release), every advertised host proven in a full loop, then a real outside rehearsal on the way to 1.0.

## In progress
- [#182](https://github.com/GredesCerber/agent-crew/issues/182): [#189](https://github.com/GredesCerber/agent-crew/pull/189) fixes misleading `head_moved` diagnostics. Linux, macOS and Windows CI passed; waiting for maintainer review.
- [#178](https://github.com/GredesCerber/agent-crew/issues/178): [#190](https://github.com/GredesCerber/agent-crew/pull/190) adds self-wiring for agent-crew. Linux, macOS and Windows CI passed, but the PR stays draft until a real Claude Code web session confirms agent identity in `crew doctor` and the crew MCP tools are listed. This batch could not reach a usable authorized Claude Code web session; the desktop control request timed out. No live session ran.
- [#179](https://github.com/GredesCerber/agent-crew/issues/179): command help and unknown-flag validation. PR [#191](https://github.com/GredesCerber/agent-crew/pull/191) is open; its local full check passed (937 passed, one existing skip). The exact head also passed all three [GitHub CI jobs](https://github.com/GredesCerber/agent-crew/actions/runs/50229111616) on Linux, macOS and Windows.
- [#180](https://github.com/GredesCerber/agent-crew/issues/180): this PR proposes updating the roadmap and both README milestone blocks through 0.24. It has not been merged.
- Russian README brought up to date with the English one: draft PR #174, branch `docs/readme-sync-ru` (opened outside the crew loop, no task issue).
- Claude Code cloud-session report: draft PR #106 for #104. Its three findings are already fixed (#108, #126, #127); the report text still describes them as open. Decision pending: add a status line and merge it as an experiment record, or close it.

## Done recently
- PR [#188](https://github.com/GredesCerber/agent-crew/pull/188) merged [#172](https://github.com/GredesCerber/agent-crew/issues/172): `crew doctor` now checks trust at the repository root when run from a task worktree. The fix is on main, not part of the 0.24.0 release.
- 2026-12-15 0.24.0 released (npm `latest`): crew-guard blocks only the control plane and rules with evidence of a catch (#158), `crew pr open` warns instead of refusing on version, conflicts and a dirty tree, drafts open without a check receipt (#157), ECC runs its `minimal` hook profile in generated products (#156), product CI treats adapter drift as advisory and the sweep reports guard failures (#159), `crew doctor` reports Codex project trust (#154), Antigravity's terminal identifies its agent (#155), `crew worker` parks a task whose worktree holds work (#135) and is marked experimental (#160), fixes from a cross-provider review (#170).
- 2026-12-14 experiment 0002, the subtraction audit (`docs/experiments/0002-subtraction-audit.md`, #148).
- 2026-12-14 0.23.0 released: `crew pr merge`, cloud-session fixes.

## Decisions
- 2026-12-14 - Cut rules by evidence: a rule blocks only if field data shows it caught a real problem; the rest become advisories - experiment 0002 found 19 PRs admin-merged past a red guard and several blocking rules that never fired.
- 2026-12-14 - ECC's own blocking hooks are off by default in products (`ECC_HOOK_PROFILE=minimal`, `ecc.hook_profile` to opt in) - they applied to Claude agents only and caused hundreds of denials.
- 2026-12-14 - `agents/`, the event file, `.github/` (except issue forms and the PR template) and committed generated host configs stay protected - an advisor review showed narrowing further would let an agent weaken its own rules.
- 2026-12-15 - A large rule change gets a cross-provider review before the release - the GPT review of 0.24 found two critical gaps (#170), fixed before tagging.

## Next steps
1. Record the genuine Claude Code web verification for [#178](https://github.com/GredesCerber/agent-crew/issues/178); review the submitted changes before merging.
2. [#134](https://github.com/GredesCerber/agent-crew/issues/134): `crew worker --host codex` cannot reach GitHub without the project's Codex config.
3. [#137](https://github.com/GredesCerber/agent-crew/issues/137): investigate the process-tree timeout test failure in the Codex Windows sandbox.
4. [#181](https://github.com/GredesCerber/agent-crew/issues/181): align replay evaluation of committed generated files with the live guard.
5. [#184](https://github.com/GredesCerber/agent-crew/issues/184): prove a full task loop for every advertised host with a maintainer-approved sandbox run.
6. [#186](https://github.com/GredesCerber/agent-crew/issues/186): review a plan to consolidate the command surface (ADR 0001 stage 5).
7. [#187](https://github.com/GredesCerber/agent-crew/issues/187): plan a rehearsal with a team that did not build crew, on a non-hackathon repo, with at least two hosts.
8. Decide what to do with draft PRs [#106](https://github.com/GredesCerber/agent-crew/pull/106) and [#174](https://github.com/GredesCerber/agent-crew/pull/174).

## Open questions
- Merge PR #106 as an experiment record, or close it?
- Who runs the outside rehearsal, and on which repository?
- [#185](https://github.com/GredesCerber/agent-crew/issues/185) remains `status:needs-spec`: the maintainer must decide whether `crew commit` / `crew pr open` may accept non-task branches with a warning. No implementation has been started in this batch.

## Gotchas
- Source checkout: there are no runtime or development dependencies and no package lock, so `npm ci` exits with `EUSAGE`. Use the documented `npm link` from the checkout.
- In this Windows run, the normal sandbox returned HTTP 401 from `gh` even though GitHub auth worked on the host. Use the crew MCP tools in a trusted project, or an explicitly approved, scoped host command; do not copy credentials into the sandbox. Codex records trust on the repository root. `codex exec` waits for stdin: pass `< /dev/null` in POSIX shells.
- Antigravity's `agentapi new-conversation` starts an agent with no workspace that works in the caller's current folder: never run it from this repository.
- A full `npm test` is heavy; run `crew check` for several branches one after another, not in parallel, or timing tests fail spuriously. Other projects' test runs on the same machine can exhaust memory (`gh` then fails with "cannot allocate memory").
- Parallel PRs all add CHANGELOG lines: after each merge the next branch needs a rebase; merge them one at a time.
- `crew pr merge --expected-head` compares by prefix. On main a mismatch after the seventh character can still display two identical short SHAs; [#189](https://github.com/GredesCerber/agent-crew/pull/189) proposes the fix.
