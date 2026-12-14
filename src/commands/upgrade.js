// crew upgrade [--apply | --auto] — bring an existing project's crew files up to this version of agent-crew:
// AGENTS.md, roles, skills, GitHub workflows and templates, playbooks, generated agent configs, new config keys.
// Also migrates projects made by hackathon-harness (hk): hk.config.json, hk*.yml, hk-* skills, docs/tz*.md.
// Without a flag it only shows the plan. With --apply: branch crew/upgrade-<version>, one commit, a PR, all built in a
// temporary worktree made from origin's default branch, so the caller's checkout is never touched. --auto: one
// idempotent pass (open the PR; after a person merged it, move CREW_HARNESS), run by task next and tick.
// The PR changes protected files (AGENTS.md, .github/, agents/), so crew-guard rejects it by design:
// a human (admin) reviews and merges it. crew never merges it, never changes protection, never installs anything.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { ok, warn, fail } from '../core/output.js';
import { git, gh as ghReal, run } from '../core/exec.js';
import { HARNESS_ROOT, DEFAULT_CONFIG, isHarnessSource, harnessRepoRefusal } from '../core/config.js';
import { LOCAL_VERSION, NPM_PACKAGE, compareVersions, isPublished } from '../core/version.js';
import { pinnedVersion, readPinVar, pinUnreadableNote } from '../core/guard.js';
import { isoTime } from '../core/discovery.js';
import { buildFiles, needsWrite } from './adapters.js';
import { planSetup, applyPlan, guardPolicy, GUARD_POLICY_NAME, REPO_RE } from './github.js';

/** Files agent-crew owns in a product repo: [source in the package, destination in the repo]. */
export const OWNED = [
  ['templates/product/AGENTS.md', 'AGENTS.md'],
  ['templates/product/.github', '.github'],
  ['templates/product/docs/playbooks', 'docs/playbooks'],
  ['roles', 'agents/roles'],
  ['skills', 'agents/skills'],
];
const LEGACY_DELETE = ['.github/workflows/hk.yml', '.github/workflows/hk-guard.yml'];
/** Skills shipped by hackathon-harness; a project's own skills (even named hk-*) are never touched. */
const LEGACY_SKILLS = ['hk-kickoff', 'hk-review', 'hk-tz-analysis', 'hk-workflow'];
const LEGACY_RENAME = [['hk.config.json', 'crew.config.json'], ['docs/tz.md', 'docs/brief.md'], ['docs/tz-analysis.md', 'docs/brief-analysis.md']];

const walk = (abs, base = abs) => {
  if (!existsSync(abs)) return [];
  if (statSync(abs).isFile()) return [relative(base, abs).replace(/\\/g, '/')];
  return readdirSync(abs).flatMap((n) => walk(join(abs, n), base));
};
const norm = (s) => String(s ?? '').replace(/\r\n/g, '\n');

/** Package files to put into the repo: [{ path, content }]. */
export function ownedFiles(harnessRoot = HARNESS_ROOT) {
  const out = [];
  for (const [src, dest] of OWNED) {
    const abs = join(harnessRoot, src);
    if (statSync(abs).isFile()) out.push({ path: dest, content: readFileSync(abs, 'utf8') });
    else for (const f of walk(abs)) out.push({ path: `${dest}/${f}`, content: readFileSync(join(abs, f), 'utf8') });
  }
  return out;
}

/**
 * Config after upgrade: user values kept, only missing top-level keys added. Areas are never touched:
 * a project that removed an area (or narrowed its globs) meant it, and areas replace the defaults wholesale.
 */
export function mergeConfig(cfg = {}, defaults = DEFAULT_CONFIG) {
  const out = { ...cfg };
  const added = [];
  for (const [k, v] of Object.entries(defaults)) if (!(k in out)) { out[k] = v; added.push(k); }
  return { config: out, added };
}

