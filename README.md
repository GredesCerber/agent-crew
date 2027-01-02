<h1 align="center">agent-crew</h1>

<p align="center"><b>English</b> · <a href="README.ru.md">Русский</a></p>

<p align="center"><b>AI coding agents say "done" too early. agent-crew does not take their word for it: no pull request goes to review until the checks are green, and no agent approves its own work.</b></p>

<p align="center"><a href="https://www.npmjs.com/package/@gredescerber/agent-crew"><b>Install from npm</b></a><br><sub>Node.js 22+, git and a logged-in GitHub CLI</sub></p>

<p align="center">
<a href="https://github.com/GredesCerber/agent-crew/actions/workflows/ci.yml"><img src="https://github.com/GredesCerber/agent-crew/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
<a href="https://www.npmjs.com/package/@gredescerber/agent-crew"><img src="https://img.shields.io/npm/v/@gredescerber/agent-crew" alt="npm"></a>
<a href="LICENSE"><img src="https://img.shields.io/github/license/GredesCerber/agent-crew" alt="License: MIT"></a>
</p>

![crew claims a task, shows a red check, then a green one, and opens a pull request that waits for another reviewer](https://raw.githubusercontent.com/GredesCerber/agent-crew/main/docs/images/tour.svg)

**A vendor-neutral Agent Development Harness: it enforces engineering discipline for coding agents (Claude Code, Codex, Antigravity, more through adapters) in code and CI, on top of GitHub Issues and Pull Requests.**

It makes any coding agent a predictable participant in a GitHub engineering process. The right way to work is the shortest path: `crew task claim`, `crew commit`, `crew check`, `crew pr open`. On the wrong way the command refuses, or a required check blocks the merge, or the deviation is detected and reported.

It works with one agent as well as with a team. Leases, a worktree per task and the review queue let several agents follow the same rules without colliding; they are a means, not the point. The decision, the evidence behind it and what the project will not do are in [ADR 0001](docs/adr/0001-agent-discipline-harness.md). The hackathon features of the predecessor `hk` are an optional [event mode](docs/EVENT-MODE.md).

## Why

Coding agents already have the tools for good engineering: issues, pull requests, `AGENTS.md`, CI, worktrees. On their own they still make the same mistakes:

- they start without clear requirements, or declare the work done too early;
- they "turn CI green" by weakening a test or editing the CI config;
- they change files outside their task, and lose the work when a session dies;
- nobody reviews their code, or an agent approves its own work;
- with several agents, two take the same task, a crashed agent leaves a task stuck, and each vendor's instruction files drift apart.

`AGENTS.md` explains the rules but cannot make anyone follow them. The people who run the agents make operating mistakes too.

![Without crew and with it. Two agents take the same task: one task has one agent, others get the next one. Nobody knows who is doing what: crew status shows who has what and what is stuck. An agent stops and its task hangs: the task comes back to the queue by itself if it has no pull request yet. An agent edits the rules or CI to pass the checks: the crew-guard check turns red and a person decides.](https://raw.githubusercontent.com/GredesCerber/agent-crew/main/docs/images/without-and-with.svg)

## What it can do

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

```bash
crew doctor
```

`crew doctor` shows what is missing. It also warns when the repo was transferred or renamed but `origin` still names the old one, and prints the `git remote set-url origin ...` fix.

**Windows:** if PowerShell refuses to run `crew` ("running scripts is disabled on this system"), call `crew.cmd` instead (same for `npm.cmd`); no policy change needed. Run crew from the project folder: in PowerShell `cd D:\path\to\project` (cmd needs `cd /d`).

On Windows enable long paths in git (`git config --global core.longpaths true`); more on long paths and task folders in [docs/SETUP.md](docs/SETUP.md#windows-long-paths-and-task-folders).

### 2. Create a project, or join one

The commands above do both. Step by step, the GitHub settings, discovery, the plan and `crew kickoff`: [docs/SETUP.md](docs/SETUP.md).

### 3. Run the agents

Open the project folder in Claude Code and send `/loop 10m Work the crew-workflow loop`. For Codex and Antigravity see [Run the agents](docs/SETUP.md#7-run-the-agents).

### Solo: one person, one agent

`crew init <dir> --solo` (or `crew up ... --solo`) skips discovery and second-agent review (`review.approvals: 0`), uses one host (Claude unless you set `--hosts`) and disables captain handover. CI checks, crew-guard's protected-file and acceptance-test rules and protection for `main` stay in place. You merge after checks pass. Tasks are issues with Given/When/Then criteria and an `area:*` label (`crew task status <n> ready`) or a PRD with `crew kickoff`.

With `review.approvals: 0`, `crew task next` and `crew merge-ready` leave low- and medium-risk PRs to you. Set `review.auto_merge: true` (default `false`) in `crew.config.json` to allow automatic merging after green checks. When reviews are required, `crew pr open` still requests auto-merge on protected `main` after checks and reviews pass. In solo mode, `risk:high` always waits for you.

## What is interesting inside

agent-crew is a small protocol on top of GitHub, enforced by code and CI rather than by prose. It holds rules at three levels:

- **Prevented:** the command refuses. `crew pr open` does not open a PR without a green full `crew check` of the current commit, and `crew task claim` does not hand out a task another agent holds.
- **Blocked:** a required check fails at merge. `crew-guard` fails a PR that changes the agents' rules or the CI config, or an existing acceptance test its task does not allow to change.
- **Detected:** reported after the fact. `crew guard` flags a code change that comes with no test change, and a test file that was deleted or shrunk, without failing the PR.

What code does not check stays in `AGENTS.md` as advice. Every refusal says what to do next (`retry`, `stop_when`, `next_actions`).

What it enforces catches the mistakes of honest agents: it is not a security control against an agent that sets out to forge a review, or against an admin who merges past the checks. Such merges are not hidden: `crew digest`, `crew status` and `crew flow` list the PRs merged with a required check red or still running, and the ones not opened by `crew pr open`.

- **A PR cannot weaken its own check.** The `crew-guard` workflow is taken from `main` and never runs PR code ([cross-agent review](docs/CONCEPTS.md#cross-agent-review-and-crew-guard)).
- **No server and no dependencies.** GitHub holds the queue, the hand-in and the checks; a new agent host is one file in `adapters/` ([architecture](docs/ARCHITECTURE.md)).

## Limits

- GitHub does not protect `main` of a private repository on the free plan, so there the PR rules and checks bind nobody.
- `crew-guard` catches laziness and mistakes, not an agent that sets out to cheat.
- In a private repository crew uses paid Actions minutes: about 180 a month while idle, plus your checks.
- `crew worker` is experimental. Antigravity cannot be started by `crew worker` or `crew eval`.
- `crew init` copies the rules, roles and skills into your repository; if it is public, they are public too.

All limits, with the details: [docs/LIMITATIONS.md](docs/LIMITATIONS.md).

## Details

<details>
<summary><b>Daily commands</b></summary>
<br>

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

</details>

<details>
<summary><b>Extending</b></summary>
<br>

| I want | What to do |
|---|---|
| A new `crew` command | a file in `src/commands/` + a line in `src/core/registry.js`; it then appears in both the CLI and MCP |
| Support for a new agent (Cursor, Gemini CLI, ...) | `adapters/<host>/adapter.js` with `generate()` (and `headless()` for `crew worker`, `installed()` for an app with no command on PATH), add the host to `hosts`; [`adapters/antigravity`](adapters/antigravity/adapter.js) is a short example |
| A new stack | `templates/stacks/<name>.json`: areas, generators, checks |
| A new role or skill | `roles/<name>.md` or `skills/<name>/SKILL.md` (Agent Skills format) |

Details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). What prior art we studied and how we differ: [`docs/RESEARCH.md`](docs/RESEARCH.md).

</details>

<details>
<summary><b>Documentation</b></summary>
<br>

- [Setting up a project](docs/SETUP.md): every step, discovery, the plan, agents, ECC and MCP
- [Concepts](docs/CONCEPTS.md): tasks and leases, areas, the queue, review and `crew-guard`, upgrades
- [Commands](docs/COMMANDS.md): every command and the answer format
- [Worker, metrics and eval](docs/AUTOMATION.md)
- [Event mode](docs/EVENT-MODE.md) for hackathons
- [Limitations](docs/LIMITATIONS.md)
- [Architecture](docs/ARCHITECTURE.md) and [roadmap](docs/ROADMAP.md): releases so far and what is left before 1.0

</details>

## Developing the tool itself

```bash
npm test
```

Rules for contributors (and their agents) are in [`AGENTS.md`](AGENTS.md) at the root of this repo.

## License

[MIT](LICENSE). Versions released earlier under Apache-2.0 (0.28.3 and older) stay under it.
