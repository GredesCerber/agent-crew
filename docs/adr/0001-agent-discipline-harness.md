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

A Blocked rule also needs a Detected fallback, because required checks stop binding when CI is down or an admin merges. A new guard rule ships as advisory for one release, then as blocking.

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
