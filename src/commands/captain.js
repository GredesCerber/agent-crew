// crew captain | crew captain handoff @login [--hours 6] | crew captain back | crew captain policy --mode ... [--apply]
// | crew captain set @login [--keep_old] [--apply] (captain or repo admin; a branch for a PR, never main: #45)
// Who acts as captain, handing the role over for a while (when the captain or the captain's agent is away), and the
// rule the repo owner chose for it (crew.config.json → captain_handover; see src/core/captain.js).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ok, warn, fail } from '../core/output.js';
import { gh, ghJson, run, git as realGit } from '../core/exec.js';
import { loadConfig, requireProject } from '../core/config.js';
import { LOGIN_RE } from '../core/prd.js';
import {
  CAPTAIN_LABEL, CAPTAIN_TITLE, HANDOVER_MODES, handoverPolicy, explainPolicy, handoffProblem, handoffMarker,
  handbackMarker, actingCaptain, captainLastActive, captainSilence, activityText, silenceWarning, notCaptainFail, isRepoAdmin,
} from '../core/captain.js';

/** Fields of the captain rule where a and b differ (the handover rule compared with its defaults filled in). */
function ruleDiff(a, b) {
  const out = [];
  if (lc(a.captain) !== lc(b.captain)) out.push('captain');
  if (JSON.stringify(handoverPolicy(a)) !== JSON.stringify(handoverPolicy(b))) out.push('captain_handover');
  return out;
}

/**
 * Who is captain and who may act as captain (crew.config.json: captain, captain_handover) as main has them (#44).
 * They decide who plans, approves and decides, so they never come from this checkout: it may be stale, and anyone can
 * edit it (crew.config.json is protected at merge, and these checks never see a merge).
 * Reads origin/main:crew.config.json after a quiet git fetch origin main (allowed to fail: the origin/main this clone
 * already has is still main's rule).
 * The local file is the rule in two cases only, because there is no main to read or nobody to take powers from:
 * a project with no git remote at all (crew init before the repo is published), and solo mode (config.solo: one person
 * with one agent) when origin/main cannot be read. In every other case an unreadable origin/main gives the local value
 * with verified: false: commands that grant or use captain powers refuse (captainRuleProblem), and read-only views
 * show it marked as unverified.
 * git: the git runner (tests stub it). -> { captain, captain_handover, source: 'main'|'local', verified, why?,
 * problem?, differs: the fields where this checkout differs from main }
 */
/** The fetch resolveCaptainRule makes; a view that reads several things at once names it with these arguments (#64). */
export const CAPTAIN_FETCH_ARGS = ['fetch', '--quiet', 'origin', 'main'];

export function resolveCaptainRule(root, localConfig = {}, { git = realGit } = {}) {
  const local = { captain: localConfig.captain ?? null, captain_handover: localConfig.captain_handover };
  const remotes = git(['remote'], { cwd: root, allowFail: true });
  if (remotes.code !== 0 || !String(remotes.stdout ?? '').trim()) return { ...local, source: 'local', verified: true, why: 'no_remote', differs: [] };
  git(CAPTAIN_FETCH_ARGS, { cwd: root, allowFail: true });
  const shown = git(['show', 'origin/main:crew.config.json'], { cwd: root, allowFail: true });
  let main = null;
  let problem = shown.code === 0 ? null : (shown.stderr || shown.stdout || 'git show failed').split('\n')[0].trim();
  if (shown.code === 0) {
    try { main = JSON.parse(shown.stdout); } catch { problem = 'crew.config.json on origin/main is not valid JSON'; }
    if (!problem && (main === null || typeof main !== 'object' || Array.isArray(main))) { main = null; problem = 'crew.config.json on origin/main is not a JSON object'; }
  }
  if (main) {
    const rule = { captain: main.captain ?? null, captain_handover: main.captain_handover };
    return { ...rule, source: 'main', verified: true, differs: ruleDiff(local, rule) };
  }
  if (localConfig.solo) return { ...local, source: 'local', verified: true, why: 'solo', problem, differs: [] };
  return { ...local, source: 'local', verified: false, why: 'unreadable', problem, differs: [] };
}

