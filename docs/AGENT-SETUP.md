# Set up agent-crew: instructions for the agent

This file is read by an **agent** (Claude Code or Codex), not by a human. The human sends one message (ready-to-paste texts are at the end), and the agent walks through the steps on its own, stopping only where a human is needed.

## Rules for the agent

- Follow the steps in order. Every `crew` command returns JSON with `status`, `next_actions` and `artifacts`. Read it instead of guessing.
- `crew up` can be re-run with the same arguments: finished steps are skipped (`state: skipped`) and the command continues from where it failed.
- **Never type passwords, tokens or codes.** Logging in to GitHub, Claude and Codex is the human's job. Ask them and wait.
- Do not install anything without the human's consent. Propose the install command and run it after a "yes".
- `artifacts.human_steps` lists what only a human can do. Relay these steps briefly, as a list, with links.
- On an error (`status: error`), do what `error.retry` says. If `error.stop_when` applies or the same error repeats twice, stop and show the human the `summary` and `cause_hint`.
- **Language.** Everything you write to GitHub (issues, PRs, commits, comments) and everything agents write to each other is English. Answer the human in the human's language.

## Step 0. The machine and the tool itself

1. Check the tools: `node --version` (22+ needed), `git --version`, `gh --version`.
   If something is missing, propose an install command to the human:

   | | Windows | macOS |
   |---|---|---|
   | Node.js 22 | `winget install OpenJS.NodeJS.LTS` | `brew install node@22` |
   | git | `winget install Git.Git` | `brew install git` |
   | GitHub CLI | `winget install GitHub.cli` | `brew install gh` |

   On Windows, a new terminal is needed after installing so PATH refreshes. Also run `git config --global core.longpaths true`, otherwise git fails on task worktrees and `node_modules`.
2. Check `gh auth status`. If not logged in, ask the human to run `gh auth login` (GitHub.com -> HTTPS -> log in through the browser) and wait.
3. Check `crew --version`. If the command is missing, install the tool from the public npm registry (no token):

   ```bash
   npm install -g @gredescerber/agent-crew
   ```

   Alternative: clone and link.

   ```bash
   gh repo clone GredesCerber/agent-crew ~/agent-crew
   ```

   In PowerShell write `$HOME` instead of `~`: external programs do not expand `~`. Then, in `~/agent-crew`, check out the latest release (`git tag --sort=-v:refname`, take the first, `git checkout <tag>`) and run `npm link`. There are no dependencies; `npm link` only puts the `crew` command on PATH.
4. Run `crew --version` again, then `crew doctor`.

## Captain: create the project

Take the parameters from the human's message. If something is missing, ask once for everything at the same time:

- `--repo <owner>/<name>`: the new product repo.
- `--stack web-node | web-fastapi`: the stack (React + Node.js or React + FastAPI).
- `--invite alice,bob`: GitHub logins of the members.
- Public or private: **always ask the human, never assume** (a brief can be confidential). `--public`: anyone can read the code, the issues, the brief and the PRD; `main` can be protected on any plan. Without it the repo is private: only members see it, but on the free GitHub plan `main` cannot be protected, so `crew up` checks the plan first and stops with `preflight` before it writes anything. A private repo then needs GitHub Pro/Team, or `--no_protection`, which the human says knowingly (PR rules and checks then bind nobody).
- `--hosts claude,codex`: agent hosts (default `claude,codex`).
- The captain rule: **ask the human (the repo owner) before running `crew up`**, in their language. The captain (whoever runs `crew up`) is the only one who plans, accepts or rejects ideas and gets questions that need a human. Ask: may someone else act as captain when the captain or their agent is away (for example, out of usage)?
  - No → `--handover off` (the default): those things wait for the captain.
  - Only certain people → `--handover deputies --deputies alice,bob`: the captain hands over with `crew captain handoff @alice --hours 6`.
  - Anyone on the team → `--handover team`.
  - Optionally, automatic: `--fallback_hours 3` makes the first deputy act when the captain has been quiet for 3 hours.
  It can be changed later with `crew captain policy`.
- Optional event mode: `--start <ISO> --end <ISO>` (with a time zone, e.g. `2026-11-10T10:00:00+03:00`) and `--event-name "<name>"`. Without them, compliance checks are off.

Run from the folder **in which** the project should be created. First the same command with `--check`: it reads the plan, rights and tools and changes nothing. Show its `blockers` to the human if there are any.

```bash
crew up <folder> --repo <owner>/<name> --stack web-node --invite alice,bob --public --check   # --public only if the human chose it
crew up <folder> --repo <owner>/<name> --stack web-node --invite alice,bob --public
```

