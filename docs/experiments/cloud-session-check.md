# Cloud session check (REST only), issue #104

- **Date:** 2026-12-11 (UTC)
- **crew version:** 0.21.0 (this checkout, `main` at `e7442a8`), installed with `npm link` (every `crew` command below is the linked `crew`, not `node bin/crew.js`)
- **Agent id crew used:** `claude@cloud-5mg4ecrj` (from `CLAUDE_CODE_REMOTE=true` and the session id tail)
- **GitHub identity behind the token:** `GredesCerber` (the human's account: the claim comment and the assignee are this user, not a bot)
- **Environment:** Claude Code cloud session, Node v22.23.5, npm 10.9.9, gh 2.89.0, git 2.43.0, `CLAUDE_CODE_REMOTE=true`, `git config user.name` = `Claude`

How "REST?" was measured: a logging `gh` shim (in a scratch directory, not in the repo) was put first on `PATH`, so every `gh` process crew started was recorded.
"yes (n)" means that step started n `gh` processes and every one was `gh api …` (REST). No crew step started a GraphQL porcelain command (`gh issue …`, `gh pr …`) in this run.

## Results

| # | step | command | result | error code | cause_hint | REST? |
|---|------|---------|--------|------------|------------|-------|
| 1 | env | `node --version` | ok (v22.23.5) | | | n/a |
| 2 | env | `gh --version` | ok (2.89.0) | | | n/a |
| 3 | env | `gh auth status` | **failed** (exit 1): "The token in GH_TOKEN is invalid" | | | n/a (gh's own check; `gh api` works with the same token) |
| 4 | env | `echo $CLAUDE_CODE_REMOTE` | ok (`true`) | | | n/a |
| 5 | env | `git config user.name` | ok (`Claude`) | | | n/a |
| 6 | install | `npm link` | ok | | | n/a |
| 7 | tests | `npm test` | **failed**: 788 tests, 770 pass, 18 fail | | | n/a |
| 8 | crew | `crew --version` | ok (`0.21.0`) | | | no gh calls |
| 9 | crew | `crew doctor` (run twice, same result) | **failed** (exit 1, `status: error`, summary "Missing: gh_auth") | `env_missing` | `gh is not authenticated` (retry: `gh auth login`, `stop_when` is empty) | no: it calls `gh --version` and `gh auth status` only |
| 10 | crew | `crew status` | ok ("Open tasks: 1 · ready: 1") | | | yes (223), see Notes |
| 11 | crew | `crew task next` | ok: "Next task: #104 …", next action `crew task claim 104`; not acted on beyond the claim this task asks for | | | yes (7) |
| 12 | crew | `crew task claim 104` | ok: branch `crew/104-check-crew-in-a-claude-code-cloud-sessio`, worktree `/home/user/agent-crew.worktrees/104`, no install line | | | yes (14) |
| 13 | crew | `crew check` (run twice, same result) | **false green**: `status: success`, "All checks green (test)", `outcome: pass`, while the same `npm test` fails (18 tests) | none | none | yes (27) |
| 14 | crew | `crew commit -m "docs: cloud session check report (#104)"` | ok: commit `542f3da` with trailers `Agent: claude@cloud-5mg4ecrj` and `Issue: #104`, `lease: ok` | | | yes (2) |
| 15 | crew | `crew pr open --draft` (1st) | **failed** (exit 1): "No green full crew check for the current commit" (expected: the check ran before the commit; retry `crew check`) | `check_required` | `there were changes after the check` (`stop_when` is empty) | no gh calls |
| 16 | crew | `crew check` (3rd, on `542f3da`) | false green again (`supervisor: no result`) | none | none | yes (28) |
| 17 | crew | `crew pr open --draft` (2nd) | ok: draft PR #106, `auto_merge: false`, labels `risk:low` and `agent:claude` on the PR, issue moved to `status:review` | | | 12 of 13 via `gh api`; the 13th, `gh variable get CREW_HARNESS`, went to gh as is and the proxy answers 403 (crew allows it to fail) |

## What did not work

1. **`crew check` reports green when the check fails.** The check log (`.crew/logs/check-*.txt`) contains only `===== test: npm test (exit 0)` and `supervisor: no result`.
   I reproduced it outside crew with the same `spawnSync` call `runSupervised` makes. `src/core/supervisor.js` writes the result JSON to stdout and calls `process.exit(0)` right after it.
   Through a pipe, the JSON arrived cut off at 146,143 bytes (the full `npm test` output is about 200 KB). Written to a file, it arrived whole, with `code: 1`.
   `runSupervised` (`src/core/proc.js`) cannot parse the truncated JSON and falls back to `code: r.status`, which is the supervisor's own exit code, 0. So any check that prints more than about 146 KB passes, whatever its exit code.
   This is not specific to the cloud, but the cloud made it visible because the suite fails here.
   It is the most serious finding: the gate the crew loop relies on fails open.
2. **18 tests fail when `CLAUDE_CODE_REMOTE=true` is set** (the default in every cloud session). With `env -u CLAUDE_CODE_REMOTE npm test`, all 788 pass.
   The tests inherit the variable, so `restMode()` reroutes their fake `gh` calls to REST, and they no longer see the commands they expect.
   Failing tests:
   - `#94: a long body is not in the summary; the summary ends with the exit code`
   - `#94: a network timeout carries a retry instead of "stop and report"`
   - `#94: the retry says to check that the last attempt did not already go through`
   - `crew doctor: the comparison behind pin_ahead starts with its two reads at the same time, with the real gh only`
   - `crew guard decides from the answers fetched together, and asks GitHub nothing a second time`
   - `repoIdentity: remote old/name, GitHub says new/name -> stale, with the set-url fix in the same URL form`
   - `repoIdentity: cached for the process, case-insensitive, and fails soft (unknown is never "moved")`
   - `redirected repo: a label query through gh goes to the canonical name and finds the issues the old name hides`
   - `crew doctor: a stale remote name it cannot repair is reported with both names and the exact set-url command`
   - `checkRemote: a stale origin is repaired once, read back, and the identity is fresh`
   - `checkRemote: ssh and no-.git forms keep their form`
   - `checkRemote: a push URL naming the old repo is repaired the same way; one naming another repo is left alone`
   - `checkRemote: no repair when it is not crew's to make or does not work; the old note and fix stay`
   - `checkRemote against a real temporary git repository: origin and its push URL now name the canonical repo`
   - `crew doctor: a stale remote is repaired and reported, without the manual command`
   - `crew status and crew digest: repaired once and reported`
   - `crew discover status and plan: repaired and reported; plan --apply goes on after the repair`
   - `crew kickoff: the dry run reports the repair; --apply goes on after it and refuses when it fails`

   (in `test/command-failed-094.test.js`, `test/doctor-guard-reads-064.test.js`, `test/moved-repo.test.js` and `test/remote-repair-054.test.js`)
3. **`crew doctor` always fails in a cloud session.** It treats `gh auth status` as the auth test. Here `gh auth status` says the `GH_TOKEN` is invalid, although `gh api` calls with the same token succeed through the proxy.
   The error says `retry: gh auth login`, which cannot help in a cloud session. Its `stop_when` is an empty string, although AGENTS.md says every error carries one.
4. **`gh variable get` is blocked by the proxy** ("HTTP 403: Access to this GitHub Actions path is not permitted through this proxy"). crew calls it for the harness pin: `src/commands/doctor.js` (`PIN_ARGS`) and `src/commands/up.js`, both with `allowFail`.
   I did not see it in this run because `crew doctor` stops at gh_auth first.

## Notes

- **No GraphQL from crew.** Every `gh` process crew started was `gh api` (REST), with `{owner}/{repo}` resolved to `GredesCerber/agent-crew`. A direct `gh issue view 104` gets the proxy's GraphQL 403 ("GitHub GraphQL is not available from Claude Code sessions; use the REST API").
- **Hints that point the agent at GraphQL.** `crew task claim` lists `read the task: gh issue view 104` in its `next_actions`. An agent that runs it as-is in a cloud session gets the 403 above. Only crew's own calls are rerouted, not the commands it tells the agent to run.
- **Commands not rerouted.** `gh run list` and `gh run view` (used by `crew tick` and `crew pr logs`) have no REST handler, but gh already uses REST for them, and both worked here. `gh variable get` has no handler and is blocked (finding 4).
- **`crew status` is expensive over REST.** It made 223 `gh api` calls: for each PR merged in the last 7 days it fetches the PR, its comments, check-runs and statuses. That is fine for the rate limit at this size, but each call is a separate `gh` process.
- **Lease markers on the issue.** `crew task claim` posted one comment: `<!-- crew:claim agent=claude@cloud-5mg4ecrj at=2026-12-11T19:13:45.504Z -->` "Claimed the task … Lease 45 min". It set the label `status:claimed` (removed `status:ready`) and assigned `GredesCerber`.
   The comment ends with a "Generated by Claude Code" footer that crew did not write: the cloud proxy appends it to comments posted through it.
   `crew check` reported `lease: ok` and posted no comment.
- **Agent id.** `claude@cloud-5mg4ecrj`: `claude@cloud-` plus the last 8 characters of the session id. The GitHub actor is still the human's account, so on GitHub the agent's work is told apart only by this id in markers and trailers.
- **Untracked `package-lock.json`.** The checkout came with an untracked `package-lock.json` (no dependencies, created by the environment's setup). It is not part of this PR.
- **Fallback.** Not needed: `crew pr open --draft` opened the PR over REST, and no plain `gh api …/pulls` fallback was used. After the PR was open, this file got its last rows in a second `crew commit` and a plain `git push`. The PR description was then replaced with this report through `gh api -X PATCH …/pulls/106`, keeping crew's `Closes #104`, `Agent` line and `crew:pr` marker.
- **The false green reaches the PR.** crew's PR body says `[x] crew check passed on 542f3da: ran test`, while that test run failed (finding 1).
- **Trailers.** I added `Co-Authored-By` and `Claude-Session` lines to the `-m` message. `crew commit` appended `Agent:` and `Issue:` as a separate paragraph, so git parses only crew's two lines as trailers.
- **Review hint.** `crew pr open` suggests a review by "an agent from another vendor" with "approvals needed: 0". Not acted on, per the brief.
