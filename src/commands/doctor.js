// crew doctor — check that the machine is ready to work.
import { existsSync, readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { worktreesRoot } from './task.js';
import { spikeFiles } from './discover.js';
import { phaseOf, lifecycle } from '../core/discovery.js';
import { ok, fail } from '../core/output.js';
import { run, checkRemote, gh as ghReal } from '../core/exec.js';
import { remoteRepairedLine } from '../core/remote.js';
import { loadConfig, agentId, HARNESS_ROOT } from '../core/config.js';
import { LOCAL_VERSION, updateHint, compareVersions } from '../core/version.js';
import { pinnedVersion } from '../core/guard.js';
import { differsFromPackage } from './upgrade.js';
import { loadAdapter } from './adapters.js';
import { allLiveSlots, repoSlotsDir } from '../core/session.js';
import { actionsHealth } from './tick.js';

const probe = (cmd, args) => {
  const r = run(cmd, args, { allowFail: true });
  return r.code === 0 ? (r.stdout || r.stderr).split('\n')[0] : null;
};

/**
 * Is the crew MCP server wired for each host in this project? Agents should call crew through MCP: host permission
 * checks pre-approve those tools, while shell calls with a full path or node get refused as "external writes".
 * -> list of problems (empty = fine).
 */
export function hostWiring(root, hosts = [], { exists = existsSync, read = (p) => readFileSync(p, 'utf8') } = {}) {
  const problems = [];
  const has = (rel, re) => exists(join(root, rel)) && re.test(read(join(root, rel)));
  if (hosts.includes('claude')) {
    if (!has('.mcp.json', /"crew"\s*:/)) problems.push('claude: the crew MCP server is not in .mcp.json');
    if (!has('.claude/settings.json', /mcp__crew/)) problems.push('claude: .claude/settings.json does not pre-approve the crew tools');
  }
  if (hosts.includes('codex') && !has('.codex/config.toml', /\[mcp_servers\.crew\]/)) problems.push('codex: the crew MCP server is not in .codex/config.toml');
  if (hosts.includes('antigravity') && !has('.agents/plugins/crew/mcp_config.json', /"crew"\s*:/)) problems.push('antigravity: the crew MCP server is not in .agents/plugins/crew/mcp_config.json');
  return problems;
}

const eol = (s) => String(s ?? '').replace(/\r\n/g, '\n');

/**
 * Are the agent rules in place? AGENTS.md is what every host reads (Codex and Antigravity directly, Claude through
 * CLAUDE.md's @AGENTS.md import), so without it agents work with no crew rules at all and nobody notices.
 * -> list of problems (empty = fine).
 */
/**
 * Required checks of main that accept a status from any source (app_id -1: crew github setup --local_checks). Any token
 * can post them then, agent sessions included (#11). protection: the branch protection API object, or null.
 */
export function anySourceChecks(protection) {
  return (protection?.required_status_checks?.checks ?? []).filter((c) => c.app_id === -1).map((c) => c.context);
}

export function agentRules(root, hosts = [], {
  exists = existsSync,
  read = (p) => readFileSync(p, 'utf8'),
  template = join(HARNESS_ROOT, 'templates', 'product', 'AGENTS.md'),
} = {}) {
  const problems = [];
  const rules = join(root, 'AGENTS.md');
  if (!exists(rules)) problems.push('AGENTS.md is missing, so agents work without the crew rules (crew upgrade --apply puts it back)');
  else if (exists(template) && eol(read(rules)) !== eol(read(template))) problems.push(`AGENTS.md differs from the crew ${LOCAL_VERSION} rules (crew upgrade shows the diff; a human merges its PR)`);
  if (hosts.includes('claude')) {
    const claude = join(root, 'CLAUDE.md');
    if (!exists(claude) || !/^@AGENTS\.md\s*$/m.test(read(claude))) problems.push('claude: CLAUDE.md does not import @AGENTS.md (crew adapters build)');
  }
  return problems;
}

/**
 * Does origin still name a repo GitHub now calls something else (transferred or renamed, #43)? crew repairs it once
 * (#54): → { note, fix: null, repaired } after a repair, { note, fix } when crew could not repair it, or null.
 * GitHub redirects git and most gh calls, so everything else looks fine while label queries come back empty.
 * deps.run: the runner for git and gh (tests pass a fake); deps.env: the environment (GH_REPO).
 */
export function remoteName(root, deps = {}) {
  const { identity: id, repaired } = checkRemote(root, deps);
  if (repaired) return { note: remoteRepairedLine(repaired), fix: null, repaired, remote: repaired.from, canonical: repaired.to };
  if (!id.stale) return null;
  return { note: `the git remote names ${id.remote}, but GitHub now calls this repo ${id.canonical} (moved or renamed): label queries on the old name come back empty; fix: ${id.fix}`, fix: id.fix, remote: id.remote, canonical: id.canonical };
}

/**
 * #59: is CREW_HARNESS ahead of the project's files? CI installs the pinned crew, and its first step fails every PR with
 * adapters_stale while origin's default branch is still at an older crew. The files are compared only when the pin
 * equals the installed crew (a different pin is the "crew is outdated" advice, and a comparison costs a fetch and a
 * temporary worktree). → the note, or null: nothing to say, or it could not be compared. Never throws.
 */
export async function pinAhead(root, { gh = ghReal, local = LOCAL_VERSION, differs = differsFromPackage } = {}) {
  try {
    const r = gh(['variable', 'get', 'CREW_HARNESS'], { cwd: root, allowFail: true });
    const pin = r?.code === 0 ? pinnedVersion(String(r.stdout ?? '').trim()) : null;
    if (!pin || compareVersions(pin, local) !== 0) return null;
    const d = await differs({ root, gh });
    return d === true ? `CREW_HARNESS pins agent-crew ${pin}, but the project's files on origin's default branch are not at ${pin} yet: CI fails every PR with adapters_stale; fix: crew upgrade --apply, and a person merges its PR` : null;
  } catch {
    return null;
  }
}

/** Windows long paths, from the registry: true, false, or null when it cannot be read. */
export function longPathsEnabled() {
  const r = run('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem', '/v', 'LongPathsEnabled'], { allowFail: true });
  if (r.code !== 0) return null;
  const m = /LongPathsEnabled\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(r.stdout);
  return m ? parseInt(m[1], 16) !== 0 : null;
}