The command does the following on its own:
1. creates the project (`crew init`);
2. writes `events/event.json` (event mode only);
3. makes the first commit;
4. creates the GitHub repo and pushes;
5. invites the members;
6. sets up protection of `main`, the labels and `CREW_HARNESS`.

Then:

1. Explain the captain rule to the human in plain words (`artifacts.captain_rule`), then relay `artifacts.human_steps` (for example, confirming project trust in Codex).
2. Check CI: `gh run list -R <owner>/<name> -L 3`. If a run failed early, rerun it: `gh run rerun <id> -R <owner>/<name>`. Wait for the result and make sure the status is `success`. If it fails again, show the human the last lines of `gh run view <id> -R <owner>/<name> --log-failed`.
3. Tell the human what to send to the members: the "Member" message from the end of this file with the repo filled in.
4. Tell the human how to start agents in the project folder (`next_actions` from `crew up`). The current session can keep working with the `crew` CLI; restarting inside the project folder adds the crew MCP tools.

## Captain: the plan from the brief (after everyone has joined)

Only the **captain** plans: `crew up` wrote their login to `crew.config.json -> captain`, and `crew kickoff --apply` refuses for anyone else. In a new session in the project folder (branch `main`), send the "Plan" message from the end of this file together with the brief. The agent then:
1. puts the brief into `docs/brief.md` and analyzes it (skill `crew-brief-analysis`, including the "Stack" section);
2. runs discovery, because a team project made by `crew up` starts in the discovery phase: the open questions of the brief become research tasks (`crew discover plan --apply`, skill `crew-discovery`), and `crew discover status` lists what is left (open research tasks, open questions, unchecked exit criteria in `docs/discovery.md`, no dated entry in `docs/decisions.md`). A solo project (`--solo`) has no discovery phase: skip this step;
3. writes `docs/prd.md` (skill `crew-kickoff`) with a `crew-team` block: who owns which area, and the captain as `review`; checks it with `crew task lint` and merges it to main through a PR;
4. shows the plan (`crew kickoff`, a dry run) and asks the captain to **approve this exact revision of the PRD on GitHub**: on `crew board` → Discovery → "Approve the plan", or with the comment `crew kickoff` names. An "approved" in the chat is not enough, the agent never writes the approval itself, and any later edit of the PRD needs a new one;
5. runs `crew kickoff --apply`: tasks are assigned to the area owners and the phase becomes `build`. If it refuses: `plan_not_approved` → step 4; `discovery_not_done` → finish what `crew discover status` lists, or, only if the captain decides to plan without it, `crew kickoff --apply --skip_discovery` (say so in the plan); `not_main` → switch to `main`;
6. works the loop: `/loop 10m Work the crew-workflow loop`. Reviews and merges reach the captain first.

## Member: join the project

Run from the folder **in which** the project should appear:

```bash
crew up --join <owner>/<name>
```

The command does the following on its own:
1. accepts the invitation to exactly this repo;
2. clones it;
3. configures git;
4. builds the local agent configs (`.mcp.json`, `.codex/config.toml`, skills).

Possible stops:
- `no_access`: the captain has not invited the human yet. The human asks the captain, then repeat the same command.
- `no_config`: the captain has not set the project up yet. Wait and repeat.

It also checks that the local crew is the version the repo pins (`CREW_HARNESS`) and says what to install if it is older.

**Start right away, in the same session:** `cd` into the project folder and run `crew task next`; no restart is needed (the CLI works as is; restarting the agent inside the folder later adds the crew MCP tools). Codex gets `CREW_AGENT=codex` from the project's `.codex/config.toml`, but only once the project is trusted in Codex (open Codex in the project folder and accept the prompt; `codex exec` never asks, so for it `crew doctor` shows the lines to add to the Codex config). On Windows, shell `crew` does not run inside Codex's sandbox: there crew works only through the `crew_*` MCP tools, which need that trust.

Then relay `human_steps` and `next_actions` to the human:
- **Claude Code**: open the project folder.
- **Codex**: start it with `CREW_AGENT=codex`:
  - PowerShell: `$env:CREW_AGENT='codex'; codex`;
  - bash: `CREW_AGENT=codex codex`.

  On the first start, confirm trust in the project.

The first message to the agent in a new session (Claude Code, with `/loop`, so the agent checks the queue every 10 minutes on its own):

> /loop 10m Work the crew-workflow loop: take reviews and tasks of your area from crew task next and do them. Do not plan or run kickoff; the captain does that.

**Codex** has no `/loop`, so the loop runs right in the chat: `crew task next --wait 20` waits for work for up to 20 minutes by itself (verified: Codex waits for a long command and runs many laps in one turn). The first message:

> Work the crew-workflow loop without stopping and do not ask me between tasks. One lap: run `crew task next --wait 20` in the terminal and do what its next_actions say (fix: your own PR, merge: merge it, review: review per the crew-review skill, task: claim it, build to the acceptance criteria, crew commit, crew check, crew pr open), then run `crew task next --wait 20` again. If it answers "no free tasks" three times in a row, write me a short summary and stop. Do not plan or run kickoff; the captain does that.

If Codex nevertheless ends its turn, tell it "continue the loop".

**Antigravity without a window** (`agy -p`) denies every tool that has no allow rule. `crew adapters build` writes the rules for the crew steps of one task to `.agents/plugins/crew/headless-settings.json`. The file does nothing until you pass it. From the project folder:

```
agy -p "Take one task with crew_task_next (tasks_only: true) and do it by the crew-workflow skill, with the crew MCP tools for every crew step. Stop when the PR is open." --mode auto --settings .agents/plugins/crew/headless-settings.json --add-dir <folder with the task folders>
```

Task folders are in `<CREW_WORKTREES>/<project>` when that variable is set, else in `<dir>/<project>` when `crew.config.json` has `worktrees.dir`, else in `<project>.worktrees`.

- This means "no prompts", not "isolated": `crew check` runs the project's own check commands outside Antigravity's sandbox, with your access. Use it only where you trust the tasks and the code.
- Do not add `command(...)` rules. Antigravity compares only the start of the line: with `command(git --version)` allowed, `git --version; <anything>` runs too, outside the sandbox (checked with agy 1.6.1). Such a rule gives the agent your whole terminal.
- An agent that cannot finish says so in its last message; `crew task status` is not in the list, because it can also change other agents' tasks. The task goes back to the queue when its lease ends.
- Reviews and merges are left out on purpose. A person, or an agent that can ask, gives the verdict.

A member **never plans**: no PRD, no `crew kickoff`. If the repo has no tasks yet, they wait for the captain.

## A new crew release
When `crew task next` or `crew doctor` says a newer crew is available, tell the human the command it names (`npm i -g @gredescerber/agent-crew@<version>`); the agent never installs it. After that, nothing is done by hand: every few hours `crew task next` and `crew tick` run `crew upgrade --auto`, which opens the upgrade PR from a temporary worktree (your checkout is not touched), reports it while it waits for a person to merge it, and after the merge sets `CREW_HARNESS` to the new version. Relay its line to the human: the PR changes protected files, so a person reviews and merges it; when the line says a repo admin runs `crew github setup --apply`, that is for the admin. The one exception, in a repo that turned on `review.captain_rule_changes` (`crew.config.json`): when the captain's GitHub account opened the upgrade PR, `crew-guard` waits for an approval from another member's GitHub account, and `crew task next` hands that review out like any other. Never merge the upgrade PR past a red `crew-guard`, and do not reopen one a person closed. `crew upgrade --apply` does the same on request; the agent does not run it unasked.

## Ready-to-paste messages for the human

Copy into a Claude Code or Codex chat and fill in your values. You can write to the agent in your own language: it answers you in that language, but everything it writes to GitHub stays English.

**Captain:**

> Set up our agent-crew. If the `crew` command is missing, install it with `npm install -g @gredescerber/agent-crew`. Then read the `docs/AGENT-SETUP.md` of that package (or fetch it from github.com/GredesCerber/agent-crew) and do step 0 and the "Captain" section. Parameters: repo `<owner>/<name>`, `<public or private>`, stack `web-node`, members `<alice>,<bob>`. Create the project in the current folder. Do not type passwords: tell me what you need from me as a list.

**Plan (captain, after everyone has joined):**

> You are the captain. Put the brief below into `docs/brief.md`, analyze it with the crew-brief-analysis skill (including the "Stack" section), then use the crew-kickoff skill to write `docs/prd.md` with a crew-team block: take the members from `gh api repos/{owner}/{repo}/collaborators`; roles: `<me>` is backend and review, `<alice>` is frontend, `<bob>` is design and research. Run discovery first if the project is in the discovery phase. Show the plan (`crew kickoff`) and wait until I approve that PRD revision on GitHub (crew board → Discovery → "Approve the plan"); never write the approval yourself. After that run `crew kickoff --apply` and work the loop: `/loop 10m Work the crew-workflow loop`. Do not type passwords.
>
> <brief>

**Member** (after the captain added them to the repo):

> Join the development of `<owner>/<name>`.

That is enough: the project's `README.md` points the agent to `JOIN.md` in the repo, which walks it through the machine check, the crew version the repo pins, `crew up --join` and the first task. If the agent does not find it, add: "it is an agent-crew project: read JOIN.md in that repo".