/**
 * The captain rule a command uses. deps.rule: given as is. deps.config without deps.git: the injected config is the
 * rule (unit tests, and crew board, which passes a config already resolved from main). Otherwise resolved from main.
 */
export function captainRuleFor(root, config = {}, deps = {}) {
  if (deps.rule) return deps.rule;
  if (deps.config && !deps.git) {
    return { captain: config.captain ?? null, captain_handover: config.captain_handover, source: 'deps', verified: !config.captain_unverified, why: config.captain_unverified ? 'unreadable' : undefined, differs: [] };
  }
  return resolveCaptainRule(root, config, deps.git ? { git: deps.git } : {});
}

/** The config with the captain fields replaced by the rule's; captain_unverified: true when it is not main's. */
export function withCaptainRule(config = {}, rule) {
  const { captain_unverified: _drop, ...rest } = config;
  return { ...rest, captain: rule.captain ?? null, captain_handover: rule.captain_handover, ...(rule.verified ? {} : { captain_unverified: true }) };
}

/** null, or the refusal for a command that grants or uses captain powers when main's rule could not be read. */
export function captainRuleProblem(rule) {
  if (rule.verified) return null;
  return fail('captain_rule_unverified', 'Who is captain could not be read from main, so captain powers cannot be checked', {
    cause_hint: `the captain and the handover rule are taken from crew.config.json on origin/main, never from this checkout (it may be stale or edited), and origin/main could not be read${rule.problem ? ` (${rule.problem})` : ''}`,
    retry: 'git fetch origin, then the same command again',
    stop_when: 'git fetch origin fails again: tell the human (no network, or the remote is gone); do not edit crew.config.json to get past this',
  });
}

/** Words for where the rule came from, for read-only views ('' when it is main's). */
export function ruleSourceNote(rule) {
  if (rule.source !== 'local') return '';
  if (rule.verified) return rule.why === 'solo' ? 'from the local crew.config.json: a solo project whose main cannot be read' : 'from the local crew.config.json: the project has no remote yet';
  return `unverified: from the local crew.config.json, origin/main could not be read${rule.problem ? ` (${rule.problem})` : ''}`;
}

