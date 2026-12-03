# Experiment 0001: discipline replay over one project's merged PRs

- **Issue:** [#7](https://github.com/GredesCerber/agent-crew/issues/7), step 1 (ADR 0001, stage 4 "Measurement").
- **Date:** 2026-12-02.
- **Code replayed:** agent-crew `src/` at `58def1e` (main, package version 0.16.0). The branch `feat/7-discipline-replay`
  (`f1e06aa`) adds only `evals/replay/` and its test; `src/` is identical to `58def1e`.
- **Tooling:** `evals/replay/fetch.js` (fetched once, read-only) and `evals/replay/replay.js` (offline, pure). How
  they work and what they cannot replay: [`evals/replay/README.md`](../../evals/replay/README.md).
- **Status:** detections only. The false-positive reading below is agent-judged and needs human confirmation.

## What this is, and what it is not

These are **today's** crew-guard rules and today's past-the-gates detection, replayed over PRs a project merged in the
past: "what would today's crew have said about each merge". It is **not** what the crew version the project ran at
the time said. The project worked under older crews (PR bodies carry the stamps `0.11.0` on 33 PRs and `0.15.0` on 4;
50 carry none), with fewer rules and other defaults. A count here does not mean the team broke a rule that existed then.

The counts are detections, not outcomes. Whether a merge did harm is not in the data. No productivity or quality
claim follows from them.

## Method

1. `node evals/replay/fetch.js --repo <owner>/matstat-lab` fetched every merged PR of `matstat-lab`, the hackathon
   project referenced in #7: 87 PRs, 338 `gh` calls, 0 failures, 0 skipped PRs, fetched 2026-12-02T17:00Z. The file
   (bodies, patches, logins) stays in the gitignored `.crew/replay/` and is not part of this repository.
2. `node evals/replay/replay.js --repo <owner>/matstat-lab` (and `--md`, `--inspect <rule>`) replayed it offline.
   For each PR the replay calls crew's own `evaluateGuard` with the arguments `crew guard` builds, with the clock set to
   the merge (`now` = `mergedAt`, only comments written at or before the merge), plus `pastGates()` and
   `uncoveredFiles()`.
3. Inputs: the project's `crew.config.json` from the default branch (phase `discovery`, review policy `other-vendor`,
   6 `crew check` steps, 7 areas). It did not change during the window (last change 2026-11-22T22:38Z, before the
   first PR was opened). `outdated_crew` was not replayed (no `--required-version`: the pinned version per merge is
   not in the data).
4. For the false-positive estimate, the agent read up to 10 flagged PRs per advisory (an even spread from
   `--inspect`, not the first 10) in the local file: file lists and patches.

**Data window:** first PR opened 2026-11-22T22:42Z; merges from 2026-11-24T08:23Z to 2026-12-02T14:57Z.

## Results

87 merged PRs. Replayed crew-guard state: **failure 52**, **pending 26** (no rule fails, waiting for a counted
review), **success 9**. No rule was waived by a human before a merge.

### Per rule

