# Operator warnings (pilot, #29)

When an agent goes around the crew workflow with a raw git or gh command, the person at the keyboard should see it at
once, not only in the next digest. This is a pilot: one host, a few high-confidence actions. It is advice. It blocks
nothing, it approves nothing, and dismissing it waives nothing: `crew commit`, `crew pr open` and `crew-guard` still
decide.

## What is reported

`crew drift` classifies one shell command line (pure code in `src/core/drift.js`, no vendor knowledge). The line is
parsed, not matched as text: words inside quotes, `$(...)`, backticks, heredoc bodies and comments are never commands.
The branch is read from the repository the command ran in, after it ran, and only a crew project counts (a repository
with `crew.config.json` at its root).

| Rule | Level | When |
|------|-------|------|
| `raw_commit` | WARNING | `git commit` (not `crew commit`) left a commit without crew's `Agent:` trailer on a known branch |
| `raw_push` | WARNING | `git push` sends `main`, or pushes while `main` is checked out |
| `raw_push` | NOTICE | `git push` of the current branch when it is not a task branch (`crew/<n>-...`) |
| `raw_pr_create` | WARNING | `gh pr create` (not `crew pr open`) |
| `admin_merge` | WARNING | `gh pr merge --admin` |

Never reported: read-only commands (`git status`, `git log`, `git diff`, `git show`, `git fetch`, `gh pr view`,
`gh issue view`, `gh pr list`, ...), `crew ...` itself, dry runs and `--help`, tag pushes and remote deletes,
`gh pr create --web`, `gh pr merge` without `--admin` (agents merge that way when `crew task next` hands out a merge),
text that only mentions git (`echo "git push"`, `grep "gh pr merge"`), and commands that are not git or gh at all.

Documented exceptions are not reported either: the first commit of a new project (`crew init`, then `git commit`), and
the branch `crew upgrade --apply` makes (`crew/upgrade-<version>`), whose retry lines are plain git and gh.

High confidence only: when crew cannot tell which repository or branch a command touched (a computed path, `cd -`,
`git --git-dir`, `gh -R other/repo`, a detached HEAD, a branch switched later in the same line), it says nothing.

Each finding carries the level, the rule, the observed action, the branch, why it matters and the next valid action.
The observed action is one of four fixed strings (`git commit`, `git push`, `gh pr create`, `gh pr merge --admin`):
commit messages, URLs, tokens and other arguments are never echoed, neither in the message nor in the state file.

BLOCKED is not a level of this pilot: an existing gate that refuses an action (`crew commit`, `crew pr open`,
crew-guard, branch protection) already says so in its own output, and there is no "continue anyway".

## Coverage by host

| Host | Delivery | Events |
|------|----------|--------|
| Claude Code (CLI, desktop, IDE, cloud sessions on the single repo) | `PostToolUse` hook, matcher `Bash\|PowerShell`, in the committed `.claude/settings.json`; it runs the committed `.claude/crew-drift-hook.mjs` | shell commands the agent runs with the Bash tool or the PowerShell tool (on Windows without Git Bash, Claude Code has only the second) |
| Codex | none | none: its generated files are unchanged |
| Antigravity | none | none: its generated files are unchanged |

How the Claude Code delivery works: after a Bash or PowerShell call, Claude Code starts the script with the hook JSON on stdin
(`session_id`, `cwd`, `tool_name`, `tool_input.command`, ...). If the command mentions `git` or `gh`, the script asks
`crew drift --json` (the command goes over stdin, never on a command line) and prints `systemMessage`, which Claude
Code documents as a "Warning message shown to the user", plus the same text as `additionalContext` so the agent reads
it too. It never denies or blocks: PostToolUse runs after the command, the script never uses a decision field, and it
always exits 0. It gives up after 8 seconds, `crew` gets 5, the hook timeout is 10. When `crew` is not installed,
fails, prints something unexpected or hangs, the script prints nothing.

## Deduplication

A finding is shown once per session, branch, rule and action. The state lives in `.crew/drift.json` of the project
(gitignored; shared by the project's worktrees), the newest 100 entries. A missing or corrupt file starts over; a file
that cannot be written means the warning may be shown again. Running `crew drift --command "..."` by hand never
writes state. Nothing is posted to GitHub: no issue, comment or mention per finding.

## Headless runs and what is not covered

- **`crew worker` and other headless runs** (`claude -p`): the hook may still run, but there is no person to read
  the message. It cannot hang the run (always exit 0, short timeouts). The worker's agent may only run read-only git
  in the first place. Look at `crew digest` and `crew status` instead: they already list PRs not opened by
  `crew pr open` and PRs merged past the gates, and crew-guard reports a PR with raw commits (`agent_trailer`).
- **PowerShell syntax is read in part.** A command the PowerShell tool ran is read with here-strings (`@' ... '@`,
  `@" ... "@`) as one argument and the backtick as PowerShell's escape and line continuation; separators, quotes and
  `$( )` read like a POSIX shell. A git or gh call hidden in a script block, `Invoke-Expression`, `Start-Process` or a
  cmdlet alias is not reported, the same way `bash -c` is not.
- **Actions crew never observes** cannot be warned about: commands typed by a person in their own terminal, git run
  by an IDE or another tool, MCP tools of other servers, a GitHub web UI merge, and anything on hosts without the hook.
  There is no real-time interception; the digest, crew-guard and branch protection remain the safety net.
- A warning shows that an action happened. It cannot undo it: a push to an unprotected `main` has already landed.

## Trying it

In a crew project, after `crew adapters build` (or `crew upgrade --apply`) and with `crew` on the PATH:

```bash
crew drift --command "git push origin main"   # by hand: prints the finding, keeps no state
```

In an interactive Claude Code session on a task branch, ask the agent to run `git commit --allow-empty -m test`
with the Bash or PowerShell tool. A `crew WARNING (raw_commit)` message appears in the transcript; asking again in the same session
shows nothing. Remove the test commit afterwards (`git reset --soft HEAD~1` by a person).
