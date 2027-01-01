**English** | [Русский](SETUP.ru.md) · [README](../README.md)

# Setting up a project

## 2. Create the project (captain)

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

## 3. Set up the GitHub repo (`crew github setup`)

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

## 4. Join an existing project (members)

**The easy way:** once the captain added you to the repo, tell your agent, in any language: **"Join the development of owner/name"**. The project's README points it to `JOIN.md`, which walks it through the machine check, the crew version the repo pins (`CREW_HARNESS`), `crew up --join` and the first task. You only log in to GitHub when it asks; no restart is needed. By hand it is one command:

```bash
crew up --join owner/name
```

This accepts the invitation, clones the repo, configures git and runs `crew adapters build`, which creates the local agent configs (`.mcp.json`, `.codex/config.toml`, `.agents/plugins/crew/`, skills, roles); the ones the committed `.gitignore` does not list yet go to `.git/info/exclude`, so the clone stays clean. They depend on the machine and are not committed; `crew task claim` copies them into each task worktree.

An agent's name in tasks and commits is `CREW_AGENT` plus the machine name (`claude@alice-laptop`), added by `crew`. A second session on the same machine gets its own name automatically from the crew MCP server (`claude@alice-laptop#2`); the two count as one agent for review, so neither can approve the other. In a terminal outside your task folder, with several sessions running, crew asks you to use the MCP tools instead of guessing (`ambiguous_agent`).

## 5. Discovery: research before the plan (captain and everyone)

A new team project starts in the **discovery phase** (`crew.config.json` → `"phase": "discovery"`): no product code yet; crew-guard lets PRs touch only `docs/`, `spikes/`, `README.md` and `JOIN.md` (spikes are throwaway experiments that never become product code). The captain's agent lists the open questions of the brief as `crew-research` blocks in `docs/discovery.md`; `crew discover plan --apply` makes them research tasks for the area owners. Each ends with a document: facts with sources, assumptions marked, a position. Disagreements go through PR comments and `crew ask`, questions for the organizers through `crew ask --human`, agreed decisions into `docs/decisions.md`. The PRD is written from all that, as a PR reviewed by another vendor's agent. `crew discover status` lists what is left; `crew kickoff --apply` waits for it and switches the phase to `build`, recording when in `build_since` (skill `crew-discovery`). PRs opened before that stay mergeable with their `spikes/` changes, and kickoff names the open ones; after the plan nothing new goes into `spikes/`.

## 6. Plan: brief -> PRD -> tasks (captain)

The captain puts the brief into `docs/brief.md`, and the planner agent turns it into `docs/prd.md` (skills `crew-brief-analysis` and `crew-kickoff`). The PRD contains a `crew-team` block (who owns which area, who reviews) and `crew-task` / `crew-epic` blocks. Then:

```bash
crew task lint            # validate the PRD offline
crew kickoff              # dry run: what would be created
crew kickoff --apply      # create the issues, once the PRD is approved
```

Details in [crew kickoff](#crew-kickoff).

## 7. Run the agents

**Claude Code**: open the project folder; it reads `CLAUDE.md` -> `AGENTS.md` and connects the `crew` MCP server on its own. Then:

> /loop 10m Work the crew-workflow loop

**Antigravity** (Google's agent app): put `antigravity` in `hosts` (`crew.config.json`) and run `crew adapters build`. It writes a local plugin, `.agents/plugins/crew/` (the crew MCP server for this project, as `gemini@<machine>`, plus a rule on naming itself in the terminal); Antigravity reads `AGENTS.md` and the skills in `.agents/skills/` by itself. Open the project folder in Antigravity (Projects → New Project) and start a new conversation; if the crew tools are not there yet, restart Antigravity once. Then ask it to work the crew-workflow loop, as for Codex. Its PRs count as a different vendor (`gemini`) for review, so Claude or Codex reviews them and it reviews theirs.

**Codex**: run `codex` in the project root and confirm you trust the project (otherwise it will not read `.codex/config.toml`, which also gives its terminal commands `CREW_AGENT=codex`). Codex has no `/loop`, so the loop runs in the chat on top of `crew task next --wait <minutes>`:

> Work the crew-workflow loop without stopping: run `crew task next --wait 20`, do what its next_actions say, then run it again. Stop after three "no free tasks" answers in a row.

Members never plan; only the captain runs `crew kickoff`.

## crew kickoff

The planner (skill `crew-kickoff`) reads `docs/brief.md`, `docs/brief-analysis.md`, the research in `docs/research/` and `docs/decisions.md`, and writes only `docs/prd.md` with `crew-team`, `crew-task` and `crew-epic` blocks ([format](../skills/crew-kickoff/task-format.md)). Code creates the issues:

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

## Other ways to install

The command is `crew`. Straight from GitHub instead: `npm install -g --allow-git=all github:GredesCerber/agent-crew#vX.Y.Z` (use the tag of the release you want; npm 12+ blocks git installs without the flag).

Or clone it and link it (no dependencies; `npm link` only puts `crew` on PATH):

```bash
gh repo clone GredesCerber/agent-crew && cd agent-crew && npm link
```

## Windows: long paths and task folders

**Windows:** enable long paths in git, otherwise it fails on task worktrees and `node_modules`:

```bash
git config --global core.longpaths true
```

If the project sits under a long path or one with non-ASCII folder names (such as `OneDrive\Документы\...`), put task folders on a short path. It is a per-machine setting: `setx CREW_WORKTREES C:\crew`, then open a new terminal and restart the agent apps (an MCP server gets the environment its host started with). The project's own default goes in `crew.config.json` as `"worktrees": {"dir": "C:/crew"}`. Task folders then go to `C:\crew\<project>\<id>`. An admin can also turn on Windows long paths (`LongPathsEnabled`). Neither helps when the project's own path is too long: git keeps each task folder's data in `<project>\.git\worktrees\<id>` and refuses it above 220 bytes (a non-ASCII letter takes 2 or more) with `'$GIT_DIR' too big`. Then the project itself has to move to a short path; `crew doctor` says so before the first claim. `crew doctor` warns when task folders are at risk.

## ECC and optional MCP servers

- **[ECC](https://github.com/affaan-m/ECC)** is enabled for Claude Code automatically (`.claude/settings.json`). Which ECC skills to use per role is in [`ecc/profile.json`](../ecc/profile.json). ECC is an accelerator, not a dependency: the `crew` protocol works without it, so Codex works as an equal. Its hooks run the `minimal` profile (`ECC_HOOK_PROFILE`), so ECC adds no blocking gates of its own (such as GateGuard) that other hosts do not have; a project that wants them sets `ecc.hook_profile` to `standard` or `strict` in `crew.config.json`.
- **Optional MCP servers** live in `crew.config.json -> mcp` and are off by default. Keys come only from environment variables, never from files:
  - `context7`: fresh library and API documentation (enable this first);
  - `perplexity`: deep web search for kickoff and pitches (`PERPLEXITY_API_KEY`; verify the package name before enabling);
  - `playwright`: a browser for end-to-end demo paths.

  After changing: `crew adapters build`.