/** .gitignore: the legacy local-files section header and .hk/ become their crew names. */
export function migrateGitignore(text = '') {
  return norm(text)
    .replace(/^# hk: (локальные файлы|local files)$/m, '# crew: local files')
    .replace(/^\.hk\/$/m, '.crew/');
}

/**
 * The plan (pure): repo = { exists(p), read(p), list(dir) }. → { ops, legacy, config_added }
 * op: { op: 'rename', from, path } | { op: 'delete', path } | { op: 'write', path, content, kind: 'create'|'update' }
 */
/**
 * #58: build_since for a project that says phase "build" and has none (pure): buildSince is the fact read from the
 * default branch's history (buildSinceFromHistory), null when history cannot tell. Never in discovery, never over an
 * existing value, never an unreadable time.
 */
export function addBuildSince(cfg = {}, buildSince = null) {
  if (cfg.phase !== 'build' || 'build_since' in cfg || isoTime(buildSince) === null) return { config: cfg, added: [] };
  return { config: { ...cfg, build_since: buildSince }, added: ['build_since'] };
}

/**
 * When the project left discovery, from the history of dir's HEAD (the default branch in the upgrade worktree): the
 * commit date of the first commit on the first-parent line whose crew.config.json parses to phase "build" after one
 * that parsed to "discovery". null when history cannot tell (no such change, a shallow clone that cuts it off, not a
 * repository): then nothing is added.
 */
export function buildSinceFromHistory(dir) {
  const log = git(['log', '--first-parent', '--reverse', '--format=%H %cI', '--', 'crew.config.json'], { cwd: dir, allowFail: true });
  if (log.code !== 0) return null;
  let wasDiscovery = false;
  for (const line of String(log.stdout ?? '').split('\n').map((l) => l.trim()).filter(Boolean)) {
    const [sha, date] = line.split(' ');
    const show = git(['show', `${sha}:crew.config.json`], { cwd: dir, allowFail: true });
    let phase = null;
    try { phase = show.code === 0 ? JSON.parse(show.stdout).phase : null; } catch { phase = null; }
    if (phase === 'discovery') wasDiscovery = true;
    else if (phase === 'build' && wasDiscovery) return isoTime(date) === null ? null : new Date(isoTime(date)).toISOString();
  }
  return null;
}

export function planUpgrade(repo, { files = ownedFiles(), defaults = DEFAULT_CONFIG, buildSince = null } = {}) {
  const ops = [];
  const legacy = repo.exists('hk.config.json') && !repo.exists('crew.config.json');
  const moved = new Map(); // destination path -> content (after legacy renames)
  for (const [from, to] of LEGACY_RENAME) {
    if (repo.exists(from) && !repo.exists(to)) { ops.push({ op: 'rename', from, path: to }); moved.set(to, repo.read(from)); }
  }
  for (const p of LEGACY_DELETE) if (repo.exists(p)) ops.push({ op: 'delete', path: p });
  for (const p of repo.list?.('agents/skills') ?? []) {
    if (LEGACY_SKILLS.some((s) => p.startsWith(`agents/skills/${s}/`))) ops.push({ op: 'delete', path: p });
  }
  for (const f of files) {
    const cur = repo.exists(f.path) ? repo.read(f.path) : null;
    if (cur === null) ops.push({ op: 'write', path: f.path, content: f.content, kind: 'create' });
    else if (norm(cur) !== norm(f.content)) ops.push({ op: 'write', path: f.path, content: f.content, kind: 'update' });
  }
  const cfgText = moved.get('crew.config.json') ?? (repo.exists('crew.config.json') ? repo.read('crew.config.json') : null);
  let config_added = [];
  if (cfgText !== null) {
    const merged = mergeConfig(JSON.parse(cfgText), defaults);
    const { config, added: since } = addBuildSince(merged.config, buildSince);
    const added = [...merged.added, ...since];
    config_added = added;
    if (added.length) ops.push({ op: 'write', path: 'crew.config.json', content: JSON.stringify(config, null, 2) + '\n', kind: 'update' });
  }
  if (repo.exists('.gitignore')) {
    const gi = repo.read('.gitignore');
    const next = migrateGitignore(gi);
    if (next !== norm(gi)) ops.push({ op: 'write', path: '.gitignore', content: next, kind: 'update' });
  }
  return { ops, legacy, config_added };
}

const summarize = (ops) => ops.map((o) => (o.op === 'rename' ? `rename ${o.from} -> ${o.path}` : `${o.op === 'delete' ? 'delete' : o.kind} ${o.path}`));

/**
 * Committed agent configs that crew adapters build would change now (a new hook, a skill's resource files): a new
 * crew can change only these, and then the package files alone would say "up to date" while the project lags.
 */
export async function staleGenerated(root, { build = buildFiles, stale = needsWrite } = {}) {
  const cfgPath = join(root, 'crew.config.json');
  if (!existsSync(cfgPath)) return [];
  const { files } = await build(root, JSON.parse(readFileSync(cfgPath, 'utf8')));
  return files.filter((f) => f.commit && stale(root, f)).map((f) => f.path);
}

const UPGRADE_PREFIX = 'crew/upgrade-';
const STATE_RANK = { OPEN: 0, MERGED: 1, CLOSED: 2 };

/**
 * What one unattended pass does (pure). Facts: local (installed crew), pinned (CREW_HARNESS version or null), published
 * (is local on npm: true, false, or anything else when npm could not tell; only true lets the pass act), newer
 * (an open or merged upgrade PR to a version newer than local, or null), pr (the PR with head crew/upgrade-<local> in
 * any state: null when there is none, undefined when GitHub could not tell), branchOnOrigin, differs (origin's default
 * branch differs from the installed package; undefined until checked), canSetVariable (false once the API refused).
 * → { action, notable, summary }; notable: the pass did something or a person is needed.
 * Actions: none | need_differs | open_pr | wait_merge | declined | branch_without_pr | merged_but_differs | set_pin | needs_admin.
 */
export function decideAuto({ local, pinned, published, newer = null, pr, branchOnOrigin = false, differs, canSetVariable } = {}) {
  const d = (action, notable, summary) => ({ action, notable, summary });
  const branch = `${UPGRADE_PREFIX}${local}`;
  const cmp = pinned ? compareVersions(pinned, local) : null;
  if (cmp === null) return d('none', false, 'the repo pins no crew version crew can read (CREW_HARNESS): nothing done unattended; crew upgrade --apply works by hand');
  if (cmp === 0) return d('none', false, `the repo already pins agent-crew ${local}, the installed version: nothing to do`);
  if (cmp > 0) return d('none', false, `the repo pins agent-crew ${pinned}, newer than the installed ${local}: nothing done; update this machine: npm i -g ${NPM_PACKAGE}@${pinned}`);
  // a tag pushed before its npm release is approved, or a local build: CI could not install it, so nothing unattended
  if (published === false) return d('none', false, `agent-crew ${local} is not published on npm (a tag whose release is not approved yet, or a local build): nothing done unattended, CI could not install it`);
  if (published !== true) return d('none', false, `npm could not tell whether agent-crew ${local} is published: nothing done this time`);
  if (newer) return d('none', false, `upgrade PR #${newer.number} to agent-crew ${newer.version} is ${String(newer.state).toLowerCase()}, newer than the installed ${local}: nothing done`);
  if (pr === undefined) return d('none', false, 'GitHub could not list the upgrade PRs or branches: nothing done this time');
  if (pr?.state === 'OPEN') return d('wait_merge', true, `upgrade PR #${pr.number} to agent-crew ${local} waits for a person to review and merge it${pr.url ? `: ${pr.url}` : ''}`);
  if (pr?.state === 'CLOSED') return d('declined', false, `upgrade PR #${pr.number} to agent-crew ${local} was closed without merging: a person declined this version, crew does not open it again`);
  if (!pr && branchOnOrigin) return d('branch_without_pr', true, `branch ${branch} is on origin without a PR: a person opens it (gh pr create --head ${branch}) or deletes the branch`);
  if (differs === undefined || differs === null) return d('need_differs', false, `compare origin's default branch with agent-crew ${local}`);
  if (differs) {
    return pr ? d('merged_but_differs', true, `upgrade PR #${pr.number} to agent-crew ${local} was merged, but the default branch still differs from the package: a person runs crew upgrade to see what`)
      : d('open_pr', true, `open the upgrade PR to agent-crew ${local}`);
  }
  if (canSetVariable === false) return d('needs_admin', true, `the default branch matches agent-crew ${local}, but CREW_HARNESS still pins ${pinned} and this account may not change it: a repo admin runs crew github setup --apply`);
  return d('set_pin', true, `set CREW_HARNESS to ${NPM_PACKAGE}@${local} (was ${pinned}): the default branch already matches it`);
}

/** A result that stops the upgrade (thrown inside the temporary worktree, so its cleanup still runs). */
class Stop extends Error {
  constructor(result) { super(result.summary); this.result = result; }
}

const readerAt = (root) => ({
  exists: (p) => existsSync(join(root, p)),
  read: (p) => readFileSync(join(root, p), 'utf8'),
  list: (p) => walk(join(root, p)).map((f) => `${p}/${f}`),
});

/**
 * The version the repo pins (CREW_HARNESS), or null when there is none. #128: a pin gh could not read (a cloud session's
 * proxy answers 403) is not "no pin": unreadable is the first line gh said, otherwise null.
 */
function readPin({ root, gh }) {
  const r = readPinVar(gh, { cwd: root });
  return { pinned: r.state === 'set' ? pinnedVersion(r.pin) : null, unreadable: r.state === 'unreadable' ? r.reason : null };
}

const FETCH_ARGS = ['fetch', '--quiet', 'origin'];
const DEFAULT_BRANCH_ARGS = ['repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'];

/**
 * What the comparison with the package (differsFromPackage) asks first, as [{ cmd, args, cwd }] (#64): the fetch and
 * the name of the default branch do not depend on each other, so a caller may fetch both at the same time (warm).
 */
export const compareReads = (root) => [{ cmd: 'git', args: FETCH_ARGS, cwd: root }, { cmd: 'gh', args: DEFAULT_BRANCH_ARGS, cwd: root }];

function defaultBranch({ root, gh }) {
  const r = gh(DEFAULT_BRANCH_ARGS, { cwd: root, allowFail: true });
  const name = r.code === 0 ? String(r.stdout ?? '').trim() : '';
  if (name) return name;
  const head = String(git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: root, allowFail: true }).stdout ?? '').trim();
  return head ? head.replace(/^origin\//, '') : 'main';
}

