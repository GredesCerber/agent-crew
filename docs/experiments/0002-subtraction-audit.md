# Experiment 0002: subtraction audit of blocking rules, gates and refusals

- **Issue:** [#148](https://github.com/GredesCerber/agent-crew/issues/148) (ADR 0001, stage 5 "Consolidation").
- **Date:** 2026-12-14.
- **Code audited:** agent-crew `src/` at `9bed01b` (main, package version 0.23.0).
- **Tooling:** the replay from experiment 0001 (`evals/replay/`), `gh` read-only calls, the local `.crew/metrics.jsonl`
  logs, local Claude Code transcripts, and one independent design review by GPT-6.3-Astra.
- **Status:** proposed verdicts. Nothing is changed by this document; the maintainer approves each verdict, and each
  approved one becomes its own issue.

## What this is, and what it is not

For every blocking crew-guard rule, CI gate and command refusal: did it ever catch a real problem in the field data we
have, and what does an independent reader of the code think of it? The verdicts combine the two.

The field numbers are **detections**: a rule fired, a PR was red, a refusal was reported in a comment. They are not
proof that a rule prevented harm, and not proof that it caused harm. No PR in the data is known to have been harmful
after merge, so "no catch" means "no documented catch", not "useless". The verdicts are **design judgement** on top of
that data. Where data and the design review disagree, the verdict follows the data (stated in the tables).

## Method

Five sources.

1. **Replay over 222 merged PRs** of the hackathon project `punyzxc/matstat-lab` (window 2026-11-22 to 2026-12-14;
   experiment 0001 had 87). Today's `evaluateGuard` was run with today's `crew.config.json` (phase `build`, review
   approvals 0) over the whole window, which started in `discovery`. 834 `gh` calls, 0 failures. `outdated_crew` is not
   replayable (the pinned version per merge is not in the data).
2. **Live crew-guard statuses** on the 269 PRs of that project (222 merged, 47 closed). Statuses come from
   `commits/<sha>/statuses` for every commit of every PR; the rule names are read from the status description. They
   exist on 182 PRs (from `punyzxc/matstat-lab#192` on); the 87 merged PRs before that never got one. The crew version
   at the time of each status differs from today's, and the paperwork rules were still blocking then.
3. **Comments and waivers.** Issue and PR comments searched for refusal codes, `crew:waive` markers and merge
   explanations. `merged_by` of every merged PR was read to tell captain merges from others.
4. **Local metrics logs.** `.crew/metrics.jsonl` of matstat-lab (127 rows, 2026-11-23 to 12-03) and of agent-crew
   (361 rows, 2026-12-10 to 12-14). This is **only the captain's machine**; teammates' machines are not included.
   The agent-crew log is polluted by test runs that wrote to the real log (#149, fixed in PR #150), so 107 rows of
   `task claim bad_input` under 50 ms were excluded; some more test-run rows cannot be separated. Metrics keep command,
   issue, status, code and time, not the warning text.
5. **Local Claude Code transcripts**, for counts of ECC GateGuard denials (plain string counts; may double-count).

Plus an **independent design review by GPT-6.3-Astra**. It was given 10 source files and **did not see any of the
data above**, so it judges the rules on design alone. It could not run searches or tests.

agent-crew itself has no crew-guard statuses (its CI is the `test (...)` job), so the field data is one project.

## Inventory

`grep` over `src/` finds **98 distinct** `fail('<code>')` codes: adapters_stale, already_closed, bad_discovery_doc,
bad_input, bad_task, branch_exists, captain_rule_unverified, check_required, checks_not_green, ci_red, claim_conflict,
clone_failed, commit_failed, compliance_violation, conflict, conflicts_with_main, deps_missing, dir_not_empty,
dirty_tree, discovery_not_done, downgrade, env_missing, fetch_failed, gh_auth, gh_failed, git_failed,
github_setup_failed, github_unavailable, guard_failed, handoff_not_allowed, harness_repo, head_moved, head_unknown,
internal, kickoff_partial, labels_missing, lease_lost, main_unreadable, merge_failed, no_captain, no_checks, no_config,
no_discovery_doc, no_remote, no_repo, no_skills, no_tasks, not_a_crew_project, not_a_project, not_a_question,
not_a_repo, not_captain, not_english, not_main, not_open, not_owner, not_ready, not_ready_spec, not_task_branch,
not_verified, note_required, nothing_to_commit, outdated_crew, own_question, paused, plan_not_approved, port_busy,
pr_draft, pr_not_found, pr_not_open, pr_unread, prd_invalid, prd_missing, preflight, protection_conflict, prs_unread,
push_failed, repo_unknown, same_agent_tests, secret_suspected, self_review, shot_failed, skill_budget, skill_exists,
skill_own, stale_head, stale_remote, team_not_collaborator, unknown_agent, unknown_area, unknown_host, unknown_stack,
unknown_tool, upgrade_failed, use_claim, workspace_failed, worktree_failed, tool_missing.

Most are plain input, state or environment errors (the command cannot do what it says). The audit covers the ones
that enforce workflow policy, which appear in the tables below.

crew-guard rule ids (`src/core/guard.js`, `src/core/discovery.js`):

| Level | Rule ids |
|---|---|
| Blocking | `changes_requested`, `secret_suspected`, `spike_in_build`, `acceptance_changed`, `protected_paths`, `discovery_phase`, `tests_task_scope`, `pending_tests_not_moved` |
| Advisory (paperwork) | `closes`, `agent_trailer`, `not_crew_pr`, `outdated_crew` (advisory since 0.20) |
| Advisory (other) | `tests_weakened`, `no_tests_changed`, `outside_area`, `spike_before_build`, `protected_by_captain`, `uncovered` |

## Results

### Headline

- Of 182 PRs with a guard status, 67 were red on some commit. **19 merged PRs were red at merge** (plus 4 pending, waiting
  for another-vendor review). **All 19 were merged by the captain** (`GredesCerber`, admin merge past red); 12 of them
  are PRs the captain authored. 0 waivers (`crew:waive`) were used in the whole window.
- The rules with evidence of a catch are **`changes_requested`** and **`spike_in_build`**.
- **Three blocking rules never fired**, in the replay or in the live statuses: `secret_suspected`, `tests_task_scope`,
  `pending_tests_not_moved`.
- The ECC plugin's **GateGuard denials dwarf every crew rule**: about 290 in 21 matstat-lab sessions and about 1,800 in
  5 agent-crew sessions, against 13 to 43 red PRs per crew rule.

### crew-guard rules

Replay counts are merged PRs of 222 flagged by today's rule; "red" counts are PRs where the rule was red on at least
one commit; "at merge" is still red on the head at merge.

| Rule | Field data | Astra (design only) | Verdict |
|---|---|---|---|
| `changes_requested` | Replay 1, live 9 red, 1 red at merge. Real catches: `punyzxc/matstat-lab#500` (14 of 17 tests failed with `ERR_MODULE_NOT_FOUND` on non-ASCII Windows paths, fixed next commit), `#213` (scientific boundary error, fixed), `#394` (data integrity block, fixed). 6 merged PRs fixed after the verdict. This is the review mechanism, not a path rule. | keep | **KEEP** |
| `secret_suspected` | Never fired. Recall unknown: large and binary files are checked by name only. | keep, cost of a leak is irreversible | **KEEP** |
| `spike_in_build` | Replay 3 (`#327`, `#328`, `#339`), live 19 red, 4 red at merge. Five merged PRs went red, then a later commit "drop the spikes copy from the product PR" made them green: `#394`, `#404`, `#416`, `#421`, `#366`. `#227` was converted to draft and ported to `web/`. About 6 real redirections of 19; 10 closed as superseded (weak signal). | advisory; block only spike code moved into product | **KEEP for now** (only path rule with catches); reword the message |
| `acceptance_changed` | Replay 2 (`#566`, `#588`), live 2 red, 2 at merge. `#566` is a false positive (the edit adds stations; "no existing assertion is removed or relaxed"). `#588` was also `protected_paths` on an e2e-fix PR. No catch. | keep, better message; let a trusted task fix pending tests | **KEEP**, fix the pending-test freeze and the message |
| `protected_paths` | Replay 16, live 13 red, 11 red at merge, all by the captain. Fired on `.github/workflows`, `crew.config.json`, `AGENTS.md`. "Red on purpose so the captain reviews" (`punyzxc/matstat-lab#542`). It also blocked agents (`punyzxc/matstat-lab#508`, `#234`: "needs a human maintainer"). No harmful change documented as stopped. | keep only the real control plane | **NARROW** to workflows, `crew.config.json`, `AGENTS.md`, `CLAUDE.md`; `.github/` rest, `agents/`, `events/` become advisory |
| `discovery_phase` | Live 4 red, 1 at merge (`#222`); replay 0 only because it ran with phase `build`. `#449` was a stale-config problem ("the phase in config must be updated by the captain"), PR then closed. No catch documented. | advisory, or block only executable product code | **ADVISORY** |
| `tests_task_scope` | Never fired. | advisory for supporting files | **ADVISORY** |
| `pending_tests_not_moved` | Never fired. | accept identical content, not only a git rename | **ADVISORY** |
| `closes`, `agent_trailer`, `not_crew_pr`, `outdated_crew` | Advisory since 0.20. Before that, PRs ever red: 24, 43, 22, 39. Zero catches. 23 PRs got the same agent comment ("opened by hand through the GitHub API ... a code change cannot fix either check"); `punyzxc/matstat-lab#329`, `#326`, `#271` say the same. 5 merged with red `outdated_crew`. | advisory | **already advisory**; fix the `crew-guard.yml` comment that still says outdated PRs fail |

Where data and Astra disagree:

- **`spike_in_build`**: Astra would make it advisory. The data shows five merged PRs fixed after the rule fired, so
  the block stays until the narrower rule it suggests (block only spike code moved into product) exists. The verdict
  follows the data.
- **`acceptance_changed`**: Astra reads it as protecting the evidence used to approve an agent's own work. The data
  shows two hits, one false positive and no catch. It stays blocking (cost of a silent weakening is high and the
  false positive is a message and pending-test problem), but the freeze on pending tests and the message are fixed.
  The verdict follows the data only on the fixes, not on removal.

### Command refusals

| Code | Where | Field data | Astra | Verdict |
|---|---|---|---|---|
| `outdated_crew` | `pr open` | `punyzxc/matstat-lab#329`: captain merged by hand | warning, CI uses the repo pin | **WARNING** |
| `check_required` | `pr open` | `punyzxc/matstat-lab#578`, `#581`: red already on base, not caused by the PR; 1 row in the matstat-lab log | allow drafts without a receipt | **allow DRAFT** without receipt; keep for ready PRs |
| `conflicts_with_main` | `pr open` | none found | warning; GitHub blocks the merge anyway | **WARNING** |
| `dirty_tree` | `pr open` | none found | warning; the verified SHA is what is pushed | **WARNING** |
| `not_task_branch` | `commit`, `pr open` | an earlier matstat chat used plain `git commit` instead | allow with a warning on named non-main branches | **DISCUSS** (protocol change) |
| `adapters_stale` | CI `check` job | `punyzxc/matstat-lab#325`, `#297`, `#324`: same red on main, not caused by the PR; fixed by upgrading crew (`#324`, `#345`, `#430`) | separate drift from product checks | **ADVISORY in CI** |
| `deps_missing` vs missing tools | `check` | none found | unify per step | **SIMPLIFY** |
| `no_checks` | `check` | none found | split `unknown_step` for typos | **SIMPLIFY** |
| `not_verified` (code changed) | `check` | `punyzxc/matstat-lab#110`, `#215`: "verified:false, all skipped", a config problem (#144) | keep for executable changes | **KEEP** |
| `lease_lost`, `stale_head`, `self_review`, `head_unknown`, `ci_red`, `switched_off`, `nothing_to_commit` | various | agent-crew log: `ci_red` 4 (issues 87, 129, a real red CI); the others have no field signal | keep | **KEEP** |

Local metrics add little: matstat-lab errors are `task claim not_ready` 2, `kickoff prd_invalid` 2,
`task lint prd_invalid` 1, `pr open check_required` 1, `captain set bad_input` 1; agent-crew has `check ci_red` 4,
`task claim not_ready` 1, a few `command_failed`, and no `check_required`, `harness_repo` or `outdated_crew`. No guard
error codes in either log. Metrics cannot say whether a refusal prevented anything.

### ECC (the plugin enabled in generated products)

| Item | Field data | Astra | Verdict |
|---|---|---|---|
| Whole ECC plugin enabled in every generated Claude product, no `ECC_HOOK_PROFILE` (standard profile: GateGuard, config-protection, context-gate, ...) | About 290 GateGuard denials in 21 matstat-lab sessions, about 1,800 in 5 agent-crew sessions (string counts). The maintainer turned it off by hand on 2026-12-13 (`GATEGUARD_DISABLED=1`). Codex gets none of it. | opt-in with a minimal profile; `profile.json` is neither applied nor pinned | **OPT-IN** (or `ECC_HOOK_PROFILE=minimal`); never on by default |
| `crew shots`, `crew eval`, `crew worker` vs ECC `browser-qa`, `agent-eval`, `continuous-agent-loop` | `crew worker` has open bugs #134, #135 | not reviewed | worker: mark **experimental**; shots and eval: keep (vendor neutral) but move out of the default surface (ADR 0001 stage 5) |

## Bugs found on the way

Fix regardless of the verdicts.

- `src/core/discovery.js` `exitCriteria`: the PRD comparison is duplicated; the second branch is unreachable (Astra).
- `templates/product/.github/workflows/crew.yml` sweep: `crew guard ... || true` hides failures, and `gh pr list`
  reads the first page only (Astra).
- `templates/product/.github/workflows/crew-guard.yml`: a deleted or edited approval comment does not recompute the
  review state (Astra).
- `crew-guard.yml` comment says outdated PRs fail; they are advisory (Astra).
- `pr open` prints "main is not protected (private repo on the free plan)" for a public repo with no protection.
- Tests wrote to the real metrics log (#149, PR #150); `spawnAgent` log race (#151, PR #152).

## Limits

What the data cannot show:

- Whether a rule stopped anything on teammates' machines. Only the captain's log exists, and it starts 2026-11-23
  (matstat-lab) and 2026-12-10 (agent-crew). Refusals before those dates are invisible.
- Counterfactuals. No PR is known to have been harmful after merge; "flagged by nothing" is not "correct".
- Path rules (`protected_paths`, `acceptance_changed`): every fired PR was merged by the captain after reading, so
  there is no evidence either way. agent-crew has no guard statuses at all.
- Statuses on closed PRs with no status on the last SHA were counted as "not red", which inflates "fixed" for the
  paperwork rules (28 of 35 "absent at final head" `agent_trailer` cases are closed PRs).
- The replay used today's config (phase `build`, approvals 0) for the whole window, while actual statuses came from
  the crew version of the time. Rules that depend on config are approximate (8 config commits in the window).
- GitHub Actions was dead until about 2026-12-04 (billing lock), so red `check` and `guard` runs before then meant
  nothing (84 red `check`, 124 red `guard` runs of 2 to 4 seconds).
- One project, one team, three weeks. Nothing here generalizes, and the GateGuard counts are raw string counts.

Astra's own limits: it saw 10 files and no data, read-only workspace searches were rejected so it could not inventory
other commands, inspect existing tests or verify ECC's installed hook behavior, its line references are approximate,
and it found no regression tests or measurements for the disputed rules (its Tests row is FAIL for that reason).
Its overall verdict was FAIL (0 critical, 12 high, 12 medium, 7 low), which is a count of design findings, not a
test result.

## Next

1. The maintainer approves, changes or rejects each verdict above.
2. Each approved verdict becomes its own issue (one PR, one task): narrow `protected_paths`; the three rules to
   advisory; `acceptance_changed` message and pending-test fix; `spike_in_build` message; `pr open` refusals to
   warnings and draft without receipt; `no_checks`/`deps_missing` simplification; `adapters_stale` advisory in CI; ECC
   opt-in; the bug list above. `not_task_branch` needs a design discussion first (protocol change).
3. Anything that widens what agents may do without a human ships as an opt-in switch, off by default.
4. ADR 0001 stage 5: move `crew shots`, `crew eval` and `crew worker` out of the default surface, mark `worker`
   experimental.
5. Re-run the replay after each change to check that `changes_requested` and `spike_in_build` still catch what they
   caught, and rerun it on a second project before quoting any rate.
