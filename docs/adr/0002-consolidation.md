# ADR 0002: consolidate the command surface

- **Status:** Proposed, 2026-12-18. The maintainer reviews each item in [#186](https://github.com/GredesCerber/agent-crew/issues/186).
- **Basis:** [ADR 0001](0001-agent-discipline-harness.md), stage 5, and the [roadmap](../ROADMAP.md).
- **Revision reviewed:** `9d3db9f` (0.24.0 plus unreleased changes).

## Context

The [registry](../../src/core/registry.js) has **57 commands under 33 top-level names**. Help lists all 57 plus `mcp`. The [MCP server](../../src/mcp/server.js) exposes 35. The [README](../../README.md) offers three reports on merges past the gates. Two views compute the same queue, build and review times.

**Local usage, 2026-12-10 through 2026-12-18 18:09:09 UTC.** Of 584 events, 120 match the test noise filter from [experiment 0002](../experiments/0002-subtraction-audit.md) (`task claim`, `bad_input`, under 50 ms). That leaves **464** calls including retries and errors. Some test traffic may remain. CLI and MCP share the log across worktrees. It misses other machines and CI, and `drift` opts out. Zero means no local record.

- `task` 157 (claim 104, cleanup 23, status 22, next 4, release 2, heartbeat 1, lint 1), `check` 117, `pr` 103 (open 73, merge 30) and `commit` 63 account for **440/464 (95%)**.
- `doctor` 14, `status` 3, `worker` 3, `init` 2, `idea` 1 and `labels sync` 1 account for the rest. All other registered commands had zero rows.

[Experiment 0001](../experiments/0001-discipline-replay.md) replayed 87 merged PRs. Experiment 0002 extended the sample to 222 merges. Live statuses showed 19 PRs merged past a red guard. No waivers were used. Review caught real defects on other PRs. Keep review and the list of merges past the gates visible. Neither experiment measured demand for commands.

## Decision

**Lead with the task loop.** Group help first. The log spans nine calendar days. Before renaming commands, repeat the count over the 30 days required by ADR 0001 and check callers in generated projects. All changes reuse existing operations and add no rules or manual steps to the loop.

| Command today | Decision | Evidence | Migration | Risk |
|---|---|---|---|---|
| `task`, `check`, `commit`, `pr` | Keep | 95% of calls | Same names, including lease and recovery commands | A short list can hide how to resume or release work |
| `up`, `doctor`, `guard` | Keep | One-step setup, 14 diagnostic runs, review skill uses `guard` | Unchanged | Local runs undercount setup and CI |
| `ask`, `inbox`, `answer`, `idea` | Keep | The workflow routes questions and scope changes here | Unchanged | Hiding the reply path can strand a task |
| `status` | Keep as the overview | 3 calls. Shows holders, blockers, stale reviews and gate counts | Same output and reads | Extra GitHub reads slow every cycle |
| `digest` | Merge into `status digest` | Same queue and gates, plus lifecycle, questions and named merges | `digest [--post]` → `status digest [--post]` | Losing the pinned issue or posting on a read |
| `board` | Advanced | Interactive edits and human PRD approval | Keep `board` in kickoff instructions | Hiding the approval screen |
| `flow` | Advanced | GitHub history over a time window, distinct from current status | Keep `flow --days` | Losing historical gate details |
| `factory` | Merge into `flow` | Already calls the same flow reader. Adds skill kits, staffing and Actions health | `factory [--days N]` → `flow --factory [--days N]` | Different artifacts and extra reads. Keep them specific to this view |
| `labels sync` | Fold into `github labels` | 1 call, also the recovery step for missing labels | `labels sync` → `github labels`, human only | Running full `github setup --apply` would also change protection |
| `init`, `adapters build`, `github setup`, `upgrade` | Advanced | `up` covers normal setup. Repairs and upgrades still need separate commands | Unchanged | Existing projects need the upgrade path |
| `discover`, `kickoff`, `captain` | Advanced | Phase and role specific | Keep lifecycle hints and the next command in the digest | A captain can miss the transition to build |
| `shots`, `compliance` | Advanced | UI evidence and event checks have specific callers | Keep CLI, MCP and CI calls | Advanced placement must not weaken UI review or event checks |
| `worker`, `eval`, `metrics`, `skills` | Advanced | 3 worker calls, zero for the rest. Metrics are local, flow is team-wide | Unchanged | Scripts and station advice still need exact names |
| `tick`, `merge-ready`, `drift`, `mcp` | Advanced | Fallback, CI, hook and server entry points | Keep automation unchanged | Local counts miss scheduled and background work |

### What people see

After migration, `crew help` lists 12 names. `crew help advanced` shows the other 18 and the server. Advanced changes visibility only. Direct invocation and `crew <command> --help` still work.

```text
Start       up  doctor
Work        task (next, claim, status, heartbeat, release, cleanup, lint, sweep, promote)
            check  commit  pr (open, review, logs, merge, waive)  guard
Team        status (digest)  ask  inbox  answer  idea (list, accept, reject)
More        crew help advanced

Advanced
Setup       init  adapters build  github (setup, labels)  upgrade  mcp
Planning    discover (plan, status)  kickoff  captain (handoff, back, policy, set)  board
Reports     flow [--factory]  metrics
Optional    shots  compliance (check, disclosure)  worker  eval  skills (add, remove, ecc)
Automation  tick  merge-ready  drift
```

### Compatibility and removal

Remove **only the three old CLI spellings** and **one MCP tool** after one release of aliases. That leaves 30 registered top-level names, 56 commands and 34 tools. No capability goes away.

- For one release each CLI alias runs the same handler once, forwarding flags. Print `Deprecated: crew <old> will be removed next release. Use crew <new>.` on stderr with the replacement from the table. Preserve exit codes, help, JSON stdout and `crew/v1` artifacts.
- MCP stays alongside the CLI for session identity and the Codex Windows sandbox. Keep `crew_status` read-only. Bind `status digest` to the existing `crew_digest` tool. Only explicit `--post` or `post: true` updates the issue. Human-only commands stay off MCP.
- For one release `crew_factory` forwards to `crew_flow` with `factory: true` and the same `days`. Its tool description says `Deprecated. Use crew_flow with factory: true.` Keep protocol stdout clean.
- Use the transition release as the upgrade and rollback point. It accepts both spellings. While CI still pins an older CLI, keep `digest --post --json` working in the generated workflow. Switch to `status digest --post --json` once the pin supports it. In the next release remove aliases and return the replacement in `retry` on old calls.

### What agents see

Update the following together with the affected commands, under maintainer review:

- [Product AGENTS.md](../../templates/product/AGENTS.md) and [crew-workflow](../../skills/crew-workflow/SKILL.md) keep MCP first, the short loop and `crew_status`. Point to `status digest` for gate details. Preserve the `digest:gates` detection tags.
- [crew-workflow](../../skills/crew-workflow/SKILL.md) and [crew-review](../../skills/crew-review/SKILL.md) still call for before/after shots on UI work. Keep `crew_shots` available and `guard` visible.
- [crew-discovery](../../skills/crew-discovery/SKILL.md) and [crew-kickoff](../../skills/crew-kickoff/SKILL.md) keep the discovery exit, human board approval and kickoff sequence. Change the missing-label remedy to `github labels`. The brief analysis has no command to migrate.

## Consequences

**Follow-up tasks.** After maintainer review, file one issue per accepted item in this order. Each implementation PR includes regression tests, both README updates where relevant and a changelog entry.

1. Group CLI help using today's names. Test that each entry appears once and advanced commands still have direct help.
2. Recount 30 days, check generated callers and record which folds the evidence supports before starting the alias release.
3. Fold `labels sync` into `github labels`, update retries and kickoff guidance, and test that only labels change.
4. Fold `factory` into `flow`, add the CLI and MCP aliases and test both views with the same time window.
5. Fold `digest` into `status digest`, preserve both MCP tools and test read failures, lifecycle, gate details and posting through `tick`.
6. Migrate the [scheduled workflow](../../templates/product/.github/workflows/crew.yml) and agent guidance. Test upgrades with old and transition CLI pins against the same digest issue.
7. After one release, remove the aliases and test replacement errors, tool discovery and the absence of old calls in generated projects.

## Alternatives considered

- **Delete every zero-count command.** This would break scheduled reporting, PRD approval and review on evidence from one checkout.
- **Put every report in bare `status`.** Historical reads and Actions checks would run every cycle. The board also makes changes.
- **Drop MCP or hide all advanced tools from agents.** The Windows sandbox needs MCP, including task-specific tools such as screenshots.