function prList({ root, gh }, args) {
  const r = gh(['pr', 'list', ...args], { cwd: root, allowFail: true });
  if (r.code !== 0) return null;
  try { const v = JSON.parse(r.stdout || '[]'); return Array.isArray(v) ? v : null; } catch { return null; }
}

/** What GitHub and origin say about the upgrade to ctx.local: { pr, branchOnOrigin, newer }; pr undefined = unknown. */
function upgradeFacts(ctx) {
  const branch = `${UPGRADE_PREFIX}${ctx.local}`;
  const ls = git(['ls-remote', '--heads', 'origin', branch], { cwd: ctx.root, allowFail: true });
  const exact = prList(ctx, ['--head', branch, '--state', 'all', '--json', 'number,state,url,headRefName']);
  if (ls.code !== 0 || exact === null) return { pr: undefined, branchOnOrigin: false, newer: null };
  const pr = exact.filter((p) => !p.headRefName || p.headRefName === branch)
    .sort((a, b) => (STATE_RANK[a.state] ?? 3) - (STATE_RANK[b.state] ?? 3) || b.number - a.number)[0] ?? null;
  const all = prList(ctx, ['--state', 'all', '--limit', '100', '--json', 'number,state,url,headRefName']) ?? [];
  const newer = all
    .filter((p) => String(p.headRefName ?? '').startsWith(UPGRADE_PREFIX) && ['OPEN', 'MERGED'].includes(p.state))
    .map((p) => ({ ...p, version: p.headRefName.slice(UPGRADE_PREFIX.length) }))
    .filter((p) => compareVersions(p.version, ctx.local) === 1)
    .sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
  return { pr, branchOnOrigin: String(ls.stdout ?? '').trim() !== '', newer };
}