| Rule | Level | Merged PRs flagged | Opened via `crew pr open` (49) | Opened outside crew (38) |
|---|---|---|---|---|
| `closes` | blocking | 13 | 7 | 6 |
| `agent_trailer` | blocking | 51 | 14 | 37 |
| `not_crew_pr` | blocking | 38 | 0 | 38 |
| `discovery_phase` | blocking | 1 | 0 | 1 |
| `outdated_crew` | blocking | not replayed | - | - |
| `tests_task_scope`, `pending_tests_not_moved`, `protected_paths`, `secret_suspected`, `spike_in_build`, `acceptance_changed`, `changes_requested` | blocking | 0 each | 0 | 0 |
| no counted approval on the head at the merge | blocking (review) | 78 | 40 | 38 |
| `no_tests_changed` | advisory | 1 | 0 | 1 |
| `tests_weakened` | advisory | 5 | 0 | 5 |
| `outside_area` | advisory | 73 | 41 | 32 |
| `uncovered` (no `crew check` step looks at a changed source file, #13) | advisory | 82 | 44 | 38 |
| **flagged by nothing** | - | **1** (#220) | 1 | 0 |

Replayed state by provenance: via crew, failure 14 / pending 26 / success 9; outside crew, failure 38 / pending 0 /
success 0.

PR numbers per row:

- `closes`: #80, #100, #101, #102, #103, #140, #170, #175, #178, #181, #183, #189, #209.
- `discovery_phase`, `no_tests_changed`: #209.
- `tests_weakened`: #80, #100, #102, #106, #191.
- `not_crew_pr` (and `outside_crew` below): #80, #81, #82, #100, #102, #106, #107, #120, #139, #140, #141, #156, #157,
  #158, #160, #161, #163, #165, #167, #168, #169, #171, #172, #174, #176, #177, #179, #180, #182, #184, #185, #186,
  #187, #188, #189, #190, #191, #209.
- `agent_trailer`, `outside_area`, `uncovered`, no counted approval: run `replay.js --md` for the lists (they cover
  most of the 87 PRs).

### Past the gates (`pastGates()`, the #11 detection)

| Group | Merged PRs | Via crew | Outside crew |
|---|---|---|---|
| `red_at_merge`: a required context (`check`, `crew-guard`) had completed red before the merge | 65 | 43 | 22 |
| `pending_at_merge`: a required context finished after the merge or never reported | 19 | 3 | 16 |
| `outside_crew`: not opened by `crew pr open`, not waived | 38 | 0 | 38 |

With `--status-time gh` (status contexts as `gh` exports them, which is what `crew status`, `crew digest` and
`crew flow` read today), `pending_at_merge` rises from 19 to 22 and "flagged by nothing" drops from 1 to 0.

**Read `red_at_merge` with care.** In this project the `check` and `guard` jobs of GitHub Actions did not run: all 84
red `check` runs and all 124 red `guard` runs completed 2 to 4 seconds after they started, while the few green runs
took 8 to 22 seconds. A red context here means CI never ran, not that the code was red.

### Recorded against replayed

Only 7 PRs (#192 onward) carry a `crew-guard` status context. On all 7 the replayed state matches the recorded one
(4 pending, 3 success). The other 80 had no `crew-guard` status at the merge.

## False-positive estimate (agent-judged)

The agent read the flagged files and patches of each sampled PR and classified the flag as **true signal** (the rule
fired for the reason it exists), **false positive** (the rule fired, but its premise does not hold for this PR), or
**unclear**. One reader, no second rater; **a human should confirm these before they are quoted.**

### `outside_area` (73 flagged; sample of 10)

| PR | Class | Reason |
|---|---|---|
| #8 | unclear | research-area task rewriting shared project docs (`docs/*.md`) that belong to no configured area |
| #28 | false positive | web task's spike under `spikes/`, plus the `docs/research/` note the discovery workflow requires |
| #59 | false positive | research task's own spike under `spikes/`; no area covers `spikes/` |
| #66 | false positive | web scaffold spike under `spikes/` plus its required research note |
| #141 | false positive | web task editing the web spike under `spikes/` plus a one-line research note fix |
| #157 | false positive | web task editing the web spike and a kernel spike, all under `spikes/` |
| #164 | false positive | web task editing the web spike only |
| #173 | false positive | web task editing the web spike only |
| #184 | false positive | web task editing a kernel spike and the web spike's tests |
| #192 | unclear | research task changing lecture content and tests inside the web spike: a real cross-area edit, or the expected output of the research |

Sample: 0 true signal, 8 false positive, 2 unclear. The cause is systematic, not per PR:

- In 59 of the 73 flagged PRs every flagged file lies in **no** configured area (`spikes/` or top-level `docs/`): the
  areas (`web/**`, `api/**`, ...) describe the target layout, while in the discovery phase all code lives in
  `spikes/`. All 45 PRs whose task is labelled `area:web` were flagged.
- In the other 14, the only files in another area are under `docs/research/`, which every discovery task must write
  (`templates/product/docs/discovery.md`, step 3).

### `tests_weakened` (5 flagged; all 5 read)

| PR | Class | Reason |
|---|---|---|
| #80 | true signal | assertions for two removed UI modules deleted with the feature; intentional, not listed under "Changes acceptance" |
| #100 | true signal | the same pattern for a third removed module |
| #102 | true signal | the "Run" button flow was removed and its assertions with it |
| #106 | unclear | a module's preview assertions removed while a new spec for that module was added in the same PR |
| #191 | true signal | one spec file removed and an interrupted-run test dropped when a screen was rebuilt; a smaller replacement spec was added |

Sample: 4 true signal, 0 false positive, 1 unclear. Every reduction looked intentional (a feature removed or
rebuilt); the advisory still did its job, which is to make a human look. None of the tasks listed the reduction, and
all five PRs were opened outside crew.

### `no_tests_changed` (1 flagged)

| PR | Class | Reason |
|---|---|---|
| #209 | false positive | the only "source" file is a generated agent-environment setup script under `.claude/`, not product code |

### `uncovered` (82 flagged; sample of 10: #9, #49, #64, #102, #141, #159, #167, #175, #183, #191)

All 10 **unclear**: the detection is accurate (no configured `crew check` step looks at `spikes/`; the steps target
`web/` and `api/`), but in the discovery phase spikes are throwaway and never built, so the flag is not actionable.
In 81 of the 82 flagged PRs every uncovered file is under `spikes/`.

### `secret_suspected`, `protected_paths`

Neither fired, so there was nothing to sample. Recall is unknown: 92 changed files came without a patch (38 PNG,
3 WebM, 51 large text files, in 11 PRs) and were checked by name only. #209 changed `.claude/settings.json` (a
`SessionStart` hook) and `protected_paths` did not fire, because `.claude/` is not in `PROTECTED_PATHS` today.

### Blocking rules, spot checks

Not a sampled estimate, only checks that the replay reads the data right:

- `closes`: in all 13 the body has no closing reference; seven of them mention a related issue without a closing
  keyword.
- `agent_trailer`: three via-crew commits checked in a local clone of the project with `git interpret-trailers
  --parse` carry only `Co-Authored-By` and a session trailer, no `Agent:` trailer. The detection matches git.
- `discovery_phase`: #209 touched `.claude/`, outside the paths the discovery phase allows.

## Limitations

- **One project**, one team, nine days of merges, 87 PRs. Nothing here generalizes.
- The project **stayed in the discovery phase** the whole window; nearly all code is under `spikes/`. Rules that
  matter in the build phase (`spike_in_build`, `tests_task_scope`, `acceptance_changed`, the acceptance step of
  `crew check`) had no build-phase work to fire on, and `outside_area` and `uncovered` mostly measure the gap between
  the configured target layout and the spikes.
- **GitHub Actions did not run** there (see "Read `red_at_merge` with care"), so the past-gates numbers say little
  about red code, and crew-guard reported a status on only 7 PRs.
- **No baseline arm.** Nothing says what the same agents would have produced without crew, or with plain GitHub.
- **Detections, not outcomes.** Escaped defects, rework and human time are not measured.
- Labels, task text and comment text are read as they were at fetch time, not at each merge; `outdated_crew` was not
  replayed.
- The false-positive reading is one agent's judgment on small samples, without a second rater.

## What this implies for the next step of #7

1. The replay is a diagnostic, not evidence for or against crew: it cannot separate "the rule is right" from "the
   team worked around crew", and it has no outcome data.
2. The A/B (A: one strong agent, plain GitHub and CI; B: the same agent through the minimal crew pipeline) needs a
   project in the **build** phase with CI that actually runs; this dataset cannot stand in for it.
3. Measure outcomes on pinned tasks with held-out tests (accepted correct changes, escaped defects, human minutes),
   and log rule detections only as a secondary signal per arm.
4. Before using `outside_area` and `uncovered` as signals in either arm, the maintainer should decide how they treat
   discovery-phase spikes and unowned paths (open questions below); as replayed, they would add noise to arm B.
5. Rerun this replay on a second project, ideally one past kickoff, before quoting any rate.

## Open questions for the maintainer

- `outside_area` in the discovery phase: suppress it, treat `docs/research/` as allowed for every task, or flag only
  files that belong to **another** configured area (not files in no area)? Each is a change under `src/`.
- `uncovered`: should `spikes/` be excluded from the #13 lower bound while the phase is `discovery`?
- Should `.claude/` (agent hooks and settings) join `PROTECTED_PATHS`?
