# ADR 0001: agent-crew enforces engineering discipline for any coding agent

- **Status:** Accepted, 2026-12-01, by the maintainer on [#9](https://github.com/GredesCerber/agent-crew/issues/9).
- **Basis:**
  - the RFC (#9);
  - the adversarial pass on it;
  - the independent review (parts [1](https://github.com/GredesCerber/agent-crew/issues/9#issuecomment-7319400836), [2](https://github.com/GredesCerber/agent-crew/issues/9#issuecomment-7319401617), [3](https://github.com/GredesCerber/agent-crew/issues/9#issuecomment-7319402667));
  - the maintainer's amendment on operator error;
  - the [correction](https://github.com/GredesCerber/agent-crew/issues/9#issuecomment-7319651546) of the field numbers.
- **Revision reviewed:** `c9f184e` (0.15.2).

## Context

Coding agents have the tools for good engineering: Issues, PRs, AGENTS.md, CI, worktrees. On their own they still:
- create duplicate issues;
- decompose badly;
- start without requirements;
- cross ownership boundaries;
- lose context;
- ignore instructions;
- declare work done too early;
- fit tests to the implementation;
- collide in parallel.

AGENTS.md explains rules but cannot make anyone follow them. Humans (the captain, members) make operating mistakes too.

agent-crew was described as a multi-agent orchestrator. The review found that its value does not come from running more agents. Research is consistent with that: coordination gains are task-dependent and shrink against a strong single agent (Kim et al., arXiv 2512.08296; Cemri et al., arXiv 2503.13657; Lyu et al., arXiv 2611.33893). Its value comes from a small core that makes the right way of working the default and refuses or reports the wrong way. The review also found that this core reports success it did not earn.

## Decision

**agent-crew is a vendor-neutral Agent Development Harness that enforces engineering discipline for coding agents programmatically.**

Multi-agent support (claims, leases, worktrees, the review queue) is a consequence of that. It is not the product. "Single agent first" applies to defaults and to the evaluation baseline. It is not a scheduling policy.

### Principles

| Principle | What it means in code |
|---|---|
| **Correctness** | A result is reported as verified only when verification actually ran on the code that changed. "Nothing ran" is never green. |
| **Discipline** | Every mandatory rule is *prevented* (a command refuses), *blocked* (a required check fails), or at least *detected* (reported after the fact). Prose-only rules are the exception, and they are listed. |
| **Recoverability** | Work survives an interrupted session: lease, handoff note, worktree, `resume`. Every refusal says how to continue (`retry`, `stop_when`, `next_actions`). |
| **Accountability** | One executor per task. Provenance is recorded: who claimed, who wrote, who reviewed which commit, what ran. Agent identity is self-declared and is reported as such, never as an attestation. |
| **Minimalism** | No new subsystem when an existing command or check can do it. Removing features counts as progress, after measurement. |
| **Human-error tolerance** | The captain and agents see the current state, the blocker and the next valid command. Exceptions (overrides, waivers, a long discovery) stay possible and become visible. Nothing advances or approves on a human's behalf. |

### Rule levels

| Level | Meaning |
|---|---|
| Prevented | the crew command refuses the action |
| Blocked | a required check (`check`, `crew-guard`) fails at merge |
| Detected | `crew digest` / `crew status` / `crew guard` report it after the fact |
| Advice | AGENTS.md text only |

A Blocked rule also needs a Detected fallback, because required checks stop binding when CI is down or an admin merges.

A new guard rule ships as advisory. It becomes blocking only by a separate decision of the maintainer, based on evidence from real PRs (the discipline replay, `evals/replay/`): what the rule flags, how often the flag is wrong, and what a block would cost the author. Time passed is not evidence. (Amended 2026-12-03; the first text said "advisory for one release, then blocking".)

The same evidence can take a block away. The paperwork rules (`not_crew_pr`, `closes`, `agent_trailer`, `outdated_crew`) blocked from the start. In a live project a red status for paperwork was answered with `gh pr merge --admin` at least ten times in three days, and an admin merge skips every rule, the ones about secrets, protected files and the review included. So the four are advisories (#80, the maintainer's decision of 2026-12-05). They stay Detected: the status description, `crew guard` and the digest name them. Two things keep the review honest without them: the task of a PR that has no `Closes #N` is read from its branch, and a review does not count from the GitHub account behind work that names no agent.

The protected-files rule got one reviewed way in (#53, the maintainer's decision of 2026-12-06). It failed every PR, the captain's included, so plan changes, config changes and crew upgrades went in through admin merges (four captain PRs in one project), which agent hosts refuse and which skip every rule. A PR opened by the captain's GitHub account, with every commit from that account, now waits for an approval written from another member's GitHub account instead of failing. It stays Detected as `protected_by_captain`. This is a switch, off by default (#84, decided the same day): `review.captain_rule_changes: true` in `crew.config.json`, which is a protected file read from main, so a human turns it on. A team that has not turned it on is where it was before #53. The accepted cost: the agents of two people can change the rules or CI without a human reading the diff. Solo projects and everyone else's PRs are unchanged.

Advisory rules decided so far, on [experiment 0001](../experiments/0001-discipline-replay.md) (87 merged PRs of one project, agent-judged):

| Rule | Evidence | Decision |
|---|---|---|
| `uncovered` (#13) | 82 PRs flagged; in 81 every file was under `spikes/` in the discovery phase, where a block could not be acted on | stays advisory |
| `tests_weakened` (#16) | 5 PRs flagged, all read: 4 true signals, 1 unclear, 0 false; every reduction was intentional | stays advisory: a block would add a round trip to the captain for each intentional removal |

Either decision is revisited when a person confirms the sample or a second project is replayed.

### Adding a rule or a feature

A new feature or mandatory rule answers four questions in its issue or PR, in a few sentences:

1. What concrete engineering failure or friction does it address? A reproduced defect, an observation and a hypothesis are named as such.
2. Why can an existing command, a GitHub feature, a clearer `next_actions` or a small shared check not handle it?
3. What does it cost: human and agent effort, false positives, maintenance, compatibility risk?
4. How will we know it helped, and how is it reverted or simplified if it did not?

Fixing an existing boundary comes before a new command, and a command before a new subsystem. More rules, issues, PRs or agent activity are not better engineering.

### The core

Keep and strengthen:
- `task` (claim, lease, worktree, `resume`, `sweep`, `promote`);
- `check` → `pr open`;
- crew-guard and `github setup`;
- `commit`;
- review markers and the queue;
- `ask` / `answer` / `idea`;
- `adapters build`, `upgrade`, `doctor`, `init`, `up`;
- the MCP server and the REST layer;
- `tick` as a degraded mode that fails closed.

Optional, outside the default path, and not grown before measurement: `board`, `worker` and stations, `factory`, `eval`, `shots`, event `compliance`, skills management. The discovery/PRD lifecycle stays for teams. The captain must always be able to see where the project is in it.

### Non-goals

- A rewrite or a 2.0.
- A daemon, a hosted service, a state store or database.
- An identity or attestation PKI.
- An LLM router or classifier deciding when to use agents.
- New workflow modes, roles or profiles to match a diagram.
- LOC targets.

## Field evidence: observation, hypothesis, proven defect

Source: `punyzxc/matstat-lab` at `65b5dd2`, read-only, 2026-12-01.

| Kind | Statement |
|---|---|
| Observation | 86 merged PRs. By timestamps, 65 merged after a required context had already completed as FAILURE; for 21 the contexts completed only after the merge. Whether protection was in force at each merge is unknown, so no merge is a *confirmed* admin override. |
| Observation | 38 / 86 merged PRs were not opened by `crew pr open` (no `**Agent:**` line). |
| Observation | `crew.config.json` is unchanged since `crew init` (2026-11-23): `phase` is `discovery`, `docs/prd.md` is `draft`, `kickoff` never ran. Product-like code and all 84 test files are under `spikes/`. |
| Hypothesis | The captain did not know how to leave discovery (operator error), and the lack of a visible "next lifecycle step" made that easy. It could also have been intent; the record cannot tell. |
| Hypothesis | Cloud sessions without crew (before the 0.13 SessionStart hook) caused most of the outside-crew PRs. |
| Proven defect | `crew check` reports green with no step run; `pr open`, CI and `crew tick` accept it (#10). |
| Proven defect | A PR can switch a check step off by deleting its activation file (#12). |
| Proven defect | Changed code that no step covers counts as verified (#13). |
| Proven defect | Review eligibility differs between queue and guard; one reviewer's sessions can fill two approval slots (#4). |
| Proven defect | Completion metrics count submissions, not outcomes (#8). |

No conclusion about productivity follows from this data.

## Alternatives considered

- **Keep the multi-agent orchestrator positioning.** Rejected: it sells the part with the least evidence and invites growth (stations, factory) that does not improve discipline.
- **A thin harness rewrite.** Rejected: the enforced core works; the defects are local fixes.
- **Integration first** (OpenSpec for specs, chipping-orchestrator-style evidence binding, the Codex plugin for cross-vendor review). Adopted as ideas, not dependencies:
  - fail closed on uncovered code (agent-delivery-harness);
  - approval bound to the head and its evidence;
  - incremental specs as an optional alternative to the PRD;
  - in-session cross-vendor review as advice, never as a counted review.

## Consequences

**Order of work.** Fix fundamental defects, then measure, then reduce complexity:

| Stage | Content | Issues |
|---|---|---|
| 1. Verification integrity | `not_verified` ≠ green; switched-off steps; uncovered code | #10, #12, #13 |
| 2. Detection and guidance | merges past the gates; honest `--local_checks`; the captain's next step | #11, #14 |
| 3. Prose → rules | areas, test weakening, tests-first (advisory), secrets at merge, review eligibility, rule bookkeeping | #15, #16, #17, #18, #4, #19 |
| 4. Measurement | metric semantics; the discipline replay, then the single-agent baseline A/B | #8, #7 |
| 5. Consolidation | merge read views, fold rare commands, move optional features out of the default surface, based on 30 days of usage data | (filed after stage 4) |

Deferred: #3, behind #4; #5, until the trust boundary is defined. #6 is not planned.

**Compatibility.**
- Each change is a small PR with regression tests written first.
- Each change gets a CHANGELOG entry and ships in a patch or minor release.
- Stricter verification makes some previously green PRs fail. That is intended, and each failure names the exact fix and who may make it (protected files are changed by a human).
- Rollback is the previous version pinned in `CREW_HARNESS`.

**Needs explicit maintainer approval:** changes to `--local_checks`, solo defaults, `WAIVABLE`, the discovery gate, `enforce_admins` (kept `false` and detected), `templates/product/AGENTS.md`, `templates/product/.github/workflows/`, and the `crew/v1` format.

**Falsification.** If, on representative tasks, plain GitHub + the same agent + the same CI shows the same escaped-defect rate and the same number of discipline violations, at equal or lower human time, the harness adds no value for that user (#7).