const myLogin = () => {
  const r = run('gh', ['api', 'user', '--jq', '.login'], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() || null : null;
};
const lc = (s) => String(s ?? '').toLowerCase();

/** The handover log issue (number and comments), or null. */
/** The read of the captain's handover issue (loadActingCaptain). */
export const CAPTAIN_ISSUE_ARGS = ['issue', 'list', '--state', 'open', '--label', CAPTAIN_LABEL, '--limit', '1', '--json', 'number,comments'];

function captainIssue(root) {
  return (ghJson(CAPTAIN_ISSUE_ARGS, { cwd: root, allowFail: true }) ?? [])[0] ?? null;
}

// The three reads of loadCaptainActivity: [API path, jq]
const ACTIVITY_COMMITS = (login) => [`repos/{owner}/{repo}/commits?author=${encodeURIComponent(login)}&per_page=1`, '[.[] | {at: .commit.author.date}]'];
const ACTIVITY_COMMENTS = ['repos/{owner}/{repo}/issues/comments?sort=updated&direction=desc&per_page=100', '[.[] | {login: .user.login, at: .updated_at}]'];
const ACTIVITY_EVENTS = ['repos/{owner}/{repo}/events?per_page=100', '[.[] | {login: .actor.login, at: .created_at}]'];
const apiArgs = ([path, jq]) => ['api', path, '--jq', jq];

/**
 * The read-only calls of loadCaptainActivity as [{ cmd, args, cwd }], for a view that fetches several things at the
 * same time (#64). Without a login: the two that do not depend on who the captain is.
 */
export function captainActivityReads(root, login) {
  return [ACTIVITY_COMMENTS, ACTIVITY_EVENTS, ...(login ? [ACTIVITY_COMMITS(login)] : [])].map((read) => ({ cmd: 'gh', args: apiArgs(read), cwd: root }));
}

/**
 * The captain's last activity in this repo (#46), for the automatic fallback and the views alike: three read-only API
 * calls (their newest commit on the default branch, the newest 100 issue/PR comments, the newest 100 repo events:
 * pushes to any branch, PRs opened and merged, reviews) plus prs: pull requests the caller already fetched (open and
 * merged, gh shape). A failed call counts as no data. -> ISO or null (captainLastActive in core/captain.js).
 */
export function loadCaptainActivity(root, login, { prs = [], gh: call = gh } = {}) {
  if (!login) return null;
  const list = (read) => {
    const r = call(apiArgs(read), { cwd: root, allowFail: true });
    if (r.code !== 0) return [];
    try { const v = JSON.parse(r.stdout || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
  };
  return captainLastActive(login, {
    commits: list(ACTIVITY_COMMITS(login)).map((c) => c.at),
    comments: list(ACTIVITY_COMMENTS),
    events: list(ACTIVITY_EVENTS),
    prs,
  });
}

const members = (root) => (gh(['api', 'repos/{owner}/{repo}/collaborators', '--paginate', '--jq', '.[].login'], { cwd: root, allowFail: true }).stdout || '').split('\n').filter(Boolean);

/**
 * Who acts as captain now, from GitHub. With handover off it costs no calls: the captain acts.
 * -> { login, why, until? }
 */
export function loadActingCaptain(root, config, { now = Date.now(), activeAt } = {}) {
  const p = handoverPolicy(config);
  if (!config.captain || p.mode === 'off') return { login: config.captain ?? null, why: 'captain' };
  const issue = captainIssue(root);
  return actingCaptain({
    config,
    comments: issue?.comments ?? [],
    // activeAt: the caller looked it up already (the views, with the PRs they fetched): the same fact, not a second one
    captainActiveAt: p.fallback_hours ? (activeAt !== undefined ? activeAt : loadCaptainActivity(root, config.captain)) : null,
    members: p.mode === 'team' ? members(root) : [],
    now,
  });
}

/** Is login a repo admin? One read-only gh call; a failed lookup is "not an admin" (isRepoAdmin). */
export const repoAdmin = (root, login, call = gh) => isRepoAdmin((args, o) => call(args, { cwd: root, allowFail: true, ...o }), login);

/**
 * The not_captain error of every command (#45), with the facts filled in: who acts now (deps.acting, deps.loadActing,
 * or looked up), the captain's last activity (deps.activeAt or looked up) and whether the caller is a repo admin
 * (deps.isAdmin or looked up). With an injected config (unit tests, crew board) nothing is looked up on GitHub: what
 * deps does not give is reported as not looked up. opts: notCaptainFail's fields (what, reason, retry, stop_when, ...).
 */
export function captainRefusal(root, config, deps = {}, { login = null, acting, activeAt, admin, ...opts } = {}) {
  const live = !deps.config;
  const at = activeAt !== undefined ? activeAt : deps.activeAt !== undefined ? deps.activeAt
    : live && config.captain ? loadCaptainActivity(root, config.captain) : undefined;
  const act = acting ?? deps.acting ?? (deps.loadActing ? deps.loadActing(config) : live ? loadActingCaptain(root, config, { activeAt: at ?? null }) : null);
  const isAdmin = admin !== undefined ? admin : deps.isAdmin ? !!(login && deps.isAdmin(login)) : live ? repoAdmin(root, login) : false;
  return notCaptainFail({ config, login, acting: act, activeAt: at, admin: isAdmin, now: deps.now ?? Date.now(), ...opts });
}

const notTheCaptain = (root, config, deps, login, what) => captainRefusal(root, config, deps, {
  login, what, allowed: `the captain${config.captain ? ` @${config.captain}` : ''}`,
  reason: 'the captain role is handed over by the captain, under the rule in crew.config.json on main',
  stop_when: 'immediately: tell the human',
});

/**
 * May login change the captain or the handover rule (#45)? The configured captain, or a repo admin (one read-only
 * lookup: deps.isAdmin, else deps.gh, else gh; a failed lookup is not admin). The acting captain may not: a handover
 * lends the captain's daily powers, not the choice of captain. anyone: a project with no captain (policy, as before).
 * -> null or the not_captain error.
 */
function changerProblem(root, config, deps, login, what, { anyone = false } = {}) {
  if (!config.captain && anyone) return null;
  if (login && config.captain && lc(login) === lc(config.captain)) return null;
  const admin = !login ? false : deps.isAdmin ? !!deps.isAdmin(login) : deps.gh ? isRepoAdmin(deps.gh, login) : deps.config ? false : repoAdmin(root, login);
  if (admin) return null;
  return captainRefusal(root, config, deps, {
    login, what, admin: false,
    allowed: `the captain${config.captain ? ` @${config.captain}` : ''} or a repo admin`,
    reason: 'who is captain, and who may act as captain, decide who plans and approves; the acting captain cannot change them',
    stop_when: 'immediately: tell the human',
  });
}

const PROTECTED = 'crew.config.json is a protected file: crew-guard fails that PR by design, and a human with admin rights on the repo reviews and merges it';

/**
 * A change of the captain fields of crew.config.json, proposed as a PR and never written to main (#45).
 * fields: the keys to set ({ captain } / { captain_handover }). Without apply: the plan only. With apply: a temporary
 * worktree on a new branch from origin/main, main's file with the fields set, one commit, the worktree removed; this
 * checkout (its branch, its files) and main are not touched, and nothing is pushed: the result lists the PR steps.
 * The change starts from main's file, never from this checkout's (it may be stale or edited).
 */
export function proposeConfigChange(root, rule, { branch, title, fields, apply = false, command, by, artifacts = {}, git = realGit } = {}) {
  const base = { branch, base: 'main', config: fields, ...artifacts };
  if (!apply) {
    return ok(`${title} (dry run)`, {
      artifacts: { ...base, applied: false },
      next_actions: [`${command} --apply: creates branch ${branch} from origin/main with one commit to crew.config.json (this checkout and main stay as they are)`, PROTECTED],
    });
  }
  if (rule.source !== 'main') {
    return rule.why === 'no_remote'
      ? fail('no_remote', 'This project has no git remote, so there is no main to open a PR against', {
        cause_hint: 'without a remote the local crew.config.json is the rule', retry: 'connect it first (crew up <folder> --repo <owner>/<name>), or edit crew.config.json by hand while there is no remote', stop_when: 'which repo to use is a human decision: ask them',
      })
      : fail('main_unreadable', 'crew.config.json on origin/main could not be read, and the change is made on top of it', {
        cause_hint: rule.problem ?? 'the rule did not come from origin/main', retry: `git fetch origin, then ${command} --apply`, stop_when: 'git fetch origin fails again: tell the human',
      });
  }
  const g = (args, cwd = root) => git(args, { cwd, allowFail: true });
  const shown = g(['show', 'origin/main:crew.config.json']);
  let raw;
  try { raw = JSON.parse(shown.stdout); } catch { raw = null; }
  if (shown.code !== 0 || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('main_unreadable', 'crew.config.json on origin/main could not be read', { cause_hint: (shown.stderr || 'not a JSON object').split('\n')[0], retry: `git fetch origin, then ${command} --apply`, stop_when: 'it fails again: tell the human' });
  }
  const next = { ...raw, ...fields };
  if (JSON.stringify(next) === JSON.stringify(raw)) return ok('Nothing to change: main already has this', { artifacts: { ...base, applied: false }, next_actions: ['crew captain'] });
  if (g(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).code === 0) {
    return fail('branch_exists', `Branch ${branch} exists already`, { cause_hint: 'an earlier crew captain change that was not merged or not deleted', retry: `open a PR from ${branch} if it is the same change, or git branch -D ${branch}, then ${command} --apply`, stop_when: 'you do not know whose branch it is: ask the human' });
  }
  const dir = mkdtempSync(join(tmpdir(), 'crew-captain-'));
  const cleanup = (dropBranch) => {
    g(['worktree', 'remove', '--force', dir]);
    rmSync(dir, { recursive: true, force: true });
    g(['worktree', 'prune']);
    if (dropBranch) g(['branch', '-D', branch]);
  };
  const added = g(['worktree', 'add', '--quiet', '-b', branch, dir, 'origin/main']);
  if (added.code !== 0) {
    cleanup(true);
    return fail('git_failed', `Could not create ${branch} from origin/main`, { cause_hint: (added.stderr || added.stdout).split('\n')[0], retry: `${command} --apply`, stop_when: 'it fails the same way twice: tell the human with the output' });
  }
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify(next, null, 2) + '\n');
  g(['add', 'crew.config.json'], dir);
  const body = `Proposed by ${by ? `@${by}` : 'crew captain'} with ${command} --apply. ${PROTECTED}.`;
  const c = g(['commit', '-q', '-m', title, '-m', body, '-m', 'Agent: crew-captain'], dir);
  if (c.code !== 0) {
    cleanup(true);
    return fail('commit_failed', `Nothing was committed: the commit on ${branch} failed`, { cause_hint: (c.stderr || c.stdout).split('\n')[0], retry: `fix the cause (git user.name / user.email, a hook), then ${command} --apply`, stop_when: 'it fails the same way twice: tell the human with the output' });
  }
  const commit = g(['rev-parse', branch]).stdout.trim();
  cleanup(false);
  return ok(`${title}: committed on ${branch}, not pushed`, {
    artifacts: { ...base, applied: true, commit },
    next_actions: [`git push -u origin ${branch}`, `gh pr create --base main --head ${branch} --fill`, PROTECTED, 'after the merge: crew captain shows the new rule (everyone: git pull)'],
  });
}

const status = {
  name: 'captain',
  summary: 'Who is the captain, who acts as captain now, and the handover rule of this project',
  args: [],
  run(_ = {}, deps = {}) {
    const loaded = deps.config ? { config: deps.config, root: '.', path: 'deps' } : loadConfig();
    const outside = requireProject(loaded);
    if (outside) return outside;
    const { root } = loaded;
    // read-only: main's rule, or the local one marked as unverified when main cannot be read
    const rule = captainRuleFor(root, loaded.config, deps);
    const config = withCaptainRule(loaded.config, rule);
    // #46: the captain's last activity (tests inject it; injected config without it: not looked up, nothing shown)
    const activeAt = deps.activeAt !== undefined ? deps.activeAt : deps.config ? undefined : loadCaptainActivity(root, config.captain);
    const acting = deps.acting ?? (deps.loadActing ?? ((c) => loadActingCaptain(root, c, { activeAt })))(config);
    const silence = captainSilence({ config, activeAt, acting, now: deps.now ?? Date.now() });
    const silent = silenceWarning(silence);
    const p = handoverPolicy(config);
    const now = acting.why === 'captain' ? `@${acting.login ?? 'nobody'} (the captain)`
      : acting.why === 'handoff' ? `@${acting.login} (handed over until ${acting.until})` : `@${acting.login} (the captain has been quiet for over ${p.fallback_hours} h)`;
    const note = ruleSourceNote(rule);
    const differs = rule.differs ?? [];
    const notes = [
      ...(silent ? [silent] : []),
      ...(silence ? [`@${config.captain} ${activityText(silence)}`] : []),
      ...(note ?[`the captain rule is ${note}${rule.verified ? '' : ': captain-only commands refuse until git fetch origin works'}`] : []),
      ...(differs.length ? [`this checkout's crew.config.json differs from main in ${differs.join(', ')}: main's rule applies (shown here). git pull to update this checkout; to change the rule, merge it to main (crew captain policy, then a PR)`] : []),
    ];
    // a project with no remote (or a solo one) uses its local rule by design: said, not warned about
    const result = !rule.verified || differs.length || silent ? warn : ok;
    return result(`Acting captain: ${config.captain ? now : 'no captain in crew.config.json: anyone may decide'}${rule.verified ? '' : ' (unverified)'}`, {
      artifacts: { captain: config.captain ?? null, acting, policy: p, rule: explainPolicy(config), source: rule.source, verified: rule.verified, differs, ...(silence ? { last_active: silence.at } : {}) },
      next_actions: [...notes, ...explainPolicy(config)],
    });
  },
};

const handoff = {
  name: 'captain handoff',
  summary: 'Captain: hand the captain role to someone for a while (as the project rule allows)',
  args: [
    { name: 'to', type: 'string', positional: true, required: true, description: '@login of the deputy' },
    { name: 'hours', type: 'number', description: 'for how long (default 6, at most 72)' },
  ],
  run({ to, hours = 6 } = {}, deps = {}) {
    const loaded = deps.config ? { config: deps.config, root: '.', path: 'deps' } : loadConfig();
    const outside = requireProject(loaded);
    if (outside) return outside;
    const { root } = loaded;
    const rule = captainRuleFor(root, loaded.config, deps);
    const refused = captainRuleProblem(rule);
    if (refused) return refused;
    const config = withCaptainRule(loaded.config, rule);
    const login = deps.login !== undefined ? deps.login : myLogin();
    if (!config.captain) return fail('no_captain', 'This project has no captain in crew.config.json', { retry: 'crew up sets it' });
    if (lc(login) !== lc(config.captain)) return notTheCaptain(root, config, deps, login, 'hand over the captain role');
    const target = String(to).replace(/^@/, '');
    const problem = handoffProblem(target, config, { members: deps.members ?? (handoverPolicy(config).mode === 'team' ? members(root) : []) });
    if (problem) return fail('handoff_not_allowed', `Cannot hand the captain role to @${target}: ${problem}`, { retry: 'crew captain (shows the rule)', stop_when: 'the rule does not allow it: the repo owner changes it with crew captain policy' });
    const h = Math.min(Math.max(Number(hours) || 6, 1), 72);
    const until = new Date((deps.now ?? Date.now()) + h * 3_600_000).toISOString();
    const call = deps.gh ?? gh;
    let number = (deps.issue !== undefined ? deps.issue : captainIssue(root))?.number;
    if (!number) {
      const r = call(['issue', 'create', '--title', CAPTAIN_TITLE, '--label', CAPTAIN_LABEL, '--body', 'Who acts as captain: `crew captain handoff` / `crew captain back` comment here. Only the captain\'s own comments count.'], { cwd: root, allowFail: true });
      number = Number(/\/issues\/(\d+)/.exec(r.stdout ?? '')?.[1]);
      if (r.code !== 0 || !number) return fail('gh_failed', 'Could not create the captain log issue', { cause_hint: (r.stderr || r.stdout || '').split('\n')[0], retry: 'crew labels sync (the crew:captain label may be missing), then again' });
    }
    const c = call(['issue', 'comment', String(number), '--body', `${handoffMarker({ to: target, until })}\n👑 @${target} acts as captain until ${until} (handed over by @${login}).`], { cwd: root, allowFail: true });
    if (c.code !== 0) return fail('gh_failed', 'Could not record the handover', { cause_hint: (c.stderr || c.stdout || '').split('\n')[0], retry: 'crew captain handoff again' });
    return ok(`@${target} acts as captain until ${until}`, {
      artifacts: { to: target, until, log: number },
      next_actions: [`tell @${target}: you act as captain until ${until} (kickoff, ideas, questions for a human)`, 'back earlier: crew captain back'],
    });
  },
};

const back = {
  name: 'captain back',
  summary: 'Captain: end a handover now',
  args: [],
  run(_ = {}, deps = {}) {
    const loaded = deps.config ? { config: deps.config, root: '.', path: 'deps' } : loadConfig();
    const outside = requireProject(loaded);
    if (outside) return outside;
    const { root } = loaded;
    const rule = captainRuleFor(root, loaded.config, deps);
    const refused = captainRuleProblem(rule);
    if (refused) return refused;
    const config = withCaptainRule(loaded.config, rule);
    const login = deps.login !== undefined ? deps.login : myLogin();
    if (lc(login) !== lc(config.captain)) return notTheCaptain(root, config, deps, login, 'end a handover');
    const number = (deps.issue !== undefined ? deps.issue : captainIssue(root))?.number;
    if (!number) return ok('No handover to end', { next_actions: ['crew captain'] });
    const c = (deps.gh ?? gh)(['issue', 'comment', String(number), '--body', `${handbackMarker()}\n👑 @${login} is back as captain.`], { cwd: root, allowFail: true });
    if (c.code !== 0) return fail('gh_failed', 'Could not record it', { cause_hint: (c.stderr || c.stdout || '').split('\n')[0], retry: 'crew captain back again' });
    return ok(`@${login} acts as captain again`, { next_actions: ['crew task next'] });
  },
};

/** The new captain_handover object from flags (pure). -> { value } or { error } */
export function policyFrom({ mode, deputies, fallback_hours } = {}, current = {}) {
  const cur = handoverPolicy({ captain_handover: current });
  const m = mode ?? cur.mode;
  if (!HANDOVER_MODES.includes(m)) return { error: `--mode must be one of ${HANDOVER_MODES.join(', ')}` };
  const list = deputies !== undefined ? String(deputies).split(',').map((d) => d.trim().replace(/^@/, '')).filter(Boolean) : cur.deputies;
  if (list.some((d) => !/^[A-Za-z\d](?:[A-Za-z\d]|-(?=[A-Za-z\d])){0,38}$/.test(d))) return { error: '--deputies: GitHub logins, comma-separated' };
  const fh = fallback_hours !== undefined ? Number(fallback_hours) : cur.fallback_hours;
  if (!Number.isFinite(fh) || fh < 0 || fh > 168) return { error: '--fallback_hours: 0 (off) to 168' };
  if (fh > 0 && !list.length) return { error: 'automatic fallback needs at least one deputy (--deputies)' };
  if (m === 'deputies' && !list.length) return { error: 'mode deputies needs at least one deputy (--deputies)' };
  return { value: { mode: m, deputies: list, fallback_hours: m === 'off' ? 0 : fh } };
}

/** The project, its root and main's captain rule, for set and policy. deps.root: the project folder (tests). */
function loadForChange(deps) {
  const loaded = deps.config ? { config: deps.config, root: deps.root ?? '.', path: 'deps' } : loadConfig(deps.root);
  const outside = requireProject(loaded);
  if (outside) return { error: outside };
  // who may change it, and the rule the flags change, are main's: a stale or edited checkout is not the starting point
  const rule = captainRuleFor(loaded.root, loaded.config, deps);
  const refused = captainRuleProblem(rule);
  if (refused) return { error: refused };
  return { root: loaded.root, rule, config: withCaptainRule(loaded.config, rule) };
}

const APPLY_ARG = { name: 'apply', type: 'boolean', description: 'create the branch with the commit (without it: only show the plan); never writes to main, never pushes' };

const policy = {
  name: 'captain policy',
  summary: 'Captain or repo admin: change who the captain role may be handed to (off | deputies | team) and the automatic fallback, as a branch for a PR',
  args: [
    { name: 'mode', type: 'string', enum: HANDOVER_MODES, description: 'off: nobody; deputies: listed people; team: anyone with write access' },
    { name: 'deputies', type: 'string', description: 'GitHub logins, comma-separated (the first one is the automatic fallback)' },
    { name: 'fallback_hours', type: 'number', description: 'hours of captain silence before the first deputy acts (0 = never)' },
    APPLY_ARG,
  ],
  run(opts = {}, deps = {}) {
    const l = loadForChange(deps);
    if (l.error) return l.error;
    const { root, rule, config } = l;
    const login = deps.login !== undefined ? deps.login : myLogin();
    // a project with no captain: anyone may set the rule, as before
    const refused = changerProblem(root, config, deps, login, 'change the handover rule', { anyone: true });
    if (refused) return refused;
    const p = policyFrom(opts, config.captain_handover);
    if (p.error) return fail('bad_input', p.error, { retry: 'crew captain policy --mode deputies --deputies alice,bob --fallback_hours 3' });
    const next = { ...config, captain_handover: p.value };
    const flags = [`--mode ${p.value.mode}`, ...(p.value.deputies.length ? [`--deputies ${p.value.deputies.join(',')}`] : []), `--fallback_hours ${p.value.fallback_hours}`].join(' ');
    const r = proposeConfigChange(root, rule, {
      branch: `crew/captain-policy-${p.value.mode}`, title: `chore: captain handover rule: ${p.value.mode}`, fields: { captain_handover: p.value },
      apply: !!opts.apply, command: `crew captain policy ${flags}`, by: login, git: deps.git ?? realGit,
      artifacts: { captain_handover: p.value, rule: explainPolicy(next) },
    });
    if (r.status === 'error') return r;
    return { ...r, next_actions: [...r.next_actions, ...explainPolicy(next).map((x) => `explain to the team once it is merged: ${x}`)] };
  },
};

const set = {
  name: 'captain set',
  summary: 'Captain or repo admin: change the captain in crew.config.json, as a branch for a PR a human merges (never on main)',
  agent: false,
  args: [
    { name: 'to', type: 'string', positional: true, required: true, description: '@login of the new captain' },
    { name: 'keep_old', type: 'boolean', description: 'list the old captain as a deputy (captain_handover.deputies)' },
    APPLY_ARG,
  ],
  run({ to, keep_old = false, apply = false } = {}, deps = {}) {
    const l = loadForChange(deps);
    if (l.error) return l.error;
    const { root, rule, config } = l;
    const login = deps.login !== undefined ? deps.login : myLogin();
    const refused = changerProblem(root, config, deps, login, 'change the captain');
    if (refused) return refused;
    const target = String(to ?? '').trim().replace(/^@/, '');
    if (!LOGIN_RE.test(target)) return fail('bad_input', `"${String(to ?? '')}" is not a GitHub login`, { retry: 'crew captain set @login (letters, digits and single hyphens, at most 39)' });
    if (config.captain && lc(target) === lc(config.captain)) return fail('bad_input', `@${target} is the captain already`, { retry: 'crew captain' });
    const cur = handoverPolicy(config);
    const deputies = cur.deputies.filter((d) => lc(d) !== lc(target));
    if (keep_old && config.captain && !deputies.some((d) => lc(d) === lc(config.captain))) deputies.push(config.captain);
    const changesHandover = keep_old || deputies.length !== cur.deputies.length;
    const p = policyFrom({ mode: cur.mode, deputies: deputies.join(','), fallback_hours: cur.fallback_hours }, config.captain_handover);
    if (p.error) {
      return fail('bad_input', `With @${target} as captain the handover rule would have no deputy left: ${p.error}`, {
        retry: `crew captain set @${target} --keep_old (the old captain becomes a deputy), or change the rule first with crew captain policy`,
      });
    }
    const fields = { captain: target, ...(changesHandover ? { captain_handover: p.value } : {}) };
    return proposeConfigChange(root, rule, {
      branch: `crew/captain-${target}`, title: `chore: make @${target} the captain`, fields, apply: !!apply,
      command: `crew captain set @${target}${keep_old ? ' --keep_old' : ''}`, by: login, git: deps.git ?? realGit,
      artifacts: { from: config.captain ?? null, to: target },
    });
  },
};

export default [status, handoff, back, policy, set];
