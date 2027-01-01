# Roadmap

Where agent-crew goes next. What it is for is decided in [ADR 0001](adr/0001-agent-discipline-harness.md): a vendor-neutral Agent Development Harness that enforces engineering discipline for coding agents programmatically. Multi-agent support (claims, leases, worktrees, the review queue) is a consequence of that, not the product.

The order of work is the ADR's: fix fundamental defects, then measure, then reduce complexity. Each item says why it matters and when it counts as done.
The history of how we got here is in [`CHANGELOG.md`](../CHANGELOG.md) and [`ROADMAP-v1.md`](ROADMAP-v1.md) (done).

## Where we are (0.24)
- **0.22–0.24:** 0.22 hardened task leases; 0.23 shipped `crew pr merge` after human approval and fixed Claude Code cloud sessions; 0.24 simplified what `crew-guard` blocks, guided by [experiment 0002](experiments/0002-subtraction-audit.md). See the [changelog](../CHANGELOG.md) for release details.
- **Task loop:** GitHub Issues as the queue with leases, one task per PR, a review-first `crew task next`, cross-vendor review, `crew-guard` rules from `main`, deterministic merges in CI (`crew merge-ready`).
- **Verification (0.16.0):** `crew check` reports what a run proved, a run that verified nothing fails, and merges past the gates are reported. Since 0.21: `crew task claim` names the install command for a task worktree, and `crew check` fails in seconds with `deps_missing` when the dependencies of a Node step are not installed (#92).
- **Measurement (0.17):** the discipline replay, step 1 of the measurement stage: `evals/replay/` runs today's rules offline over the PRs a project has already merged. It counts detections, not outcomes.
- **Planning:** a discovery phase with research tasks and recorded decisions, then a PRD approved by a person, then `crew kickoff`.
- **People:** a captain who can hand the role over, ideas and questions as issues, `crew digest` and `crew board` with no LLM involved, joining a project with one message, a solo mode. A silent owner's `blocked` task can be taken with `crew task claim` (0.19). Since 0.20 a team can switch on `review.captain_rule_changes` (off by default), so the captain's rule changes pass through another member's review instead of an admin merge.
- **Guard (0.24):** `crew-guard` blocks changes to protected workflow files and concrete failures such as changed acceptance tests or suspected secrets. Other findings still appear as advisories.
- **Task states (0.21):** `crew task sweep` moves a `review` task back to `claimed` when its PR was closed without merging, and never releases a claimed task that has an open PR; `crew status` names the agent session that holds a task and lists review tasks without an open PR. The README and `docs/ARCHITECTURE.md` have a diagram of every status transition (#96, #98, #100).
- **Hosts:** Claude Code, Codex and Antigravity have adapters and wiring checks. The full task loop ran on all three ([experiment 0003](experiments/0003-hosts-full-loop.md); Antigravity through its CLI).
- **Without GitHub Actions (0.13, 0.14):** `crew tick` does the scheduled work on one machine and runs the `check` job for open PRs. Claude Code cloud sessions work through crew.
- **Upgrades and speed (0.18, 0.19):** `crew upgrade --auto` is one hands-off pass for a project's upgrade PR and its `CREW_HARNESS` pin. `crew status`, `crew digest`, `crew doctor` and `crew guard` read in parallel and are several times faster. Open PRs are read again after GitHub refused the old query (0.18), and a failed read is reported, never shown as an empty list (0.19).
- **Optional, outside the default path:** `crew board`, `crew worker` and stations, `crew factory`, `crew eval`, `crew shots`, event `compliance`, skills management. Under the ADR they are not grown before measurement.

## Next before 1.0

1. **Prove the full loop on every advertised host. Done** (0.25.0, [experiment 0003](experiments/0003-hosts-full-loop.md), [#184](https://github.com/GredesCerber/agent-crew/issues/184)): three tasks went claim → PR → cross-vendor review → merge with Claude Code, Codex and the Antigravity CLI. The Antigravity app has not run a full loop yet.
2. **Consolidate the command surface (ADR 0001 stage 5).** The plan is [ADR 0002](adr/0002-consolidation.md) ([#186](https://github.com/GredesCerber/agent-crew/issues/186)). Grouped help shipped in 0.27.0 ([#202](https://github.com/GredesCerber/agent-crew/issues/202)). Next is a 30-day usage recount, not before 2027-01-10 ([#203](https://github.com/GredesCerber/agent-crew/issues/203)); the renames [#204](https://github.com/GredesCerber/agent-crew/issues/204)–[#208](https://github.com/GredesCerber/agent-crew/issues/208) wait for it.
3. **Rehearse with an outside team.** The plan is [REHEARSAL.md](REHEARSAL.md) ([#187](https://github.com/GredesCerber/agent-crew/issues/187)); no team is found yet. Recruit a team that did not build crew, use a non-hackathon repo and at least two hosts, then record time to first merged PR, refusals, interventions and participant feedback.

## The order of work (ADR 0001)

| Stage | Content | Status |
|---|---|---|
| 1. Verification integrity | `not_verified` is not green; switched-off steps; uncovered code | shipped in 0.16.0; uncovered code stays advisory: since 0.18.0 a rule becomes blocking only by the maintainer's decision (#13 closed) |
| 2. Detection and guidance | merges past the gates; honest `--local_checks`; the captain's next step | shipped in 0.16.0 |
| 3. Prose → rules | areas, test weakening, tests-first, secrets at merge, review eligibility, rule bookkeeping | mostly shipped: secrets at merge blocks, the other new guard rules are advisories; rule bookkeeping shipped in 0.17.0 |
| 4. Measurement | metric semantics; the discipline replay, then the single-agent baseline A/B | metric semantics and replay shipped in 0.16–0.17; the subtraction audit informed 0.24; the A/B is not planned for now (#7 closed by the maintainer, 2026-12-05) |
| 5. Consolidation | merge read views, fold rare commands, move optional features out of the default surface | plan in [ADR 0002](adr/0002-consolidation.md); grouped help shipped in 0.27.0, renames wait for [#203](https://github.com/GredesCerber/agent-crew/issues/203) |

Changes that need explicit maintainer approval are listed in the ADR (Consequences).

### 1. Verification integrity
Why: `crew check` reported green with no step run, and `crew pr open`, CI and `crew tick` accepted it.

- [x] **A check that verified nothing is not green** (#10, 0.16.0). `crew check` ends as `pass`, `not_applicable`, `deferred` or `not_verified`. `not_verified` fails CI, `crew pr open` refuses it and `crew tick` posts a failure.
- [x] **A step cannot be switched off by deleting its file** (#12, 0.16.0). When the `when_exists` file exists on the base, the step fails and names the file.
- [x] **Changed code that no step covers** (#13, 0.16.0, advisory). crew check names the files, warns and lists them in the PR body. It becomes a failure only by the maintainer's decision, on evidence from real PRs (0.18.0).

### 2. Detection and guidance
Why: a required check stops binding when CI is down or an admin merges, and the captain has to see the current state, the blocker and the next valid command.

- [x] **Merges past the gates are reported** (#11, 0.16.0). `crew digest`, `crew status` and `crew flow` list merged PRs in three groups: a required check red at merge, still running or missing at merge, not opened by `crew pr open`. Nothing is called an override, because GitHub does not record whether protection was on at the time.
- [x] **`--local_checks` says what it costs** (#11, 0.16.0). `crew github setup --local_checks` and `crew doctor` say that any token can then post the required statuses, agent sessions included.
- [x] **The captain's next step** (#14, 0.16.0). In discovery, `crew discover status` and `crew digest` name the first thing blocking the build phase and the next command. Source code piling up in `spikes/` is reported as possible drift and never blocks.

Follow-ups filed after the ADR, first slices shipped in 0.17.0:
- **Warn the human operator about workflow drift and harness bypass** (#29), as a pilot on one host first (Claude Code).
- **Research and replanning during the build phase, without new lifecycle steps** (#34).

### 3. Prose → rules
Why: `AGENTS.md` explains a rule but cannot make anyone follow it.

- [x] **Secrets at merge** (#18, 0.16.0). `crew-guard` scans the PR with the rules of `crew commit`. `secret_suspected` blocks and cannot be waived.
- [x] **One review-eligibility decision** (#4, 0.16.0). The queue, `crew pr review` and `crew-guard` use the same decision; sessions and case variants of one reviewer fill one approval slot. `crew pr review --expected-head <sha>` refuses a stale head. A review without `--expected-head` is still accepted, with a warning.
- [x] **Deleted or shrunk test files** (#16, 0.16.0, advisory): `tests_weakened`. The rule does not block.
- [x] **Source changes without test changes** (#17, 0.16.0, advisory): `no_tests_changed`. The ADR lists tests-first as advisory.
- [x] **Files outside the task's area** (#15, 0.17.0, advisory): `outside_area`.
- [x] **Rule bookkeeping** (#19, 0.17.0). Every mandatory rule of the product `AGENTS.md` gets a tag: enforced, detected or advice, and a tag that names a rule missing from the code fails `npm test`.

### 4. Measurement
Why: the field data in the ADR supports no conclusion about productivity, and stage 5 removes nothing without numbers.

- [x] **Metric semantics** (#8, 0.16.0). `crew metrics` separates observed claim attempts, distinct submitted tasks and repeated submissions. The submitted share is not a merge or completion rate.
- [ ] **The discipline replay, then the single-agent baseline A/B** (#7, closed as not planned on 2026-12-05). The replay shipped in 0.17.0 (`evals/replay/`). The A/B was not run: it needs its own plan and budget in a new issue. The replay is an offline run of today's `crew-guard` rules and the past-gates detection over a real project's merged PRs; it reports detections only. The A/B compares the harness with plain GitHub, the same agent and the same CI.
  Done when the ADR's falsification question is answered: do the two differ in escaped defects, discipline violations and human time?

### 5. Consolidation
- Merge read views, fold rare commands and move optional features out of the default surface, based on 30 days of usage data. [#186](https://github.com/GredesCerber/agent-crew/issues/186) tracks the proposal and its migration plan; 0.24 simplified blocking rules, not the command list.

### Deferred by the ADR
- **Separate agent host, model provider and reviewer identity** (#3), behind #4.
- **A GitHub-native external reviewer for browser-only agents** (#5), until the trust boundary is defined.

## Still open from the roadmap before the ADR
These items predate ADR 0001 and are not part of its stages. They are still valid. Where they stand against stages 4 and 5 is not decided.

Done in 0.13: session locks per repository (`crew doctor` lists the sessions), a renamed session takes its own unfinished task over, SemVer pre-releases, `crew worker --budget-min / --budget-usd`, and the Claude half of the live checks.

1. **Live checks of untested wiring: the Codex half.** Codex terminal identity through `[shell_environment_policy]`, tried in a real Codex session.
   Done when the result is in `docs/AGENT-SETUP.md` and replaces the "not yet tried" note in the README limitations.
2. **Nightly checks.** A scheduled workflow runs the full `crew check` (and e2e when the stack has it) on `main`. When it goes red, it opens or updates one `crew:nightly` issue that `crew task next` offers before new work, and closes the issue when `main` is green again.
3. **Review before release, as a step.** The tool asks every product team for an independent review, and its own releases should get one too. `crew release` (or a documented script): run the tests, run a read-only reviewer agent from another vendor or model over `vPREV..HEAD`, write the findings to a file, and refuse to tag while a high finding is open unless a person waives it.
4. **npm release hygiene.** Trusted publishing stages every release, and nothing moves `latest` until a maintainer approves (`0.10.0` waited a day for that).
   - The release checklist in README says this.
   - `crew doctor` in this repo warns when the newest tag is not `latest` on npm.
5. **Gemini CLI and Cursor adapters** (Antigravity is done: a workspace plugin with the crew MCP server).
   - Each adapter goes in `adapters/<host>/`, with the generated files covered by a test, and with MCP and instructions wiring checked live.
   - A host counts as supported only after one real task has gone through the full loop on it.
6. **Actions only a person may take.** Agents usually run under their person's GitHub account, so whatever a person can do, their agent can do too: pass `--skip_discovery`, waive a rule, or post the PRD approval comment. The PRD approval is now bound to one revision, given by the captain on `crew board`, and never by timeout; but an agent on the captain's own account could still post it.
   - Options to study: GitHub environments with required reviewers, or a second account for agents (then approvals and waivers can require the person's account). An identity or attestation PKI is a non-goal of the ADR.
   - Done when the choice is written down in `docs/ARCHITECTURE.md` and approvals and waivers cannot come from an agent's credentials. Until then the trust model there applies: the rules catch the mistakes of honest agents.
7. **The unscoped npm name.** We asked the owner of `agent-crew` to transfer it. If that does not work out, we stay on `@gredescerber/agent-crew`. The `crew` command is the same either way.

## Superseded by ADR 0001
- **How we picked what comes next** (trust first, then less babysitting, then more hosts). The ADR's order replaces it. The first rule stays as the ADR's Discipline principle: a rule the docs promise but code does not enforce is a bug.
- **Metrics on the board.** The item wanted the completion rate and retries of `crew metrics` on `crew board`. #8 showed that those numbers counted submissions, not outcomes, and the ADR does not grow `crew board` before measurement. The board's Activity screen keeps the claim-to-PR time it already shows.

## Not planned
- **A rewrite or a 2.0.** The enforced core works; its defects are local fixes.
- **A daemon, a hosted service, a state store or a database.** Everything stays in git, GitHub and the user's own machines.
- **An identity or attestation PKI.** Agent identity is self-declared and reported as such.
- **An LLM router or classifier that decides when to use agents.**
- **New workflow modes, roles or profiles to match a diagram.**
- **LOC targets.**
- **A self-hosted remote MCP transport** (#6).
- **Runtime dependencies.** Node 22+ and its standard library only (see `AGENTS.md`).
- **Vendor-specific logic in the core.** It stays in `adapters/`.
- **Agents talking to each other in a chat.** Questions, ideas and decisions stay as issues and files that people can see.

## Releases

- [x] **v0**: `crew` (CLI + MCP), AGENTS.md, roles and skills, Claude Code and Codex adapters, GitHub templates, CI, compliance
- [x] **v1**: MCP in the task worktree (`cwd`), leases by commits, `crew:pause` in code, `crew check` timeouts, config protection in CI, `crew github setup`, `crew worker`, `crew metrics`, `crew eval`, `crew kickoff` with the `crew-team` block, `crew up`, review-first queue; see [`docs/ROADMAP-v1.md`](ROADMAP-v1.md)
- [x] **v0.6–0.9**: deterministic merges in CI (`crew merge-ready`), a team digest without an LLM, the local board, questions between agents, ideas, captain handover, per-session agent names, the discovery phase, one-message join, solo mode
- [x] **0.10**: the captain's console (`crew board`: kanban with drag and drop, task drawer, team, inbox, discovery, PRs, activity)
- [x] **0.11**: `crew up --check` and a stop before the first write when `main` cannot be protected, `crew github setup` keeps a repo's own rules, [a pilot on one issue](PILOT.md), the PRD approved by the captain for one exact revision (no approval by timeout)
- [x] **0.12**: Antigravity as an agent host
- [x] **0.13–0.21**: see [`CHANGELOG.md`](../CHANGELOG.md)
- [x] **0.22–0.24**: human-approved `crew pr merge`, Claude Code cloud fixes, and simpler blocking rules after the subtraction audit. See [`CHANGELOG.md`](../CHANGELOG.md).
- [x] **0.25–0.28**: the full task loop proven on Claude Code, Codex and the Antigravity CLI, a shorter `crew help`, `crew pr read`, far fewer billed Actions minutes in private repositories, fixes from real use. See [`CHANGELOG.md`](../CHANGELOG.md).
