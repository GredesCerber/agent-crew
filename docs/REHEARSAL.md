# Outside-team rehearsal before 1.0

**Can a team that did not build crew take real work from claim to human merge without the crew maintainer's help?** This is the [outside-team milestone](ROADMAP.md#next-before-10).

## Book the run — crew maintainer

- [ ] Invite an unrelated project through its captain. Recruit 2–4 people outside the maintainer's team who have never developed crew. Choose at least two of Claude Code, Codex and Antigravity. Arrange for two people to swap author and reviewer roles across vendors.
- [ ] Pick their active, non-hackathon GitHub repo, public or private, with passing tests, CI, support for protected `main` and merge commits, and an owner willing to approve and undo setup. Agree on **five** small, independent backlog fixes with testable acceptance criteria. Exclude setup PRs.
- [ ] Book ten working days and a 30-minute debrief. Record the captain, dates, time zone, released crew version and five tasks privately. Agree on consent, the export below and a private safety contact. Give the team the published docs and a blank log.
- [ ] Observe only. No preconfiguration, walkthroughs, hints, debugging, reviews or rescue merges. Log every request for help and any intervention, including safety stops. Teammates can help each other.

## Run independently — outside team

- [ ] Record the UTC start just before the first install. Follow [Install in the README](../README.md#1-install-once-per-machine) on each machine with Node 22+, Git, authenticated GitHub CLI and `npm install -g @gredescerber/agent-crew@<version>`.
- [ ] Captain follows the [existing-repo pilot](PILOT.md). Save settings, preview setup, then run `crew init . --force --hosts claude,codex` (substitute chosen hosts) on a clean setup branch. Inspect overwritten files, set build phase and real test commands, and retain team review.
- [ ] Reserve merges for people. In the setup PR omit only the scheduled **Merge ready PRs** step from `.github/workflows/crew.yml`. Keep all checks and guard jobs. From then on `crew doctor` says that the project's files are not at the installed version, and `crew upgrade --apply` would put the step back: do not run it, and do not merge an upgrade PR, until the rehearsal ends. After setup PR approval and merge, run `crew github setup --apply`. Members run `crew up --join owner/name` and `crew doctor`. Tell agents to leave merges to humans.
- [ ] Mark the five issues ready. For each, log the author and reviewer hosts and verify each step against command results and the GitHub PR timeline.
  1. `crew task claim <id>` → enter `artifacts.worktree` → install dependencies, test and implement.
  2. `crew check` → `crew commit -m "..."` → full `crew check` on the commit → `crew pr open`. Before review, turn off GitHub auto-merge on the PR after **each** submission: `gh pr merge <pr> --disable-auto`.
  3. An agent from another vendor reviews the current head with `crew pr review <pr> --expected-head <sha> --verdict approve --note "..."` or requests `changes`. Repeat checks, submission and review after fixes. Same-vendor fallback never counts.
  4. A person verifies approval and green required checks on that SHA, runs `crew pr merge <pr> --expected-head <sha>` and confirms the linked issue closed.

## Collect daily — captain

| Measure | Source and counting rule |
| --- | --- |
| First merge | Subtract start from the earliest GitHub `mergedAt` among the five tasks. Report elapsed hours, or “none” at cutoff. Flag whether it completed the loop. |
| Refusals | Each participant reads the main clone's `.crew/metrics.jsonl` once per day across all its worktrees. Filter `at` to that day's rehearsal window. Tally every `status: error` by `command` and `error_code` (missing → unknown), including retries. Separate refusals such as `pr open` / `check_required` and `commit` / `not_task_branch` from test or service failures. |
| Admin merges | Ask the person merging each PR to record any admin bypass and why. Cross-check **Merged past the gates** in `crew digest` against PR history. Count confirmed overrides and unresolved flags separately. A red, pending or missing check or a PR opened outside crew alone cannot establish a bypass. |
| Manual interventions | Log each unplanned human fix or hint with task, stage, helper (team or maintainer), minutes and outcome. Exclude planned setup, review and merge steps. |
| Agent questions | Count unique open and closed `crew:question` issues plus distinct off-platform questions in the diary. Mark the subset escalated to humans (`needs-human` or direct requests). |
| Abandonment | Reconcile the five issues with PRs and owners. Count tasks deliberately dropped after starting, with reasons. List blocked, unfinished and untouched tasks separately. |

`crew metrics --since <start-ISO>` shows local submissions and the top five errors. Record gaps as unknown, including setup errors before logging starts. Keep raw logs, issue mappings and transcripts with the team. Export only counts by command and code, outcome totals, elapsed times, host pairs, anonymous task IDs and scrubbed themes after team review. Omit names, paths, URLs, SHAs, source code and prompts.

## Stop and decide

- [ ] Stop immediately for data loss, suspected disclosure, unintended merges or withdrawal of consent. Stop if a crew bug blocks all progress for one working day. Halt agents, preserve work privately, notify the owner and follow [pilot rollback](PILOT.md#5-decide) if needed. Record the partial result.
- [ ] Survey everyone privately before discussion. How easy was setup (1–5)? Where did you first stall? Which refusal helped or confused you? Could you tell who should review and merge? What needed human help? Would you use crew again, and why?
- [ ] Debrief for 30 minutes. Reconstruct the first PR (10), compare refusals and workarounds with the log (10), then rank fixes and approve the anonymized summary (10).
- [ ] **Pass only if** the first full loop finishes within 48 elapsed hours of start, at least 4/5 tasks complete the full loop by day ten with two vendors each authoring and reviewing, and there are zero maintainer interventions, admin bypasses or early stops. Missing evidence leaves the decision open.
- [ ] Maintainer records counts, gaps and the decision alongside [experiment 0002](experiments/0002-subtraction-audit.md). File one sanitized issue per finding with the `rehearsal` label. Block 1.0 on safety defects or a failed or unverified rehearsal. Fix blockers and repeat with a fresh outside team. Queue nonblocking friction and polish for after 1.0.
