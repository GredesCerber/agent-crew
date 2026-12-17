# Status

Updated: 2026-12-17, Claude

## Goal
Make crew usable by teams that did not build it: fewer rules in the way (the 0.24 "subtraction" release), every advertised host proven in a full loop, then a real outside rehearsal on the way to 1.0.

## In progress
- Russian README brought up to date with the English one: draft PR #174, branch `docs/readme-sync-ru` (opened outside the crew loop, no task issue).
- Claude Code cloud-session report: draft PR #106 for #104. Its three findings are already fixed (#108, #126, #127); the report text still describes them as open. Decision pending: add a status line and merge it as an experiment record, or close it.

## Done recently
- 2026-12-15 0.24.0 released (npm `latest`): crew-guard blocks only the control plane and rules with evidence of a catch (#158), `crew pr open` warns instead of refusing on version, conflicts and a dirty tree, drafts open without a check receipt (#157), ECC runs its `minimal` hook profile in generated products (#156), product CI treats adapter drift as advisory and the sweep reports guard failures (#159), `crew doctor` reports Codex project trust (#154), Antigravity's terminal identifies its agent (#155), `crew worker` parks a task whose worktree holds work (#135) and is marked experimental (#160), fixes from a cross-provider review (#170).
- 2026-12-14 experiment 0002, the subtraction audit (`docs/experiments/0002-subtraction-audit.md`, #148).
- 2026-12-14 0.23.0 released: `crew pr merge`, cloud-session fixes.

## Decisions
- 2026-12-14 - Cut rules by evidence: a rule blocks only if field data shows it caught a real problem; the rest become advisories - experiment 0002 found 19 PRs admin-merged past a red guard and several blocking rules that never fired.
- 2026-12-14 - ECC's own blocking hooks are off by default in products (`ECC_HOOK_PROFILE=minimal`, `ecc.hook_profile` to opt in) - they applied to Claude agents only and caused hundreds of denials.
- 2026-12-14 - `agents/`, the event file, `.github/` (except issue forms and the PR template) and committed generated host configs stay protected - an advisor review showed narrowing further would let an agent weaken its own rules.
- 2026-12-15 - A large rule change gets a cross-provider review before the release - the GPT review of 0.24 found two critical gaps (#170), fixed before tagging.

## Next steps
1. #172: `crew doctor` should accept Codex trust recorded on the repository root (Codex records it there even when run in a task worktree).
2. #134: `crew worker --host codex` cannot reach GitHub without the project's Codex config (advisor-reviewed plan in the issue).
3. #137: the process-tree timeout test fails inside the Codex Windows sandbox.
4. Decide PR #106 and PR #174.
5. Update the roadmap milestones (`docs/ROADMAP.md` still says "Where we are (0.21)"; the README roadmap stops at 0.13–0.21).
6. Remaining audit candidates not yet decided: `not_task_branch` as a warning (a protocol change), the replay not passing the generated-file list (`evals/replay/replay.js`), and the `head_moved` message that shows both SHAs cut to 7 characters.
7. A rehearsal with a team that did not build crew, on a non-hackathon repo, with more than one host.

## Open questions
- Merge PR #106 as an experiment record, or close it?
- Who runs the outside rehearsal, and on which repository?
- Should `crew commit` / `crew pr open` accept work on a non-task branch (with a warning) instead of refusing?

## Gotchas
- Codex on Windows: shell `crew` cannot run inside the Codex sandbox (its sandbox user cannot execute global npm packages); crew works only through the `crew_*` MCP tools, which Codex loads only for a trusted project. Codex records trust on the repository root. `codex exec` waits for stdin: pass `< /dev/null`.
- Antigravity's `agentapi new-conversation` starts an agent with no workspace that works in the caller's current folder: never run it from this repository.
- A full `npm test` is heavy; run `crew check` for several branches one after another, not in parallel, or timing tests fail spuriously. Other projects' test runs on the same machine can exhaust memory (`gh` then fails with "cannot allocate memory").
- Parallel PRs all add CHANGELOG lines: after each merge the next branch needs a rebase; merge them one at a time.
- `crew pr merge --expected-head` compares by prefix: a wrong short SHA is refused with a message that looks like two equal SHAs.
