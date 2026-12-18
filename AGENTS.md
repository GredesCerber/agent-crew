# AGENTS.md: developing agent-crew itself

These are the rules for agents and humans who **develop agent-crew**.
The rules for a product built with it live in another file: `templates/product/AGENTS.md`.

## Principles
- **Vendor neutrality.** The core (`src/`) knows nothing about Claude or Codex. Everything vendor-specific lives in `adapters/<host>/`.
- **No dependencies.** Node.js 22+ and the standard library only. A new dependency needs an issue with a justification.
- **One response shape.** Every command returns `ok()/warn()/fail()` from `src/core/output.js`. Every error carries `cause_hint`, `retry`, `stop_when`.
- **Rules live in CI, not in prose.** If a rule matters, code must enforce it.
- **Cross-platform.** Windows, macOS, Linux. External commands go through `run()` without a shell.
- **Language.** Everything written to GitHub (issues, PRs, commits, comments) and everything agents write to each other is English. Agents talk to each human in that human's language.

## How to work
0. Read `docs/STATUS.md` first (goal, work in progress, decisions, next steps); before you end a session or hand work over, rewrite it so it is true now. Durable rules go here, not there.
1. Tasks are issues in this repo. We follow the same loop as any crew project (`skills/crew-workflow`).
2. A new command: a file in `src/commands/`, registered in `src/core/registry.js`, a test in `test/`.
3. A new host: `adapters/<host>/adapter.js` + a generation test.
4. `npm test` must be green. Tests never touch the network or GitHub.
5. Conventional Commits. One PR, one task.
6. Every user-visible change adds a line to `CHANGELOG.md` under **Unreleased** (Added / Changed / Fixed). A release renames that section to the version and date and uses it as the GitHub release notes.

### Agents in the cloud

Claude Code on the web links crew from this checkout on startup. Its project MCP server also starts directly from the source, so the tools do not depend on a global install. The checkout does not pre-approve shell or MCP commands. Keep normal Claude Code approvals: a person decides whether to merge. The settings do not set a fixed agent name: crew honors an explicit vendor/model identity and otherwise recognizes Claude Code from its session environment.

For Codex cloud and other hosts, run `npm link` from the checkout, not an install from npm. Set `CREW_AGENT` to your `vendor/model` (for example, `codex/gpt-6.2-astra`) in the environment that will run crew. Run `crew doctor --json`: fix the identity before claiming anything if `agent_id` starts with `human@`. Then use the normal crew loop below.

### The crew loop here
- A task goes: `crew task claim <n>` → work in its worktree → `crew check` → `crew commit` → `crew pr open`.
- This repo is solo (`review.approvals` is 0) and the human merges; nothing auto-merges. After the human's "yes", `crew pr merge <n> --expected-head <sha>` merges the checked commit, marks the task done, closes it, removes its folder and fast-forwards main.
- CI here is the `test (...)` job, not `check`/`crew-guard`, so the queue does not see red CI: look at `gh pr checks`.
- `crew init`, `crew upgrade`, `crew adapters build` and `crew github setup --apply` refuse here (`harness_repo`): they would overwrite our own AGENTS.md, .github and agent files.
- Raise `review.approvals` before any branch protection names `check` and `crew-guard`: from then on `crew pr open` turns on auto-merge.

### Releases
- A release is its own task: bump `package.json`, rename **Unreleased** to `## [X.Y.Z] — YYYY-MM-DD` above an empty Unreleased, merge it.
- Tag `vX.Y.Z` on that merge commit on main and push the tag. `publish.yml` runs the tests, checks the tag is on main and matches the version, stages the package on npm and creates the GitHub Release from the CHANGELOG section.
- The human approves the staged package with 2FA: `npm stage approve <id>` (the id is in the publish run log), then `npm view @gredescerber/agent-crew dist-tags` shows the new `latest`.

## Needs human review
- `templates/product/AGENTS.md`, roles and skills: they change agent behavior for everyone.
- `templates/product/.github/workflows/`: these are the protective checks.
- The `crew/v1` response format: change it only together with a schema version bump.
