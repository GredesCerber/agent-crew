// crew doctor — check that the machine is ready to work.
import { existsSync, readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { worktreesRoot, worktreeGitDir, GIT_DIR_MAX_BYTES } from './task.js';
import { spikeFiles } from './discover.js';
import { phaseOf, lifecycle } from '../core/discovery.js';
import { ok, fail } from '../core/output.js';
import { run, checkRemote, gh as ghReal, warm, dropWarm, identityArgs, repoFromRemote, cloudSession } from '../core/exec.js';
import { remoteRepairedLine } from '../core/remote.js';
import { loadConfig, agentId, HARNESS_ROOT, isHarnessSource } from '../core/config.js';
import { LOCAL_VERSION, updateHint, compareVersions, latestVersionReads } from '../core/version.js';
import { pinnedVersion, readPinVar, pinUnreadableNote, PRT_POLICY_URL } from '../core/guard.js';
import { differsFromPackage, compareReads } from './upgrade.js';
import { loadAdapter } from './adapters.js';
import { allLiveSlots, repoSlotsDir } from '../core/session.js';
import { actionsHealth, ACTIONS_RUNS_ARGS } from './tick.js';

const probe = (cmd, args) => {
  const r = run(cmd, args, { allowFail: true });
  return r.code === 0 ? (r.stdout || r.stderr).split('\n')[0] : null;
};

/** The protection of main: which required checks accept a status from any source (#11). */
export const PROTECTION_ARGS = ['api', 'repos/{owner}/{repo}/branches/main/protection'];
/** The crew version the repo pins for CI. */
export const PIN_ARGS = ['variable', 'get', 'CREW_HARNESS'];
/** #128: the note pinAhead gives when the variable could not be read. */
const PIN_UNREADABLE = /^could not read CREW_HARNESS/;
/** The latest runs of crew-guard that a PR started (#70), newest first, with whether the repo is private. */
export const GUARD_RUNS_ARGS = ['api', 'repos/{owner}/{repo}/actions/workflows/crew-guard.yml/runs?event=pull_request_target&per_page=5', '--jq', '[.workflow_runs[] | {status, conclusion, private: .repository.private}]'];
export { PRT_POLICY_URL };

/**
 * #256: a private repository that still has the old crew.yml, whose job runs every 15 minutes and is billed by the
 * minute. yml: the project's workflow file, or null; isPrivate: false or unknown says nothing. → a note, or null
 */
export function scheduleCost(yml, isPrivate) {
  if (isPrivate !== true || !/^[^#\n]*cron:\s*["']?\*\/15 \* \* \* \*/m.test(yml ?? '') || /CREW_SWEEP/.test(yml)) return null;
  return 'the scheduled job in .github/workflows/crew.yml runs every 15 minutes, and in a private repo GitHub bills each run as a full minute: about 2,900 minutes a month (the Free plan includes 2,000). A newer crew.yml runs it every 4 hours: crew upgrade --apply';
}

/**
 * #70: does crew-guard still start when a PR opens? It starts from pull_request_target, and since 2 December 2026
 * GitHub blocks that event in public repositories that have no Actions event policy of their own: the run ends as
 * startup_failure before any job, and the PR has no crew-guard status until the scheduled job recomputes it.
 * runs: GUARD_RUNS_ARGS as parsed JSON, newest first. → { cause: 'policy'|'startup', runs, note }, or null when the
 * newest finished run started (a red guard is a guard that ran), there are no runs, or they could not be read.
 */
export function guardTrigger(runs) {
  if (!Array.isArray(runs)) return null;
  const finished = runs.filter((r) => r?.status === 'completed');
  const stopAt = finished.findIndex((r) => r.conclusion !== 'startup_failure');
  const failed = stopAt === -1 ? finished.length : stopAt;
  if (!failed) return null;
  const later = 'Until then a PR gets its crew-guard status only when the scheduled job recomputes it';
  if (finished[0].private === false) {
    return { cause: 'policy', runs: failed, note: `crew-guard does not start on new PRs: its latest ${failed} run(s) from pull_request_target ended as startup_failure. GitHub restricts pull_request_target on public repositories by default; fix: a repo admin runs crew github setup --apply (it allows the event for crew-guard.yml only), or sets an Actions event policy by hand (${PRT_POLICY_URL}). ${later}` };
  }
  return { cause: 'startup', runs: failed, note: `crew-guard does not start on new PRs: its latest ${failed} run(s) ended as startup_failure (no job ran); see gh run list --workflow crew-guard.yml and open the newest run for GitHub's reason. ${later}` };
}

/**
 * What crew doctor asks without needing an earlier answer, as [{ cmd, args, cwd }] (#64): the same commands its checks
 * run, so each finds its answer ready. project: a crew project is here; cli: the hosts that answer --version; npm: the
 * lookup of the latest crew when it is due (latestVersionReads); remote: owner/name as origin has it.
 * The fetch behind pin_ahead is not here: it is needed only when the pin equals the installed crew (see pinAhead).
 */
export function doctorReads({ root, project = false, cli = [], npm = [], remote = null, platform = process.platform } = {}) {
  // a CLI that is a .cmd shim starts only through cmd /c, which the probe tries second
  const version = (name) => [{ cmd: name, args: ['--version'] }, ...(platform === 'win32' ? [{ cmd: 'cmd', args: ['/c', name, '--version'] }] : [])];
  return [
    ...cli.flatMap(version),
    ...npm,
    ...(project ? [
      { cmd: 'gh', args: ACTIONS_RUNS_ARGS },
      { cmd: 'gh', args: PROTECTION_ARGS, cwd: root },
      { cmd: 'gh', args: PIN_ARGS, cwd: root },
      { cmd: 'gh', args: GUARD_RUNS_ARGS, cwd: root },
      ...(remote ? [{ cmd: 'gh', args: identityArgs(remote), cwd: root }] : []),
    ] : []),
  ];
}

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
 * #128: a pin gh could not read gives a note too (it starts with "could not read"; see PIN_UNREADABLE).
 */
export async function pinAhead(root, { gh = ghReal, local = LOCAL_VERSION, differs = differsFromPackage, warmUp = warm } = {}) {
  try {
    const read = readPinVar(gh, { args: PIN_ARGS, cwd: root });
    // #128: an unreadable pin (a cloud session's proxy answers 403) is a note, not "no pin"
    if (read.state === 'unreadable') return pinUnreadableNote(read.reason, "crew doctor could not tell whether it is ahead of the project's files (CI would fail every PR with adapters_stale)");
    const pin = read.state === 'set' ? pinnedVersion(read.pin) : null;
    if (!pin || compareVersions(pin, local) !== 0) return null;
    // #64: the comparison starts with a fetch and a question to GitHub that do not depend on each other, so both are
    // asked at the same time. With a runner of the caller's own nothing is asked in advance: it would never be taken.
    if (gh === ghReal) warmUp(compareReads(root));
    const d = await differs({ root, gh });
    return d === true ? `CREW_HARNESS pins agent-crew ${pin}, but the project's files on origin's default branch are not at ${pin} yet: CI fails every PR with adapters_stale; fix: crew upgrade --apply, and a person merges its PR` : null;
  } catch {
    return null;
  }
}

/**
 * #127: is gh signed in? In a Claude Code cloud session gh reaches GitHub through the session's proxy, and
 * gh auth status calls the token invalid while every gh api call with it works. So a failed gh auth status is asked
 * again over REST: a login back means gh works. → { ok, login?, note? }. Never throws.
 */
export function ghAuth({ runner = run } = {}) {
  if (runner('gh', ['auth', 'status'], { allowFail: true }).code === 0) return { ok: true };
  const r = runner('gh', ['api', 'user', '--jq', '.login'], { allowFail: true });
  const login = r.code === 0 ? String(r.stdout ?? '').trim() : '';
  if (!login) return { ok: false };
  return { ok: true, login, note: `gh auth status fails, but GitHub answers gh api as ${login}, so gh works (a proxied token, as in a cloud session, makes gh auth status disagree)` };
}

/** #127: what doctor says when a required tool or gh's sign-in is missing; a cloud session cannot run gh auth login. */
export function missingAdvice(missing, { env = process.env } = {}) {
  if (!missing.includes('gh_auth')) {
    return { cause_hint: 'tool is not installed', retry: 'install it and re-run crew doctor', stop_when: `${missing.join(', ')} is installed and crew doctor still does not find it: stop and report` };
  }
  if (cloudSession(env)) {
    return {
      cause_hint: 'gh cannot reach GitHub from this cloud session: gh auth status and gh api user both fail',
      retry: "check the session's GitHub connection (the repository access of this cloud environment), then re-run crew doctor",
      stop_when: 'gh api user still fails after the connection is checked: stop and report; gh auth login does not help here',
    };
  }
  return { cause_hint: 'gh is not authenticated', retry: 'gh auth login', stop_when: 'gh api user still fails after gh auth login: stop and report' };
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
  return [...taskFolderRisk(root, { config, env, longPaths }), ...gitDirRisk(root)];
}

function taskFolderRisk(root, { config, env, longPaths }) {
  const folder = win32.join(worktreesRoot(root, { config, env, path: win32 }), '9999');
  const long = folder.length > LONG_TASK_FOLDER;
  const nonAscii = /[^\x00-\x7f]/.test(folder);
  if (!long && !nonAscii) return [];
  const enabled = longPaths();
  if (enabled === true && !nonAscii) return [];
  const why = [long ? `${folder.length} characters` : null, nonAscii ? 'non-ASCII folder names' : null].filter(Boolean).join(', ');
  return [`task folders go under ${win32.dirname(folder)} (${why})${enabled === false ? ' and Windows long paths are off' : ''}: git worktree add may fail; set CREW_WORKTREES=C:\\crew on this machine${enabled === false ? ' and have an admin turn on LongPathsEnabled' : ''}`];
}

/** #77: the project's own path. git keeps each task folder's data in <project>/.git/worktrees/<id> and refuses a longer one. */
function gitDirRisk(root) {
  const at = worktreeGitDir(root, '9999', win32);
  if (at.bytes <= GIT_DIR_MAX_BYTES) return [];
  return [`git cannot make task folders for this project: ${win32.join(root, '.git', 'worktrees')}\\<id> is ${at.bytes} bytes and git's limit on Windows is ${GIT_DIR_MAX_BYTES} (a non-ASCII letter takes 2 or more), so crew task claim fails with "'$GIT_DIR' too big"; move or clone the project to a short path, for example C:\\dev\\<project>; CREW_WORKTREES does not help with this`];
}

/** A TOML table key for a path: literal quotes keep Windows backslashes as they are. */
const tomlKey = (p) => (p.includes("'") ? JSON.stringify(p) : `'${p}'`);

/** #154: what to tell the user when Codex does not trust the project. crew never writes the user's Codex config itself. */
export function codexTrustNote(trust) {
  return `codex: this project is not trusted (${trust.reason}), so Codex ignores .codex/config.toml and the crew MCP tools are missing (on Windows crew runs only through them); fix: open Codex in ${trust.root ?? 'the project folder'} and accept the trust prompt; codex exec never asks, so without a window set trust_level = "trusted" under [projects.${tomlKey(trust.root ?? '<project folder>')}] in ${trust.config ?? '~/.codex/config.toml'} (add that table only if it is not there yet)`;
}

export default {
  name: 'doctor',
  summary: 'Check the environment: node, git, gh (auth), the agent hosts (claude, codex, antigravity), project config',
  args: [],
  async run() {
    // #64: answers asked in advance that no check took are dropped when the command ends
    try {
      return await checkup();
    } finally {
      dropWarm();
    }
  },
};

async function checkup() {
  const { config, path, root } = loadConfig();
  const winCmd = process.platform === 'win32';
  const tool = (name, args) => probe(name, args) ?? (winCmd ? probe('cmd', ['/c', name, ...args]) : null);
  const auth = ghAuth();
  const items = {
    node: process.version,
    git: tool('git', ['--version']),
    gh: tool('gh', ['--version']),
    gh_auth: auth.ok ? 'ok' : null,
    config: path ?? null,
    agent_id: agentId(),
    // agent sessions of this repository on this machine (sessions in other repos are not siblings)
    sessions: allLiveSlots({ dir: repoSlotsDir(root) }),
  };
  if (auth.login) items.gh_login = auth.login;
  // a host with a CLI answers --version; an app with no command on PATH (Antigravity) says itself whether it is installed
  const hosts = [];
  for (const h of config.hosts ?? []) hosts.push({ name: h, adapter: await loadAdapter(h) });
  const selfReports = (a) => a && typeof a.installed === 'function';
  // #64: doctor waits for gh, npm and the hosts' CLIs. Once git and gh are there and signed in, the questions that
  // need no earlier answer are asked at the same time, and each check below finds its answer ready.
  if (items.git && items.gh && items.gh_auth) {
    const origin = path ? run('git', ['remote', 'get-url', 'origin'], { cwd: root, allowFail: true }) : null;
    warm(doctorReads({
      root, project: !!path, npm: latestVersionReads(),
      cli: hosts.filter((h) => !selfReports(h.adapter)).map((h) => h.name),
      remote: origin?.code === 0 ? repoFromRemote(origin.stdout) : null,
    }));
  }
  // GitHub Actions of this repo: when they do not run, nothing scheduled happens (leases, merges, digest)
  const actions = path && items.gh_auth ? actionsHealth() : { state: 'unknown', reason: 'no project or gh not signed in' };
  items.actions = actions.state === 'blocked' ? `blocked: ${actions.reason}` : actions.state;
  for (const { name, adapter } of hosts) items[name] = selfReports(adapter) ? (adapter.installed({ exists: existsSync }) ? 'installed' : null) : tool(name, ['--version']);
  const required = ['git', 'gh', 'gh_auth'];
  const missing = required.filter((k) => !items[k]);
  const hostsMissing = (config.hosts ?? []).filter((h) => !items[h]);
  if (missing.length) {
    return fail('env_missing', `Missing: ${missing.join(', ')}`, { ...missingAdvice(missing), artifacts: items });
  }
  items.crew = LOCAL_VERSION;
  const hint = updateHint();
  const wiring = path ? hostWiring(root, config.hosts ?? []) : [];
  if (wiring.length) items.wiring = wiring;
  const rules = path && !isHarnessSource(root) ? agentRules(root, config.hosts ?? []) : [];
  if (rules.length) items.rules = rules;
  // #154: Codex ignores the project's .codex/config.toml (so no crew MCP server) until the user trusts the project
  const codexAdapter = hosts.find((h) => h.name === 'codex')?.adapter;
  const trust = path && typeof codexAdapter?.trustState === 'function' ? codexAdapter.trustState({ root }) : null;
  if (trust) items.codex_trust = trust.state;
  const trustNote = trust?.state === 'untrusted' ? [codexTrustNote(trust)] : [];
  const paths = path ? pathRisk(root, { config }) : [];
  if (paths.length) items.paths = paths;
  // #14: the project phase; in discovery, source code piling up in spikes/ is an advisory (local git only, no network)
  if (path) items.phase = phaseOf(config);
  const drift = items.phase === 'discovery' ? lifecycle({ config, spikes: spikeFiles(root) }).drift : null;
  // #11: local-checks mode is an honest-agent mode, not a control: say so while it is on
  const prot = path && items.gh_auth ? run('gh', PROTECTION_ARGS, { cwd: root, allowFail: true }) : null;
  const open = prot?.code === 0 ? anySourceChecks((() => { try { return JSON.parse(prot.stdout); } catch { return null; } })()) : [];
  if (open.length) items.local_checks = open;
  // #43: a moved or renamed repo still answers on the old name, except label queries
  const moved = path && items.gh_auth ? remoteName(root) : null;
  if (moved?.repaired) items.remote_repaired = { from: moved.repaired.from, to: moved.repaired.to, url: moved.repaired.url };
  else if (moved) items.remote = { remote: moved.remote, canonical: moved.canonical };
  // #59: a pin ahead of the project's files makes every PR fail adapters_stale
  const ahead = path && items.gh_auth ? await pinAhead(root) : null;
  if (ahead) items[PIN_UNREADABLE.test(ahead) ? 'pin_unreadable' : 'pin_ahead'] = true;
  // #70: a crew-guard that GitHub does not start leaves new PRs without a status until the scheduled job
  const guardRuns = path && items.gh_auth ? run('gh', GUARD_RUNS_ARGS, { cwd: root, allowFail: true }) : null;
  const guardList = guardRuns?.code === 0 ? (() => { try { return JSON.parse(guardRuns.stdout); } catch { return null; } })() : null;
  const trigger = guardTrigger(guardList);
  if (trigger) items.guard_trigger = { cause: trigger.cause, runs: trigger.runs };
  const crewYml = path ? join(root, '.github', 'workflows', 'crew.yml') : null;
  const oldSchedule = crewYml && existsSync(crewYml) ? scheduleCost(readFileSync(crewYml, 'utf8'), true) : null;
  // the crew-guard runs above say whether the repo is private; a project with none yet is asked for, only with the old file
  const isPrivate = !oldSchedule || !items.gh_auth ? null : guardList?.[0]?.private
    ?? run('gh', ['api', 'repos/{owner}/{repo}', '--jq', '.private'], { cwd: root, allowFail: true }).stdout?.trim() === 'true';
  const cost = isPrivate === true ? oldSchedule : null;
  if (cost) items.schedule_cost = 'every 15 minutes in a private repo';
  const localChecksNote = open.length ? [`main accepts ${open.join(' and ')} from any source (crew github setup --local_checks): any token can post them, agent sessions included; crew digest lists merges past the gates; run crew github setup --apply without --local_checks once GitHub Actions work`] : [];
  const notes = [...(auth.note ? [auth.note] : []), ...(moved?.fix ? [moved.note] : []), ...(actions.state === 'blocked' ? [`GitHub Actions do not run in this repo (${actions.reason}): run crew tick --every 15 on one machine until the repo owner fixes it, or move the repo to an owner whose Actions run`] : []), ...rules, ...trustNote, ...paths, ...localChecksNote, ...(ahead ? [ahead] : []), ...(trigger ? [trigger.note] : []), ...(cost ? [cost] : []), ...(drift ? [`${drift} (crew discover status shows what blocks the build phase)`] : []), ...wiring.map((w) => `${w} (crew adapters build)`), hostsMissing.length ? `agents missing: ${hostsMissing.join(', ')}` : null, hint ? `crew is outdated (${LOCAL_VERSION})` : null].filter(Boolean);
  return ok(notes.length ? `Environment OK, but ${notes.join('; ')}` : 'Environment ready', {
    status: notes.length ? 'warning' : 'success',
    artifacts: items,
    next_actions: [...(moved?.repaired ? [moved.note] : moved ? [moved.fix] : []), ...(hint ? [hint] : []), ...(path ? ['crew status'] : ['crew init <dir> — create a project'])],
  });
}
