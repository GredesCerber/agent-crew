# Discipline replay

Step 1 of [#7](https://github.com/GredesCerber/agent-crew/issues/7): run **today's** crew rules over the PRs a real
project has already merged, and count what they flag. It answers "what would crew have said about each merge", from
fetched data, offline. It is not a `crew` command; these are two plain Node scripts with no dependencies.

```bash
# 1. Fetch once (read-only, needs `gh` logged in). Writes .crew/replay/<owner>__<name>.json
node evals/replay/fetch.js --repo <owner>/<name> [--out <file>] [--limit 1000]

# 2. Replay offline, as often as you like
node evals/replay/replay.js --repo <owner>/<name>                    # the summary as JSON
node evals/replay/replay.js --repo <owner>/<name> --md               # the counts as a Markdown table
node evals/replay/replay.js --repo <owner>/<name> --inspect tests_weakened --n 10   # a sample to read by hand
```

`--in <file>` reads another file. `--status-time gh` and `--required-version x.y.z` are explained below.

## Fetch

For every merged PR, one after another: `gh pr view` (body, dates, head and base commit, labels, comments with
`authorAssociation`, status contexts), `pulls/<n>/files` (with patches), `pulls/<n>/commits` (reduced to the commit
and its `Agent:` trailer, read with `git interpret-trailers` as `crew guard` does), the task the PR closes
(`Closes #N`: text, labels, author association; fetched once per task), and the repository's `crew.config.json`
from the default branch with the dates of its commits. No GitHub search is used. Nothing is written to GitHub.

- A call that fails is listed in `fetch.failures`. A PR that could not be read completely is listed in
  `fetch.skipped` and left out, so the replay never runs on half a PR. Run the fetch again if that list is not empty.
- A missing `crew.config.json` or task (HTTP 404) is stored as `null`: the replay then uses crew's defaults, or
  treats the PR as having no task, as `crew guard` would.
- **The file holds PR bodies, patches and logins. Do not commit it.** It goes to `.crew/`, which is gitignored.
  Who merged a PR is not stored, only that someone did.

## Replay

`replay.js` is pure: the file in, aggregates out. It reads no clock and makes no call. For each PR it builds the
arguments of `evaluateGuard` exactly as `src/commands/guard.js` does, with two differences that put the clock at the
merge: `now` is `mergedAt` (so the "any other agent after `fallback_minutes`" rule is judged as it stood then), and
only comments created at or before the merge are passed (a review or waiver written later did not exist yet).

The summary (`crew-replay-summary/v1`) holds counts and PR numbers only:

| Field | Meaning |
|---|---|
| `rules` | per blocking rule of crew-guard, the merged PRs it fails. Rules a human waived before the merge are under `waived` |
| `review.no_counted_approval` | PRs with fewer counted approvals on their head commit than the policy needs |
| `guard_state` | the status crew-guard would have set: `failure` (a rule), `pending` (waiting for review), `success` |
| `advisories` | per advisory of crew-guard (`no_tests_changed`, `tests_weakened`, `outside_area`, and the paperwork ones since #80: `closes`, `outdated_crew`, `agent_trailer`, `not_crew_pr`; and `protected_by_captain` since #53: the captain's own change of the rules), the PRs it reports |
| `check.uncovered` | PRs that change source no `crew check` step looks at (#13) |
| `past_gates` | `pastGates()`: a required context was red at the merge, or still running or missing, or the PR was not opened by `crew pr open` |
| `flagged_by_nothing` | PRs none of the above flags |
| `opened`, `cross_tab` | every count split by "opened through `crew pr open`" (an `**Agent:**` line or a `crew:pr` stamp) or not |
| `crew_versions` | the crew versions stamped in the PR bodies (`none`: no stamp) |
| `recorded_guard` | the state the `crew-guard` status really had at the merge (`none`: never reported), against the replayed state |
| `inputs` | the assumptions of this run: the phase and review policy of the config, the number of check steps, whether the config changed in the window |

## What the numbers mean

- **They are detections, not outcomes.** A flagged PR is a PR a rule fires on. Whether the rule was right, and
  whether the merge did any harm, is not in the data. Read a sample by hand (`--inspect`) before quoting a count.
- **They are today's rules on yesterday's work.** The team worked under an older crew, with fewer rules and other
  defaults. A count says what today's crew would report. It does not say the team broke a rule that existed then.
- **`flagged_by_nothing` is not "correct".** It means no rule fired. Rules that need data the replay lacks did not
  run (below), and a PR can be wrong in ways no rule looks at.
- **No productivity or quality claim follows.** There is no baseline arm here: nothing says what the same team and
  agents would have produced without crew. That is the next step of #7.

## What is not replayed, or only approximately

- `outdated_crew`: it needs the version the repository pinned (`CREW_HARNESS`) at each merge. Not replayed unless
  `--required-version` gives one version for the whole window.
- The config, labels, issue text and comment text are read **as they are at fetch time**. A label or a task edited
  after the merge is replayed in its edited form. `inputs.config_commits_in_window` says how often
  `crew.config.json` changed during the window; if it is not 0, rules that depend on the config are approximate.
- `past_gates` uses the status contexts of the PR head as GitHub reports them now: the latest state per context.
  A context that was reported again after the merge reads as late.
- `past_gates` and status times: `gh` exports a status context's creation time as `startedAt`, while `pastGates()`
  reads `createdAt`. The replay maps one to the other, so a `crew-guard` status reported before the merge counts as
  on time. `--status-time gh` passes the contexts unmapped, which is what `crew status`, `crew digest` and
  `crew flow` do today: every status context then reads as late.
- `check.uncovered` is a lower bound. Which steps really ran is not recorded, so every configured step is taken as
  having run; a step skipped at the time would only add files.
- GitHub leaves the patch out of very large files. The secret scan then checks those files by name only, as
  `crew guard` does.
- `protected_by_captain` (#53): the fetched file keeps no merge commits, so a merge commit from another account does
  not put the PR back under `protected_paths`, as it does in `crew guard`. The captain is the one in today's config.
- A PR whose number `Closes #N` points at something that is not a task of the team gets no task exceptions.