/** Above this many characters a task folder leaves little room for the repo's own paths under MAX_PATH (260). */
export const LONG_TASK_FOLDER = 100;

/**
 * Will task folders fit on Windows? A long or non-ASCII path to them, with Windows long paths off, makes
 * git worktree add fail, and agents then fall back to --no_worktree. -> list of problems (empty = fine).
 */
export function pathRisk(root, { platform = process.platform, config = {}, env = process.env, longPaths = longPathsEnabled } = {}) {
  if (platform !== 'win32') return [];
  const folder = win32.join(worktreesRoot(root, { config, env, path: win32 }), '9999');
  const long = folder.length > LONG_TASK_FOLDER;
  const nonAscii = /[^\x00-\x7f]/.test(folder);
  if (!long && !nonAscii) return [];
  const enabled = longPaths();
  if (enabled === true && !nonAscii) return [];
  const why = [long ? `${folder.length} characters` : null, nonAscii ? 'non-ASCII folder names' : null].filter(Boolean).join(', ');
  return [`task folders go under ${win32.dirname(folder)} (${why})${enabled === false ? ' and Windows long paths are off' : ''}: git worktree add may fail; set CREW_WORKTREES=C:\\crew on this machine${enabled === false ? ' and have an admin turn on LongPathsEnabled' : ''}`];
}

