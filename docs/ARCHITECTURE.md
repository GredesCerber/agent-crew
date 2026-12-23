# Architecture

What agent-crew is for, and the order in which it changes, are recorded in [ADR 0001](adr/0001-agent-discipline-harness.md): a vendor-neutral harness that enforces engineering discipline for coding agents programmatically. This file describes how it is built.

## Layers

```
┌───────────────────────────────────────────────────────────────┐
│ 4. Host adapters (generated)        adapters/claude, codex, … │
├───────────────────────────────────────────────────────────────┤
│ 3. Roles and skills (data)          roles/*.md, skills/*/     │
├───────────────────────────────────────────────────────────────┤
│ 2. Tools                            crew: CLI + MCP server    │
├───────────────────────────────────────────────────────────────┤
│ 1. Protocol and enforcement         AGENTS.md, GitHub Issues, │
│                                     Actions, branch protection│
└───────────────────────────────────────────────────────────────┘
```

The rule: **one protocol for everybody, vendor-specific parts only in thin adapters**. Critical rules live in layer 1 (CI), because an agent can ignore text but cannot ignore CI.

## Rule levels and the trust model

A rule is held at one of four levels ([ADR 0001](adr/0001-agent-discipline-harness.md)):

| Level | Meaning | Example |
|---|---|---|
| Prevented | the crew command refuses the action | `crew pr open` answers `check_required` when the current commit has no green full `crew check` |
| Blocked | a required check (`check`, `crew-guard`) fails at merge | `crew-guard` fails with `protected_paths` when a PR changes `crew.config.json`, `.github/` (except issue forms and the PR template), `agents/`, `AGENTS.md`, `CLAUDE.md`, the event file or the committed generated host files such as `.claude/settings.json` (the list comes from the adapters, so `src/core` stays host-neutral). `tests_task_scope` and `discovery_phase` are advisories (#158). In a repo that turned on `review.captain_rule_changes` (off by default), the captain's own PR waits for an approval from another member's GitHub account instead (#53, #84) |
| Detected | `crew digest`, `crew status` or `crew guard` report it after the fact | `crew digest` lists merged PRs whose required check was red or still running at merge ("Merged past the gates") |
| Advice | `AGENTS.md` text only | `templates/product/AGENTS.md` forbids publishing anything outward without an explicit human decision; no command or check sees that |

The ADR adds two rules:
- A blocked rule also needs a detected fallback, because a required check stops binding when CI is down or an admin merges.
- A new guard rule ships as advisory. It becomes blocking only by the maintainer's decision, on evidence from real PRs (the discipline replay), not after a set time. An advisory is reported in the `crew-guard` status description and in `crew guard`, and does not fail the status. `tests_weakened` and `no_tests_changed` are advisories in 0.16.0. The same evidence can take a block away: the paperwork rules (`not_crew_pr`, `closes`, `agent_trailer`, `outdated_crew`) blocked until #80, a live project answered them with admin merges that skip every rule, and they are advisories now. The task of such a PR comes from its branch, and a review never counts from the GitHub account behind work that names no agent.

**The trust model.** The rules catch the mistakes of honest agents; they are not a security control. Agents work under their humans' GitHub accounts and name themselves (`CREW_AGENT`), so an agent that sets out to forge a `crew:review` marker is not stopped, and neither is an admin who merges past the required checks. Such merges are reported, from timestamps and without calling any of them an override: `crew digest`, `crew status` and `crew flow` list PRs merged with a required check red or still running, and PRs not opened by `crew pr open`. After `crew github setup --local_checks` any token can post the required statuses, so that mode relies on honest agents entirely; `crew doctor` says when it is on.

## Standards
- **AGENTS.md** for instructions. Codex reads it natively, Claude Code through `CLAUDE.md` containing `@AGENTS.md`.
- **Agent Skills** (`SKILL.md` with `name`/`description` frontmatter) for skills. Claude: `.claude/skills/`, Codex: `.agents/skills/`.
- **MCP** for tools. `crew mcp` is a dependency-free stdio JSON-RPC server.
- **GitHub Issues/PRs + git trailers** for coordination and code provenance.

## Code

```
bin/crew.js              CLI entry point (help, version, mcp, commands)
src/core/output.js     the single crew/v1 response shape + CrewError with a recovery contract
src/core/registry.js   command registry -> the CLI and MCP are both built from it
src/core/exec.js       runs git/gh without a shell; runShell for user check steps
src/core/config.js     crew.config.json (searched up the folder tree), events, CREW_AGENT
src/core/issues.js     the queue in Issues: labels, markers in comments, leases
src/core/prd.js        docs/prd.md -> tasks: crew-team/crew-task/crew-epic block parser, linter, ordering, kickoff plan, issue bodies
src/commands/*.js      one file per command group
src/mcp/server.js      MCP: initialize, tools/list, tools/call
adapters/<host>/       generate() -> config files, headless() -> how to run without a UI
templates/             what crew init copies: product/, stacks/, labels, mcp
```

### A command
```js
export default {
  name: 'task next',              // how to call it
  summary: '...',                  // help + MCP tool description
  agent: true,                     // false: humans only, not exposed over MCP
  args: [{ name: 'area', type: 'string', positional?, required?, enum?, description }],
  run(opts) { return ok('...', { artifacts, next_actions }) },  // or throw CrewError / return fail(...)
};
```

### An adapter
```js
export default {
  id: 'claude', binary: 'claude',
  generate({ config, roles, skills, frontmatter, platform }) {
    return [{ path: '.mcp.json', content: '...', commit: false }]; // commit:false -> goes to .gitignore
  },
  headless({ prompt, model }) { return { cmd, args, env } },     // for crew worker
};
```
`commit: true` means the file is the same for everybody, is committed and is checked in CI (`crew adapters build --check`).
`commit: false` means it depends on the machine (Windows wraps commands in `cmd /c`), so everybody generates it locally.

## Coordination without a server
- **Status** is a `status:*` label on the issue.
- **Lease** is a set of machine-readable markers in comments: `<!-- crew:claim agent=codex/x at=ISO -->`. The owner is the first `claim` after the last `release`, which protects against a race between two agents.
- **Expiry**: `crew task sweep`, run on a schedule in Actions (every 15 minutes in a public repository, every 4 hours in a private one, where each run is billed), returns tasks with no activity for longer than `lease_minutes`. Activity is the latest crew marker (or the issue's `updatedAt`) or the latest commit on `origin/crew/<id>-*`, whichever is newer; the decision is the pure function `isStale()` in `src/core/issues.js`. It never releases a claimed task that has an open linked PR (a PR with `Closes #N` or a `crew/<id>-*` head). It also moves a `review` task back to `claimed` when its newest linked PR was closed without merging more than `lease_minutes` ago and no linked PR is open or merged; the lease rules then apply (`staleReviews()` in `src/core/stale-review.js`). If the PR list cannot be read, sweep moves nothing and says so.
- **Ownership**: the `crew-team` block of the PRD maps each area to one owner (a GitHub login) and names the reviewers (the `review` role). `crew task next` serves a person their own tasks first, then unowned ones, then other people's areas; PRs awaiting review come before tasks.

### Task states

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

A task is created as `needs-spec` (from `crew idea accept`), `waiting` or `ready` (from `crew kickoff`; `crew discover plan` makes research tasks `ready`). `crew task status <id> <state>` can also set any status except `claimed` by hand, and `crew board` sets `ready`, `blocked`, `needs-spec` or `waiting` on a task no agent holds; the diagram shows only the transitions that commands and jobs make themselves.

| Transition | Made by | Condition |
|---|---|---|
| needs-spec to ready | `crew task status <id> ready` | the Definition of Ready holds (an area, testable acceptance criteria), or `--force` |
| waiting to ready | `crew task promote` (the `promote` job, `crew task sweep`, `crew tick`) | every dependency in `crew:after` is closed as completed; one closed as not planned keeps the task waiting |
| ready to claimed | `crew task claim` | no live owner holds the task |
| blocked to claimed | `crew task claim` | the owner has been silent for `lease_minutes`, or has none, or is the caller |
| claimed to ready or blocked | `crew task claim` | the branch or worktree could not be prepared: the task goes back to the status it had |
| claimed to blocked | `crew task status <id> blocked --note "..."` | the owner stops and leaves a note |
| claimed to ready | `crew task release` | the owner, or `--force` for the captain or a human |
| blocked to ready | `crew task release` | the same |
| claimed to ready | `crew task sweep` | no activity for `lease_minutes` and no open linked PR |
| claimed to review | `crew pr open` | a green `crew check` of the current commit |
| blocked to review | `crew pr open` | a PR for the branch is already open (a push to it) |
| review to claimed | `crew task sweep` | the newest linked PR was closed without merging more than `lease_minutes` ago, and no linked PR is open or merged |
| review to done | merge | a PR with `Closes #N` is merged and closes the issue; `crew task status <id> done` marks a task finished another way |

## Kickoff: PRD -> Issues
An LLM (the planner) writes only `docs/prd.md` with `crew-team`, `crew-task` and `crew-epic` blocks (format: `skills/crew-kickoff/task-format.md`).
Everything else is deterministic code: `crew task lint` (`lintPrd`, all errors at once, `prd_invalid`) ->
`crew kickoff` (dry run: `planKickoff(parsed, existing)` -> create/skip/changed/orphan) ->
`crew kickoff --apply` (only when the captain approved this PRD revision, a sha256 of its text recorded as a
`<!-- crew:prd-approved rev=… -->` comment by the captain on the `crew:prd-approval` issue, otherwise `plan_not_approved`;
sequential `gh issue create` with a 1 s pause and retries on rate limit after 10/30/60 s; a failure midway is `kickoff_partial`).
Idempotency comes from the marker `<!-- crew:task id=T2 hash=… prd=… -->` in the issue body; existing issues are not modified.
Dependencies: every task implicitly waits for the skeleton; a task with dependencies gets `status:waiting` + `<!-- crew:after issues=N,M -->`.
`crew task promote` (the `promote` job in `crew.yml`, run when an issue closes, and `crew task sweep`) moves it to `ready` once all of them are closed as completed;
the decision is the pure `decidePromotions()` in `src/core/issues.js`, which `crew digest` uses too.
A dependency closed as "not planned" (GitHub's `stateReason`) is cancelled, not done: the task stays `waiting`, promote and the digest name it,
and the captain resolves it by hand. An issue closed with no close reason counts as completed.

## Design decisions
| Decision | Why |
|---|---|
| Node.js with no dependencies | installs with one command everywhere, nothing to break, fast start |
| Issues instead of our own database | a shared board for humans and every vendor, survives the crash of any agent |
| CLI and MCP from one registry | agents without MCP work through the CLI with the same JSON |
| Stack presets are generators, not code | compatible with event rules about pre-written code |
| Kickoff is code, not an LLM | the LLM writes the PRD, a deterministic idempotent `crew kickoff` creates the issues; the gate is PRD approval |
| ECC is optional | the protocol does not depend on features only Claude has |
