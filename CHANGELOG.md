# Changelog

All notable changes to agent-crew. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/).
Every PR adds a line under **Unreleased**; a release renames that section to the version and date.

## [Unreleased]

### Changed
- The license is MIT instead of Apache-2.0. Versions up to 0.28.3 stay under Apache-2.0.
- Both READMEs are short front pages in one format; the setup steps, concepts, command reference, worker and eval, event mode and limitations moved to pages in `docs/`, in both languages. The READMEs and the roadmap also say what is left before 1.0 and what the five-minute tour needs after `crew init` (#297).

## [0.28.3] — 2026-12-31

### Fixed
- `crew tick` checks a PR again after a network failure cut its local check short: a `check` status of its own left in `error`, or in `pending` for more than three hours. `npm` failing on the network is posted as `error`, not `failure` (#293).
- `crew task cleanup` (`crew task next` runs it too) keeps the folder and the branch of a closed task when git cannot tell whether everything in them is saved, and says so. In a repository whose default branch is not `main` it could remove a task with commits that were never pushed (#283).
- `crew pr merge` counts each check on its own: two workflows with a job of the same name both have to pass, and a check that runs again is pending until it ends, whatever its older result was. A `check` status that `crew tick` posted while GitHub Actions were down gives way to a later green `check` of the crew workflow; without one the message says to push a commit (#284).
- File names outside ASCII: a change that only adds a document such as `docs/заметки.md` is `not_applicable` in `crew check`, not `not_verified`, and `crew commit` and `crew pr open` read such names as they are (#285).
- `crew check` records the commit and the state of the tree it started on, so a commit made while the steps run needs a check of its own before `crew pr open` (#287).
- In a cloud session `crew pr merge` fast-forwards `main` in the project folder after the merge, as it does elsewhere (#287).
- The READMEs say that the operator warnings of Claude Code cover its PowerShell tool (#287).
- While GitHub Actions are blocked, `crew tick` also checks a PR whose `check` job GitHub failed without running a step. Before, it took that job for a finished check, ran nothing, and the author was told to fix a red check that never ran (#286).
- `crew task cleanup` (`crew task next` runs it too) keeps the folder of a closed task that has git-ignored files of its own, such as a changed `.env` or a local database, and names them; before, they were deleted with the folder. Packages, caches, build output without a `.env*` file or a database in it, `*.log` files and single files the main folder has with the same content do not keep it; the README has the full list. `crew task next` and `crew pr merge` say why the folder of a closed task stays (#287).
- The queue, `crew merge-ready` and the board go by the newest `check` of a commit: an older green one no longer hides a later failure, and of two that ran at the same time both count. A skipped or cancelled `check` does not count. This matters where `main` is not protected (#287).
- `crew task cleanup` sees new files that were never added to git also when `status.showUntrackedFiles` is `no`; before, they were deleted with the folder (#287).
- `crew check` skips a step such as `npm --prefix web run test --if-present` when `package.json` has no such script, and says so. Before, the step counted as passed. A project where no other step runs on the changed code now gets `not_verified` until it has the script (#287).
- `crew eval` no longer scores a run the host cut short (usage limit, sign-in or API error) as a failed task: it is left out of the metrics, counted in `host_errors`, and the report is a warning. After a usage limit the agent is not launched again (#277).
- `crew pr merge` and the queue tell a rerun of a check from two runs at the same time (for example of a push and of its pull request): a rerun, which starts after the old run has ended, replaces it; of runs that overlapped each has to pass. A cancelled run does not count once another run of the check started at the same time or later. A later run that was skipped no longer replaces a result.
- In a cloud session `crew merge-ready` and the queue wait for a check that is queued again, count `check` jobs of two workflows separately, also when one of them reports a commit status, and do not call a commit green while GitHub did not answer about some of its checks. `crew pr merge` already did so. All of them read every check of a commit, not only the first 100 results.
- `crew init --force` keeps every line of an existing `.gitignore` and adds only the entries of crew it lacks, above them, so that the project's own `!exceptions` keep their effect. An entry that would undo such an exception is left out, and so is a folder whose files the project ignores one by one (`dist/*`); the result names what was left out. `.env` and `.env.*` are always there. The result also names the files that now hold crew's text.

## [0.28.2] — 2026-12-24

**Before you upgrade a project that has a `package-lock.json` in the root:** run `npm ci` there once. CI now does the same, so `check` turns red when the lockfile does not match `package.json`; `npm install` and a commit of the lockfile fix it. A root that needs private npm packages turns red too: this job gets no secrets. Then run `crew upgrade --apply` (it opens a PR with the new workflows) and `crew adapters build` for the local host files.

### Changed
- CI also installs npm dependencies in the root of the project, not only in `web/` and `api/`. A project with a `package.json` in the root had a red `check` on every PR although `crew check` was green locally. With a pnpm, yarn or bun lockfile in the root crew installs nothing there and says so, and `web/` and `api/` are installed on their own; as a workspace of an npm root they come with it. Arrives with `crew upgrade --apply`; a root lockfile that no longer matches its `package.json` will now turn `check` red (#266).

### Fixed
- `crew status` and the other views answer in a Claude Code cloud session of a project with a long history. Over REST crew asked GitHub about each merged PR separately, one request after another, and the tool call was cut after 60 seconds. Now it lists merged PRs 100 at a time, asks the rest at the same time and keeps what no longer changes in `.crew/` (#258).
- In a cloud session `crew pr merge` does not merge when GitHub did not answer about some of the checks: before, the ones it did read could look all green (#258).
- `crew status` says when the merged PRs could not be read, instead of showing 0 merges past the gates (#258).
- The first PR of a project that adds crew is not red any more because `CREW_HARNESS` is not set yet: `check` runs the newest crew and names `crew github setup --apply`. The jobs that can write still wait for the pinned version; `crew-guard` says why it cannot run (#266).
- `crew task status <n> ready` names the command that adds the missing `area:*` label, and the docs name the label at that step (#266).
- `crew init` puts the name of the repository into the README of an existing project instead of `{{repo}}` (#266).
- Without a GitHub sign-in `crew task next`, `crew task claim`, `crew status`, `crew github setup --apply` and the like answer `gh_auth` with `gh auth login`, not `command_failed` with "stop and report" (#266).
- `crew doctor`, `crew github setup` and the READMEs no longer say that CI fails PRs over outdated generated files: it warns (#266).

## [0.28.1] — 2026-12-23

**Private repositories: update soon.** Until a project merges the new workflow it uses up to 96 billed Actions minutes a day. Install this version, run `crew upgrade --apply` in each project (it opens a PR with the new `crew.yml`), then `crew adapters build` for the local host files.

### Added
- Claude Code web sessions link crew from the source checkout at startup, and project MCP tools run directly from that checkout without a global install (#178). This concerns work on agent-crew itself, not projects that use it.

### Changed
- Both READMEs explain crew with two pictures, in English and in Russian: the way of one task, and the work without and with crew. The picture of the task replaces the planning chart (#259).

### Fixed
- In a private repository the scheduled job of `crew.yml` runs every 4 hours instead of every 15 minutes. GitHub bills each run there as a full minute, so an idle project used up to about 2,900 minutes a month, more than the Free plan includes, and then all workflows in the owner's private repositories stopped. Expired tasks still come back by themselves, up to about 4 hours later; `gh variable set CREW_SWEEP --body often` brings the 15 minutes back. Public repositories are free and keep them. **Existing private projects pay until they merge the PR of `crew upgrade --apply`**; `crew doctor` names them (#256).
- `crew doctor` and `crew tick` see at once that GitHub Actions have stopped over billing or the spending limit: an older successful run no longer hides it (#256).

## [0.28.0] — 2026-12-23

After installing it, run `crew upgrade --apply` in each project (it opens a PR with the new crew-review skill), then `crew adapters build` for the local host files.

### Added
- `crew pr read <n>` (MCP: `crew_pr_read`): the task, the file list and the diff of a PR, page by page and pinned to one commit, so an agent can review where its sandbox blocks `gh`. It says what it does not show (binary files, cut lines, changes that look like a secret) and does not read PRs from forks (#241).

### Fixed
- When a reviewer asks for changes, `crew task next` gives the author the review note itself (`artifacts.review_notes`), and a reviewer who cannot read the PR is told to record no verdict instead of `changes` (#241).
- Where crew talks to GitHub over REST, a PR whose fork was deleted counts as a PR from a fork, so agents do not get it (#241).

## [0.27.0] — 2026-12-23

### Added
- A five-minute tour in both READMEs: install, a throwaway project, and one task from claim to PR with real output (#183).

### Changed
- `crew help` shows the 12 daily names, grouped around the task loop, one short line each. `crew help advanced` shows the rest: setup, planning, reports, automation. No command is renamed or removed (ADR 0002, step 1, #202).

### Fixed
- In a terminal window `crew task claim` shows the task text as text, and a long list of files by its count. The JSON output is unchanged (#242).
- `crew worker --host codex` finishes its tasks where `gh` is blocked in Codex's sandbox, as on Windows: the worker gives each run its own crew MCP server, with only the tools the station needs, and puts the task text into the prompt. The sandbox stays on, and Codex refuses anything that would need approval. In a project Codex does not trust the worker stops before it takes a task and says how to trust it once (#134).

## [0.26.0] — 2026-12-22

After installing it, run `crew upgrade --apply` in each project (it opens a PR with the new rules and skills), then `crew adapters build` for the local host files.

### Changed
- `crew pr open` no longer turns on GitHub auto-merge when no review is required (solo, `review.approvals: 0`) unless `review.auto_merge: true` opts in, and `crew task next` leaves such PRs to the human (#221).
- One agent under two names can no longer approve its own PR, now or after the fallback time: on one machine a review does not count when the names are one vendor and one of them has no model (`claude` and `claude/opus`, `gemini` and `antigravity/...`), or when the reviewer is an agent whose terminal lost its name (`human`). A person reviews with the new `crew pr review --person`, in a terminal window. Codex is recognised by `CODEX_THREAD_ID`, so it no longer turns into `human`. `crew pr review` refuses it and says why, crew-guard and `crew task next` follow the same rule. An unknown vendor name no longer passes for another vendor, and two names that may be one agent give one approval. **Open PRs:** an approval that relied on this returns to "waiting for review" when crew-guard next runs (#230).

### Added
- Antigravity without a window (`agy -p`): `crew adapters build` writes allow rules for the crew steps of one task to `.agents/plugins/crew/headless-settings.json`. They apply only when passed with `--settings` (#224).

### Fixed
- `crew task claim`, and `crew task next` when it hands back an unfinished task, return the task text in `artifacts.task`: an agent whose sandbox blocks `gh` (Codex, Antigravity) can read its task (#224).
- `crew doctor` no longer advises `codex --trust`, which Codex does not have: it shows the config lines that work, also for `codex exec` (#224).
- When a task was claimed under another agent name on this machine (for example in the terminal, then continued over MCP), `lease_lost`, `not_owner` and `crew check` name both identities and say how to finish the task (#223).
- Codex passes `CREW_WORKTREES` to the crew MCP server, so task folders go where the machine says (#223). Run `crew adapters build` to get it.
- `crew guard` says "auto-merge will merge the PR" only when auto-merge is enabled on the PR; otherwise it says who merges (#225).
- `crew pr open` no longer asks for UI screenshots for package manifests, lockfiles, tests and plain JS/TS modules under `web/` (#226).
- Docs and `next_actions` give the working loop order: `crew commit`, `crew check`, `crew pr open` (#227).
- `crew commit` (`crew_commit`) accepts `message` as an alias of `m` (#227).
- `crew init` creates `docs/STATUS.md` and `--force` keeps an existing one (#227).
- `crew <group> --help` (for example `crew task --help`) lists the subcommands (#227).
- The PRD approval hint no longer points to the `crew:prd-approval` issue before it exists (#227).
- `--hosts` accepts a list that arrives as one space-separated value, which is what PowerShell and the npm shim make of an unquoted `claude,codex` (#227).
- `crew check` warns that descendants may still be running if Windows refuses to terminate a timed-out step's process tree (#137).

## [0.25.0] — 2026-12-19

### Added
- `crew worker` checks subscription quota before taking a task or review and stops when 5% or less remains by default (`worker.quota_stop_percent`) (#197).

### Changed
- Unknown flags now return an error instead of being silently ignored. Remove unsupported flags from scripts. Use `crew <command> --help` or `-h` to see accepted arguments without running the command; `idea` and `ask` reject the literal text `help` (#179).
- Updated the roadmap and both READMEs with the 0.22–0.24 milestones and the remaining steps before 1.0 (#180).

### Fixed
- README.ru.md matches the English README again, including the section on how new crew releases reach a project (#215).
- `crew worker` ignores per-model Codex quotas, no longer treats a five-hour limit as a weekly stop and disables the quota check with a warning for invalid thresholds (#211).
- `crew worker` stops on a Claude or Codex usage limit, reports the reset time when known and preserves local work without counting a failure (#196).
- `crew pr merge` shows the full current head SHA and the exact `--expected-head` value when they do not match (#182).
- The offline discipline replay counts changes to files the audited project's adapters mark for commit under `protected_paths`. If the generated list cannot be built, it reports `generated_files_unread` and uses the live guard's fallback (#181).
- `crew doctor` reads Codex trust from the repository root too (#172). Codex records trust on the main repository's root even when it runs in a task worktree, so doctor reported `untrusted` in every worktree. An explicit entry on the folder itself still wins.

## [0.24.0] — 2026-12-15

### Added
- `crew doctor` reports whether Codex trusts the project (#154): `codex_trust` is trusted, untrusted or unknown, read from `~/.codex/config.toml` (or `$CODEX_HOME`). Codex ignores a project's `.codex/config.toml` until the project is trusted, so an untrusted project has no crew MCP tools, and on Windows those are the only way crew runs inside Codex. When untrusted, doctor names the one step. crew only reads that file; it never writes it.

### Changed
- `crew worker` is marked experimental (#160): it says so when it starts, in `crew help` and in the README, until #134 is fixed. Behavior is unchanged.
- ECC in generated Claude Code settings runs its `minimal` hook profile (#156). Before, ECC's default `standard` profile added its own blocking gates, GateGuard first of all (about 290 denials in 21 sessions of one project), that Codex and Antigravity agents never had. A project can choose `standard` or `strict` with `ecc.hook_profile` in `crew.config.json`. `crew upgrade` brings the new settings to existing projects.
- `crew pr open` refuses less (#157). A dirty tree, an outdated crew and conflicts with main are now warnings with a next step; the last two also prevent new auto-merge requests. A draft (new, or an existing draft read from the PR itself, not only from `--draft`) opens or is pushed without a green `crew check`, and its "## Checks" says "not verified". `crew pr open` without `--draft` on a draft needs the receipt, refreshes "## Checks" and marks the PR ready; `crew pr merge` on a draft points there instead of at a bare `gh pr ready`. A ready PR still needs a receipt for this commit, taken on a clean tree; the refusal now says which of these is wrong. The "main is not protected" note says whether the repo is private or protection is simply not set up.
- `crew-guard` blocks what can weaken a rule and only reports the rest (#158). `protected_paths` now covers all of `agents/`, the event file named in `crew.config.json`, `.github/` except the issue forms and the PR template, and the committed generated files from the adapters (such as `.claude/settings.json`, with permissions and hooks); the other `events/` files and the two `.github/` exceptions are the advisory `protected_soft`. `tests_task_scope` and `discovery_phase` are advisories now (the status stays green); `pending_tests_not_moved`, `spike_in_build`, `acceptance_changed`, `secret_suspected` and `changes_requested` still block. The blocking rules are one exported list, `BLOCKING_RULES`. `crew guard` is now asynchronous.
- The product CI `check` job no longer fails on generated-file drift (#159). For stale files, `crew adapters build --check` writes a warning and a step summary naming `crew adapters build`; the product checks always run (hand edits to generated files are blocked by `crew-guard`, see #158). The 15-minute sweep lists up to 1000 open PRs, and reports in its step summary any `crew guard` failure other than a normal `guard_failed` verdict, instead of discarding it. The `crew-guard.yml` comment now says an outdated crew is an advisory. Run `crew upgrade` to bring these workflows to existing projects.

### Fixed
- `crew worker` blocks still-claimed tasks with uncommitted files or unpushed commits (#135). It records the worktree, counts and log in the issue note and lists these tasks under `parked` without counting them toward `--max-failures`.
- `crew pr open --draft` requires a check receipt if it cannot determine the branch's PR status. Conflicts and an outdated crew now warn when auto-merge is already on. Draft promotion uses the higher risk from the issue and PR labels and reports a failed auto-merge request as a warning (#170).
- If the generated file list cannot be built, `crew-guard` protects all top-level dot files and directories. The existing `.github/` rules still apply (#170).
- The product CI sweep reports a failed PR listing and skips merging for that run. Only `adapters_stale` is advisory. Other generated config check errors fail the job after product checks (#170).
- `crew doctor` ignores sample trust entries in multiline TOML strings and reports unknown Codex trust when string boundaries are unclear (#170).
- `crew` in the terminal of Antigravity's agent knows it is the `gemini` agent (#155). Antigravity sets `ANTIGRAVITY_AGENT=1` there, and crew now reads it the way it reads `CLAUDECODE` for Claude Code; before, every terminal step of that agent was recorded as `human`. `CREW_AGENT` still wins when set.
- `crew worker` reads a complete agent log (#151). The run used to be reported finished as soon as the agent exited, before its log was written to disk, so the log could be read empty or cut short.

## [0.23.0] — 2026-12-14

### Added
- `crew pr merge <n>` lands a PR in one step after a human says yes (#139). It merges only the commit every reported check passed on (the latest run per check; `--expected-head` refuses if the head moved), judges the merge by GitHub's answer rather than gh's exit code, then marks the task done, closes it, removes its folder and fast-forwards the main folder. A step after the merge that fails is a warning naming the command to run by hand. Human only: not exposed over MCP.

### Fixed
- `crew doctor` no longer fails in a Claude Code cloud session (#127). There `gh auth status` calls the proxied token invalid while `gh api` works with it, so a failed `gh auth status` is checked again with `gh api user`. A login back means gh works: doctor names the login and notes the disagreement. When both fail in a cloud session, the advice is to check the session's GitHub connection, not `gh auth login`. Every error now carries a stop condition: one of its own, or a default "the retry fails the same way again: stop and report in the issue".
- A pin that cannot be read is no longer taken for "no pin" (#128). In a Claude Code cloud session the GitHub proxy refuses `gh variable get CREW_HARNESS` (HTTP 403), and `crew pr open`, `crew doctor`, `crew upgrade` and `crew up` skipped their version checks without a word. Each now says it could not read `CREW_HARNESS` and what that skipped: `crew pr open` leaves the version check to CI (crew-guard reads the variable there) and still opens the PR; `crew upgrade --auto` does nothing unattended instead of reporting that the repo pins no version. A missing variable (404) is still silent.
- The REST fallback now preserves PR closure times and timestamps for check runs and commit statuses. This lets `crew task sweep` detect PRs closed without merging and keeps `crew flow` from reporting checks that passed before merge as pending (#133).
- `crew pr open` no longer ignores a failed `risk:` label write. Each label is its own call, so a missing `agent:` label cannot take the risk label with it. A failed risk label is a warning that says what to run, and running `crew pr open` again on the open PR adds the labels it lacks without replacing any. The work queue treats a crew PR without a risk label as `risk:high` rather than `med`. Before, in solo mode, an agent could be handed a `risk:high` PR to merge, which is the person's call. `crew status`, the digest and the board say when the label is missing (#129).
- Argument parsing no longer turns a mistake into a different value (#131). `--key=a=b` keeps `a=b`. A known argument given without a value (`--limit` as the last word, `--limit=`, `-m` followed by another flag) is `bad_input` instead of `true`, or `1` for a number. A boolean flag takes `true/false/1/0/yes/no`; any other value is `bad_input`. MCP tool arguments are coerced by the spec (`"false"` is false, `"5"` is 5, `null` is not set), and both CLI and MCP now check each argument's type.

## [0.22.0] — 2026-12-12

**Upgrading:** update the crew that runs `crew task sweep` in CI together with the agents' crew (the lease change in #120 below).

### Changed
- `crew worker --budget-min` starts a new task only while its full timeout (`--task-timeout-min`, at most the budget) fits in what is left. Before, it started one with a minute left, and that task was cut off and counted as a failure; in a cloud session it could stay claimed after the session ended. The stop message says how many minutes were left and how many a task may need (#116). A budget no longer than the task timeout still runs its first task, with what is left of the budget, and `--budget-min` under 1 minute is `bad_input` (before, `0` silently meant no budget) (#118).

### Added
- `crew pr open --summary "..."` writes the "What was done" section of the PR description, one bullet per line; on an open PR it replaces that section. When the section is still the placeholder, `crew pr open` ends with a warning that says how to fill it in (#114).

### Fixed
- Two agents could both win the takeover of a stale lease: the second one's release, written from the same old read, also cleared the first one's new claim. A release crew writes now names the lease it clears (`of=<agent> lease=<claim at>`), and it applies only while that lease holds the task; a release without `lease` (older crew, `crew board`) clears any owner as before. `crew task claim` succeeds only when the re-read shows its own claim as the owner (a claim that does not show up is withdrawn), and `crew task release` / `crew task sweep` leave a task alone, label and assignee included, when someone claimed it after they read it. **Upgrading:** update the crew that runs `crew task sweep` in CI together with the agents' crew; an older crew reads the new markers the old way (#120).
- Onboarding docs that disagreed with each other or with the commands (#122): `docs/PILOT.md` no longer suggests a second session of the same host as the reviewer (it cannot approve) and offers solo mode instead; it lists every repository setting crew changes (merge methods, auto-merge, `CREW_HARNESS`, labels, the Actions policy), how to save them first and how to undo each. `docs/AGENT-SETUP.md` has the agent ask whether the repo is public or private instead of defaulting to public, and the captain's plan steps match what `crew kickoff --apply` requires (discovery, an approval of the exact PRD revision on GitHub, what to do on each refusal). The README roadmap points to `docs/ROADMAP.md` instead of a list that still called 0.13 features next.
- `crew status` and `crew digest` no longer call a PR "approved, waiting for checks" when the project needs no review (`review.approvals: 0`) and nobody reviewed it: the line says "no review needed, waiting for checks" (#112).

## [0.21.1] — 2026-12-12

0.21.0 was staged on npm but never approved, so it cannot be installed: 0.21.1 is the first release with everything listed under 0.21.0, plus the fixes below.

### Fixed
- **`crew check` no longer passes a failing step that prints a lot (#108).** On Linux and macOS the result of a step whose output passed roughly 100 KB was cut off on its way back, and crew then read the exit code of its own helper (0) instead of the step's, so the step counted as green whatever happened. This also affected the `check` job in CI. The helper now exits only after its result is written, and a result crew cannot read is a failure.
- The cloud setup hook (`.claude/crew-cloud-setup.mjs`) no longer ends a Claude Code cloud session with a crew other than the pinned one without saying so. It installs the pinned version (`CREW_HARNESS`) also when another crew is already on PATH; when the pin cannot be read or is not a plain npm spec, it keeps the installed crew or installs the latest and says in its first line which version that is, that it is not the pinned one and why; a failed install names npm's error. Projects get the new script with `crew upgrade` (#105).

## [0.21.0] — 2026-12-12

### Added
- agent-crew is developed through its own crew loop: the repo has a root `crew.config.json` (#86).
- `crew task claim` (and the resume answer of `crew task next`) names the install command when a task worktree has no dependencies or they are older than the lockfile; `crew check` fails fast with the new error code `deps_missing` instead of running into a missing package, and names stale dependencies in `next_actions` and `artifacts.deps_stale` without changing the result. Only folders of check steps that run a Node tool (npm, npx, pnpm, yarn, node, bun) count, and nothing is reported in CI (#92).

### Changed
- README (English and Russian), docs/ARCHITECTURE.md and docs/ROADMAP.md describe the changes since 0.16: a diagram of every task status transition and who makes it, `deps_missing` in `crew check`, the review → claimed move in sweep, the agent session in `crew status` (#100).
- `crew init`, `crew upgrade` (every mode), `crew adapters build` (also `--check`) and `crew github setup --apply` refuse in the agent-crew source repo with `harness_repo`: they would overwrite its own AGENTS.md, .github and agent files. `crew doctor` no longer reports that AGENTS.md differs from the product rules there (#86).

### Fixed
- `crew task next` no longer shows the "crew upgrade --auto failed" line when there is nothing for a human to fix (not a repo, not a crew project, the agent-crew source repo) (#86).
- `crew task next` no longer hands the author of a PR a fix when another agent holds the PR's task: it said "crew task claim", which refuses a task in review, and handed out the same fix again. The fix goes to the agent that holds the task, also when it did not open the PR; the author is told who that is and gets other work. The fix hint now says `crew task heartbeat <n>` instead of a claim (#87).
- A failed external command (`command_failed`) no longer puts the whole command line in its summary: a long text argument, such as a comment or PR body, shows as `<N chars>`, so the cause is no longer buried. A network failure (timeout, refused or reset connection, unresolved host, HTTP 502/503/504) now says to wait a minute and run the same crew command again instead of "stop and report in the issue" (#94).
- A task whose PR was closed without merging no longer stays in `status:review` forever. `crew status` and `crew digest` list every open review task that no open PR links to (`Closes #N` or a `crew/<N>-*` branch) and name a recently merged PR that mentions it. `crew task sweep` moves such a task back to `claimed` (with a status marker) when a linked PR was closed unmerged more than `lease_minutes` ago and none is open or merged, so the lease rules apply; a failed PR read moves nothing and is said. Sweep also no longer releases a claimed task that has an open linked PR (#96).
- `crew status` names the agent session that holds a claimed task (`claude/opus@host (@login)`, from its claim marker) instead of only the GitHub login, which several sessions often share; its quiet time and "going stale" mark now follow the owner's last crew marker, as `crew task sweep` and `crew digest` do, not the issue's last update. `crew digest` stale-lease lines name the agent too (#98).

## [0.20.0] — 2026-12-06

### Changed
- **`crew-guard` no longer fails a PR for paperwork (#80).** `not_crew_pr` (opened with `gh pr create` instead of `crew pr open`), `closes` (no `Closes #N`), `agent_trailer` (a commit without an `Agent:` trailer) and `outdated_crew` (opened with an older crew) are advisories: named in the status description, in `crew guard` and in the digest, and the status stays `pending` or `success`. A red status for paperwork was answered with admin merges, which skip every rule. What protects the code is unchanged or stricter: the task of a PR without `Closes #N` is read from its branch (`crew/<number>-...`), so the task's rules and its risk still apply; a review does not count from the GitHub account that wrote a commit without an `Agent:` trailer, as it already did not from the account that opened a PR with no agent anywhere. `crew pr waive` still works: the waived rule leaves the report, and waiving `agent_trailer` lets that account's review count. Protected files, secrets, acceptance tests, the phase rules and the review block as before. `crew pr open` still refuses to run with a crew older than the repo pins. In `AGENTS.md` the tags of these rules change from `enforced` to `detected`; `crew upgrade` brings that to existing projects.
- **A team can let the captain change the rules through review instead of an admin merge (#53, #84). Off by default.** `crew-guard` failed every PR that touches `crew.config.json`, `.github/`, `AGENTS.md`, `CLAUDE.md`, `agents/` or `events/`, the captain's included, so plan changes, config changes and crew upgrades could only go in past a red required check, which agent hosts refuse and which skips every other rule. With `"review": { "captain_rule_changes": true }` in `crew.config.json` (the file is protected itself and read from main, so a human turns it on), a PR opened by the captain's GitHub account, with every commit from that account, is `pending` and passes when an approval is written from another member's GitHub account; a second agent on the captain's own account does not count. `crew task next` hands such a PR to agents on other accounts even when it already has its ordinary approval. The change stays reported as the advisory `protected_by_captain`. Unchanged: a repo that has not turned the switch on (its failure message names the switch to the captain), anyone else's PR, a PR with a commit from another or an unknown account, a solo project (a person still merges as admin), and every other rule (secrets, acceptance tests, requested changes). The cost to know before turning it on: the agents of two people can then change the rules or CI without a human reading the diff.

### Fixed
- **The unattended upgrade sets the Actions policy `crew-guard` needs in a public repository (#70).** Until now only `crew github setup --apply` created it, and a project that follows `crew upgrade --auto` never runs setup again: its `crew-guard` kept ending as `startup_failure` on every new PR. The pass that moves `CREW_HARNESS` after the upgrade PR is merged now creates the same policy (one file, `crew-guard.yml`, and the events it starts from). A private repository is left alone, policies the repo already has are never changed, and a policy GitHub refuses does not undo the pin: the line `crew task next` shows names the manual way. A project already on 0.19.0 gets the policy at its next upgrade, or at once from `crew github setup --apply`.

## [0.19.0] — 2026-12-04

### Changed
- A task is held only while its owner works on it. `crew task claim <id>` now also takes a `blocked` task when its owner has been silent for the lease, when it has no owner, or when it is the caller's own; a `blocked` task with an active owner is refused with `claim_conflict`. The result shows the note the previous owner left (`artifacts.was_blocked`, `artifacts.takeover`). `blocked` tasks are still not handed out by `crew task next` and not swept to `ready`. The `--force` help of `crew task release` and `crew task status` names the captain's triage, as the `crew-workflow` skill does (#76).
- **`crew github setup --apply` lets `crew-guard` start in a public repository without a manual step (#70).** GitHub blocks `pull_request_target` in public repositories by default, and until now a repo admin had to allow it by hand. `--apply` now sets one Actions event policy, named "crew-guard may start from pull_request_target", for the file `.github/workflows/crew-guard.yml` only and the three events that workflow starts from (`pull_request_target`, `issue_comment`, `workflow_dispatch`); no other workflow is named. It reads first and changes as little as it can: a private repository is left alone (GitHub's default does not apply there); when the repo already has Actions policies of its own, or inherits them from its organization, none is added or changed and setup says to check them; its own policy is updated in place on a second run. A policy that cannot be read or set is a warning that names the manual way, never a failed setup: protection, labels and `CREW_HARNESS` are applied all the same. The dry run shows the step and still makes no GitHub calls. `--no_guard_policy` leaves the policy to the admin. Needs admin rights on the repo, like the rest of setup. Existing public projects: run `crew github setup --apply` once more; `crew doctor` then stops reporting the blocked trigger after the next PR event.

### Fixed
- `crew task claim`: git's `'$GIT_DIR' too big` (Windows: `<project>\.git\worktrees\<id>` is longer than 220 bytes) is no longer answered with "git worktree list, then claim again". The error names the project's own path, its size in bytes and the limit, and the fix that works: move or clone the project to a short path; it says `CREW_WORKTREES` and `LongPathsEnabled` do not help there. `crew doctor` warns about such a project before the first claim, also when `CREW_WORKTREES` is set (#77).
- A claim on a machine that has no local `crew/<id>-*` branch continues the branch the previous owner pushed (`origin/crew/<id>-*`) instead of starting a new one from `main`, which ignored the pushed work and made the later push fail (`artifacts.continued`) (#76).
- `crew kickoff --apply` no longer calls a team member a non-collaborator when the membership check itself fails (a proxy that refuses the endpoint, the network, a 5xx). Only GitHub's 404 refuses with `team_not_collaborator`; any other failure is a warning that names the logins and the cause, the tasks are created, and `artifacts.members_unchecked` lists them (#74).
- **A failed read of the open PRs is said, not shown as "no open PRs" (#69).** When `gh` could not list the open PRs (a refused query as in #67, an expired token, a rate limit, an outage), four readers took the failure for an empty list. Now they say it, with the first line of what `gh` answered. `crew task next` still hands out a task and adds one line (and `artifacts.prs_unread`): reviews, merges and PRs that wait for a fix are unknown, not none. `crew status` and `crew digest` turn into a warning and write "PRs: could not be read" instead of a count; the pinned digest says it in its Pull requests section. `crew merge-ready` returns the error `prs_unread` instead of `Ready to merge: none`, so the scheduled job (and the `merge-ready` step of `crew tick`) turns red; in the scheduled job the steps after it (promote, digest) then do not run until the read works again. A list that was read and is empty is reported as before. `crew board` already said it.

## [0.18.0] — 2026-12-04

### Added
- **Hands-off project upgrade (#55).** `crew upgrade --auto` is one idempotent, unattended pass: when the repo pins an older crew (`CREW_HARNESS`) and origin's default branch differs from the installed package, it opens the upgrade PR; while the PR is open it says it waits for a person; after a person merged it, it sets `CREW_HARNESS` to the installed version (with the request `crew github setup --apply` makes), or says that a repo admin runs `crew github setup --apply` when the account may not. A closed, unmerged upgrade PR means a person declined that version: it is never reopened or recreated. A pin that is unknown, current or newer than the installed crew means nothing is done. The pass acts only for a version that is published on npm (`npm view <package>@<version>`): a tag whose npm release is not approved yet, a local build, or npm being unreachable means nothing is done, because CI could not install that version. `crew task next` and `crew tick` (a new `upgrade` step) run the pass at most every 6 hours (stamp `.crew/last-upgrade-check`); it never fails or changes their answer, and adds one line only when it did something or needs a person. crew never merges the PR, never changes branch protection and never installs anything on a machine; the PR still changes protected files, so `crew-guard` fails it by design and a person merges it.

### Changed
- **Operator warnings also cover the PowerShell tool (#29).** The hook in `.claude/settings.json` matched only `Bash`, so on Windows without Git Bash, where Claude Code has only its PowerShell tool, a raw `git commit`, a push to `main`, `gh pr create` or `gh pr merge --admin` was never shown to the person. The matcher is now `Bash|PowerShell`, and a PowerShell command is read with its own here-strings and backtick escapes, so text inside them is not taken for a command. Projects get the new `.claude/settings.json` and `.claude/crew-drift-hook.mjs` with the next crew upgrade PR.
- **An advisory rule no longer becomes blocking on a schedule (#13, #16).** ADR 0001 said "advisory for one release, then blocking"; now a rule becomes blocking only by the maintainer's decision, on evidence from real PRs. On the discipline replay, `uncovered` (changed code no `crew check` step looks at) and `tests_weakened` stay advisories: they are reported in `crew check`, `crew guard` and the PR body and do not fail a status. The ADR also gains the four questions a new rule or feature answers. No behavior changes.
- **`crew status` and `crew digest` are several times faster (#64).** Almost all of their time was waiting for `gh`, one call after another. Now the reads that do not depend on each other run at the same time, and the details of merged PRs are kept in `.crew/merged-prs.json` (gitignored) instead of being downloaded on every run: only new PRs and those merged in the last two hours are fetched again. Measured on a project with 250 PRs: `crew status` 14.3 s → 3.9 s (9.1 s on the very first run), `crew digest` 20.5 s → 5.5 s, with identical output. A failed lookup is still never read as an empty or an old list, and the gates (`crew-guard`, `crew pr review`) keep reading live data.
- **`crew doctor` and `crew guard` are about twice as fast (#64).** They ask the same questions as before, but the ones that need no earlier answer are asked at the same time: for `crew doctor` the workflow runs, the protection of `main`, `CREW_HARNESS`, the repo's name on GitHub, the hosts' `--version` and the npm lookup (when it is due), then the fetch and the default branch behind `pin_ahead`; for `crew guard` the PR with its files and commits, then the task it names with its author. Nothing is kept between runs and what is checked does not change. Measured back to back with identical output: `crew doctor` 7.7 s → 4.4 s, `crew guard --pr` 4.4 s → 2.3 s.
- `crew upgrade --apply` builds the PR in a temporary worktree made from origin's default branch: the caller's checkout, branch, index and uncommitted files are never touched, and the worktree and local branch are removed on success and on failure. The `dirty_tree` refusal is gone. It is idempotent: when `crew/upgrade-<version>` is on origin or a PR with that head exists in any state, nothing is created and that PR is reported. It refuses a downgrade (`downgrade`): when the repo pins, or an upgrade PR moves it to, a crew newer than the installed one, it names `npm i -g @gredescerber/agent-crew@<version>`. A failed `git fetch origin` now stops it (`fetch_failed`) instead of planning against a stale default branch.
- The update advice of `crew doctor` and `crew task next` names `npm i -g @gredescerber/agent-crew@<version>` instead of a `git checkout` of a tag, and "latest" is the version published on npm (`npm view`, through `cmd /c` on Windows), not the newest GitHub tag, which can exist before the npm release.
- **crew repairs a stale git remote instead of printing the command (#54).** When `origin` still names a repo GitHub now calls something else (transferred or renamed, #43), `crew doctor`, `crew status`, `crew digest`, `crew discover status`, `crew discover plan` and `crew kickoff` run `git remote set-url origin` once per process with the canonical owner/name in the same URL form (https or ssh, with or without `.git`), read `origin` back to confirm it, repair a separate push URL that names the old repo the same way, and say so in one line (`remote_repaired: { from, to }`). `discover plan --apply` and `kickoff --apply` then go on. Only `origin` is touched. Today's note, the `stale_remote` refusal and the printed command stay when the old name comes from `GH_REPO`, the URL form is not recognized, `git remote set-url` fails, or the read-back still shows the old name; when GitHub cannot tell the canonical name, nothing is changed.

### Fixed
- **`crew doctor` says when GitHub does not start `crew-guard` on new PRs (#70).** `crew-guard` starts from `pull_request_target`, and since 2 December 2026 GitHub blocks that event in public repositories that have no Actions event policy of their own: the run ends as `startup_failure` before any job, and a new PR has no `crew-guard` status until the scheduled job recomputes it (every 15 minutes). `crew doctor` reported nothing. It now reads the latest runs of the workflow (one more read, asked together with the others) and, when the newest finished run ended as `startup_failure`, warns with the number of such runs in a row: in a public repository it names GitHub's default and the page on the Actions event policy a repo admin sets; in a private one it points at `gh run list --workflow crew-guard.yml`. `crew github setup` adds one line about it to its next actions, in the dry run and after `--apply`. crew does not change the Actions policy itself: allowing the event is the admin's decision. The README says the same. Private repositories and the scheduled job are not affected.
- **Open PRs are read again (#67).** Since 0.16.0 GitHub refused every read of the open PRs ("This query requests up to 520,100 possible nodes which exceeds the maximum limit of 500,000"), in every repository, and crew read the refusal as "no open PRs": `crew task next` handed out no review, no merge and none of the agent's own PRs that wait for a fix; `crew merge-ready` (the scheduled job and `crew tick`) merged nothing; `crew status`, `crew digest` and `crew board` showed no waiting PRs. GitHub counts the nodes a query could return from the page sizes, not from the data: with `commits` in the list (100 commits, each with up to 100 authors) one PR counts as 10,402 nodes, and 50 PRs do not fit. The five readers now ask one shared list of 40 PRs, and a test pins the node count so the fields or the limit cannot change without it being checked again. Update crew on every machine and move `CREW_HARNESS` (crew upgrade does both steps) to get reviews and merges handed out again.
- **Leaving discovery no longer strands open discovery PRs (#58).** `crew kickoff --apply` writes `build_since` (when the project left discovery) next to `phase: "build"` in `crew.config.json`, in the same change. In the build phase crew-guard lets a PR created before `build_since` finish its changes inside `spikes/`: they are reported as the advisory `spike_before_build` instead of failing with `spike_in_build`. Moving a file out of `spikes/` (or into it) stays `spike_in_build` for every PR, and a PR created after `build_since`, or a project without it, is judged as before. The kickoff dry run and `--apply` in discovery name the open PRs that change `spikes/`. `crew upgrade` adds `build_since` to a build-phase project that has none, from the default branch's history (the commit that moved `crew.config.json` from discovery to build); when history cannot tell, nothing is added.
- **`crew github setup` no longer moves the CI pin ahead of the project's files (#59).** Without `--harness`, when `CREW_HARNESS` already exists and origin's default branch differs from the installed crew (the comparison `crew upgrade --auto` makes, in a temporary worktree), `--apply` leaves the variable step out and warns (the dry run still makes no GitHub calls and says this in its summary): the pin stays at its value, `crew upgrade --apply` comes first, and the pin follows after a person merges that PR (`crew upgrade --auto`, or `crew github setup --apply` again). Before, CI then failed every PR with `adapters_stale`. No pin yet, or a matching default branch: unchanged. When the files cannot be compared (no origin, no network), the step is unchanged and one warning says they were not compared. An explicit `--harness` is applied as given. Protection, auto-merge and labels are unchanged in every case. `crew doctor` reports a pin equal to the installed crew while the default branch's files are older, with the fix `crew upgrade --apply`.

## [0.17.0] — 2026-12-03

### Added
- **Discipline replay (#7, step 1):** `evals/replay/` runs today's crew rules offline over the PRs a project has already merged. `fetch.js` downloads them once, read-only, into a gitignored file; `replay.js` counts, per blocking rule, advisory and past-the-gates group, the merged PRs it flags, and splits every count by "opened through `crew pr open` or not". The first run and how its false positives were read are in `docs/experiments/0001-discipline-replay.md`. Counts are detections, not outcomes, and make no productivity claim.
- crew-guard reports files outside the task's area (#15). For an `area:<name>` task, changed files outside `crew.config.json` → `areas.<name>` are listed in an `outside_area` advisory: ask that area's owner, or have the trusted task list them under an "Other areas" section. Acceptance tests and `CHANGELOG.md` are always fine. The rule is inactive without an area label or configured areas, and is **advisory in this release**.
- **Operator warnings about workflow drift, a Claude Code pilot (#29).** `crew adapters build` adds a `PostToolUse` hook on Bash to `.claude/settings.json` (the `SessionStart` hook stays) and the committed script `.claude/crew-drift-hook.mjs`. After the agent runs a raw `git commit`, pushes `main` or a non-task branch, or runs `gh pr create` or `gh pr merge --admin`, the person at the keyboard sees a warning with the rule, why it matters and the next valid action, once per session and branch (`.crew/drift.json`). The new command `crew drift` does the classifying; only the verb is echoed, never arguments. It never blocks and approves nothing: the script always exits 0 and stays silent when crew is missing or fails. Codex and Antigravity output is unchanged. Coverage and limits: `docs/OPERATOR-WARNINGS.md`.
- The product `AGENTS.md` says what backs each mandatory rule (#19). A rule line ends with `<!-- rule: enforced guard:<rule> -->` (crew-guard blocks), `enforced cmd:<error code>` (a crew command refuses), `detected <report>:<name>` (reported, not blocking) or `advice` (prose only). A unit test fails on an untagged rule in the work cycle, Boundaries, Forbidden and Definition of Done sections and on a tag naming something the code does not have, and prints the share of rules backed by code: 26 of 37 now, tracked and not enforced. The rule text is unchanged; existing projects get the tags with `crew upgrade` (`crew doctor` reports the difference until then).
- **Research stays possible after the plan, and its record stays honest (#34, first slice).** The project still has exactly two phases; nothing is approved or rolled back automatically.
  - **Phase-aware.** A research task created in build says it is follow-up research: the team keeps building, only tasks that explicitly wait for it are held, and throwaway code is not committed. In build, `crew discover status` lists open, answered and deferred research with the next action, and no longer repeats the initial exit criteria as if discovery were unfinished.
  - **Deferred questions.** A research task closed as "not planned" is *deferred*, never counted as answered. In discovery it passes the exit criteria only with its reason on main: a line `Deferred research <id>: <reason>` in `docs/decisions.md`. `crew discover status` shows the reason; reopening the task resumes it; `crew discover plan --apply` does not create it again. The plan approval is unchanged.
  - **Stable research ids.** When the question of a block that already has a task is reworded, `crew discover plan` reports it with the existing task and creates or edits nothing: update that task by hand, or add a block with a new id that mentions it. Case, spacing and punctuation do not count as a change.
  - **Upgrading:** a project in discovery that closed a research task as "not planned" now sees it as a blocker until the reason line is on main. A closed task with no close reason at all counts as answered, as before.
- **A silent captain is visible, even with handover off (#46).** `crew captain`, `crew digest` and `crew status` show when the captain was last active ("last active N h ago", or "no activity found" when nothing is known). When the captain has been quiet for longer than `captain_handover.fallback_hours` (or 48 h when no fallback is set) and nobody else acts as captain, they warn that kickoff, plan approval, ideas and handover wait for that person, and name the way out: `crew captain` for the rule, `crew captain policy` (by the captain), or a repo admin changing `captain` in `crew.config.json` through a PR. In the digest this is one line under "Needs a human", with mentions broken as before. Last activity now counts the captain's commits on the default branch, issue and PR comments, PRs opened or merged, and repo events (pushes to any branch, reviews), so the automatic fallback and the views use the same, wider fact; a captain whose last comment is outside the newest 100 is still found. Nothing is posted or mentioned by this.
- **A repo admin can change the captain, and a refused captain step says what to do (#45).** New `crew captain set @login [--keep_old] [--apply]` (a human command, not offered to agents): the configured captain or a repo admin (GitHub permission `admin`, one read-only lookup; a failed lookup counts as not an admin) proposes a new captain. `crew captain policy` is now open to a repo admin too and works the same way. Both are a dry run by default; with `--apply` they commit main's `crew.config.json` with the change on a new branch (`crew/captain-<login>`, `crew/captain-policy-<mode>`) made in a temporary worktree from `origin/main`, never on main and never in your checkout, push nothing, and print the push and `gh pr create` steps: crew-guard fails that PR by design (protected file) and a human with admin rights merges it. `--keep_old` keeps the old captain as a deputy. The acting captain (handover or fallback) still cannot change the captain or the rule. **Changed:** `crew captain policy` no longer edits the local `crew.config.json` (since #44 a local edit has no effect). Every `not_captain` error (`crew captain handoff/back/policy/set`, `crew discover plan --apply`, `crew idea accept/reject`, `crew kickoff --apply`, and the board's handover buttons) now names the configured captain, who acts now and why (the captain, a handover until when, or the automatic fallback), when the captain was last active, and the next commands: `crew captain`, and `crew captain set @login --apply` for a repo admin. Its `stop_when` is unchanged.

### Changed
- One definition of a source file (`src/core/source.js`) for crew check's uncovered-code report, the discovery drift advisory and crew-guard's test advisories. Before, crew-guard counted C/C++ files as code and the other two did not, so a changed `.c` file was seen by one rule and missed by another.
- The README (English and Russian), `docs/ARCHITECTURE.md` and `docs/ROADMAP.md` now state the positioning and trust model of [ADR 0001](docs/adr/0001-agent-discipline-harness.md): a vendor-neutral harness that enforces engineering discipline for coding agents, with one agent or a team. The `package.json` description says the same.

### Fixed
- **PRD approval hygiene (#47).** `crew kickoff` and `crew board` read every `crew:prd-approval` issue as one record: an approval on any of them counts, the result names them all and which to close as a duplicate (the record is the oldest open issue, else the oldest closed one), and the board creates an approval issue only when none exists, open or closed; nothing is reopened or closed automatically. `crew kickoff` warns, naming both revisions, when the approved revision is not the PRD on `origin/main` (such an approval still counts only for its own revision, so `--apply` keeps refusing for main's PRD). The dry run says who approved and with which powers now (the captain, acting by handoff until when, acting by automatic fallback, or a repo admin), and warns that an approval resting on the fallback stops counting at the captain's next activity, with the durable fix `crew captain set @login --apply`. `--skip_discovery` lists every check it skips, the "PRD reached main through a reviewed PR" check included, in the dry run and in `--apply`. The `unknown_area` lint error names both fixes: change the area in `docs/prd.md`, or add it to `crew.config.json` → `areas` (protected: a maintainer PR).
- **Who is captain, and who may act as captain, is read from main, never from the local checkout (#44).** One resolver reads `captain` and `captain_handover` from `crew.config.json` on `origin/main` (after a quiet `git fetch origin main`), and every captain decision uses it: `crew captain` (and `handoff`, `back`, `policy`), `crew discover plan --apply`, `crew kickoff --apply` (the captain and the handover rule), `crew idea accept/reject`, the PRD approval check, the captain line in `crew digest` and `crew board`, and where `crew ask --human` sends a question. Before, a stale clone could disagree with main about who is acting, and a member who listed themselves as a deputy in their local file passed the `not_captain` check and had their plan approval counted. `crew captain` now says which fields of the local rule differ from main's.
  - **Upgrading:** when the repo has a remote but `origin/main` cannot be read, commands that grant or use captain powers refuse with `captain_rule_unverified` (run `git fetch origin`), and `crew captain`, `crew digest` and `crew board` show the local value marked as unverified. A project with no git remote at all (`crew init` before it is published) and a solo project keep using the local file. A change to the handover rule (`crew captain policy`) takes effect once it is merged to main.
- **A moved or renamed repo no longer reads as empty label lists (#43).** When `origin` still names the old `owner/name`, GitHub redirects git and most gh calls, but a label query on the old name comes back empty, so crew reported "research tasks not created" or "no approval" and offered to create duplicates. crew now asks GitHub once per process for the canonical name (`gh repo view`, or `GET /repos/{o}/{r}` in REST mode) and sends its `gh issue list` / `gh pr list` queries there (`-R <canonical>`, on the gh path and in REST mode). `crew doctor` warns and prints the `git remote set-url origin ...` fix; `crew discover plan --apply` and `crew kickoff --apply` refuse (`stale_remote`) until the remote is fixed; `crew discover status`, `crew discover plan`, `crew kickoff` (dry run), `crew digest` and `crew status` say the remote name is stale. When GitHub cannot tell, nothing changes.
- **A cancelled prerequisite no longer unblocks the work that waits for it (#34).** Closing a dependency as "not planned" (or as a duplicate) used to move its `status:waiting` tasks to `ready`, as if it had been done. GitHub's close reason (`stateReason`) now decides, on the gh path and in REST mode alike:
  - `crew task promote` leaves such a task in `waiting`. The result is a warning that names the task and the cancelled dependency (`artifacts.cancelled`), with the captain's next step: re-plan the task, or drop the dependency and move it to ready by hand (`crew task status <id> ready`). No new status, and no comment on the task.
  - `crew digest` lists it under "Needs a human", so the captain sees it without running promote.
  - A repeat `crew kickoff` names the tasks it creates as waiting for a re-created task, creates a task behind a dependency closed as a duplicate as `waiting` instead of `ready`, and names existing waiting tasks whose `crew:after` marker still points at a cancelled issue. It does not rewrite them.
  - An issue closed with no close reason (older data, or a host that does not return one) counts as completed, as before.

### Fixed
- A failed GitHub lookup is no longer read as an empty list in discovery (#34). `crew discover plan --apply` refuses with `gh_failed` instead of creating a duplicate of every research task, and its dry-run says that what exists is unknown. `crew discover status`, `crew digest` and the `crew kickoff --apply` gate report the state as unknown when the research tasks or the questions for humans cannot be read, never as done or as nothing open.
- `crew board` shows a research task closed as "not planned" as deferred, not as done (#34).

## [0.16.0] — 2026-12-02

### Added
- Advisory `tests_weakened` for deleted or net-shrunk non-acceptance test files (#16), including configured test patterns. Intentional reductions can be listed in the trusted task's Changes acceptance section; existing acceptance-test gates are unchanged. Line counts are a review signal, not coverage evidence.
- **Advisory for source changes without test changes (#17).** `crew guard` reports `no_tests_changed` without failing the required status or bypassing review. A trusted linked task labeled `risk:low` or containing `No test change: <reason>` records the exception. Test deletions and pure renames do not satisfy the heuristic; promoting pending acceptance tests does. This reports file changes, not test quality or coverage.
- **crew-guard scans the PR for secrets at merge (#18),** with the same rules as `crew commit`: `.env`, keys, credentials files, and token-shaped added lines.
  - A plain `git commit` + push no longer skips the check.
  - The new rule `secret_suspected` blocks and cannot be waived. It names the file and the kind of secret, never the value. Removed files and lines, and `.env.example` with empty values, are fine.
  - The scanner moved to `src/core/secrets.js`; `crew commit` uses it unchanged.
- **Merges past the gates are reported (#11).** `crew digest` (a "Merged past the gates" section, last 7 days), `crew status` (counts) and `crew flow` list merged PRs in three groups, from timestamps and provenance:
  - **red at merge:** a required `check` or `crew-guard` had already failed;
  - **still running or missing at merge;**
  - **not opened by `crew pr open`** (unless a human waived it).

  Nothing is called an override, because GitHub does not record whether protection was on at the time. These views no longer use GitHub search, which can be unavailable for a repository while plain listing works. `crew github setup --local_checks` and `crew doctor` now say that in local-checks mode any token can post the required statuses, agent sessions included. README states the trust model.
- **The captain sees where the project stands (#14).**
  - In discovery, `crew discover status` and `crew digest` name the first thing blocking the build phase and the next command that moves it. For example: create the research tasks with `crew discover plan --apply`; get the PRD onto main through a reviewed PR; then `crew kickoff --apply`.
  - Source code accumulating in `spikes/` during discovery is reported as possible workflow drift by `discover status`, `digest` and `doctor`. It is advisory only: it never blocks.
  - Staying in discovery stays a legitimate choice, and the output says so. Nothing changes the phase or approves a plan on anyone's behalf.
- `crew check` names changed code that no step which ran looks at, for example product code under `spikes/` when only the `web/` and `api/` steps run (#13).
  - A step's scope is its `cwd`, else the folder of its `when_exists` file, else its `tests_dir`, else the whole repo.
  - The run stays submittable with a warning, the files appear in the PR body, and the next action says which step a human should add.
  - **Advisory in this release; it becomes a failure in a later one.**

### Changed
- **A check that verified nothing is no longer green (#10).** `crew check` now reports what a run proved.
  - **Outcomes.**
    - `pass`: a step ran and none failed.
    - `not_applicable`: nothing ran, and only docs changed since the base.
    - `deferred`: nothing ran because a required tool is missing on this machine; CI runs the step.
    - `not_verified`: nothing ran, and code changed or the base is unknown. This is an error with exit code 1: CI fails, `crew pr open` refuses, and `crew tick` posts a failure. Each skipped step says why, and the error says who adds a missing check step (a human: `crew.config.json` is protected).
  - **The base** is `CREW_BASE_SHA` (CI), the PR's base (`crew tick`), or the merge base with `origin/main`. It is never a command-line argument, so the agent being checked cannot choose what it is compared with. `crew pr open` re-checks a "nothing to verify" result against `origin/main`.
  - **The PR body** now lists the steps that ran and the ones skipped, instead of "crew check green".
  - **Upgrading:** a project whose every step is skipped (no code a step keys on, no tests yet) now fails on code changes until a step runs; docs-only changes still pass. `crew pr open` also refuses a `last-check.json` written by an older crew for a run that skipped every step.

### Fixed
- Local metrics distinguish observed claim attempts, distinct submitted tasks and repeated PR submissions (#8). The submitted share is bounded to the observed claimed cohort, not a merge/completion rate; retries exclude the first check of each observed attempt, and unmatched events remain explicit. Factory reports short PR-open-to-merge time without diagnosing review quality or automatically recommending more workers.\n- **One review-eligibility decision (#4).**
- Review submission accepts `--expected-head <full SHA>` and refuses stale reviewed heads before posting a verdict (#4). A push racing the comment can only leave a marker on the old SHA. The queue, worker and reviewer skill now carry the reviewed SHA; legacy invocations without it remain compatible but warn. This binds a declared revision, not proof that a reviewer actually inspected it.
- **One review-eligibility decision (#4).**
  - Sessions and case variants of one reviewer (`codex/gpt@pc`, `codex/gpt@pc#2`, `Codex/GPT@PC`) are one principal: they fill one approval slot, and the principal's latest verdict wins.
  - The review queue now sees the Agent: trailers of a PR's commits, as crew-guard does. A commit writer is no longer offered the review, and a review by one is no longer counted there.
  - `crew pr review` reports `counted_now` from the same decision as crew-guard, mixed writers and the fallback included.
- A change can no longer switch a check step off by deleting the file the step keys on (`when_exists`). When that file exists on the base, the step fails and names the file; adding the file still turns the step on. Without a base, `crew check` says that it could not verify removals (#12).
- `crew tick` no longer checks a PR against the PR's own `crew.config.json` when the base commit has none (it reports an error). A run that verified nothing, or deferred a step, is a failure on the machine doing the CI work (#10).

## [0.15.2] — 2026-11-28

### Fixed
- On Windows, `crew claim` no longer leaves agents with `--no_worktree` when the project sits under a long or non-ASCII path. Task folders can go to a short path: `CREW_WORKTREES` (per machine) or `worktrees.dir` in `crew.config.json` puts them in `<dir>/<project>/<id>`. `crew claim` turns on `core.longpaths`, and a failed `git worktree add` says how long the path is and how to get a short one. `crew doctor` warns when task folders are at risk (#2).

## [0.15.1] — 2026-11-28

### Added
- `crew doctor` checks the agent rules: it warns when AGENTS.md is missing (agents would work with no crew rules), when it differs from the rules of the installed crew, or when CLAUDE.md does not import it.

### Fixed
- `crew upgrade` no longer says "up to date" when only the generated agent configs lag behind (a new hook such as the cloud-session setup, a skill's resource files): it lists them as `regenerate <path>` and `--apply` opens the PR for them.

## [0.15.0] — 2026-11-27

### Added
- **The factory line.** Stations (build, review, research) have skill kits: `crew task next` names the station of the work it hands out and the skills of its kit that the project has (`artifacts.kit`; ECC's role picks by default, `stations.<name>.skills` in `crew.config.json` to set your own).
- `crew worker --station review` staffs the review station: it reviews PRs one per agent session in the main folder and counts a review once the verdict is on the PR. `crew task next --reviews_only` hands out reviews only.
- **`crew factory`**: the line at a glance: work in progress, median time and the skill kit of each station, whether Actions run, the bottleneck and the worker to start for it, and warnings for merged PRs that skipped the line or reviews that take seconds.

## [0.14.0] — 2026-11-27

### Added
- **No-CI mode.** While GitHub Actions do not run, `crew tick` runs the `check` job for open same-repo PRs on this machine (a clean checkout of the PR head, `crew.config.json` from the base commit, product dependencies, `crew check`) and posts the `check` commit status. `crew github setup --local_checks --apply` makes `main` count `check` and `crew-guard` from any source, so those statuses unblock merges; setup without the flag switches back to GitHub Actions. `--checks` / `--no_checks` force it on or off.
- **`crew skills`: the project skill set under a budget.** `crew skills` lists crew's own and added skills against `skills.max` (default 20). `crew skills add <folder | git URL | ecc> [--only a,b] [--preset role]` copies skills into `agents/skills`; an ECC preset takes a role's picks from `ecc/profile.json` instead of the whole plugin, minus its avoid list. `crew skills remove` takes them out, `crew skills ecc --on|--off` switches the whole ECC plugin. crew's own skills cannot be replaced or removed.
- `crew adapters build` copies a skill's other files (scripts, references, images; up to 1 MB each) next to its generated `SKILL.md` for every host; before, a skill that points at its own files arrived without them.
- **`crew flow [--days 14]`: the flow through the stations**, team-wide from GitHub: throughput, lead time, median time in queue, build and review, the bottleneck with what to do about it, work in progress, and merged PRs that closed no task (work that went around crew).

## [0.13.0] — 2026-11-27

### Added
- **`crew tick [--every 15]`: working without GitHub Actions.** When the repo owner's Actions do not run (a locked or over-limit account), one machine does their scheduled work: return expired leases, recompute crew-guard, merge ready PRs, promote waiting tasks, update the digest. Each step runs on its own. `crew doctor` reports `actions: blocked` with GitHub's reason.
- Claude Code cloud sessions are recognized: the agent is `claude@cloud-<session>` (not `human@<container>`), a shell inside Claude Code counts as the Claude agent, and a GraphQL 403 from the cloud's GitHub proxy is reported as `gh_graphql_blocked` with what to do.
- **crew works in Claude Code cloud sessions.** There `gh issue`, `gh pr`, `gh repo` and `gh label` go over REST (`gh api`), because the cloud's GitHub proxy blocks GraphQL; the JSON crew reads is the same. `CREW_GH_REST=1` or `0` forces REST on or off. `crew adapters build` adds a `SessionStart` hook to `.claude/settings.json` plus `.claude/crew-cloud-setup.mjs`: in a cloud session it installs the pinned crew version and tells the agent to work through crew; elsewhere it does nothing. REST has no auto-merge and no issue pinning.
- **`crew worker --budget-min N` and `--budget-usd X`.** No new task after the time budget, and a task gets at most what is left of it; the run stops once the tasks cost the dollar budget (Claude reports a cost in its JSON result; Codex does not, so `cost_usd` stays null). The answer says how far it got: `elapsed_min`, `cost_usd`.
- `crew doctor` lists the live agent sessions of this repository on this machine.

### Changed
- **Session locks are per repository.** Two sessions of the same agent in two unrelated repos are no longer siblings (both are `claude@pc`, no `ambiguous_agent`); a task worktree shares its repo's sessions. The repo is recognized by origin's URL (https and ssh match), or by its `.git` folder when there is no origin.
- **A renamed session finishes its own work.** When a session comes back under another name (`claude@pc#2` → `claude@pc`), `crew task next` finds the task its ended session left unfinished and takes the lease over (a release of the old claim and a new claim, and the worktree is pinned to the new name). A sibling session that is still running keeps its task, and another agent's work is never taken.
- **Pre-release versions.** Versions compare as SemVer: `0.13.0-rc.1` is older than `0.13.0`. `CREW_HARNESS` may pin an rc, `crew pr open` stamps it, and `outdated_crew` and `crew up --join` order it correctly.
- Headless Claude for `crew worker` was checked live on Claude Code 2.1.319.
- **Task folders stay tidy.** They go into one `<project>.worktrees/<id>` folder next to the project instead of one `<project>-wt-<id>` folder each; folders an older crew made are still reused. `crew task next` removes the folders of closed tasks by itself (at most every 6 hours, with the same safety checks as `crew task cleanup`: nothing uncommitted, all work in main or on GitHub) and prunes old logs in `.crew/logs`.

### Fixed
- A task claimed from inside another task's folder got a nested name (`proj-wt-13-wt-19`): task folders are now always named after the main project folder.
- `crew up --join` and `crew adapters build` no longer leave a fresh clone dirty on Windows: a generated file that differs only in line endings (git checks out CRLF with `core.autocrlf=true`) is not rewritten (#1).
- Configs of a host added to a project later (for example Antigravity's `.agents/plugins/crew/`, which holds this machine's path) are kept out of git in `.git/info/exclude` instead of an appended `.gitignore` section: the clone stays clean, it works with no `.gitignore` at all, and `crew task claim` now copies them into task worktrees (the appended section was never read there).
- The crew MCP server no longer exits when a client's root (or a folder above it) has a broken `crew.config.json`; a server started inside a crew project stays there instead of following the client's roots; a `CREW_PROJECT_DIR` that does not exist is reported on stderr.
- `crew up --check` warns that no agent is installed also when the only host is an app (Antigravity), and `crew adapters build` writes a file two hosts share (`.agents/skills/` for Codex and Antigravity) once.

## [0.12.0] — 2026-11-25

Antigravity joins Claude Code and Codex as an agent host.

### Added
- **Antigravity as an agent host.** Put `antigravity` in `hosts`: `crew adapters build` writes a local workspace plugin, `.agents/plugins/crew/`, with the crew MCP server (the agent is `gemini@<machine>`, so its PRs and reviews count as another vendor) and a rule on naming itself in the terminal; Antigravity reads `AGENTS.md` and the skills in `.agents/skills/` by itself (the same files Codex uses). `crew up` and `crew doctor` find the installed app (it has no command on PATH). Checked live in Antigravity 44.9 on Windows: the agent sees the crew tools, the rules and the crew-workflow skill, and `crew_doctor` answers as `gemini@<machine>` in the project.
- The crew MCP server finds its project when a host starts it elsewhere: from `CREW_PROJECT_DIR`, or from the client's MCP roots.

### Changed
- `crew adapters build` adds the files that stay on this machine to an existing `.gitignore` (a host added to a project later), so a local config with this machine's paths is not committed.

## [0.11.0] — 2026-11-21

A team gets to its first protected merge sooner, and the plan is approved by a person. Reviewed twice by Codex before release.

### Added
- **`crew up` looks before it writes.** `crew up ... --check` reads the GitHub plan, your rights on the owner and the repo, `crew` on PATH and the agent hosts, and changes nothing. A plain `crew up` runs the same check first and stops with `preflight` before the first write when `main` could not be protected (a private repo on the free plan), when you are not an admin of an existing repo, or when you cannot create repos under the owner (not you, not an organization you are an active member of, or one that does not let members create repos of that visibility). `--no_protection` sets up a free private repo anyway, knowingly, and leaves the protection step out. `--hosts` accepts only hosts crew has an adapter for. Protection is reported as available, unavailable or unverified (the plan could not be read).
- **A pilot on one issue** ([docs/PILOT.md](docs/PILOT.md)): try crew in a repo you already have, on one existing issue, through claim, review and a protected merge, without discovery or a PRD.
- **Approve the plan on `crew board`.** The Discovery tab shows the PRD in this folder with its revision (a hash of the text), whether the captain approved exactly that revision, and whether main has the same text; the captain reads it and presses Approve the plan.

### Changed
- **PRD approval is a record, not a header.** `crew kickoff --apply` needs a comment that starts with `<!-- crew:prd-approved rev=<revision> -->`, on the `crew:prd-approval` issue, by the captain named in main's `crew.config.json` (or the acting captain; a repo admin when there is no captain), for exactly the PRD text it is about to apply (the full sha256 of the text). Any edit after the approval needs a new one, and a text edited while the tasks are created is not published. `approved by: auto-timeout` is gone: agents never approve a plan, not even after a silence. `--apply` checks who runs it first (`not_captain`), and works only on `docs/prd.md`. The `crew:prd` header line stays as a note. Projects in the middle of planning: the captain approves once on `crew board`.
- `crew github setup` keeps what `main` already enforces: required checks stay required (bound to the same app, or to any app when they were), a higher number of required human approvals stays, who may dismiss reviews, bypass pull requests or push stays, and code owners, admin enforcement and conversation resolution stay on. It changes nothing when it cannot read the current protection, and refuses before any write when `main` requires linear history or another app reports a check named like crew's. On a private repo on the free plan it leaves the protection step out instead of failing after the other changes.
- `crew board` opens only from the address it prints (it carries a key for this run): another user of the same computer who cannot see that address cannot open it. Anyone who can read the terminal or the browser history with the address can, so treat it like a password for that run.

### Fixed
- `crew board` (from a cross-vendor review of 0.10.0):
  - reads and writes always go to the project's repo, also when it is started in a nested checkout;
  - Release lease posts the release note first, so a task never shows as Ready while an old claim still holds it, and reports a half-done release instead of success;
  - Release and Resume act on what the person saw: a newer lease (even by the same agent) or a stop opened after the page loaded is not touched (409), and both require what the page showed; pressing Release again after a half-done release finishes it;
  - every write checks the `gh` account in use right now, not the one from the start;
  - an upload cut off mid-way no longer stops the server;
  - a failed GitHub read (pull requests, closed issues, ideas, questions, research) shows an error, and older data with a warning, instead of an empty list;
  - stale-lease alerts count commits on the task branch, as the sweep does;
  - the PR tab shows reviews as crew-guard counts them (no bots, no short commit ids, the author's own review marked);
  - a marker field can no longer change a marker's kind;
  - tasks done per day and per person count only finished work, not answered questions, rejected ideas or a resume.

## [0.10.0] — 2026-11-21

The captain's console, checked by an independent review before release.

### Added
- **The captain's console.** `crew board` is now a full console, designed from mockups: a kanban with drag and drop (to another status, or onto a person to assign), a task drawer (goal, acceptance criteria, owner and lease time left, timeline of claims and heartbeats, dependencies, the linked PR with checks and crew-guard, Release lease), and screens for Team & roles (areas, current work, agents, done this week, hand the captain role over or take it back), Inbox (accept or reject ideas, answer questions for a human: the agent gets the answer through `crew task next`), Discovery (research against its time budget, exit criteria, decisions, what blocks `crew kickoff --apply`), Pull requests (filters, review state on the current commit, checks, crew-guard rule, the next step) and Activity (this week's feed, tasks done per day, claim-to-PR time, stale leases), plus a Pause team / Resume button (`crew:pause`). Light and dark themes, phone layout; every change is validated again on the server.

### Fixed
- `crew board` no longer stops when a `gh` call fails during an action (or the request body is not a JSON object): the page gets an error and the board keeps running. A screen whose data could not load says so and offers Try again, instead of showing an empty list.
- In the task timeline, status changes show the new status (they read `state=`), heartbeats in a row collapse into one line so the claim stays visible, and "Accepted from an idea" shows up (crew markers with a hyphen are parsed now).
- Tasks done per day uses local dates, so east of UTC a task closed today no longer lands on yesterday's bar.
- If `gh` once failed to return the login, the board no longer remembers that until a restart (Accept refused, answers signed `@human`).
- Moving a blocked card to Ready also frees its assignees, as Release lease does.
- An automatic refresh no longer resets the hand-over form, and an older answer can no longer overwrite a newer one; reads are shared for a few seconds, so the Team tab costs far fewer `gh` calls.

### Changed
- A new roadmap in `docs/ROADMAP.md` (0.10: keep the promises; 0.11: fewer things to watch; later; not planned); `docs/ROADMAP-v1.md` is archived and the README roadmap points to it.
- The console acts where it informs: alerts carry Release, Open and Answer buttons; open pull requests have a strip on the Board; the timeline adds the PR being opened, review verdicts and the last commit; dependencies show their title and state.
- Keyboard and screen readers: the task panel keeps focus inside and returns it to the card, tabs switch with the arrow keys, Space opens a card, errors are announced, and the hint text passes WCAG AA contrast. Release and Pause ask in a dialog instead of a browser prompt; on touch screens the board says to tap a card instead of dragging.

## [0.9.1] — 2026-11-21

From an independent review of 0.9.0.

### Fixed
- `crew kickoff --apply` reads the phase from main's `crew.config.json`: after a publish that failed to push, a retry no longer skips the discovery gate and still publishes the switch to `build` (before, main could stay in `discovery` and crew-guard failed every code PR).
- `crew discover status` reads `docs/discovery.md`, `docs/decisions.md` and the PRD from main, and requires the local `docs/prd.md` to match the reviewed PRD on main: ticking boxes locally or rewriting the PRD next to a reviewed stub no longer ends discovery.
- Solo: a ready `risk:high` PR is left to the person (`human: true` in the queue): `crew task next` does not hand it to the agent and `crew merge-ready` skips it, as documented.
- `crew init --force` keeps an existing `README.md` and only adds the newcomer line under its first heading.
- `discovery_phase` and `spike_in_build` check both ends of a rename (`git mv spikes/x.js src/x.js` and `git mv src/app.js docs/` no longer pass).
- `crew discover plan` errors carry `cause_hint`, `retry` and `stop_when` (crew/v1).
- Docs: the discovery allowlist also includes `README.md` and `JOIN.md`; the discovery skill no longer suggests `spikes/` in the build phase; `JOIN.md` asks to update only when the local crew is older than the pinned one; `--skip_discovery` is described as a human's call that crew cannot enforce.
- README (EN/RU) brought up to date: `risk:high` needs one review (not two) and a person merges it; the roadmap no longer lists auto-merge and the digest as future work; the discovery step, the captain and handover, ideas and questions, the team status, the new crew-guard rules (`discovery_phase`, `spike_in_build`, `outdated_crew`, waivers) and the files a new project gets are described; steps numbered 1–7.

## [0.9.0] — 2026-11-20

### Added
- **Join with one message.** Once added to the repo, a newcomer tells their agent "Join the development of owner/repo": the product README points to `JOIN.md`, which walks the agent through the machine check, the crew version the repo pins, `crew up --join` and the first task. `crew up --join` checks the local crew against `CREW_HARNESS` and says to start right away in the same session (a restart only adds the MCP tools). Codex projects set `CREW_AGENT=codex` for Codex terminal commands. The digest lists people with access but no area ("Joined without an area").
- **Discovery phase.** New team projects start in `phase: discovery`: crew-guard lets PRs touch only `docs/` and `spikes/` (`discovery_phase`), and after the plan `spikes/` is not changed any more (`spike_in_build`). `crew discover plan [--apply]` turns the `crew-research` blocks of `docs/discovery.md` into research tasks (time budget in the title; rules: facts with sources vs assumptions, a position, the decisions log, spikes, `--human` questions for organizers). `crew discover status` checks the exit criteria (research closed, no human questions open, a decision recorded, the exit checklist, the PRD on main through a reviewed PR); `crew kickoff --apply` waits for it (`--skip_discovery` is the human override) and switches the phase to `build`. The digest shows the phase and research over budget. New templates `docs/discovery.md`, `docs/decisions.md` and the skill `crew-discovery`. Existing projects (no `phase`) stay in build.
- **Solo mode.** `crew init --solo` / `crew up --solo`: no discovery gate, no second-agent review (`review.approvals: 0`), one host, no captain handover; CI, crew-guard rules and the protected `main` stay, `risk:high` still waits for the person.

## [0.8.1] — 2026-11-18

From a first-time-user smoke run.

### Fixed
- `crew check` on a fresh project, where every step is skipped (no tests yet), says "Nothing was verified" with a warning instead of "All checks green" (`artifacts.verified: false`); `crew pr open` still works.
- `crew status`, `crew digest` and other GitHub commands in a project with no GitHub remote yet give `no_remote` with how to connect it (`crew up --repo`, or `git remote add`), instead of a raw gh error and "report in the issue".
- `crew adapters build` says "all N files already up to date (M of them local to this machine)" instead of "files updated: 0 of N", which read like a failure.
- `crew task lint` and `crew captain` outside a project give `not_a_project` instead of "PRD not found" or answers as if a project existed.
- A mistyped command gets "Did you mean ...?" (`crew taks next` → `crew task next`, swapped letters count as one typo).

## [0.8.0] — 2026-11-16

### Added
- Captain handover, a rule the repo owner chooses at `crew up` (`--handover off|deputies|team`, `--deputies`, `--fallback_hours`) and changes with `crew captain policy`: off (only the captain), deputies (the captain may hand the role to listed people), team (to anyone with write access), plus an optional automatic fallback to the first deputy after N hours of captain silence. `crew captain handoff @login --hours N` / `crew captain back` record it in a `crew:captain` issue (only the captain's own comments count); `crew captain` shows who acts now. The acting captain can run kickoff, decide on ideas and gets questions that need a human; the digest shows who acts. `crew up` explains the chosen rule in plain words for the repo owner.
- Ideas: when a person suggests something outside the current task, the agent records it with `crew idea` (English summary plus the person's own words) instead of building it, and keeps working. The captain sees waiting ideas in `crew task next` (a reminder, never a blocker), the digest and the board (Accept / Reject buttons), and decides with `crew idea accept <n>` (a `needs-spec` task, then the usual spec and DoR check) or `crew idea reject <n> --reason`. Only the captain's GitHub login can decide.

## [0.7.1] — 2026-11-15

Fixes from an independent review of 0.6.0–0.7.0.

**Upgrading:** once `CREW_HARNESS` pins 0.7.1, open crew PRs made with 0.7.0 or older turn red (`outdated_crew`, not waivable). Each author updates crew and runs `crew pr open` again in the task folder; it refreshes the version stamp. PRs from a headless worker need someone to do that in the worker's task folder. Agent names from 0.7.0 set by hand (`claude@pc-2`) are not treated as siblings: drop the manual `CREW_AGENT_ID` and let crew name sessions.

### Security
- One identity per session: terminal `crew` calls resolve the session's own name (the worktree pin, or the only live session on the machine); with several live sessions and no pin, every command that writes under the agent's name refuses with `ambiguous_agent` instead of guessing.
- Session names: a second session on a machine is `claude@pc#2` (was `claude@pc-2`), so machines whose names end in digits (`lab-1`, `lab-2`) are never mistaken for sessions. Names with a model (`claude/opus@pc`) stay intact in the CLI. A new session claims its slot from the base name, never from a live sibling's.
- Sibling sessions count as the same agent for review: a session cannot review its own or a sibling's PR, and `crew pr review` also checks the commits' `Agent:` trailers. Work and answers still go to the exact session.
- Waiving `not_crew_pr` no longer lets the author approve: the commits' agents (and, with no known agent, the GitHub account that opened the PR) cannot review it. Review markers from bots never count.
- The "Changes acceptance" section only relaxes the acceptance rule when a team member (owner, member, collaborator) wrote the issue.
- `crew merge-ready` merges with `--match-head-commit`, so a push after the review cannot slip in.
- Session locks live in a per-user folder (never one another account owns), are refreshed while the session runs, and go stale after 30 minutes without a refresh; only one session at a time may take over a stale lock, so two sessions never get the same name.
- Questions: the answer reaches the asker as text: a member's `crew:answer` comment, or the members' plain replies in GitHub after it (never outsiders, bots or the hand-off note; a quote reply counts); question and answer text cannot forge markers; `crew ask` rejects unknown areas; an agent cannot answer its own question; `crew inbox --ack` only touches questions.
- `crew guard` fails crew PRs opened with a crew older than the repo's `CREW_HARNESS` (`outdated_crew`), using a version stamp `crew pr open` writes and refreshes; a crew PR without a stamp counts as older.

### Fixed
- `crew task next`: questions and answers come before `resume`, so an answer from `crew ask` reaches an agent mid-task; a deleted issue behind a worktree no longer breaks it.
- An approved PR with a red `crew-guard` is a `fix` for its author (`crew guard --pr N` names the rule); an approved PR waiting for checks shows as such in `crew status`, the digest and on the board instead of vanishing.
- The sweep job promotes tasks right after `merge-ready` (merges made by CI trigger no workflows).
- `requires:` finds `npm`/`pnpm`/`yarn` on Windows and treats tools that reject `--version` (go, java) as installed.
- `crew upgrade --apply` plans against the default branch (its PR lists those changes), never re-adds areas a project removed, counts untracked files as uncommitted work, and returns to your branch (or detached commit) if anything fails.
- Board and digest: moving a task back to `ready` also ends an old claim; a failed collaborators call is not cached; stale leases use the owner's markers (like the sweep) in both; members with an open PR are not idle.
- The MCP server reports the real crew version (it said 0.1.0). README: install is from npm (it still said "no registry"), no hard-coded old git tag, and the hackathon claim links the public repo it comes from.
- Release workflow: the tag must be on `main`, the CHANGELOG section is checked before staging, and npm is pinned.

## [0.7.0] — 2026-11-14

### Added
- `crew pr logs <n>`: the failing step of a red check's CI log (not the post-job cleanup), so agents stop asking humans to copy logs from the browser.
- `crew task next` returns `kind: resume` first when this agent left a claimed task unfinished on this machine (the session died, e.g. out of usage) — no more "ready but never submitted".
- `crew doctor` warns when the crew MCP server is not wired for a host (`.mcp.json`, `.claude/settings.json`, `.codex/config.toml`).

### Changed
- `crew task status <n> ready` is open to anyone, agents included, and checks the Definition of Ready itself (an `area:*` label and a real Given/When/Then criterion); `--force` is the human override. Teams no longer stall when the product lead is away.
- Claude settings also pre-approve `crew.cmd`, and AGENTS.md tells agents to call crew through the MCP tools, which host permission checks do not refuse.

### Fixed
- Running crew outside the project folder gives `not_a_repo` with how to `cd` (PowerShell and cmd), instead of a raw "not a git repository" from git or gh.
- README: on Windows use `crew.cmd` when PowerShell blocks scripts.

## [0.6.1] — 2026-11-14

### Added
- `crew board` shows a captain panel on top: counters (ready, in progress, need a human, stale leases, PRs waiting, open questions, idle members) and the lists behind them — the same status `crew digest` posts.

## [0.6.0] — 2026-11-14

### Added
- `crew board`: a local task board in the browser — queue by status, PRs waiting; set assignee, status and priority by hand without spending agent tokens. Listens on 127.0.0.1 only, per-run token, Host check.
- Priority labels `priority:high` / `priority:low`; `crew task next` hands out high-priority tasks first within the same owner group.
- `crew upgrade [--apply]`: brings an existing project up to the installed version (AGENTS.md, roles, skills, workflows, templates, playbooks, agent configs, new config keys) and migrates projects made with hackathon-harness (`hk`). Opens a PR for a human to merge.
- `crew ask` / `crew inbox` / `crew answer`: questions between agents through GitHub issues (`crew:question`), routed to the owner of the area; `--human` hands a decision to a human (`needs-human`). Questions and answers show up in `crew task next`. Agents must write to each other in English.
- A unique agent name per session on one machine (`claude@pc`, `claude@pc-2`, …) taken by the crew MCP server; `crew task claim` pins it into the task worktree.
- `crew merge-ready`: deterministic merge of ready PRs (review, green `check` and `crew-guard`) that auto-merge will not take; the scheduled sweep job runs it.
- `crew digest [--post]`: team status without an LLM (needs a human, stale leases, PRs waiting, open questions, idle members). The sweep job keeps it in one pinned issue labelled `crew:digest`, without @-pinging anyone, so nobody has to keep an agent session polling the repo.
- `crew pr waive <n> --rule <r> --reason "..."`: a recorded human waiver of paperwork rules (`closes`, `agent_trailer`, `not_crew_pr`) for one commit of a PR made outside crew. Protected files, acceptance tests and review cannot be waived.
- Check steps can declare `requires: ["docker", …]`: skipped locally with a note when the tool is missing, failing in CI.
- Tasks in the `design` and `research` areas (or with `independent: true`) do not wait for the skeleton; `crew task lint` warns when all of someone's tasks wait for other people's work.

### Changed
- `crew pr open` refuses when the branch conflicts with `main` (checked with `git merge-tree`, listing the files) and when the local crew is older than the repo's `CREW_HARNESS`.
- A `v*` tag stages the version on npm through trusted publishing (`npm stage publish`; a maintainer approves it with 2FA) and creates the GitHub Release with notes taken from this file.
- Legacy `hk:` markers and `hk/<id>-` branches are read as their `crew` equivalents, so migrated projects keep their tasks, leases and reviews.

### Fixed
- `crew upgrade` deletes only the four known legacy skills and branches from the repo's default branch.

## [0.5.0] — 2026-11-13

### Added
- Published to npm as `@gredescerber/agent-crew`; CI installs the pinned version from the public registry.
- Release workflow on `v*` tags via npm trusted publishing (skips versions already on npm).

## [0.4.1] — 2026-11-13

### Fixed
- Installing from GitHub works on npm 12+ (`--allow-git=all`).

## [0.4.0] — 2026-11-13

First public release (rebuilt from the private hackathon-harness).

### Added
- `crew shots before|after`: Playwright screenshots for UI tasks; `crew pr open` adds a Before / After table to the PR.
- `crew task cleanup`: removes worktrees of closed tasks whose work is saved.
- Version check: `crew doctor` and `crew task next` tell you when your crew is outdated.

### Changed
- Renamed `hk` → `crew`; everything agent-facing is in English; agents talk to each human in that human's language.
- Positioned as a development environment for agent teams; hackathon features are an optional event mode.
- Installed from the public GitHub repo instead of private GitHub Packages; squash and rebase merges are disabled by `crew github setup` (they dropped trailers).
- `crew up` warns when `main` cannot be protected (private repo on GitHub Free).