/**
 * Run fn(worktree, markBranch) in a temporary worktree checked out (detached) at origin/<base>. Whatever happens, the
 * worktree, its folder and a branch fn marked as made here are removed; the caller's checkout is never touched.
 */
async function inTempWorktree(ctx, base, fn) {
  const parent = realpathSync.native(mkdtempSync(join(ctx.tmp, 'crew-upgrade-')));
  const wt = join(parent, 'wt');
  let made = null;
  try {
    const add = git(['worktree', 'add', '-q', '--detach', wt, `origin/${base}`], { cwd: ctx.root, allowFail: true });
    if (add.code !== 0) {
      throw new Stop(fail('worktree_failed', `Could not make a temporary worktree from origin/${base}`, {
        cause_hint: (add.stderr || add.stdout).split('\n')[0],
        retry: 'git fetch origin && git worktree prune, then crew upgrade --apply',
        stop_when: 'it fails the same way twice: report it with the output',
      }));
    }
    return await fn(wt, (b) => { made = b; });
  } finally {
    git(['worktree', 'remove', '--force', wt], { cwd: ctx.root, allowFail: true });
    try { rmSync(parent, { recursive: true, force: true }); } catch { /* a locked file: the OS cleans tmp */ }
    git(['worktree', 'prune'], { cwd: ctx.root, allowFail: true });
    if (made) git(['branch', '-D', made], { cwd: ctx.root, allowFail: true });
  }
}

/** The upgrade planned against a worktree: { plan, lines }; no lines = the worktree already matches the package. */
async function planIn(wt, build) {
  const plan = planUpgrade(readerAt(wt), { buildSince: buildSinceFromHistory(wt) });
  const regen = plan.ops.length ? [] : (await staleGenerated(wt, { build }).catch(() => [])).map((p) => `regenerate ${p}`);
  return { plan, lines: [...summarize(plan.ops), ...regen] };
}

