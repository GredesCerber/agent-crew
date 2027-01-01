**English** | [Русский](AUTOMATION.ru.md) · [README](../README.md)

# Worker, metrics and eval

## crew worker

> **Experimental.** It has had few live runs, so look at the PRs it opens. The supported path is an agent session working `crew task next`.

An agent can also work the queue headlessly: a human starts a worker and goes on with their own work.

```bash
crew worker --host codex --area api --tier mid       # Codex takes tasks of area api
crew worker --host claude --max-tasks 3 --dry-run    # show what it would take, touch nothing
```

The loop: `crew task next` -> `crew task claim <id>` -> the agent starts in the task worktree (`CREW_AGENT=<host>/<model>`) with a short prompt ("work only on #id per crew-workflow; finish with `crew pr open` or `crew task status blocked/needs-spec`") -> the worker checks the issue status -> the next task. **Every task is a new agent process**, i.e. a clean context at the phase boundary.

| Flag | Default | What it does |
|---|---|---|
| `--host claude\|codex` | none | which agent to launch (`adapter.headless()`) |
| `--area`, `--tier` | any, `high` | as in `crew task next`; the model comes from `crew.config.json -> tiers` |
| `--model` | from tier | a specific model |
| `--max-tasks` | 5 | how many tasks to take per run |
| `--max-failures` | 3 | stop after N failures in a row |
| `--task-timeout-min` | 60 | kill the agent (the whole process tree) on a task |
| `--wait` | off | empty queue: poll every 5 min instead of exiting |
| `--budget-min` | none | time budget for the whole run: a new task starts only while its full timeout (`--task-timeout-min`, at most the budget) fits in what is left |
| `--budget-usd` | none | cost budget: stop once the tasks cost this much (Claude reports a cost; Codex does not) |
| `--dry-run` | off | only show the task and the launch command |

Set `worker.quota_stop_percent` in `crew.config.json` (default `5`, `0` disables the check). Before each task or review, the worker stops with `quota_low` if either the 5-hour or weekly quota has that percentage or less remaining. It reports the earliest reset among the low windows. Unknown quota lets work continue. If a stale reading stops the worker, wait for the quota to reset, run `codex` once for a fresh reading, or set `quota_stop_percent: 0`.

Codex reads local session logs. For Claude, a status line command can save a snapshot to `$CLAUDE_USAGE_SNAPSHOT` or `~/.claude/usage-snapshot.json` with an ISO `checked_at` and a `windows` array. Each entry has a `label` (`5h` or `7d`), `used_percent` and an ISO `resets_at`. Readings expire at reset or after eight days.

- **Success**: after the agent exits, the task is in `review`/`done`. `blocked`/`needs-spec` is a handoff, not a failure.
- **Parked** tasks stayed `claimed` with uncommitted files or unpushed commits. The worker marks them `blocked`, notes the worktree and log paths on the issue and resets the failure streak. If inspection or blocking fails, the worker stops without releasing the task.
- **Failure** includes a task that stayed `claimed` with a clean worktree and no unpushed commits. The worker runs `crew task release` with a note and a link to the log.
- **Stops**: pause (`crew:pause`), empty queue, task limit, N failures in a row, 3 claim conflicts in a row, the agent will not start, the time or cost budget is used up.
- Task progress goes to stderr, agent output to `.crew/logs/worker-<id>-*.log`, the result is a `crew/v1` answer with `artifacts: { done, failed, blocked, parked, stopped_reason, elapsed_min, cost_usd }`.
- Codex is launched as `codex exec --json -s workspace-write -c sandbox_workspace_write.network_access=true -c approval_policy="never" -c mcp_servers.crew.… -C <worktree> --add-dir <repo .git> -` (the prompt, with the text of the task, goes to stdin). The worker gives it its own crew MCP server with only the tools the station needs. That server works outside Codex's sandbox, and `crew_check` runs the project's check commands there, so the worker starts only in a project Codex trusts; otherwise it says what to do once. Claude as `claude -p <prompt> --output-format json --permission-mode acceptEdits` with an explicit `--allowedTools` list.
- For humans only: the worker is not exposed over MCP.

## Metrics and eval

Without data you cannot tell whether the tool got better, so every `crew` command writes an event to a log.

**The log.** After every command a line is appended to `.crew/metrics.jsonl` (in the root of the main repo, shared by all worktrees):

```json
{"command":"check","issue":12,"agent":"codex/gpt-5","status":"error","error_code":"ci_red","duration_ms":8123,"at":"2026-12-05T12:00:00.000Z"}
```

The task number comes from the `id` argument, from `artifacts.issue` or from the branch `crew/<id>-...`. It is written only inside a project with `crew.config.json`, and a write never breaks a command. Disable with `CREW_METRICS=off`.

**Summary:** `crew metrics [--agent codex] [--since 2d]` shows, per agent:

| Metric | How it is computed |
|---|---|
| claims / submissions | successful or warning claim and PR-open events, including repeat submissions |
| submitted tasks / share | distinct known issues submitted; share of distinct observed claimed issues submitted during an observed attempt |
| check reruns per task | checks after the first in each observed claim attempt, divided by distinct tasks checked in observed attempts |
| claim -> PR | median elapsed time to the first successful submission per observed claim attempt |
| frequent errors | top 5 `error.code` over all events |

Local logs may omit other machines, sessions and history before a filter. Rows use exact agent IDs and cannot be summed into team-wide task counts. Unmatched submissions and checks are reported separately; merges and abandonment are unknown. The JSON fields `prs` and `completion_rate` are compatibility aliases for `submitted_tasks` and `submission_rate`, not actual PR identities or accepted outcomes. Use `crew flow` for GitHub-wide merges and `crew status` for current task state.

`--agent codex` also matches `codex/gpt-5`; `--since` accepts a date, an ISO time or `30m` / `6h` / `2d`.

**Eval.** `crew eval` compares agents on the same reference tasks. Use it to see whether a change to `AGENTS.md`, skills or roles made agents worse, and which model to put on which tier:

```bash
crew eval --dry-run                              # validate tasks and show the plan, no agents are started
crew eval --agents claude,codex --runs 3         # tasks x agents x runs
crew eval --agents claude:opus,claude:sonnet --task fix-off-by-one
```

Each run happens in a fresh temporary copy of the fixture repo (pinned to `commit` when given): the agent is started through its adapter's `headless()`, then deterministic judges (`command` for tests/build, `grep` for a pattern in files) decide pass/fail. The report is a table plus `artifacts.results`: **pass@1**, **pass@k**, **consistency**, average time and cost (if the agent reports it) per agent and task; the full report is in `.crew/evals/`. A run the host cut short (usage limit, sign-in or API error) is not scored as a failure: it is counted in `host_errors`.

Tasks are `evals/tasks/*.json` in a format close to [agent-eval](https://github.com/joaquinhuigomez/agent-eval) (JSON instead of YAML, no dependencies), the fixture is `evals/fixtures/mini-app/`. The format, the mapping to agent-eval and how to add a task are in [`evals/README.md`](../evals/README.md). In CI (`.github/workflows/eval.yml`) a `--dry-run` runs on PRs touching `templates/product/AGENTS.md`, `skills/`, `roles/`, `evals/`; a real run is started manually because agents need API keys.
