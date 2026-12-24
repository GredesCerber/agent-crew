# Status

Updated: 2026-12-24, Claude

## Goal
Reach 1.0: crew usable by a team that did not build it. 1.0 needs three things (ROADMAP "Next before 1.0"): every advertised host proven in a full loop ([#184](https://github.com/GredesCerber/agent-crew/issues/184)), a smaller command surface (ADR 0002, [#202](https://github.com/GredesCerber/agent-crew/issues/202)–[#208](https://github.com/GredesCerber/agent-crew/issues/208)) and a passed outside-team rehearsal (`docs/REHEARSAL.md`). No new features before 1.0 (see Decisions).

## In progress
- The sandbox repo `GredesCerber/crew-sandbox-184` (private) still exists; the human deletes it, then its trust entry in `~/.codex/config.toml` goes too.
- Draft PR [#106](https://github.com/GredesCerber/agent-crew/pull/106) for [#104](https://github.com/GredesCerber/agent-crew/issues/104): the Claude Code cloud-session report. Its three findings are already fixed (#108, #126, #127); the text still calls them open.

## Done recently
- 2026-12-24 0.28.2 prepared ([#271](https://github.com/GredesCerber/agent-crew/issues/271)): #258 and #266 below. After the merge: tag `v0.28.2`, then the maintainer approves the staged npm package. A project already on 0.28.1 gets two changed files from `crew upgrade --apply`: `crew.yml` and `crew-guard.yml`.
- 2026-12-24 [#266](https://github.com/GredesCerber/agent-crew/issues/266), in 0.28.2: a team that adds crew to an existing repository no longer stalls on its first PR. CI installs npm dependencies in the root too and runs without `CREW_HARNESS` (`check` only); the missing `area:*` label and a missing sign-in are named. PR [#267](https://github.com/GredesCerber/agent-crew/pull/267). The new `crew.yml` was run on GitHub from a trial PR (npm, npm workspaces, pnpm and yarn roots). Not run live: `crew-guard`, `sweep` and `promote` under their real events with the new files, and any job with `CREW_HARNESS` set.
- 2026-12-24 [#258](https://github.com/GredesCerber/agent-crew/issues/258), in 0.28.2: over REST crew reads at the same time and keeps merged PRs in `.crew/`. In a real cloud session `crew status` took 17 s, then 6 s (it was over 2 minutes, and a tool call is cut after 60 s). `crew pr merge` refuses when some checks were not read. PR [#265](https://github.com/GredesCerber/agent-crew/pull/265).
- 2026-12-24 0.28.1 released (npm `latest`, [GitHub Release](https://github.com/GredesCerber/agent-crew/releases/tag/v0.28.1)): #256, #259 and #178 below. PR [#262](https://github.com/GredesCerber/agent-crew/pull/262). A project already on 0.28.0 gets one changed file from `crew upgrade --apply`: `.github/workflows/crew.yml`.
- 2026-12-23 [#178](https://github.com/GredesCerber/agent-crew/issues/178): PR [#190](https://github.com/GredesCerber/agent-crew/pull/190) wires this source checkout for Claude Code web (a SessionStart hook that runs `npm link`, a project `.mcp.json` that starts the MCP server from the checkout). The committed `.claude/settings.json` grants nothing and sets no `CREW_AGENT`. Checked on 2026-12-23 in a real cloud session started on the branch: `agent_id` is `claude@cloud-...`, crew runs from the checkout, 36 crew MCP tools are there and `crew_doctor` answers. `crew_status` was too slow there; fixed in #258.
- 2026-12-23 [#259](https://github.com/GredesCerber/agent-crew/issues/259): two pictures in both READMEs (`docs/images/how-it-works*.svg`, `without-and-with*.svg`), in the style of agent-playbook. They are linked by their full address on main, like `tour.svg`.
- 2026-12-23 [#256](https://github.com/GredesCerber/agent-crew/issues/256): the scheduled job of a product runs every 4 hours in a private repository (it was up to 2,900 billed minutes a month), every 15 minutes in a public one or with `CREW_SWEEP=often`. In 0.28.1; a private project keeps paying until its `crew upgrade --apply`.
- 2026-12-23 0.28.0 released (npm `latest`, [GitHub Release](https://github.com/GredesCerber/agent-crew/releases/tag/v0.28.0)): #241 below. PR [#253](https://github.com/GredesCerber/agent-crew/pull/253). Existing projects run `crew upgrade --apply`, then `crew adapters build`: the crew-review skill changed.
- 2026-12-23 [#241](https://github.com/GredesCerber/agent-crew/issues/241): `crew pr read` gives a reviewer the task and the diff in pages pinned to one commit, and `crew task next` gives the author the review note, so both work where `gh` is blocked. PR [#251](https://github.com/GredesCerber/agent-crew/pull/251). Live: a Codex worker reviewed, a Codex agent fixed after a review, Antigravity reviewed (with a test-only allow list: reviews stay out of its unattended tool list).
- 2026-12-23 0.27.0 released (npm `latest`, [GitHub Release](https://github.com/GredesCerber/agent-crew/releases/tag/v0.27.0)): everything below down to 0.26.0. PR [#248](https://github.com/GredesCerber/agent-crew/pull/248). A project already on 0.26.0 needs only the new package, its files do not change.
- 2026-12-23 [#245](https://github.com/GredesCerber/agent-crew/issues/245): both READMEs start with a plain sentence and a picture; the repository description and topics match (approved by the maintainer).
- 2026-12-23 [#134](https://github.com/GredesCerber/agent-crew/issues/134): `crew worker --host codex` gives each run its own crew MCP server with only the tools the station needs, and starts only in a project Codex trusts. Two live tasks reached a PR with gpt-6-luna. [#242](https://github.com/GredesCerber/agent-crew/issues/242): the task text reads as text in a terminal.
- 2026-12-23 [#183](https://github.com/GredesCerber/agent-crew/issues/183): a five-minute tour in both READMEs with output of a real 0.26.0 run. PR [#214](https://github.com/GredesCerber/agent-crew/pull/214), started by Codex.
- 2026-12-22 [#202](https://github.com/GredesCerber/agent-crew/issues/202): `crew help` shows the 12 daily names, `crew help advanced` the rest (`src/core/help.js`, ADR 0002 step 1).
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
1. See one scheduled run of the new `crew.yml` in a private repository: the job must run on `23 */4 * * *` and be skipped on `*/15 * * * *`. Not checked live yet. Of the repositories the maintainer's account can see (2026-12-24), the only private one with the crew schedule is the sandbox `crew-sandbox-184`, still on the old file (its open upgrade PR is for 0.27.0).
2. Upgrade [matstat-lab](https://github.com/GredesCerber/matstat-lab), the only other project with the crew workflows (public, pinned to 0.22.0, its scheduled workflow is switched off by hand), from its own session: `crew upgrade --apply`, then `crew adapters build`.
3. [#203](https://github.com/GredesCerber/agent-crew/issues/203): the 30-day usage recount, not before 2027-01-10; #204–#208 wait for it.
4. Find the outside team and schedule the rehearsal from `docs/REHEARSAL.md`.
5. Finish the 0.28.2 release: tag, approval on npm, then check `npm view @gredescerber/agent-crew dist-tags`.
6. The maintainer decides draft PR #106.

## Known gaps (left on purpose, no issue yet)
- `crew inbox`, `crew idea` and `crew merge-ready` do not name a missing GitHub sign-in; `crew inbox` answers "To answer: 0".
- `crew tick` posts a red `check` for a pnpm or yarn root (`deps_missing`).
- CI: a `web/` that only holds workspaces (`web/*`) and has its own dependencies is not installed; an `npm-shrinkwrap.json` in the root is ignored.
- The five-minute tour in the READMEs cannot be followed past `crew init`, and `uv` is missing from the prerequisites.

## Open questions
- Should `crew task next` return expired tasks itself when it finds nothing to do, so that a private project does not wait up to 4 hours? The advisor suggested it (2026-12-23); left out of #256 as a new behaviour before 1.0.
- [#185](https://github.com/GredesCerber/agent-crew/issues/185): may `crew commit` / `crew pr open` accept a non-task branch? A GPT-6.3 Astra analysis (2026-12-18) recommends keeping the refusal: zero `not_task_branch` refusals in 584 local metric events, and relaxing it widens what agents can do. Instead, a small task to make the refusal message explain how to get back to the task. Waiting for the maintainer.
- Who is the outside team, and which repository?
- Merge PR #106 as an experiment record, or close it?

## Gotchas
- The README picture is linked by its full address on main (`docs/images/tour.svg`), because the npm page shows it too: moving or renaming it breaks the pages of versions already released.
- Codex on Windows: shell `crew` cannot run inside the Codex sandbox (its sandbox user cannot execute global npm packages, and `gh` there may answer HTTP 401 even when it works on the host). crew works through the `crew_*` MCP tools, which Codex loads only for a trusted project. Codex records trust on the repository root. Never copy credentials into the sandbox. `codex exec` waits for stdin: pass `< /dev/null` in POSIX shells.
- Delegating a task to `codex exec` from a Claude session works well this way: claim the task as `codex/<model>`, run `codex exec --sandbox workspace-write -C <worktree>` with a brief that forbids git, gh and crew commit/pr, then the Claude session reviews the diff and runs `crew check`, `crew commit` and `crew pr open`. The sandbox has no network.
- Source checkout: there are no dependencies and no package lock, so `npm ci` exits with `EUSAGE`. Use `npm link` from the checkout. A globally installed `crew` from npm can lag behind main (it stamps its own version into PR bodies).
- Antigravity without a window: `agy -p <prompt> --mode auto --settings .agents/plugins/crew/headless-settings.json --add-dir <task folders>` (docs/AGENT-SETUP.md). Never add `command(...)` allow rules: only the start of the line is compared, and a chained command runs outside the sandbox. `--output-format stream-json` shows what was denied. The older `agentapi new-conversation` starts an agent with no workspace that works in the caller's current folder: never run it from this repository.
- A full `npm test` is heavy; run `crew check` for several branches one after another, not in parallel, or timing tests fail spuriously. Other projects' test runs on the same machine can exhaust memory (`gh` then fails with "cannot allocate memory").
- A test that reaches GitHub by mistake passes where `gh` is signed in and fails in CI. Run a new test once with `GH_CONFIG_DIR` set to an empty folder.
- Parallel PRs all add CHANGELOG lines: after each merge the next branch needs a rebase; merge them one at a time.
- `crew pr merge` removes the merged task's worktree. An agent still working in that folder has to start its next task from a fresh claim.
- Running `crew pr open --summary ...` again on an open PR rewrites its "What was done" section with the new summary.
- In PowerShell, .NET calls such as `[IO.File]::WriteAllText('docs/x.md', ...)` resolve a relative path against the process folder, not the current location: a task-worktree edit can land in the main checkout. Use absolute paths.
