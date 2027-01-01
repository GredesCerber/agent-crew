**English** | [Русский](COMMANDS.ru.md) · [README](../README.md)

# Commands

`crew help` shows the daily commands, `crew help advanced` the rest (setup, planning, reports, automation), and `crew <command> --help` one command with its arguments:

```text
Start
  crew up      Set up a project, or join one, with one command
  crew doctor  Check that this machine and project are ready

Work
  crew task    Take a task and see it through
               next, claim, release, status, heartbeat, sweep, promote, cleanup, lint
  crew check   Run the project's checks: linter, types, tests
  crew commit  Commit the work of the task
  crew pr      Submit, review and merge the work
               open, review, waive, merge, logs, read
  crew guard   See why a PR may or may not be merged

Team
  crew status  Who does what, and what is stuck
  crew ask     Ask the owner of an area, or a person
  crew inbox   Questions for you, and answers to yours
  crew answer  Answer a question
  crew idea    Record an idea outside your task for the captain
               list, accept, reject
```

The most used ones in detail:

| Command | What it does |
|---|---|
| `crew task next [--area web] [--tier low] [--wait 20]` | the next item for you: own PR to fix, a question to answer or an answer to read, your unfinished task (`resume`), a PR to merge, a review, or a free task for your area and model tier; with `--wait N` it polls once a minute for up to N minutes when idle (the in-chat loop for Codex) |
| `crew task claim <id>` | take a task: label, lease, branch `crew/<id>-...`, separate worktree; when the worktree has no Node dependencies installed, the install command comes right after `cd` in the next steps |
| `crew check` | run lint/types/tests from `crew.config.json`; short error summary, full log in `.crew/logs/`; each step has `timeout_s` (default 600), a hung step is killed and yields `ci_red`. Skipped steps prove nothing: `not_verified` when no step ran and code changed (or the base is unknown) fails like a red check; `not_applicable` when only docs changed; `deferred` when a required tool is missing on this machine (CI runs the step). In a fresh task worktree whose steps run a Node tool and whose dependencies are not installed, it fails in seconds with `deps_missing` and the exact install command (for example `npm --prefix <dir> ci`) and runs no step; `node_modules` older than the lockfile is only a `deps_stale` warning; nothing is checked in CI |
| `crew commit -m "feat: ..."` | commit with `Agent` and `Issue` trailers |
| `crew pr open` | open a PR (only after a green check), task -> `review` |
| `crew pr review <n> --verdict approve\|changes --note "..."` | a reviewing agent's verdict (counted by `crew-guard`; you cannot review your own work) |
| `crew guard --pr <n>` | why a PR does not merge: rules, acceptance tests, review (CI sets the status with `--report`) |
| `crew task status <id> blocked --note "..."` | change the status and leave a handoff |
| `crew task release <id>` / `heartbeat <id>` | give a task back / extend the lease (your own only; someone else's: the captain triaging a stuck task, or a human, with `--force`) |
| `crew shots before\|after --url <page> [--name <screen>]` | before/after screenshot (Playwright) for a task that changes the UI; `crew pr open` shows them as a Before / After table |
| `crew board [--port 4747]` | the captain's console in the browser (no agent tokens): a kanban where you drag a card to another status or onto a person to assign it; a task drawer (goal, acceptance criteria, owner and lease time left, timeline, dependencies, the linked PR; release a stuck lease); Team & roles (areas, who works on what, hand the captain role over); Inbox (accept or reject ideas, answer questions agents asked a person); Discovery (research against its time budget, exit criteria, decisions; read the PRD and approve exactly that revision); Pull requests (review state, checks, crew-guard, the next step); Activity (this week's feed, tasks per day, claim-to-PR time); a Pause team button (`crew:pause`) |
| `crew upgrade [--apply \| --auto]` | update an existing project to the installed version (rules, skills, workflows, agent configs; migrates hk projects). Without a flag: the plan. `--apply` opens the PR from a temporary worktree (your checkout is not touched; idempotent; refuses a downgrade). `--auto`: the unattended pass `crew task next` and `crew tick` run every few hours: open the PR, report it while it waits for a person, move `CREW_HARNESS` after the merge. See "New crew releases reach the project by themselves" |
| `crew ask <area\|@login> --text "..." [--task N] [--human]` | ask the owner of an area; the question is an issue (`crew:question`), the answer arrives in `crew task next` |
| `crew idea "..." [--original "..."] [--from_person login] [--task N]` | record an idea a person suggested outside the current task; the captain sees it in `crew task next`, the digest and the board |
| `crew idea list` / `crew idea accept <n> [--area a] [--priority high\|low]` / `crew idea reject <n> --reason "..."` | captain: decide on ideas; accept turns one into a `needs-spec` task |
| `crew captain` / `crew captain handoff @login [--hours N]` / `crew captain back` / `crew captain policy --mode off\|deputies\|team [--deputies a,b] [--fallback_hours N] [--apply]` | who acts as captain now; hand the role over for a while (if the project allows it); the rule itself, chosen by the repo owner at `crew up` and changed later by the captain or a repo admin (a dry run; `--apply` commits the change on a branch `crew/captain-policy-<mode>` for a PR, never on main). The captain and the rule are read from main's `crew.config.json`, and `crew captain` says when this checkout differs. It also shows when the captain was last active and warns when captain-only steps wait for a silent captain. A refused captain step names the captain, who acts now and why, the captain's last activity and the next command |
| `crew captain set @login [--keep_old] [--apply]` | the captain or a repo admin changes the captain (when the captain is unreachable, for example): a dry run; `--apply` commits main's `crew.config.json` with the new captain on a branch `crew/captain-<login>` and prints the push and PR steps. crew-guard fails that PR by design (protected file) and a human with admin rights merges it, unless the repo turned on `review.captain_rule_changes` and the current captain's GitHub account opened it: then an approval from another member's account lets it pass. `--keep_old` keeps the old captain as a deputy |
| `crew discover plan [--apply]` / `crew discover status` | discovery phase: research questions of `docs/discovery.md` become tasks (captain); status lists what is left before `crew kickoff --apply` and the next command for the first blocker, warns when `spikes/` holds source code (possible workflow drift, never a block) and says that staying in discovery is allowed. `crew digest` and `crew doctor` show the same. Research goes on in build: a new `crew-research` block becomes a follow-up task while the team keeps building, and status lists open, answered and deferred research apart from the initial exit criteria. A reworded question of a block that already has a task is reported and nothing is changed (update the task by hand, or add a block with a new id that mentions it). A task closed as "not planned" is deferred, never answered: in discovery it needs a line `Deferred research <id>: <reason>` in `docs/decisions.md`. If GitHub cannot be read, `plan --apply` refuses and status says the state is unknown |
| `crew inbox [--ack N]` / `crew answer N --text "..." [--human]` | questions waiting for you and answers to yours / answer and close (or hand to a human with `needs-human`) |
| `crew pr waive <n> --rule <r> --reason "..."` | human only: waive a paperwork rule of crew-guard (closes, agent_trailer, not_crew_pr) for the current commit of a PR made outside crew; the review is still required |
| `crew pr logs <n>` | why a PR check is red: the failing step of the CI log, no browser needed |
| `crew pr merge <n> [--expected-head <sha>] [--dry_run]` | human only: merge a PR whose every check is green on its head (exactly that commit), then mark its task done, close it, remove its folder and fast-forward the main folder; a step after the merge that fails is a warning naming the command to run by hand |
| `crew merge-ready [--dry_run]` | merge PRs that are ready (review, green check and crew-guard) but not auto-merged; the scheduled CI job runs it, no agent session needed |
| `crew tick [--every 15] [--checks \| --no_checks]` | when GitHub Actions do not run in the repo (a locked or over-limit account): do their work on this machine, once or every N minutes (return expired leases, run the `check` job for open PRs and post its status, recompute crew-guard, merge ready PRs, promote waiting tasks, update the digest, the `crew upgrade --auto` pass every few hours). PR checks run by themselves while Actions are blocked; `crew doctor` says when they are and why |
| `crew digest [--post]` | team status without an LLM: what needs a human (questions, blocked tasks, waiting tasks whose dependency was closed as not planned), stale leases, PRs waiting, open questions, ideas, idle members, newcomers without an area, the phase, research over budget, who acts as captain and when the captain was last active (a silent captain with nobody else able to act is listed under "Needs a human"); the scheduled CI job keeps it in a pinned issue |
| `crew task cleanup [--dry_run]` | remove worktrees of closed tasks (only those with no uncommitted changes, with work already saved in main or on GitHub and with no git-ignored files of their own, such as a changed `.env`) |
| `crew task lint` | validate `docs/prd.md` offline: all errors at once (line, id, rule) |
| `crew task sweep` / `crew task promote` | return expired leases to the queue (never a claimed task that has an open linked PR) and move a `review` task back to `claimed` when its newest linked PR was closed without merging more than `lease_minutes` ago and no linked PR is open or merged / move `waiting` tasks to `ready` when their dependencies are closed as completed; a task whose dependency was closed as not planned stays `waiting` and is named with the captain's next step (run by CI) |
| `crew kickoff [--apply]` | create issues and epics from the approved PRD (dry run by default) |
| `crew status` | what is in the queue, who does what (a claimed task names the agent session that holds it, `claude/opus@host (@login)`, and its quiet time by the lease rule), what is blocked, review tasks no open PR links to, the captain and when they were last active (with a warning when captain-only steps wait for a silent captain) |
| `crew worker --host codex [--station build\|review]` | **experimental**: a headless loop that staffs one station of the line: `build` takes tasks and runs an agent on each, `review` reviews PRs one per session and counts once the verdict is on the PR (humans only) |
| `crew factory [--days 14]` | the line at a glance: each station (queue → build → review) with its work in progress, median time and skill kit, whether Actions run, the bottleneck and the worker to start for it |
| `crew flow [--days 14]` | how work flows through the stations (queue → build → review), team-wide from GitHub: throughput, lead time, median time per station, the bottleneck and what to do about it, work in progress, merged PRs that closed no task |
| `crew metrics`, `crew eval` | per-agent metrics from the event log / comparing agents on reference tasks |
| `crew skills` / `crew skills add <folder\|git URL\|ecc> [--only a,b] [--preset role]` / `crew skills remove <names>` / `crew skills ecc --on\|--off` | the project skill set under a budget (`skills.max`, default 20): add skills from a folder, a git repo or ECC (a role's picks from `ecc/profile.json`, not the whole plugin), remove them, switch the whole ECC plugin (humans) |
| `crew compliance check` / `disclosure` | event mode: rules check / disclosure file for a submission |
| `crew up`, `crew init`, `crew adapters build`, `crew labels sync`, `crew doctor` | setup (humans; `crew up` does it all, see docs/AGENT-SETUP.md) |
| `crew github setup [--apply] [--local_checks]` | `main` protection, `CREW_HARNESS` variable, labels: the plan, or with `--apply` execute it (humans). An existing `CREW_HARNESS` is not moved while the default branch differs from the installed crew (`crew upgrade --apply` first); `--harness` is applied as given. `--local_checks`: while Actions do not run, `check` and `crew-guard` count from any source, so `crew tick` statuses unblock merges; run it again without the flag once Actions work |
| `crew drift [--command "<shell line>"]` | did this shell command go around the crew workflow (raw `git commit`, `git push` to `main` or of a non-task branch, `gh pr create`, `gh pr merge --admin`)? The Claude Code hook calls it after each Bash or PowerShell call to warn the person at the keyboard; it reports only and approves nothing (humans; see [docs/OPERATOR-WARNINGS.md](OPERATOR-WARNINGS.md)) |
| `crew mcp` | the MCP server: the same commands as `crew_*` tools for agents |

The MCP server runs in the project root, so `crew_check`, `crew_commit`, `crew_pr_open`, `crew_task_claim` and `crew_compliance_check` accept an optional `cwd`: the absolute worktree path from `crew_task_claim -> artifacts.worktree`. Without it the tools work on the root, not on the task branch.

Every command answers in one shape, so the agent never has to guess:

```json
{
  "schema": "crew/v1",
  "status": "error",
  "summary": "Failed: api-test",
  "next_actions": ["fix it and run crew check again"],
  "artifacts": { "log": ".crew/logs/check-2026-12-05T12-00-00.txt" },
  "error": {
    "code": "ci_red",
    "cause_hint": "FAILED tests/test_auth.py::test_login - assert 401 == 200",
    "retry": "fix it and run crew check again",
    "stop_when": "the same error 3 times in a row -> crew task status <id> blocked"
  }
}
```
