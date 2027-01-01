**English** | [Русский](README.ru.md)

# agent-crew

**AI coding agents say "done" too early. agent-crew does not take their word for it: no pull request goes to review until the checks are green, and no agent approves its own work.**

![crew claims a task, shows a red check, then a green one, and opens a pull request that waits for another reviewer](https://raw.githubusercontent.com/GredesCerber/agent-crew/main/docs/images/tour.svg)

**A vendor-neutral Agent Development Harness: it enforces engineering discipline for coding agents (Claude Code, Codex, Antigravity, more through adapters) in code and CI, on top of GitHub Issues and Pull Requests.**

It makes any coding agent a predictable participant in a GitHub engineering process. The right way to work is the shortest path: `crew task claim`, `crew commit`, `crew check`, `crew pr open`. On the wrong way the command refuses, or a required check blocks the merge, or the deviation is detected and reported.

It works with one agent as well as with a team. Leases, a worktree per task and the review queue let several agents follow the same rules without colliding; they are a means, not the point. The decision, the evidence behind it and what the project will not do are in [ADR 0001](docs/adr/0001-agent-discipline-harness.md). The hackathon features of the predecessor `hk` are an optional [event mode](#event-mode).

---

## Five-minute tour

You need Node.js 22+, git and a logged-in GitHub CLI (`gh auth login`). Install crew, check the machine and make a throwaway project. Nothing is created on GitHub yet:

```bash
npm install -g @gredescerber/agent-crew
crew doctor
crew init crew-tour --solo
```

```text
✔ Project created: …/crew-tour (stack web-fastapi, hosts claude, solo)
  files: 18
  solo: true
  next:
    → cd crew-tour
    → git add -A && git commit -m "chore: crew init"
    → gh repo create <you>/<name> --private --source . --push (or crew up for the whole setup)
```

**One task, from start to finish.** You write an issue with acceptance criteria and an `area:*` label, mark it ready (`crew task status 13 ready`) and tell your agent to work. These are the commands it runs. The output is from a real run of crew 0.26.0 in a test repo with several agents, shortened to the lines that matter.

To run them yourself, the project has to be on GitHub first (the `next` lines above, or `crew up` from [Quick start](#quick-start)), and the default stack also needs [uv](https://docs.astral.sh/uv/) for its Python side.

The agent takes the task. While it works, nobody else can take the same one. It gets a branch and a folder of its own, and goes to that folder:

```text
$ crew task claim 13
✔ Claimed #13: Greet a person by name
  branch: crew/13-greet-a-person-by-name
  worktree: …/13
```

It writes the test from the acceptance criteria first. The code is not there yet, so the check is red:

```text
$ crew check
✖ Failed: web-test
    actual: 'hello',
    expected: 'hello, Ann',
  next:
    → fix and run crew check again
```

It writes the code, commits, and checks the commit. Only then does crew let it open a PR that is ready for review:

```text
$ crew commit -m "feat: greet a person by name (#13)"
✔ Commit 8a42661: feat: greet a person by name (#13)

$ crew check
✔ All checks green (web-lint, web-test; …)
  sha: 8a42661…
  verified: true

$ crew pr open --summary "- hello(name) greets by name; hello() is unchanged"
! PR opened: …/pull/14 (… auto-merge not enabled; the agent that crew task next hands the merge to will merge after checks and required reviews pass)
  reviews_needed: 1
  next:
    → review: an agent from another vendor (not claude), approvals needed — 1: …
```

The author cannot approve this PR: another agent, or you, reviews it. If the agent skips the check, `crew pr open` refuses and says what to do.

**Next:** the [one-issue pilot](docs/PILOT.md) tries this on a repository you already have. [Quick start](#quick-start) sets up a new project, alone or with a team. When you are done with the tour, delete the `crew-tour` folder.

## Why

Coding agents already have the tools for good engineering: issues, pull requests, `AGENTS.md`, CI, worktrees. On their own they still make the same mistakes:

- they start without clear requirements, or declare the work done too early;
- they "turn CI green" by weakening a test or editing the CI config;
- they change files outside their task, and lose the work when a session dies;
- nobody reviews their code, or an agent approves its own work;
- with several agents, two take the same task, a crashed agent leaves a task stuck, and each vendor's instruction files drift apart.

`AGENTS.md` explains the rules but cannot make anyone follow them. The people who run the agents make operating mistakes too.

![Without crew and with it. Two agents take the same task: one task has one agent, others get the next one. Nobody knows who is doing what: crew status shows who has what and what is stuck. An agent stops and its task hangs: the task comes back to the queue by itself if it has no pull request yet. An agent edits the rules or CI to pass the checks: the crew-guard check turns red and a person decides.](https://raw.githubusercontent.com/GredesCerber/agent-crew/main/docs/images/without-and-with.svg)

agent-crew answers with a small protocol on top of GitHub, enforced by code and CI rather than by prose. It holds rules at three levels:

- **Prevented:** the command refuses. `crew pr open` does not open a PR without a green full `crew check` of the current commit, and `crew task claim` does not hand out a task another agent holds.
- **Blocked:** a required check fails at merge. `crew-guard` fails a PR that changes the agents' rules or the CI config, or an existing acceptance test its task does not allow to change.
- **Detected:** reported after the fact. `crew guard` flags a code change that comes with no test change, and a test file that was deleted or shrunk, without failing the PR.

What code does not check stays in `AGENTS.md` as advice. Every refusal says what to do next (`retry`, `stop_when`, `next_actions`).

What it enforces catches the mistakes of honest agents: it is not a security control against an agent that sets out to forge a review, or against an admin who merges past the checks. Such merges are not hidden: `crew digest`, `crew status` and `crew flow` list the PRs merged with a required check red or still running, and the ones not opened by `crew pr open`.

## What it consists of

| Part | What it is | What it does |
|---|---|---|
| **The `crew` CLI** | a small dependency-free Node.js program (also an MCP server) | The short path: take a task, check the code, commit, hand in the work, review. The same commands for every agent; they refuse a wrong move and say what to do instead |
| **Checks** | GitHub Actions (`check`, `crew-guard`), branch protection of `main` | What a command cannot refuse fails at merge: red tests, a changed rule file, an acceptance test changed without the task's permission and, in a team, a missing review by another agent |
| **Reports** | `crew digest`, `crew status`, `crew flow` | Show people what got past the checks and what waits for them; computed from GitHub, no LLM involved |
| **Rules** | `AGENTS.md`, roles, skills | The handbook: what to do, when to stop, what is forbidden. One text for every vendor; `crew adapters build` generates each agent's own config files |

Everything lives in **GitHub**: Issues are the task queue, Pull Requests are the hand-in, Actions are the checks. There is no separate server. Agents run **on the team members' machines, on their own subscriptions**.

In a team each task has one executor: a lease on the issue, a separate worktree and branch, and a queue that puts reviews before new tasks. A single agent uses the same commands: in [solo mode](#solo-one-person-one-agent) the checks and the protected `main` stay, while the discovery phase, the second-agent review and the captain handover go.

**Language rule:** everything written to GitHub (issues, PRs, commits, comments) and everything agents write to each other is English. Agents talk to each human in that human's language.

## How it works

![One task goes through crew. One agent takes it and nobody else gets it meanwhile. It works in its own folder and branch. With red checks the pull request does not go to review. In a team another agent or a person reviews it, never the author. A red check stops the merge to main; after the merge the task closes by itself.](https://raw.githubusercontent.com/GredesCerber/agent-crew/main/docs/images/how-it-works.svg)

Tasks are GitHub issues. Write one yourself, with Given/When/Then criteria and an `area:*` label, and mark it ready (`crew task status <n> ready`), or let crew make them from a plan: a brief (`docs/brief.md`), research and decisions, a PRD, then `crew kickoff --apply`. In [solo mode](#solo-one-person-one-agent) the review by someone else is off. A red check stops the merge where GitHub protects `main`: in a public repository or on a paid plan.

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

## Quick start

**Fastest: one message to an agent.** The agent reads [docs/AGENT-SETUP.md](docs/AGENT-SETUP.md) and sets everything up itself. Ready-to-paste messages for the captain, a member and the plan are at the end of that file. The commands behind them:

```bash
# captain: first look (changes nothing), then create the project, the GitHub repo, invitations and protection of main
crew up --repo owner/name --public --check
crew up --repo owner/name --public --invite alice,bob

# member: accept the invitation, clone, build local agent configs
crew up --join owner/name
```

What stays manual, because an agent must not or cannot do it: logging in (`gh auth login`, Claude, Codex, Antigravity) and confirming project trust in Codex.

**Private repo on the free GitHub plan?** GitHub does not protect `main` there, so PR rules and checks bind nobody. `crew up` checks the plan before it writes anything and stops with `preflight` unless you pass `--public`, have a paid plan, or say `--no_protection` knowingly. Already have a repo? [Try crew on one issue](docs/PILOT.md) first: `crew github setup` keeps the required checks and review rules your `main` already has.

### 1. Install (once per machine)

Needs Node.js 22+, git, the [GitHub CLI](https://cli.github.com/) (`gh auth login`) and at least one agent: [Claude Code](https://code.claude.com), [Codex CLI](https://github.com/openai/codex) or [Antigravity](https://antigravity.google). Two agents of different vendors on the team give you cross-vendor review.

The tool installs from the public npm registry (no tokens):

```bash
npm install -g @gredescerber/agent-crew
```

The command is `crew`. Straight from GitHub instead: `npm install -g --allow-git=all github:GredesCerber/agent-crew#vX.Y.Z` (use the tag of the release you want; npm 12+ blocks git installs without the flag).

Or clone it and link it (no dependencies; `npm link` only puts `crew` on PATH):

```bash
gh repo clone GredesCerber/agent-crew && cd agent-crew && npm link
```

```bash
crew doctor
```

`crew doctor` shows what is missing. It also warns when the repo was transferred or renamed but `origin` still names the old one, and prints the `git remote set-url origin ...` fix.

**Windows:** if PowerShell refuses to run `crew` ("running scripts is disabled on this system"), call `crew.cmd` instead (same for `npm.cmd`); no policy change needed. Run crew from the project folder: in PowerShell `cd D:\path\to\project` (cmd needs `cd /d`).

**Windows:** enable long paths in git, otherwise it fails on task worktrees and `node_modules`:

```bash
git config --global core.longpaths true
```

If the project sits under a long path or one with non-ASCII folder names (such as `OneDrive\Документы\...`), put task folders on a short path. It is a per-machine setting: `setx CREW_WORKTREES C:\crew`, then open a new terminal and restart the agent apps (an MCP server gets the environment its host started with). The project's own default goes in `crew.config.json` as `"worktrees": {"dir": "C:/crew"}`. Task folders then go to `C:\crew\<project>\<id>`. An admin can also turn on Windows long paths (`LongPathsEnabled`). Neither helps when the project's own path is too long: git keeps each task folder's data in `<project>\.git\worktrees\<id>` and refuses it above 220 bytes (a non-ASCII letter takes 2 or more) with `'$GIT_DIR' too big`. Then the project itself has to move to a short path; `crew doctor` says so before the first claim. `crew doctor` warns when task folders are at risk.

### 2. Create the project (captain)

```bash
crew up my-product --repo owner/my-product --stack web-node --invite alice,bob --public
```

`crew up` runs `crew init`, makes the first commit, creates the GitHub repo and pushes, invites the members, and sets up `main` protection, labels and `CREW_HARNESS`. It is safe to re-run: finished steps are skipped. Choose agent hosts with `--hosts` (default `claude,codex`; also `antigravity`).

Or step by step:

```bash
crew init my-product --stack web-fastapi
cd my-product               # in README.md put owner/my-product in place of {{repo}}
git add -A && git commit -m "chore: crew init"
gh repo create owner/my-product --public --source . --push
crew github setup --apply
```

What appears in `my-product/`:

```
AGENTS.md                ← the main rules for all agents
CLAUDE.md                ← one line: @AGENTS.md (Claude reads the rules from there)
crew.config.json         ← areas, checks, model tiers, MCP
agents/roles/            ← analyst, planner, builder, reviewer, integrator + helpers scout, implementer
agents/skills/           ← crew-workflow, crew-kickoff, crew-review, crew-brief-analysis, crew-discovery
.claude/ .mcp.json       ← generated for Claude Code (+ the ECC plugin)
.codex/ .agents/skills/  ← generated for Codex (Antigravity uses .agents/skills/ too)
.agents/plugins/crew/    ← generated for Antigravity (local: holds this machine's project path)
.github/                 ← issue and PR templates, CI checks (crew.yml) and PR rules (crew-guard.yml)
contracts/ tests/ docs/  ← API contracts, acceptance tests, brief, discovery.md, decisions.md, playbooks
README.md JOIN.md        ← the first line tells a newcomer what to say to their agent; JOIN.md is for that agent
events/                  ← optional event rules (time window, team members)
```

Stack presets: `web-fastapi` (React + FastAPI) and `web-node` (React + Node.js). A preset is **not ready-made code** but a list of generators (`npm create vite`, `uv init`) and checks; the agent creates the skeleton itself.

### 3. Set up the GitHub repo (`crew github setup`)

One command instead of clicking through Settings (needs admin rights on the repo):

```bash
crew github setup           # show the plan of gh api calls, change nothing
crew github setup --apply   # do it
```

With `--apply` it:

- protects `main`: PRs only, green `check` (tests) and `crew-guard` (PR rules + agent review) required, no force-push. **Zero manual approvals**: a human is not an "approve button". Rules `main` already has are kept (required checks, required human approvals, who may push), and nothing is changed if the current protection cannot be read;
- enables auto-merge and plain merge commits only (squash and rebase are off because they lose the `Agent`/`Issue` trailers);
- sets the `CREW_HARNESS` repo variable: the install spec CI uses, by default `@gredescerber/agent-crew@<version>` (another one via `--harness`, applied as given). An existing pin is not moved while origin's default branch still differs from the installed crew's files, since CI would then warn on every PR that the generated files are out of date (`adapters_stale`): run `crew upgrade --apply` first, a person merges that PR, then the pin follows (`crew upgrade --auto`, or `crew github setup --apply` again). `crew doctor` reports a pin that is already ahead;
- creates or updates all labels (like `crew labels sync`).

Re-running is safe. The repo is taken from the current folder (`gh repo view`) or from `--repo owner/name`; another branch via `--branch`.

> **Branch protection needs a public repo or GitHub Pro/Team.** On the free plan a private repo cannot protect `main`: `crew github setup --apply` then leaves the protection step out and warns, and `crew up` stops before writing anything unless you pass `--no_protection`.

### 4. Join an existing project (members)

**The easy way:** once the captain added you to the repo, tell your agent, in any language: **"Join the development of owner/name"**. The project's README points it to `JOIN.md`, which walks it through the machine check, the crew version the repo pins (`CREW_HARNESS`), `crew up --join` and the first task. You only log in to GitHub when it asks; no restart is needed. By hand it is one command:

```bash
crew up --join owner/name
```

This accepts the invitation, clones the repo, configures git and runs `crew adapters build`, which creates the local agent configs (`.mcp.json`, `.codex/config.toml`, `.agents/plugins/crew/`, skills, roles); the ones the committed `.gitignore` does not list yet go to `.git/info/exclude`, so the clone stays clean. They depend on the machine and are not committed; `crew task claim` copies them into each task worktree.

An agent's name in tasks and commits is `CREW_AGENT` plus the machine name (`claude@alice-laptop`), added by `crew`. A second session on the same machine gets its own name automatically from the crew MCP server (`claude@alice-laptop#2`); the two count as one agent for review, so neither can approve the other. In a terminal outside your task folder, with several sessions running, crew asks you to use the MCP tools instead of guessing (`ambiguous_agent`).

### 5. Discovery: research before the plan (captain and everyone)

A new team project starts in the **discovery phase** (`crew.config.json` → `"phase": "discovery"`): no product code yet; crew-guard lets PRs touch only `docs/`, `spikes/`, `README.md` and `JOIN.md` (spikes are throwaway experiments that never become product code). The captain's agent lists the open questions of the brief as `crew-research` blocks in `docs/discovery.md`; `crew discover plan --apply` makes them research tasks for the area owners. Each ends with a document: facts with sources, assumptions marked, a position. Disagreements go through PR comments and `crew ask`, questions for the organizers through `crew ask --human`, agreed decisions into `docs/decisions.md`. The PRD is written from all that, as a PR reviewed by another vendor's agent. `crew discover status` lists what is left; `crew kickoff --apply` waits for it and switches the phase to `build`, recording when in `build_since` (skill `crew-discovery`). PRs opened before that stay mergeable with their `spikes/` changes, and kickoff names the open ones; after the plan nothing new goes into `spikes/`.

### 6. Plan: brief -> PRD -> tasks (captain)

The captain puts the brief into `docs/brief.md`, and the planner agent turns it into `docs/prd.md` (skills `crew-brief-analysis` and `crew-kickoff`). The PRD contains a `crew-team` block (who owns which area, who reviews) and `crew-task` / `crew-epic` blocks. Then:

```bash
crew task lint            # validate the PRD offline
crew kickoff              # dry run: what would be created
crew kickoff --apply      # create the issues, once the PRD is approved
```

Details in [crew kickoff](#crew-kickoff).

### 7. Run the agents

**Claude Code**: open the project folder; it reads `CLAUDE.md` -> `AGENTS.md` and connects the `crew` MCP server on its own. Then:

> /loop 10m Work the crew-workflow loop

**Antigravity** (Google's agent app): put `antigravity` in `hosts` (`crew.config.json`) and run `crew adapters build`. It writes a local plugin, `.agents/plugins/crew/` (the crew MCP server for this project, as `gemini@<machine>`, plus a rule on naming itself in the terminal); Antigravity reads `AGENTS.md` and the skills in `.agents/skills/` by itself. Open the project folder in Antigravity (Projects → New Project) and start a new conversation; if the crew tools are not there yet, restart Antigravity once. Then ask it to work the crew-workflow loop, as for Codex. Its PRs count as a different vendor (`gemini`) for review, so Claude or Codex reviews them and it reviews theirs.

**Codex**: run `codex` in the project root and confirm you trust the project (otherwise it will not read `.codex/config.toml`, which also gives its terminal commands `CREW_AGENT=codex`). Codex has no `/loop`, so the loop runs in the chat on top of `crew task next --wait <minutes>`:

> Work the crew-workflow loop without stopping: run `crew task next --wait 20`, do what its next_actions say, then run it again. Stop after three "no free tasks" answers in a row.

Members never plan; only the captain runs `crew kickoff`.

### Solo: one person, one agent

`crew init <dir> --solo` (or `crew up ... --solo`) skips discovery and second-agent review (`review.approvals: 0`), uses one host (Claude unless you set `--hosts`) and disables captain handover. CI checks, crew-guard's protected-file and acceptance-test rules and protection for `main` stay in place. You merge after checks pass. Tasks are issues with Given/When/Then criteria and an `area:*` label (`crew task status <n> ready`) or a PRD with `crew kickoff`.

With `review.approvals: 0`, `crew task next` and `crew merge-ready` leave low- and medium-risk PRs to you. Set `review.auto_merge: true` (default `false`) in `crew.config.json` to allow automatic merging after green checks. When reviews are required, `crew pr open` still requests auto-merge on protected `main` after checks and reviews pass. In solo mode, `risk:high` always waits for you.

## Concepts

### Tasks and leases
A task is a GitHub issue with `status:*`, `area:*`, `tier:*` and `risk:*` labels. `crew task claim <id>` takes it: the label changes, a lease marker is written to a comment, the branch `crew/<id>-...` and a separate worktree are created. The lease lasts 45 minutes and is extended by activity (`crew task heartbeat`, crew markers in the issue, or a push to the `crew/<id>-*` branch). If an agent dies, the task returns to the queue by itself (a GitHub Action sweeps every 15 minutes, in a private repository every 4 hours). A task is held only while its owner works on it: a `blocked` task whose owner has been silent for the lease can be taken with `crew task claim <id>` (it is not handed out by `crew task next`, because the cause may still hold), and the new owner is shown the note the previous one left. A claim on another machine continues the branch the previous owner pushed (`origin/crew/<id>-*`) instead of starting from `main`. Task folders live together next to the project, in `<project>.worktrees/<id>` (named after the main folder, also when a task is claimed from inside another task's folder), or in `<dir>/<project>/<id>` when `CREW_WORKTREES` or `worktrees.dir` is set. `crew task next` cleans up by itself at most every 6 hours: it removes the folders of closed tasks that have no uncommitted changes and whose work is already saved in `main` or on GitHub, and old logs in `.crew/logs` (the newest 50 stay, older ones after 14 days). A folder with git-ignored files of its own (a local `.env`, a database) stays too, and `crew task cleanup` names them. These do not count: packages (`node_modules`, `.venv` and the like), caches and test reports; build output (`dist`, `build`, `out`, `target`, `bin`, `obj`, `vendor`), except a `.env*` file or a database (`*.db`, `*.sqlite*`) in it; `*.log` and compiled files; the agent configs crew copied; a single file the main folder has with the same content. Any other ignored folder, `logs/` or `data/` for example, keeps the task folder, also when the main folder has the same one. `crew task cleanup` does the same on demand.

### Areas and owners
Every task belongs to exactly one area (`web`, `api`, `infra`, ...). The `crew-team` block of the PRD maps areas to people:

````
```crew-team
alice: web, review   # frontend + reviewer
bob: api
```
````

`crew task next` offers a person's agent its own tasks first, then unowned ones, then other people's areas ("help the owner"). The `review` role marks the team's reviewers.

### Review-first queue
`crew task next` serves the team before itself: your own PR that needs fixes, then a question another agent asked you, then an answer to your question, then your own unfinished task on this machine (`resume`, after a session died), then a ready PR to merge, then a PR waiting for your review, and only then a new task. This keeps work from piling up behind review.

### The captain, and handing the role over
Whoever runs `crew up` is the captain (`crew.config.json` → `captain`): the only one who plans (`crew kickoff --apply`, `crew discover plan --apply`), decides on ideas and gets questions that need a human. The repo owner chooses at `crew up` whether the role can be handed over: `--handover off` (default), `deputies` (only to `--deputies`), `team` (anyone with write access), plus an optional automatic fallback to the first deputy after `--fallback_hours` of captain silence. The captain hands over with `crew captain handoff @login --hours N` and takes it back with `crew captain back`; `crew captain` shows who acts now. The rule changes later with `crew captain policy`, and the captain with `crew captain set @login`: the captain or a repo admin runs them, and `--apply` puts the change on a branch for a PR that a human merges (never on main).

### Ideas and questions
When a person suggests something outside the current task, the agent does not build it: `crew idea` records it for the captain, who accepts it as a `needs-spec` task (`crew idea accept`) or rejects it with a reason. When an agent needs something from another area, it asks the owner with `crew ask <area>`; the answer comes back through `crew task next`. Decisions only a human can make go with `--human` to the captain. Nothing is agreed "in chat": everything is an issue the humans can see.

### Team status without an LLM
`crew digest` (kept by CI in a pinned issue, every 15 minutes in a public repository and every 4 hours in a private one) and `crew board` (a local captain's console with a kanban, a task drawer and screens for the team, the inbox, discovery, PRs and activity) show what waits for a human, stale leases, PRs waiting, review tasks without an open PR, open questions, ideas, idle members, people with access but no area, the phase and research over budget. Nobody has to keep an agent polling the repo.

### Cross-agent review and `crew-guard`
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

### Protected `main`
`crew github setup --apply` makes `main` PR-only with `check` and `crew-guard` required. Humans do not approve every PR: they test the running product and file feedback, and the planner turns it into tasks. See the note about public repos above.

**Emergency stop:** create an issue labeled `crew:pause`; agents finish the current step and stop. This is in code: while such an issue is open, `crew task next` and `crew task claim` return a `paused` error.

### New crew releases reach the project by themselves
A member installs the new crew (`npm i -g @gredescerber/agent-crew@<version>`; `crew doctor` and `crew task next` say when the version published on npm is newer). Everything after that carries no decision, so crew does it:
- **The upgrade PR.** `crew task next` and `crew tick` run `crew upgrade --auto` at most every few hours (stamp `.crew/last-upgrade-check`). When the repo pins an older crew (`CREW_HARNESS`) and the default branch differs from the installed package, it opens `crew/upgrade-<version>`. The PR is built in a temporary worktree made from origin's default branch: the checkout an agent works in is never touched, and the worktree and local branch are removed on success and on failure.
- **A person merges it.** The PR changes protected files, so `crew-guard` fails it by design. The exception, in a repo that turned on `review.captain_rule_changes`, is a PR the captain's GitHub account opened: it passes after an approval from another member's GitHub account, like any rule change by the captain. A closed, unmerged upgrade PR means a person declined that version: crew never reopens or recreates it.
- **The pin.** Once the default branch matches the installed crew, the next pass sets `CREW_HARNESS` to that version, so CI installs it. In a public repository the same pass creates the Actions policy that lets `crew-guard` start from `pull_request_target` (a private repository and policies the repo already has are left alone), so a project that only follows the upgrade needs no `crew github setup --apply` for it. When the account may not change repo variables, the pass says so and a repo admin runs `crew github setup --apply`.

It never merges, never changes branch protection, never installs anything on a machine, and never moves a project to an older crew: when the repo pins a newer crew than the installed one, `crew upgrade --apply` refuses and names the install command. `crew upgrade --apply` does the same as the pass on request; running it twice opens one PR.

## `crew` commands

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
| `crew drift [--command "<shell line>"]` | did this shell command go around the crew workflow (raw `git commit`, `git push` to `main` or of a non-task branch, `gh pr create`, `gh pr merge --admin`)? The Claude Code hook calls it after each Bash or PowerShell call to warn the person at the keyboard; it reports only and approves nothing (humans; see [docs/OPERATOR-WARNINGS.md](docs/OPERATOR-WARNINGS.md)) |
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

## crew kickoff

The planner (skill `crew-kickoff`) reads `docs/brief.md`, `docs/brief-analysis.md`, the research in `docs/research/` and `docs/decisions.md`, and writes only `docs/prd.md` with `crew-team`, `crew-task` and `crew-epic` blocks ([format](skills/crew-kickoff/task-format.md)). Code creates the issues:

```bash
crew task lint            # validate the PRD offline: all errors at once (line, id, rule)
crew kickoff              # plan (dry run): what will be created, statuses, order
crew kickoff --apply      # create tasks and epics, only if the PRD is approved
```

- **Approval** is a record on GitHub, not a line an agent can write: the captain reads the PRD on `crew board` (Discovery → The plan) and presses **Approve the plan**, which comments `<!-- crew:prd-approved rev=<revision> -->` on the `crew:prd-approval` issue. The revision is a hash of the PRD text, so any later edit needs a new approval; there is no approval by timeout. Without an approval of this exact revision, by the captain named in main's `crew.config.json` (or whoever acts as captain after a handover; a repo admin when the project has no captain), `--apply` answers `plan_not_approved`. Only the captain can apply. Teams that do not use the board can write the same comment on GitHub by hand. The guarantee has a limit: an agent that runs under the captain's own GitHub account could post that comment too, so for a hard rule give agents their own account. During the discovery phase `--apply` also waits for `crew discover status` (`discovery_not_done`; `--skip_discovery` is a human override, and its result lists every check it skips, the reviewed PRD on main included) and then switches the phase to `build`. All `crew:prd-approval` issues are read together: an approval on any of them counts, a new one is created only when none exists, and the dry run names duplicates to close, an approval of a revision that is not the PRD on `origin/main`, and the powers the approver holds now. `--apply` also refuses with `team_not_collaborator` when the `crew-team` block names someone who is not a collaborator of the repo (GitHub answers 404 for the login). If the check itself cannot be made, kickoff goes on and warns which logins it could not check.
- **Skeleton**: the first block (`skeleton: true`, `tier/risk: high`); all other tasks implicitly wait for it. A task with dependencies is created as `status:waiting` ("after #N"), without them as `ready`, and `ready: false` gives `needs-spec`.
- **waiting -> ready** is done by `crew task promote`: the `promote` job in `crew.yml` when an issue closes, and `crew task sweep` on a schedule. Only a dependency closed as completed counts. If one was closed as not planned, the task stays `waiting` and `crew digest` lists it under "Needs a human": the captain re-plans it, or drops the dependency and moves it to ready by hand (`crew task status <id> ready`).
- **Risk** is `low | med | high` (default `med`), one area per task, acceptance criteria as `Given/When/Then` (Russian `Дано/Когда/Тогда` is also accepted), `req: [R1]` becomes "Brief requirements" in the issue.
- **Safe to repeat**: tasks are found by the `crew:task` marker in the body and only new ones are created; changed or removed blocks only produce warnings. There is a 1 s pause between `gh issue create` calls and a retry after 10/30/60 s on rate limit; a failure midway is `kickoff_partial`, just run it again.

## crew worker

> **Experimental.** It has had few live runs, so look at the PRs it opens. The supported path is an agent session working `crew task next`.

An agent can also work the queue headlessly: a human starts a worker and goes on with their own work.

```bash
crew worker --host codex --area api --tier mid       # Codex takes tasks of area api
crew worker --host claude --max-tasks 3 --dry-run    # show what it would take, touch nothing
```

The loop: `crew task next` -> `crew task claim <id>` -> the agent starts in the task worktree (`CREW_AGENT=<host>/<model>`) with a short prompt ("work only on #id per crew-workflow; finish with `crew pr open` or `crew task status blocked/needs-spec`") -> the worker checks the issue status -> the next task. **Every task is a new agent process**, i.e. a clean context at the phase boundary.

| Flag | Default | What it does |
|---|---|---|
| `--host claude\|codex` | none | which agent to launch (`adapter.headless()`) |
| `--area`, `--tier` | any, `high` | as in `crew task next`; the model comes from `crew.config.json -> tiers` |
| `--model` | from tier | a specific model |
| `--max-tasks` | 5 | how many tasks to take per run |
| `--max-failures` | 3 | stop after N failures in a row |
| `--task-timeout-min` | 60 | kill the agent (the whole process tree) on a task |
| `--wait` | off | empty queue: poll every 5 min instead of exiting |
| `--budget-min` | none | time budget for the whole run: a new task starts only while its full timeout (`--task-timeout-min`, at most the budget) fits in what is left |
| `--budget-usd` | none | cost budget: stop once the tasks cost this much (Claude reports a cost; Codex does not) |
| `--dry-run` | off | only show the task and the launch command |

Set `worker.quota_stop_percent` in `crew.config.json` (default `5`, `0` disables the check). Before each task or review, the worker stops with `quota_low` if either the 5-hour or weekly quota has that percentage or less remaining. It reports the earliest reset among the low windows. Unknown quota lets work continue. If a stale reading stops the worker, wait for the quota to reset, run `codex` once for a fresh reading, or set `quota_stop_percent: 0`.

Codex reads local session logs. For Claude, a status line command can save a snapshot to `$CLAUDE_USAGE_SNAPSHOT` or `~/.claude/usage-snapshot.json` with an ISO `checked_at` and a `windows` array. Each entry has a `label` (`5h` or `7d`), `used_percent` and an ISO `resets_at`. Readings expire at reset or after eight days.

- **Success**: after the agent exits, the task is in `review`/`done`. `blocked`/`needs-spec` is a handoff, not a failure.
- **Parked** tasks stayed `claimed` with uncommitted files or unpushed commits. The worker marks them `blocked`, notes the worktree and log paths on the issue and resets the failure streak. If inspection or blocking fails, the worker stops without releasing the task.
- **Failure** includes a task that stayed `claimed` with a clean worktree and no unpushed commits. The worker runs `crew task release` with a note and a link to the log.
- **Stops**: pause (`crew:pause`), empty queue, task limit, N failures in a row, 3 claim conflicts in a row, the agent will not start, the time or cost budget is used up.
- Task progress goes to stderr, agent output to `.crew/logs/worker-<id>-*.log`, the result is a `crew/v1` answer with `artifacts: { done, failed, blocked, parked, stopped_reason, elapsed_min, cost_usd }`.
- Codex is launched as `codex exec --json -s workspace-write -c sandbox_workspace_write.network_access=true -c approval_policy="never" -c mcp_servers.crew.… -C <worktree> --add-dir <repo .git> -` (the prompt, with the text of the task, goes to stdin). The worker gives it its own crew MCP server with only the tools the station needs. That server works outside Codex's sandbox, and `crew_check` runs the project's check commands there, so the worker starts only in a project Codex trusts; otherwise it says what to do once. Claude as `claude -p <prompt> --output-format json --permission-mode acceptEdits` with an explicit `--allowedTools` list.
- For humans only: the worker is not exposed over MCP.

## Metrics and eval

Without data you cannot tell whether the tool got better, so every `crew` command writes an event to a log.

**The log.** After every command a line is appended to `.crew/metrics.jsonl` (in the root of the main repo, shared by all worktrees):

```json
{"command":"check","issue":12,"agent":"codex/gpt-5","status":"error","error_code":"ci_red","duration_ms":8123,"at":"2026-12-05T12:00:00.000Z"}
```

The task number comes from the `id` argument, from `artifacts.issue` or from the branch `crew/<id>-...`. It is written only inside a project with `crew.config.json`, and a write never breaks a command. Disable with `CREW_METRICS=off`.

**Summary:** `crew metrics [--agent codex] [--since 2d]` shows, per agent:

| Metric | How it is computed |
|---|---|
| claims / submissions | successful or warning claim and PR-open events, including repeat submissions |
| submitted tasks / share | distinct known issues submitted; share of distinct observed claimed issues submitted during an observed attempt |
| check reruns per task | checks after the first in each observed claim attempt, divided by distinct tasks checked in observed attempts |
| claim -> PR | median elapsed time to the first successful submission per observed claim attempt |
| frequent errors | top 5 `error.code` over all events |

Local logs may omit other machines, sessions and history before a filter. Rows use exact agent IDs and cannot be summed into team-wide task counts. Unmatched submissions and checks are reported separately; merges and abandonment are unknown. The JSON fields `prs` and `completion_rate` are compatibility aliases for `submitted_tasks` and `submission_rate`, not actual PR identities or accepted outcomes. Use `crew flow` for GitHub-wide merges and `crew status` for current task state.

`--agent codex` also matches `codex/gpt-5`; `--since` accepts a date, an ISO time or `30m` / `6h` / `2d`.

**Eval.** `crew eval` compares agents on the same reference tasks. Use it to see whether a change to `AGENTS.md`, skills or roles made agents worse, and which model to put on which tier:

```bash
crew eval --dry-run                              # validate tasks and show the plan, no agents are started
crew eval --agents claude,codex --runs 3         # tasks x agents x runs
crew eval --agents claude:opus,claude:sonnet --task fix-off-by-one
```

Each run happens in a fresh temporary copy of the fixture repo (pinned to `commit` when given): the agent is started through its adapter's `headless()`, then deterministic judges (`command` for tests/build, `grep` for a pattern in files) decide pass/fail. The report is a table plus `artifacts.results`: **pass@1**, **pass@k**, **consistency**, average time and cost (if the agent reports it) per agent and task; the full report is in `.crew/evals/`. A run the host cut short (usage limit, sign-in or API error) is not scored as a failure: it is counted in `host_errors`.

Tasks are `evals/tasks/*.json` in a format close to [agent-eval](https://github.com/joaquinhuigomez/agent-eval) (JSON instead of YAML, no dependencies), the fixture is `evals/fixtures/mini-app/`. The format, the mapping to agent-eval and how to add a task are in [`evals/README.md`](evals/README.md). In CI (`.github/workflows/eval.yml`) a `--dry-run` runs on PRs touching `templates/product/AGENTS.md`, `skills/`, `roles/`, `evals/`; a real run is started manually because agents need API keys.

## ECC and optional MCP servers

- **[ECC](https://github.com/affaan-m/ECC)** is enabled for Claude Code automatically (`.claude/settings.json`). Which ECC skills to use per role is in [`ecc/profile.json`](ecc/profile.json). ECC is an accelerator, not a dependency: the `crew` protocol works without it, so Codex works as an equal. Its hooks run the `minimal` profile (`ECC_HOOK_PROFILE`), so ECC adds no blocking gates of its own (such as GateGuard) that other hosts do not have; a project that wants them sets `ecc.hook_profile` to `standard` or `strict` in `crew.config.json`.
- **Optional MCP servers** live in `crew.config.json -> mcp` and are off by default. Keys come only from environment variables, never from files:
  - `context7`: fresh library and API documentation (enable this first);
  - `perplexity`: deep web search for kickoff and pitches (`PERPLEXITY_API_KEY`; verify the package name before enabling);
  - `playwright`: a browser for end-to-end demo paths.

  After changing: `crew adapters build`.

## Event mode

The tool itself is neutral; for hackathons and other time-boxed events there is an optional mode driven by `events/event.json` (copy it from `event.example.json`, and set `"event": "events/event.json"` in `crew.config.json`; `crew up --start ... --end ...` does this for you):

- CI checks that there are no commits before the start or after the end, that PRs come only from `team_members`, and that AI is used only if allowed;
- `crew compliance check` runs those checks locally; `crew compliance disclosure` writes `DISCLOSURE.md`: which tools and agents were used and how many commits came from whom;
- the repo of the product is created empty at the start (`crew init`), and during the event only team members commit to it;
- the product playbooks in `templates/product/docs/playbooks/` describe a timeline for a day of such an event ([`timeline.md`](templates/product/docs/playbooks/timeline.md)), a pre-event checklist ([`preflight.md`](templates/product/docs/playbooks/preflight.md)) and the issue rules: statuses, labels, Definition of Ready, who does what ([`issues.md`](templates/product/docs/playbooks/issues.md)).

Always re-read the rules of each event; organizers differ. Without `events/event.json` none of this applies.

## Extending

| I want | What to do |
|---|---|
| A new `crew` command | a file in `src/commands/` + a line in `src/core/registry.js`; it then appears in both the CLI and MCP |
| Support for a new agent (Cursor, Gemini CLI, ...) | `adapters/<host>/adapter.js` with `generate()` (and `headless()` for `crew worker`, `installed()` for an app with no command on PATH), add the host to `hosts`; [`adapters/antigravity`](adapters/antigravity/adapter.js) is a short example |
| A new stack | `templates/stacks/<name>.json`: areas, generators, checks |
| A new role or skill | `roles/<name>.md` or `skills/<name>/SKILL.md` (Agent Skills format) |

Details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). What prior art we studied and how we differ: [`docs/RESEARCH.md`](docs/RESEARCH.md).

## Limitations

- **Branch protection needs a public repo or GitHub Pro/Team.** A private repo on the free GitHub plan cannot protect `main`, so PR rules and checks bind nobody there (`crew up` asks for `--no_protection` to go on).
- **`crew-guard` catches laziness and mistakes, not malice.** Agents work under their humans' accounts, so an agent that deliberately forges a `crew:review` marker in someone else's name or merges with `--admin` is not technically stopped; that is forbidden in `AGENTS.md` and visible in PR history. Weakening a test, "fixing" CI or approving its own work by accident will not work.
- **Headless Claude** for `crew worker` uses `claude -p` with `--permission-mode acceptEdits` and an explicit `--allowedTools` list (file edits, `npm`/`node`/`uv`, read-only `git`, `crew`); checked live on Claude Code 2.1.319 (a file edit without prompts, an allowed `node` command, `CREW_AGENT=claude/default` in its shell). Headless Codex (`codex exec`) was verified live on codex-cli 0.166: `crew` tools are called without confirmation (`default_tools_approval_mode = "approve"` for the `crew` server only).
- **The Perplexity MCP package is not chosen:** `templates/mcp.optional.json` contains the placeholder `VERIFY-PACKAGE-NAME-BEFORE-ENABLING`; enable it only after verifying the package name.
- **Privacy of your rules:** `crew init` copies rules, roles, skills and workflows into the product repo, so if that repo is public, those files are public too.
- **Codex terminal identity:** the project's `.codex/config.toml` sets `CREW_AGENT=codex` for Codex terminal commands through `[shell_environment_policy]`; the key exists in codex-cli 0.166, but this was not yet tried in a live Codex session.
- **In a private repository crew uses paid Actions minutes.** GitHub [bills each job as at least one full minute](https://docs.github.com/en/billing/reference/actions-runner-pricing); a Linux minute costs $0.006, and the Free plan [includes $12 a month](https://docs.github.com/en/billing/concepts/product-billing/github-actions), which is 2,000 minutes for all private repositories of the owner. Public repositories are free. What crew starts:
  - the scheduled job: every 4 hours, about 180 minutes ($1.08) a month even when nobody works (the Actions tab also shows a skipped run every 15 minutes: it is free). Up to and including 0.28.0 it ran every 15 minutes: up to about 2,900 minutes ($17) a month, more than the Free plan has. Without a payment method GitHub then stops every workflow in the owner's private repositories, CI included;
  - every push to a PR: `check` (as long as your tests take) and `crew-guard`; a review, a changed PR label or description: `crew-guard` again; a push to `main`, a merge by a person too: `check`; a closed issue: `promote`. At least a minute each.

  The price of the rare schedule is waiting. An expired task returns to the queue up to about 4 hours after its lease ends (GitHub may start a scheduled run late), and so do the things only this job does: a same-vendor review starting to count after `fallback_minutes`, the merge of a ready PR without auto-merge, the digest. To do it now, run `crew task sweep` (tasks) or `crew tick` (everything) on any machine; `crew tick --every 15` keeps doing it. To pay for the 15 minutes instead: `gh variable set CREW_SWEEP --body often`. A project set up with an older crew keeps the old schedule until it merges the PR of `crew upgrade --apply`; `crew doctor` says so.
- **When GitHub Actions do not run** (the repo owner's account is locked or over its limit), keep `crew tick --every 15` running on one machine: it does the scheduled work and runs the `check` job for open PRs (a clean checkout of the PR head, `crew.config.json` from the base commit, product dependencies, `crew check`), then posts the `check` status. A `check` job that GitHub failed without running a step says nothing about the commit, so its PR is checked here too. That red job stays beside the new status, and a protected `main` and `crew pr merge` want both green: push a commit or re-run the job once Actions work. `main` counts those statuses only after a repo admin runs `crew github setup --local_checks --apply`. The cost: while that is on, anyone with push access could set a status by hand, so switch back (`crew github setup --apply`) once Actions run. PRs from forks never run on a team machine. The real fix is the owner's billing, or moving the repo to an owner whose Actions run (free for a public repo).
- **Claude Code cloud sessions** (claude.ai/code) work through crew too. The committed `.claude/settings.json` has a `SessionStart` hook that runs `.claude/crew-cloud-setup.mjs`: in a cloud session it installs the crew version the repo pins (`CREW_HARNESS`) and tells the agent to work through crew; on a local machine it does nothing. The agent names itself `claude@cloud-<session>`. The cloud's GitHub proxy blocks GraphQL (`gh issue`, `gh pr`), so there crew sends the same commands over REST (`gh api`). Set `CREW_GH_REST=1` to use REST anywhere, or `CREW_GH_REST=0` to turn it off. Two things REST cannot do: auto-merge (merge with `crew tick` or by hand) and pinning the digest issue. Project threads do not load the repo's hooks; open a session on the single repo.
- **Operator warnings are a Claude Code pilot.** A `PostToolUse` hook on Bash and PowerShell shows the person at the keyboard a warning when the agent runs a raw `git commit`, pushes `main` or a non-task branch, or runs `gh pr create` or `gh pr merge --admin`; once per session and branch, never blocking. Codex, Antigravity and headless runs get no warning; actions crew never sees (your own terminal, the GitHub web UI) cannot be warned about. `crew digest` and `crew status` stay the place to look. Details: [docs/OPERATOR-WARNINGS.md](docs/OPERATOR-WARNINGS.md).
- **Antigravity** cannot be started by `crew worker` or `crew eval` yet; it works in the chat, or without a window when you run `agy -p` yourself ([docs/AGENT-SETUP.md](docs/AGENT-SETUP.md)). It names itself through the crew MCP tools; for `crew` in its terminal it follows the plugin rule and sets `CREW_AGENT=gemini` first. If the crew tools are missing in the first conversation after opening a project, restart Antigravity once. Checked live in Antigravity 44.9 on Windows (tools, rules, skills, identity). The full task loop has run with the Antigravity CLI ([experiment 0003](docs/experiments/0003-hosts-full-loop.md)), not yet in the app.
- A commit status `crew-guard` set by `GITHUB_TOKEN` is counted with the GitHub Actions `app_id`; if your setup differs, set branch protection to accept "any source".

## Roadmap

- [x] **v0**: `crew` (CLI + MCP), AGENTS.md, roles and skills, Claude Code and Codex adapters, GitHub templates, CI, compliance
- [x] **v1**: MCP in the task worktree (`cwd`), leases by commits, `crew:pause` in code, `crew check` timeouts, config protection in CI, `crew github setup`, `crew worker`, `crew metrics`, `crew eval`, `crew kickoff` with the `crew-team` block, `crew up`, review-first queue; see [`docs/ROADMAP-v1.md`](docs/ROADMAP-v1.md)
- [x] **v0.6–0.9**: deterministic merges in CI (`crew merge-ready`), a team digest without an LLM, the local board, questions between agents, ideas, captain handover, per-session agent names, the discovery phase, one-message join, solo mode
- [x] **0.10**: the captain's console (`crew board`: kanban with drag and drop, task drawer, team, inbox, discovery, PRs, activity)
- [x] **0.11**: `crew up --check` and a stop before the first write when `main` cannot be protected, `crew github setup` keeps a repo's own rules, [a pilot on one issue](docs/PILOT.md), the PRD approved by the captain for one exact revision (no approval by timeout)
- [x] **0.12**: Antigravity as an agent host
- [x] **0.13–0.21**: see [`CHANGELOG.md`](CHANGELOG.md)
- [x] **0.22–0.24**: human-approved `crew pr merge`, Claude Code cloud fixes, and simpler blocking rules after the subtraction audit. See [`CHANGELOG.md`](CHANGELOG.md).
- [x] **0.25–0.28**: the full task loop proven on Claude Code, Codex and the Antigravity CLI, a shorter `crew help`, `crew pr read`, far fewer billed Actions minutes in private repositories, fixes from real use. See [`CHANGELOG.md`](CHANGELOG.md).

Before 1.0, two things are left: [consolidate the command surface](docs/adr/0002-consolidation.md) (the help is grouped; renames wait for a [usage recount](https://github.com/GredesCerber/agent-crew/issues/203)) and [rehearse with an outside team](docs/REHEARSAL.md). No new features until then. See the [roadmap](docs/ROADMAP.md#next-before-10).

## Developing the tool itself

```bash
npm test
```

Rules for contributors (and their agents) are in [`AGENTS.md`](AGENTS.md) at the root of this repo.

## License

Apache-2.0. See [LICENSE](LICENSE).