export default {
  name: 'doctor',
  summary: 'Check the environment: node, git, gh (auth), the agent hosts (claude, codex, antigravity), project config',
  args: [],
  async run() {
    const { config, path, root } = loadConfig();
    const winCmd = process.platform === 'win32';
    const tool = (name, args) => probe(name, args) ?? (winCmd ? probe('cmd', ['/c', name, ...args]) : null);
    const items = {
      node: process.version,
      git: tool('git', ['--version']),
      gh: tool('gh', ['--version']),
      gh_auth: run('gh', ['auth', 'status'], { allowFail: true }).code === 0 ? 'ok' : null,
      config: path ?? null,
      agent_id: agentId(),
      // agent sessions of this repository on this machine (sessions in other repos are not siblings)
      sessions: allLiveSlots({ dir: repoSlotsDir(root) }),
    };
    // GitHub Actions of this repo: when they do not run, nothing scheduled happens (leases, merges, digest)
    const actions = path && items.gh_auth ? actionsHealth() : { state: 'unknown', reason: 'no project or gh not signed in' };
    items.actions = actions.state === 'blocked' ? `blocked: ${actions.reason}` : actions.state;
    // a host with a CLI answers --version; an app with no command on PATH (Antigravity) says itself whether it is installed
    for (const h of config.hosts ?? []) {
      const a = await loadAdapter(h);
      items[h] = a && typeof a.installed === 'function' ? (a.installed({ exists: existsSync }) ? 'installed' : null) : tool(h, ['--version']);
    }
    const required = ['git', 'gh', 'gh_auth'];
    const missing = required.filter((k) => !items[k]);
    const hostsMissing = (config.hosts ?? []).filter((h) => !items[h]);
    if (missing.length) {
      return fail('env_missing', `Missing: ${missing.join(', ')}`, {
        cause_hint: missing.includes('gh_auth') ? 'gh is not authenticated' : 'tool is not installed',
        retry: missing.includes('gh_auth') ? 'gh auth login' : 'install it and re-run crew doctor',
        artifacts: items,
      });
    }
    items.crew = LOCAL_VERSION;
    const hint = updateHint();
    const wiring = path ? hostWiring(root, config.hosts ?? []) : [];
    if (wiring.length) items.wiring = wiring;
    const rules = path ? agentRules(root, config.hosts ?? []) : [];
    if (rules.length) items.rules = rules;
    const paths = path ? pathRisk(root, { config }) : [];
    if (paths.length) items.paths = paths;
    // #14: the project phase; in discovery, source code piling up in spikes/ is an advisory (local git only, no network)
    if (path) items.phase = phaseOf(config);
    const drift = items.phase === 'discovery' ? lifecycle({ config, spikes: spikeFiles(root) }).drift : null;
    // #11: local-checks mode is an honest-agent mode, not a control: say so while it is on
    const prot = path && items.gh_auth ? run('gh', ['api', 'repos/{owner}/{repo}/branches/main/protection'], { cwd: root, allowFail: true }) : null;
    const open = prot?.code === 0 ? anySourceChecks((() => { try { return JSON.parse(prot.stdout); } catch { return null; } })()) : [];
    if (open.length) items.local_checks = open;
    // #43: a moved or renamed repo still answers on the old name, except label queries
    const moved = path && items.gh_auth ? remoteName(root) : null;
    if (moved?.repaired) items.remote_repaired = { from: moved.repaired.from, to: moved.repaired.to, url: moved.repaired.url };
    else if (moved) items.remote = { remote: moved.remote, canonical: moved.canonical };
    // #59: a pin ahead of the project's files makes every PR fail adapters_stale
    const ahead = path && items.gh_auth ? await pinAhead(root) : null;
    if (ahead) items.pin_ahead = true;
    const localChecksNote = open.length ? [`main accepts ${open.join(' and ')} from any source (crew github setup --local_checks): any token can post them, agent sessions included; crew digest lists merges past the gates; run crew github setup --apply without --local_checks once GitHub Actions work`] : [];
    const notes = [...(moved?.fix ? [moved.note] : []), ...(actions.state === 'blocked' ? [`GitHub Actions do not run in this repo (${actions.reason}): run crew tick --every 15 on one machine until the repo owner fixes it, or move the repo to an owner whose Actions run`] : []), ...rules, ...paths, ...localChecksNote, ...(ahead ? [ahead] : []), ...(drift ? [`${drift} (crew discover status shows what blocks the build phase)`] : []), ...wiring.map((w) => `${w} (crew adapters build)`), hostsMissing.length ? `agents missing: ${hostsMissing.join(', ')}` : null, hint ? `crew is outdated (${LOCAL_VERSION})` : null].filter(Boolean);
    return ok(notes.length ? `Environment OK, but ${notes.join('; ')}` : 'Environment ready', {
      status: notes.length ? 'warning' : 'success',
      artifacts: items,
      next_actions: [...(moved?.repaired ? [moved.note] : moved ? [moved.fix] : []), ...(hint ? [hint] : []), ...(path ? ['crew status'] : ['crew init <dir> — create a project'])],
    });
  },
};
