# Try crew on one issue

A pilot in a repo your team already has: one existing issue goes through claim, an agent's PR, a review by a second
agent and a protected merge. No discovery, no PRD, no new repo. If it works for you, plan the rest with `crew kickoff`
later; if not, remove the few files it added.

What you need: Node.js 22+, `gh` logged in with **admin** rights on the repo (for the protection of `main`), one agent
host (Claude Code or Codex) and, for the review, a second agent: another host (Claude Code and Codex), or the same
host run by another person or on another machine. Two sessions of one host on one machine count as one agent and
cannot approve each other's PR.

Alone, with one agent host? Run the pilot in **solo mode** (`--solo` in step 2): no review by a second agent, a PR
merges once its checks and crew-guard are green, and a `risk:high` PR waits for you.

Try it on a throwaway copy of the repo first if you can: crew changes repository settings, not only files (step 1).

## 1. Look first

```bash
cd your-repo
crew github setup            # dry run, no GitHub calls: what it would change; --apply reads your rules first and keeps them
```

`crew github setup` only **adds** to the protection of `main`. Your required checks stay required (with the app that
must report them), a higher number of required human approvals stays, who may dismiss reviews, bypass pull requests or
push stays, and flags you turned on (code owners, admins included, conversation resolution) stay on. If it cannot read
the current protection, it changes nothing. It refuses, before writing anything, when your rules conflict with crew:
"require linear history" (crew merges with merge commits, because squash loses the `Agent:` trailers crew-guard
reads), or a required check named `check` or `crew-guard` that another app reports.

It also changes settings of the **whole repository**, for every PR, not only crew's:

- merging: merge commits only, squash and rebase merges turned off (they lose the `Agent:` trailers), auto-merge
  allowed, branches deleted after merge;
- the repository variable `CREW_HARNESS` (the crew version the repo pins) and crew's labels (`status:*`, `risk:*`,
  `area:*` and others);
- in a public repo, an Actions policy named `crew-guard may start from pull_request_target` (skip it with
  `--no_guard_policy`).

If your team squash-merges, decide that first. Before you start, save what you have today, so you can go back:

```bash
gh api repos/<owner>/<repo>/branches/main/protection > protection-before.json
gh api repos/<owner>/<repo> --jq '{allow_squash_merge, allow_rebase_merge, allow_merge_commit, allow_auto_merge, delete_branch_on_merge}' > settings-before.json
```

A **private repo on the free GitHub plan cannot protect `main`**: PR rules and checks would bind nobody. Use a
public repo, a paid plan, or treat the pilot as a demo without protection.

**A private repo also pays for Actions.** Every crew job is billed as at least one full minute, and the Free plan has
2,000 Linux minutes a month for all your private repos together. The scheduled job runs every 4 hours there, about 180
minutes a month (every 15 minutes in a public repo, where it is free). On top of that each push to a PR runs `check`
and `crew-guard`, each review runs `crew-guard`, each push to `main` runs `check`. An expired task may wait up to about
4 hours to come back;
`crew task sweep` returns it at once. Details and the switch back to 15 minutes: "Limitations" in the
[README](../README.md).

## 2. Add crew to the repo

Do it on a new branch, because in a folder that is not empty `crew init` needs `--force` and writes its template
files over files with the same name (`AGENTS.md`, `.github/workflows/crew*.yml`, `.claude/settings.json` and others)
and names the ones it replaced. Commit your work first, so that git has the old text. Your `README.md` is kept; it only
gets one "New on the team?" line. Your `.gitignore` keeps its entries and gets the ones of crew that it lacks;
the result names an entry that was left out because your own lines decide about that path.

```bash
git switch -c try-crew
crew init . --force --hosts claude  # crew.config.json, AGENTS.md, CI workflows, agent configs
                                    # alone with one host: crew init . --force --solo
git status --short                  # what changed and what is new (git diff --stat does not list new files)
git diff --stat                     # read what changed; restore any file of yours that you want back
```

Then edit `crew.config.json`:

- `"check"`: the commands that test your project (they come from a stack preset; put your own test command there).
  Before them CI installs npm dependencies in the root, `web/` and `api/`. With anything else (pnpm, yarn, Poetry, ...)
  start the command with the install, for example `corepack enable && pnpm install --frozen-lockfile && pnpm test`.
- `"areas"`: the folders of your project, for example `"app": ["src/**"]`. Each task names one of them.
- `"captain"`: the GitHub login of the person who plans and decides (add the line; without it anyone may).
- `"phase": "build"`, so the pilot skips the discovery phase (`--solo` sets it, together with a one-agent review rule).

Merge the branch through a normal PR. Its `check` warns that `CREW_HARNESS` is not set yet; that is expected, the next
command sets it:

```bash
crew github setup --apply           # merge settings, labels, CREW_HARNESS, protection of main (merged with yours)
```

## 3. Pick one issue

Choose a small, real issue and make it ready for an agent: a goal and acceptance criteria as a checklist in
Given/When/Then form (`- [ ] Given … When … Then …`), and a label that says whose area it is. Then mark it ready:

```bash
gh issue edit <n> --add-label area:<one of crew.config.json areas>
crew task status <n> ready          # refuses while the criteria or the area are missing (Definition of Ready)
```

If you like, add `tier:low|mid|high` and `risk:low|med|high` (default `med`) too. If you changed `areas` after
`crew github setup`, run `crew labels sync` first: it creates their labels.

## 4. Let the agents work

Open the repo in your agent and say: "Work through the crew-workflow cycle on issue <n>". The agent claims the issue,
works in its own worktree, opens a PR that says `Closes #<n>`, and waits. A second agent (`crew task next` in another
host, or on another machine) reviews it; in solo mode nobody needs to. When the checks and crew-guard are green and the review is on the current commit, the PR merges
(`risk:high` waits for a person).

Watch it on `crew board`: the card moves from Ready to In progress to In review; the task panel shows the lease, the
PR, its checks and the review.

## 5. Decide

Questions worth answering after the pilot: did the agent's PR meet the criteria; did the review catch something; how
long from claim to merge (`crew flow`; `crew metrics` reads local logs and does not see merges); what did a person have
to do by hand.

To stop, undo in this order (protection first: otherwise every PR waits for `check` and `crew-guard`, which no
workflow reports once the files are gone):

1. **Protection of `main`:** in the repo settings (Branches → main) remove `check` and `crew-guard` from the required
   status checks, or put back what you saved in `protection-before.json`.
2. **Repository settings:** `gh api -X PATCH repos/<owner>/<repo> --input settings-before.json` restores the merge
   methods, auto-merge and branch deletion you had.
3. **Variable, labels, policy:** `gh variable delete CREW_HARNESS` (and `CREW_SWEEP` if you set it); delete crew's labels you do not want
   (`gh label delete <name>`); in a public repo, remove the Actions policy `crew-guard may start from
   pull_request_target` (Settings → Actions).
4. **Files:** remove what `crew init` added (`crew.config.json`, `.github/workflows/crew*.yml`, `agents/`, the agent
   configs, its lines in `.gitignore`) and restore your files it overwrote (`AGENTS.md`, ...), in a PR.
