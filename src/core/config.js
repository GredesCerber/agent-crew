import { existsSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { pinnedId, cliIdentity } from './session.js';
import { fail } from './output.js';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HARNESS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Is root the agent-crew source repo itself (its package.json names the harness package)? Never throws. */
export function isHarnessSource(root) {
  try {
    const name = (p) => JSON.parse(readFileSync(join(p, 'package.json'), 'utf8')).name;
    const own = name(HARNESS_ROOT);
    return Boolean(own) && name(root) === own;
  } catch {
    return false;
  }
}

/** The one refusal for commands that write the product templates over a project: not in the agent-crew source repo. */
export function harnessRepoRefusal(action) {
  return fail('harness_repo', `${action} is for crew projects, and this is the agent-crew source repo: it would overwrite its own AGENTS.md, .github and agent files`, {
    cause_hint: 'agent-crew develops itself through its own crew; the product templates must not replace its own rules',
    retry: 'edit AGENTS.md, .github or adapters in this repo through a normal task PR; to try the product templates use crew init <temp dir>',
    stop_when: 'always, in the agent-crew source repo',
  });
}

export const DEFAULT_CONFIG = {
  // Areas = directories. An agent with --area web only touches web/**.
  // e2e: acceptance and E2E tests, including tests/pending/** (test tasks for risk:high).
  areas: {
    web: ['web/**'],
    api: ['api/**'],
    contracts: ['contracts/**'],
    e2e: ['tests/e2e/**', 'tests/acceptance/**', 'tests/pending/**'],
    infra: ['infra/**', '.github/**'],
    // Not code: designer mockups and styles, researcher notes. Styles web/src/styles/** are shared with web.
    design: ['design/**', 'web/src/styles/**'],
    research: ['docs/research/**'],
  },
  // What `crew check` runs (in order). An empty string or missing entry means the step is skipped.
  check: [],
  // Task lease: how many minutes without activity before the task returns to the queue.
  lease_minutes: 45,
  // Stop before taking work when this much subscription quota (%) remains. 0 disables the check.
  worker: { quota_stop_percent: 5 },
  // Model tiers -> concrete models per vendor (crew worker passes them to --model). Codex: Sol -> Terra -> Luna.
  tiers: {
    high: { claude: 'opus', codex: 'gpt-6.1-sol' },
    mid: { claude: 'sonnet', codex: 'gpt-6.1-terra' },
    low: { claude: 'haiku', codex: 'gpt-6-luna' },
  },
  hosts: ['claude', 'codex'],
  // Agent review instead of a human approve button (checked by crew guard / the crew-guard status).
  // Who reviews first is the review area in the PRD crew-team block (usually the captain); crew task next gives them PRs before tasks.
  //   require: other-vendor means a reviewer from another vendor; other-agent means any other agent (team with Claude only).
  //   Default is other-vendor when there is more than one host. If no other-vendor reviewer shows up within fallback_minutes,
  //   any other agent counts (so PRs do not hang).
  //   captain_rule_changes: true lets a PR that changes the protected files (this file, .github/, AGENTS.md, ...) pass
  //   when the captain's GitHub account opened it and another member's account approved it. Off unless set (#84).
  //   auto_merge: true allows low/med PRs to merge without a required review.
  review: { approvals: 1, approvals_high: 1, fallback_minutes: 30, auto_merge: false },
  event: null, // path to events/<name>.json when a hackathon is running
};

/**
 * For commands that only make sense inside a crew project: null, or a clear not_a_project error when loadConfig found
 * no crew.config.json (it then falls back to defaults, which made such commands answer as if a project existed).
 */
export function requireProject(loaded) {
  if (loaded?.path) return null;
  return fail('not_a_project', `No crew.config.json in ${loaded?.root ?? process.cwd()} or any folder above it: this is not a crew project`, {
    retry: 'cd into the project folder; a new project: crew init <dir>, or crew up <dir> --repo <owner>/<name>',
    stop_when: 'you do not know where the project is: ask the human',
  });
}

/** Find crew.config.json walking up from cwd. Returns { config, root } (root = project root). */
export function loadConfig(cwd = process.cwd()) {
  let dir = resolve(cwd);
  for (;;) {
    const p = join(dir, 'crew.config.json');
    if (existsSync(p)) {
      const user = JSON.parse(readFileSync(p, 'utf8'));
      return { config: { ...DEFAULT_CONFIG, ...user }, root: dir, path: p };
    }
    const up = dirname(dir);
    if (up === dir) return { config: { ...DEFAULT_CONFIG }, root: resolve(cwd), path: null };
    dir = up;
  }
}

export function loadEvent(config, root) {
  if (!config.event) return null;
  const p = resolve(root, config.event);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

/** Short machine name for the agent id: "petya-laptop". */
/**
 * This machine's name in agent ids. A Claude Code cloud session has a throwaway container name, so it is named after
 * its session instead: cloud-<last 8 of the session id>, stable while the session lives and different per session.
 */
export const machineName = (env = process.env) => {
  if (env.CLAUDE_CODE_REMOTE === 'true') {
    const tail = String(env.CLAUDE_CODE_REMOTE_SESSION_ID ?? '').replace(/[^A-Za-z0-9]/g, '').slice(-8).toLowerCase();
    return tail ? `cloud-${tail}` : 'cloud';
  }
  return (hostname().split('.')[0] || 'host').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'host';
};

/**
 * Agent id: <vendor>[/<model>]@<machine>, e.g. claude@petya-laptop, codex/gpt-x@masha-pc.
 * CREW_AGENT sets vendor/model (adapters set it; for all Claude agents it is just "claude"),
 * the machine is appended automatically, otherwise three Claudes on three laptops would be one agent
 * (another agent's lease would be taken for your own, and review by "another agent" would be impossible).
 * Several sessions on one machine get their own names from the crew MCP server (claude@petya, claude@petya#2).
 */
export function agentId(env = process.env) {
  if (env.CREW_AGENT_ID) return env.CREW_AGENT_ID;
  // A task worktree remembers who claimed it (crew task claim), so CLI calls there act as the same session.
  if (env === process.env) {
    const pinned = pinnedId();
    if (pinned) return pinned;
  }
  const base = baseAgentId(env);
  // A CLI call outside a pinned worktree: the only live session on this machine is us; with several, see identityProblem.
  if (env === process.env) return cliIdentity(base).id ?? base;
  return base;
}

/** vendor[/model]@machine from CREW_AGENT, without any session number: what a new session claims a slot for. */
export function baseAgentId(env = process.env) {
  // A shell inside Claude Code (CLAUDECODE=1, also in cloud sessions) is the Claude agent, not a person, even where
  // no crew config set CREW_AGENT (a cloud session that only has the repo). The same for the terminal of Antigravity's
  // agent (ANTIGRAVITY_AGENT=1, #155): its name there is the adapter's, gemini. Codex sets CODEX_THREAD_ID for every
  // command it runs, also in a project whose .codex/config.toml it does not read (#230).
  const raw = env.CREW_AGENT || (env.CLAUDE_CODE_REMOTE === 'true' || env.CLAUDECODE === '1' ? 'claude'
    : env.ANTIGRAVITY_AGENT === '1' ? 'gemini' : env.CODEX_THREAD_ID ? 'codex' : 'human');
  return raw.includes('@') ? raw : `${raw}@${machineName(env)}`;
}

/**
 * Several live sessions of this vendor on this machine and nothing says which one this CLI call belongs to.
 * -> null, or the list of live ids. Commands that act as an agent (claim, commit, PR, review) refuse then.
 */
export function identityProblem(env = process.env) {
  if (env.CREW_AGENT_ID || pinnedId()) return null;
  if ((env.CREW_AGENT || 'human') === 'human') return null;
  return cliIdentity(baseAgentId(env)).ambiguous ?? null;
}
