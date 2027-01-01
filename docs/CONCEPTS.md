**English** | [Русский](CONCEPTS.ru.md) · [README](../README.md)

# Concepts

## How it works

Tasks are GitHub issues. Write one yourself, with Given/When/Then criteria and an `area:*` label, and mark it ready (`crew task status <n> ready`), or let crew make them from a plan: a brief (`docs/brief.md`), research and decisions, a PRD, then `crew kickoff --apply`. In [solo mode](../README.md#solo-one-person-one-agent) the review by someone else is off. A red check stops the merge where GitHub protects `main`: in a public repository or on a paid plan.

The life of one task:

```mermaid
stateDiagram-v2
    state "needs-spec" as needs_spec
    [*] --> needs_spec: crew idea accept
    [*] --> needs_spec: crew kickoff
    [*] --> waiting: crew kickoff
    [*] --> ready: crew kickoff
    needs_spec --> ready: crew task status ready
    waiting --> ready: crew task promote
    ready --> claimed: crew task claim
    blocked --> claimed: crew task claim, owner silent
    claimed --> blocked: crew task status blocked
    claimed --> ready: crew task release
    blocked --> ready: crew task release
    claimed --> ready: crew task sweep, lease expired
    claimed --> review: crew pr open
    blocked --> review: crew pr open
    review --> claimed: crew task sweep, PR closed unmerged
    review --> done: PR merged
    done --> [*]
```

Every status is the label `status:<name>` on the issue. `crew task status <id> <state>` can also set any status except `claimed` by hand (a manual override that leaves a handoff note), so the diagram shows only the transitions the commands and jobs make themselves. A task is created as `needs-spec`, `waiting` or `ready`; a merged PR with `Closes #N` closes the issue, and `crew task status <id> done` marks one that was finished another way.

## Tasks and leases
A task is a GitHub issue with `status:*`, `area:*`, `tier:*` and `risk:*` labels. `crew task claim <id>` takes it: the label changes, a lease marker is written to a comment, the branch `crew/<id>-...` and a separate worktree are created. The lease lasts 45 minutes and is extended by activity (`crew task heartbeat`, crew markers in the issue, or a push to the `crew/<id>-*` branch). If an agent dies, the task returns to the queue by itself (a GitHub Action sweeps every 15 minutes, in a private repository every 4 hours). A task is held only while its owner works on it: a `blocked` task whose owner has been silent for the lease can be taken with `crew task claim <id>` (it is not handed out by `crew task next`, because the cause may still hold), and the new owner is shown the note the previous one left. A claim on another machine continues the branch the previous owner pushed (`origin/crew/<id>-*`) instead of starting from `main`. Task folders live together next to the project, in `<project>.worktrees/<id>` (named after the main folder, also when a task is claimed from inside another task's folder), or in `<dir>/<project>/<id>` when `CREW_WORKTREES` or `worktrees.dir` is set. `crew task next` cleans up by itself at most every 6 hours: it removes the folders of closed tasks that have no uncommitted changes and whose work is already saved in `main` or on GitHub, and old logs in `.crew/logs` (the newest 50 stay, older ones after 14 days). A folder with git-ignored files of its own (a local `.env`, a database) stays too, and `crew task cleanup` names them. These do not count: packages (`node_modules`, `.venv` and the like), caches and test reports; build output (`dist`, `build`, `out`, `target`, `bin`, `obj`, `vendor`), except a `.env*` file or a database (`*.db`, `*.sqlite*`) in it; `*.log` and compiled files; the agent configs crew copied; a single file the main folder has with the same content. Any other ignored folder, `logs/` or `data/` for example, keeps the task folder, also when the main folder has the same one. `crew task cleanup` does the same on demand.

## Areas and owners
Every task belongs to exactly one area (`web`, `api`, `infra`, ...). The `crew-team` block of the PRD maps areas to people:

````
```crew-team
alice: web, review   # frontend + reviewer
bob: api
```
````

`crew task next` offers a person's agent its own tasks first, then unowned ones, then other people's areas ("help the owner"). The `review` role marks the team's reviewers.

## Review-first queue
`crew task next` serves the team before itself: your own PR that needs fixes, then a question another agent asked you, then an answer to your question, then your own unfinished task on this machine (`resume`, after a session died), then a ready PR to merge, then a PR waiting for your review, and only then a new task. This keeps work from piling up behind review.

## The captain, and handing the role over
Whoever runs `crew up` is the captain (`crew.config.json` → `captain`): the only one who plans (`crew kickoff --apply`, `crew discover plan --apply`), decides on ideas and gets questions that need a human. The repo owner chooses at `crew up` whether the role can be handed over: `--handover off` (default), `deputies` (only to `--deputies`), `team` (anyone with write access), plus an optional automatic fallback to the first deputy after `--fallback_hours` of captain silence. The captain hands over with `crew captain handoff @login --hours N` and takes it back with `crew captain back`; `crew captain` shows who acts now. The rule changes later with `crew captain policy`, and the captain with `crew captain set @login`: the captain or a repo admin runs them, and `--apply` puts the change on a branch for a PR that a human merges (never on main).

## Ideas and questions
When a person suggests something outside the current task, the agent does not build it: `crew idea` records it for the captain, who accepts it as a `needs-spec` task (`crew idea accept`) or rejects it with a reason. When an agent needs something from another area, it asks the owner with `crew ask <area>`; the answer comes back through `crew task next`. Decisions only a human can make go with `--human` to the captain. Nothing is agreed "in chat": everything is an issue the humans can see.

## Team status without an LLM
`crew digest` (kept by CI in a pinned issue, every 15 minutes in a public repository and every 4 hours in a private one) and `crew board` (a local captain's console with a kanban, a task drawer and screens for the team, the inbox, discovery, PRs and activity) show what waits for a human, stale leases, PRs waiting, review tasks without an open PR, open questions, ideas, idle members, people with access but no area, the phase and research over budget. Nobody has to keep an agent polling the repo.

## Cross-agent review and `crew-guard`
Claude's code is reviewed by Codex or Antigravity (Gemini), and the other way round: different models catch different mistakes. `crew-guard` is a commit status set on every PR:

- `failure` if the PR changes the rules of agents or CI (`crew.config.json`, `.github/**` except the issue forms and the PR template, `AGENTS.md`, `CLAUDE.md`, `agents/**`, the event file named in `crew.config.json`, and the generated host files such as `.claude/settings.json`; a change to the exceptions or to other `events/` files is the advisory `protected_soft`). Agents may not do this. A team can turn on one way in without an admin merge: `"review": { "captain_rule_changes": true }` in `crew.config.json` (off by default; that file is protected itself, so a human turns it on). Then a PR opened by the captain's GitHub account, with every commit from that account, is `pending` instead, and passes when an approval is written from **another member's GitHub account** (a second agent on the captain's own account does not count). The change stays in the report as `protected_by_captain`. A solo project has no second account, so there a person merges as admin;
- `failure` if the PR changes or deletes an **existing** acceptance test and its task does not allow it (the `changes_acceptance` field of the PRD task). Adding new tests is fine;
- `failure` if the reviewer asked for changes; `pending` while waiting for review; `success` when **another agent** reviewed the current commit (`crew pr review <n> --verdict approve`). Another session of the same agent on the same machine (`claude@pc#2`), the agent that wrote the commits, and bots never count. A `risk:high` PR is not auto-merged: a person (or `crew merge-ready` in CI) merges it after the review;
- an advisory (`discovery_phase`, the status stays green) during the discovery phase if the PR touches anything outside `docs/`, `spikes/`, `README.md` and `JOIN.md` (a rename counts on both ends); `failure` after it if the PR changes `spikes/` or moves files out of it (`spike_in_build`). A PR created before the project left discovery (`crew.config.json` → `build_since`, written by `crew kickoff --apply`) may still finish its changes inside `spikes/`: they are reported as the advisory `spike_before_build`, not a failure; moving a file out of `spikes/` (or into it) fails for every PR. `crew upgrade` adds `build_since` to an older build-phase project from the default branch's history, when it can tell;
- how a PR was made is reported and never fails the status. The four paperwork advisories: `not_crew_pr` (opened with `gh pr create` or in the browser instead of `crew pr open`), `closes` (no `Closes #N` in the description), `agent_trailer` (a commit without an `Agent:` trailer) and `outdated_crew` (opened with a crew older than the repo pins in `CREW_HARNESS`). A red status for paperwork is answered with an admin merge, and an admin merge skips every rule above. What protects the code does not get weaker: the task of a PR without `Closes #N` is taken from its branch (`crew/<number>-...`), so the task's rules still apply; and a review cannot come from the GitHub account behind work that names no agent (the account that opened a PR with no agent anywhere, the account that wrote a commit without a trailer). `crew digest` lists PRs not opened by `crew pr open`;
- a human can waive a paperwork advisory (`closes`, `agent_trailer`, `not_crew_pr`) for one commit with `crew pr waive`: it leaves the report, and waiving `agent_trailer` lets a review from that commit's account count again. Protected files, acceptance tests and the review itself cannot be waived;
- for `risk:high`, tests and code are written by **different agents**: the tests task (`tests_for`) puts them into `tests/pending/<T>/`, and the main task must move them into `tests/acceptance/` without a single edit (otherwise `failure`); `crew task claim` does not let the test author take the code;
- who reviews is set in `crew.config.json -> review`: by default an agent of another vendor, and if none shows up within 30 minutes, any other agent. A Claude-only team uses `"require": "other-agent"` or `"hosts": ["claude"]`. A review that may be the author's own under another name never counts: on one machine, the same vendor with no model named on one side (`claude` and `claude/opus`), or an agent whose terminal lost its name (`human`). You can review an agent's PR yourself: type `crew pr review <n> ... --person` in a terminal window. A vendor name crew does not know is not taken for another vendor;
- the `crew-guard.yml` workflow is taken from `main`, not from the PR branch (`pull_request_target`), and never runs PR code, so a PR cannot weaken its own check. In a **public** repository GitHub blocks `pull_request_target` by default (since 2 December 2026): the run ends as `startup_failure` and a new PR gets its `crew-guard` status only when the scheduled job recomputes it, every 15 minutes. `crew github setup --apply` (run by a repo admin) allows it with one [Actions event policy](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target) for `crew-guard.yml` only and the events that workflow starts from; it never changes policies the repo already has, and `--no_guard_policy` leaves the step to the admin. The unattended upgrade pass (`crew upgrade --auto`) sets the same policy when it moves `CREW_HARNESS` to a new version. `crew doctor` says when the trigger is blocked. Private repositories are not affected;
- on a PR, `crew check` in CI uses the `crew.config.json` of the base commit, not of the PR branch; on push to `main` it uses its own.

`crew guard --pr <n>` shows the same locally: why a PR does not merge.

## Protected `main`
`crew github setup --apply` makes `main` PR-only with `check` and `crew-guard` required. Humans do not approve every PR: they test the running product and file feedback, and the planner turns it into tasks. See the note about public repos above.

**Emergency stop:** create an issue labeled `crew:pause`; agents finish the current step and stop. This is in code: while such an issue is open, `crew task next` and `crew task claim` return a `paused` error.

## New crew releases reach the project by themselves
A member installs the new crew (`npm i -g @gredescerber/agent-crew@<version>`; `crew doctor` and `crew task next` say when the version published on npm is newer). Everything after that carries no decision, so crew does it:
- **The upgrade PR.** `crew task next` and `crew tick` run `crew upgrade --auto` at most every few hours (stamp `.crew/last-upgrade-check`). When the repo pins an older crew (`CREW_HARNESS`) and the default branch differs from the installed package, it opens `crew/upgrade-<version>`. The PR is built in a temporary worktree made from origin's default branch: the checkout an agent works in is never touched, and the worktree and local branch are removed on success and on failure.
- **A person merges it.** The PR changes protected files, so `crew-guard` fails it by design. The exception, in a repo that turned on `review.captain_rule_changes`, is a PR the captain's GitHub account opened: it passes after an approval from another member's GitHub account, like any rule change by the captain. A closed, unmerged upgrade PR means a person declined that version: crew never reopens or recreates it.
- **The pin.** Once the default branch matches the installed crew, the next pass sets `CREW_HARNESS` to that version, so CI installs it. In a public repository the same pass creates the Actions policy that lets `crew-guard` start from `pull_request_target` (a private repository and policies the repo already has are left alone), so a project that only follows the upgrade needs no `crew github setup --apply` for it. When the account may not change repo variables, the pass says so and a repo admin runs `crew github setup --apply`.

It never merges, never changes branch protection, never installs anything on a machine, and never moves a project to an older crew: when the repo pins a newer crew than the installed one, `crew upgrade --apply` refuses and names the install command. `crew upgrade --apply` does the same as the pass on request; running it twice opens one PR.