const prBody = (local, plan, lines) => [
  `Upgrade to agent-crew ${local}${plan.legacy ? ' (migration from hackathon-harness / hk)' : ''}.`,
  '',
  'Changes:',
  ...lines.map((l) => `- ${l}`),
  '- regenerated agent configs (crew adapters build)',
  '',
  'This PR changes protected files (AGENTS.md, .github/, agents/), so crew-guard fails it on purpose: a human reviews and merges it. When the repo turned on review.captain_rule_changes and the captain\'s GitHub account opened it, crew-guard waits instead for an approval from another member\'s GitHub account.',
  'Check the diff of updated and deleted files: local customizations of AGENTS.md, workflows or roles are replaced by the package versions — re-apply the ones you need.',
  `After merging: the next \`crew upgrade --auto\` pass (crew task next and crew tick run it every few hours) moves \`CREW_HARNESS\` to \`${NPM_PACKAGE}@${local}\` when the account may, and in a public repository sets the Actions policy that lets crew-guard start; otherwise a repo admin runs \`crew github setup --apply\`.` +
    (plan.legacy ? ' Delete the old variable: `gh variable delete HK_HARNESS`.' : ''),
].join('\n');

/** In the worktree: branch, apply the plan, commit, push, open the PR. Throws Stop on a failure before the PR. */
async function commitAndOpen(ctx, base, wt, markBranch, { plan, lines }) {
  const branch = `${UPGRADE_PREFIX}${ctx.local}`;
  const sw = git(['switch', '-q', '-c', branch], { cwd: wt, allowFail: true });
  if (sw.code !== 0) {
    throw new Stop(fail('branch_exists', `A local branch ${branch} already exists`, {
      cause_hint: (sw.stderr || sw.stdout).split('\n')[0],
      retry: `git branch -D ${branch} (a leftover of an older crew upgrade), then crew upgrade --apply`,
      stop_when: 'the branch holds work someone wants: ask the human',
    }));
  }
  markBranch(branch);
  try {
    for (const o of plan.ops) {
      if (o.op === 'rename') git(['mv', o.from, o.path], { cwd: wt });
      else if (o.op === 'delete') rmSync(join(wt, o.path), { force: true });
    }
    for (const o of plan.ops.filter((x) => x.op === 'write')) {
      mkdirSync(dirname(join(wt, o.path)), { recursive: true });
      writeFileSync(join(wt, o.path), o.content);
    }
    // Generated agent configs from the new rules (same as crew adapters build), committed ones only.
    const config = JSON.parse(readFileSync(join(wt, 'crew.config.json'), 'utf8'));
    const { files } = await ctx.build(wt, config);
    for (const f of files.filter((x) => x.commit)) {
      mkdirSync(dirname(join(wt, f.path)), { recursive: true });
      writeFileSync(join(wt, f.path), f.content);
    }
    git(['add', '-A'], { cwd: wt });
    git(['commit', '-q', '-m', `chore: upgrade to agent-crew ${ctx.local}`, '-m', 'Agent: crew-upgrade'], { cwd: wt });
  } catch (e) {
    throw new Stop(fail('upgrade_failed', 'Upgrade stopped, nothing was committed or pushed; your checkout was not touched', {
      cause_hint: String(e?.message ?? e).split('\n')[0], retry: 'fix the cause, then crew upgrade --apply', stop_when: 'it fails the same way twice: report it with the output',
    }));
  }
  const push = git(['push', '-q', 'origin', branch], { cwd: wt, allowFail: true });
  if (push.code !== 0) {
    throw new Stop(fail('push_failed', `Could not push ${branch}; nothing was left behind, your checkout was not touched`, {
      cause_hint: (push.stderr || push.stdout).split('\n')[0], retry: 'check push access to origin, then crew upgrade --apply', stop_when: 'you have no push access: ask a repo admin',
    }));
  }
  const title = `chore: upgrade to agent-crew ${ctx.local}`;
  const pr = ctx.gh(['pr', 'create', '--base', base, '--head', branch, '--title', title, '--body', prBody(ctx.local, plan, lines)], { cwd: wt, allowFail: true });
  const url = pr.code === 0 ? String(pr.stdout ?? '').trim().split('\n').pop() : null;
  const number = Number(/\/pull\/(\d+)/.exec(url ?? '')?.[1]) || null;
  const artifacts = { branch, version: ctx.local, legacy: plan.legacy, changes: lines, created: !!url, pr: url ? { number, state: 'OPEN', url } : null };
  if (!url) {
    return warn(`Pushed ${branch}, but gh pr create failed: open the PR by hand`, {
      artifacts,
      next_actions: [`gh pr create --base ${base} --head ${branch} --title "${title}" (cause: ${(pr.stderr || pr.stdout || '').split('\n')[0]})`, 'human: review and merge it'],
    });
  }
  return ok(`Upgrade PR: ${url}`, {
    artifacts,
    next_actions: [
      'human: review and merge the PR (crew-guard rejects protected-file changes by design)',
      `after merge: crew upgrade --auto (crew task next and crew tick run it) moves CREW_HARNESS; without admin rights a repo admin runs crew github setup --apply${plan.legacy ? '; gh variable delete HK_HARNESS' : ''}`,
      `everyone: update the local crew (npm i -g ${NPM_PACKAGE}@${ctx.local}) and restart agent sessions`,
    ],
  });
}

/** CREW_HARNESS = <package>@<local>, with the request crew github setup --apply makes. → true when GitHub accepted it. */
/** The project's GitHub repository ("owner/name"), or null when gh cannot name it. */
function repoOf(ctx) {
  const repo = String(ctx.gh(['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { cwd: ctx.root, allowFail: true }).stdout ?? '').trim();
  return REPO_RE.test(repo) ? repo : null;
}

/** The (cmd, args, opts) runner crew github setup's helpers take, with gh going through the context's gh. */
const shOf = (ctx) => (cmd, args, o) => (cmd === 'gh' ? ctx.gh(args, o) : run(cmd, args, o));

function setPin(ctx, repo) {
  if (!repo) return false;
  const step = planSetup({ repo, harness: `${NPM_PACKAGE}@${ctx.local}` }).find((s) => s.id === 'variable:CREW_HARNESS');
  return applyPlan([step], ctx.root, shOf(ctx))[0]?.ok === true;
}

/**
 * #70: in a public repository crew-guard starts from pull_request_target only when an Actions policy allows it. Setup
 * creates that policy, but a project that follows the unattended upgrade never runs setup again, so the pass that
 * moves the pin sets the policy as well. → { state, told, warning }: told is added to the line when a policy was
 * created; warning only when a person has to act (policies of their own are theirs: crew doctor says if the guard starts).
 */
function ensureGuardPolicy(ctx, repo) {
  const policy = guardPolicy({ repo, root: ctx.root, sh: shOf(ctx) });
  const told = policy.state === 'created' ? `; Actions policy "${GUARD_POLICY_NAME}" created, so crew-guard starts on new PRs of this public repository` : '';
  const warning = ['unknown', 'unreadable', 'failed'].includes(policy.state) ? policy.warning : null;
  return { state: policy.state, told, warning };
}

function fetchOrigin(ctx) {
  const f = git(FETCH_ARGS, { cwd: ctx.root, allowFail: true });
  if (f.code === 0) return null;
  return fail('fetch_failed', 'Could not fetch origin: the upgrade is planned against origin\'s default branch', {
    cause_hint: (f.stderr || f.stdout).split('\n')[0], retry: 'git fetch origin, then crew upgrade --apply', stop_when: 'no network or no access to origin: try later',
  });
}

/**
 * Does origin's default branch differ from the crew files of the installed package? The comparison crew upgrade --auto
 * makes (a fetch, then the upgrade planned in a temporary worktree at origin/<default branch>, removed afterwards).
 * → true | false | null; null: it could not be compared (no origin, the fetch or the worktree failed, anything thrown).
 */
export async function differsFromPackage({ root, gh = ghReal, tmp = tmpdir(), build = buildFiles } = {}) {
  const ctx = { root, gh, tmp };
  try {
    if (fetchOrigin(ctx)) return null;
    const base = defaultBranch(ctx);
    return await inTempWorktree(ctx, base, async (wt) => (await planIn(wt, build)).lines.length > 0);
  } catch {
    return null;
  }
}

const prState = (pr) => String(pr.state ?? '').toLowerCase();

/** crew upgrade --apply: refuse a downgrade, report an existing PR or branch, otherwise open the PR. */
async function applyUpgrade(ctx) {
  const { pinned, unreadable } = readPin(ctx);
  const r = await applyUpgradeWith(ctx, pinned);
  // #128: the downgrade check was skipped; every answer that is not an error says so
  if (unreadable === null || r.status === 'error') return r;
  return { ...r, next_actions: [...r.next_actions, pinUnreadableNote(unreadable, 'the check that the installed crew is not older than the one the repo pins was skipped: if crew-guard says outdated_crew, update this machine first')] };
}

async function applyUpgradeWith(ctx, pinned) {
  if (pinned && compareVersions(pinned, ctx.local) === 1) {
    return fail('downgrade', `The repo pins agent-crew ${pinned}, newer than the installed ${ctx.local}: upgrading to ${ctx.local} would be a downgrade`, {
      cause_hint: 'the crew on this machine is older than the one the repo uses (CREW_HARNESS)',
      retry: `npm i -g ${NPM_PACKAGE}@${pinned}, then crew upgrade`,
      stop_when: 'always: crew never moves a project to an older crew',
    });
  }
  const fetched = fetchOrigin(ctx);
  if (fetched) return fetched;
  const base = defaultBranch(ctx);
  const branch = `${UPGRADE_PREFIX}${ctx.local}`;
  const facts = upgradeFacts(ctx);
  if (facts.pr === undefined) {
    return fail('github_unavailable', 'Could not check whether the upgrade PR or branch already exists', {
      cause_hint: 'gh pr list or git ls-remote failed', retry: 'gh auth status, then crew upgrade --apply', stop_when: 'GitHub is unreachable: try later',
    });
  }
  if (facts.newer) {
    return fail('downgrade', `Upgrade PR #${facts.newer.number} to agent-crew ${facts.newer.version} is ${prState(facts.newer)}: newer than the installed ${ctx.local}`, {
      cause_hint: 'the project is already moving to a newer crew than the one on this machine',
      retry: `npm i -g ${NPM_PACKAGE}@${facts.newer.version}, then crew upgrade`,
      stop_when: 'always: crew never moves a project to an older crew',
    });
  }
  const artifacts = { branch, version: ctx.local, created: false, pr: facts.pr };
  if (facts.pr?.state === 'CLOSED') {
    return warn(`Upgrade PR #${facts.pr.number} to agent-crew ${ctx.local} was closed without merging: a person declined this version, crew does not open it again`, {
      artifacts, next_actions: [`to reconsider: reopen ${facts.pr.url ?? `#${facts.pr.number}`} on GitHub`],
    });
  }
  if (facts.pr) {
    return ok(`Upgrade PR #${facts.pr.number} to agent-crew ${ctx.local} already exists (${prState(facts.pr)}): nothing created`, {
      artifacts,
      next_actions: facts.pr.state === 'OPEN' ? [`human: review and merge ${facts.pr.url ?? `#${facts.pr.number}`}`]
        : ['crew upgrade --auto moves CREW_HARNESS (or a repo admin runs crew github setup --apply)'],
    });
  }
  if (facts.branchOnOrigin) {
    return warn(`Branch ${branch} is already on origin without a PR: nothing created`, {
      artifacts, next_actions: [`gh pr create --base ${base} --head ${branch}`, `or delete it (git push origin --delete ${branch}) and run crew upgrade --apply again`],
    });
  }
  try {
    return await inTempWorktree(ctx, base, async (wt, markBranch) => {
      const planned = await planIn(wt, ctx.build);
      if (!planned.lines.length) {
        return ok(`Already up to date with agent-crew ${ctx.local}`, {
          artifacts: { version: ctx.local, created: false, pinned },
          next_actions: pinned && compareVersions(pinned, ctx.local) === -1 ? [`CREW_HARNESS still pins ${pinned}: crew upgrade --auto moves it (or a repo admin runs crew github setup --apply)`] : ['nothing to do'],
        });
      }
      return commitAndOpen(ctx, base, wt, markBranch, planned);
    });
  } catch (e) {
    if (e instanceof Stop) return e.result;
    throw e;
  }
}

/** crew upgrade --auto: gather the facts step by step (cheap ones first), let decideAuto choose, act. Never merges. */
async function autoUpgradePass(ctx) {
  const { pinned, unreadable } = readPin(ctx);
  const facts = { local: ctx.local, pinned };
  const report = (d, extra = {}, warning = null) => {
    const needsPerson = Boolean(warning) || ['needs_admin', 'branch_without_pr', 'merged_but_differs'].includes(d.action);
    return ok(`crew upgrade --auto: ${d.summary}`, {
      status: needsPerson ? 'warning' : 'success',
      artifacts: { action: d.action, notable: d.notable, version: ctx.local, pinned: facts.pinned, pr: facts.pr ?? null, ...extra },
      next_actions: needsPerson || d.action === 'wait_merge' ? [`tell the human: ${d.summary}`] : [],
    });
  };
  // #128: not "the repo pins nothing": nothing is known, so nothing is done (a person can run crew upgrade --apply by hand)
  if (unreadable !== null) return report({ action: 'none', notable: false, summary: `${pinUnreadableNote(unreadable, 'nothing was done unattended (no upgrade PR, no change to the pin)')}; crew upgrade --apply works by hand` });
  // the pin alone may settle it (not older than the installed crew, or unknown): then nothing touches git or GitHub
  let d = decideAuto({ ...facts, pr: null, published: true });
  if (d.action === 'none') return report(d);
  // then npm: a version that is not published must never reach the project's default branch or its pin
  facts.published = ctx.published();
  d = decideAuto({ ...facts, pr: null });
  if (d.action === 'none') return report(d);
  const fetched = fetchOrigin(ctx);
  if (fetched) return fetched;
  const base = defaultBranch(ctx);
  Object.assign(facts, upgradeFacts(ctx));
  d = decideAuto(facts);
  if (d.action !== 'need_differs') return report(d);
  let opened = null;
  try {
    opened = await inTempWorktree(ctx, base, async (wt, markBranch) => {
      const planned = await planIn(wt, ctx.build);
      facts.differs = planned.lines.length > 0;
      d = decideAuto(facts);
      return d.action === 'open_pr' ? commitAndOpen(ctx, base, wt, markBranch, planned) : null;
    });
  } catch (e) {
    if (e instanceof Stop) return e.result;
    throw e;
  }
  if (opened) {
    if (opened.status === 'error') return opened;
    facts.pr = opened.artifacts.pr;
    const summary = opened.artifacts.pr ? `opened upgrade PR #${opened.artifacts.pr.number} to agent-crew ${ctx.local}: a person reviews and merges it (${opened.artifacts.pr.url})` : opened.summary;
    return report({ ...d, summary }, { changes: opened.artifacts.changes });
  }
  if (d.action === 'set_pin') {
    const repo = repoOf(ctx);
    if (setPin(ctx, repo)) {
      const policy = ensureGuardPolicy(ctx, repo);
      const pinned = `CREW_HARNESS set to ${NPM_PACKAGE}@${ctx.local} (was ${facts.pinned}): CI now installs the version the default branch matches`;
      // crew task next shows only the summary, so what a person has to do about the policy is part of it
      return report({ ...d, summary: `${pinned}${policy.told}${policy.warning ? `. Not done: ${policy.warning}` : ''}` }, { policy: policy.state }, policy.warning);
    }
    d = decideAuto({ ...facts, canSetVariable: false });
  }
  return report(d);
}

export default {
  name: 'upgrade',
  summary: 'Update this project to the installed agent-crew: rules, skills, workflows, configs (and migrate from hk); --apply opens a PR from a temporary worktree; --auto is the unattended pass (open the PR, after the merge move CREW_HARNESS)',
  agent: false,
  args: [
    { name: 'apply', type: 'boolean', description: 'open the upgrade PR (built in a temporary worktree from origin\'s default branch; your checkout is not touched). Without a flag: only show the plan' },
    { name: 'auto', type: 'boolean', description: 'one idempotent unattended pass: open the PR when needed, report it while it waits, move CREW_HARNESS after a person merged it. Never merges; crew task next and crew tick run it every few hours' },
  ],
  // cwd and deps: for tests and for the automatic pass of task next / tick; not passed from the CLI.
  async run({ apply = false, auto = false, cwd } = {}, deps = {}) {
    const top = git(['rev-parse', '--show-toplevel'], { cwd, allowFail: true });
    if (top.code !== 0) return fail('not_a_repo', 'Run crew upgrade inside the project repo', { retry: 'cd <project> && crew upgrade' });
    const root = top.stdout.trim();
    if (isHarnessSource(root)) return harnessRepoRefusal('crew upgrade');
    if (!existsSync(join(root, 'crew.config.json')) && !existsSync(join(root, 'hk.config.json'))) {
      return fail('not_a_crew_project', 'No crew.config.json (or legacy hk.config.json) here', { retry: 'crew init <dir> for a new project' });
    }
    const ctx = { root, gh: deps.gh ?? ghReal, local: deps.local ?? LOCAL_VERSION, tmp: deps.tmp ?? tmpdir(), build: deps.buildFiles ?? buildFiles, published: deps.published ?? (() => isPublished(deps.local ?? LOCAL_VERSION)) };
    if (auto) return autoUpgradePass(ctx);
    if (apply) return applyUpgrade(ctx);
    const plan = planUpgrade(readerAt(root), { buildSince: buildSinceFromHistory(root) });
    const regen = plan.ops.length ? [] : (await staleGenerated(root).catch(() => [])).map((p) => `regenerate ${p}`);
    const lines = [...summarize(plan.ops), ...regen];
    return ok(lines.length ? `crew upgrade to ${ctx.local}: ${lines.length} changes (dry run)${plan.legacy ? ', migrating from hk' : ''}` : `Already up to date with agent-crew ${ctx.local}`, {
      artifacts: { version: ctx.local, legacy: plan.legacy, changes: lines, config_added: plan.config_added },
      next_actions: lines.length ? ['crew upgrade --apply (opens a PR built from origin\'s default branch; your checkout is not touched)'] : ['nothing to do'],
    });
  },
};
