import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CrewError } from './output.js';
import { runSupervised } from './proc.js';
import { ghViaRest } from './ghrest.js';
import { canonicalUrl, identityOf, sameRepo, scopeToCanonical, wantsCanonical } from './remote.js';

/** Use the REST layer for gh issue/pr/repo/label? In Claude Code cloud sessions (GraphQL is blocked there), or on request. */
export const restMode = (env = process.env) => env.CREW_GH_REST === '1' || (env.CLAUDE_CODE_REMOTE === 'true' && env.CREW_GH_REST !== '0');

/**
 * owner/name of the repo for REST paths. gh fills {owner}/{repo} from a github.com remote, but in a cloud session
 * origin may point at a git proxy (…/git/owner/name): its last two path parts are still the repo. GH_REPO wins.
 */
export function repoFromRemote(url = '', env = process.env) {
  if (env.GH_REPO && /^[\w.-]+\/[\w.-]+$/.test(env.GH_REPO)) return env.GH_REPO;
  const m = /([\w.-]+)[/:]([\w.-]+?)(?:\.git)?\/?$/.exec(String(url).trim());
  return m && !/^\d+$/.test(m[1]) ? `${m[1]}/${m[2]}` : null;
}

/** One of many REST reads that takes longer than this has hung: the others take under a second. */
const REST_TIMEOUT_MS = 30_000;

/** gh api through the real gh (REST only), for the REST layer: → { code, data, stderr }. many: several GETs at the same time. */
function restApi(cwd) {
  let repo;
  const resolveRepo = () => {
    if (repo !== undefined) return repo;
    const r = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8', shell: false, windowsHide: true });
    return (repo = r.status === 0 ? repoFromRemote(r.stdout) : null);
  };
  const argsOf = (method, rawPath) => {
    const own = rawPath.includes('{owner}/{repo}') ? resolveRepo() : null;
    const path = own ? rawPath.replace('{owner}/{repo}', own) : rawPath;
    return ['api', '-X', method, path, '-H', 'Accept: application/vnd.github+json'];
  };
  const answerOf = (r) => {
    let data = null;
    try { data = r.stdout ? JSON.parse(r.stdout) : null; } catch { data = null; }
    return { code: r.status ?? -1, data, stderr: (r.stderr || r.stdout || '').trim() };
  };
  const api = (method, rawPath, body) => {
    const args = argsOf(method, rawPath);
    if (body !== undefined) args.push('--input', '-');
    const r = spawnSync('gh', args, { cwd, input: body === undefined ? undefined : JSON.stringify(body), encoding: 'utf8', shell: false, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    if (r.error) return { code: -1, data: null, stderr: String(r.error.message) };
    return answerOf(r);
  };
  api.many = (paths) => runMany(paths.map((path) => ({ cmd: 'gh', args: argsOf('GET', path), cwd })), { timeoutMs: REST_TIMEOUT_MS })
    ?.map((r) => (r?.error || !r ? { code: -1, data: null, stderr: String(r?.error ?? 'no answer') } : answerOf(r))) ?? null;
  return api;
}

const identities = new Map();

/** What repoIdentity asks GitHub about `remote` (owner/name): the name GitHub calls the repo now. */
export const identityArgs = (remote) => ['repo', 'view', remote, '--json', 'nameWithOwner'];

/**
 * The repo as origin names it and as GitHub names it now (#43): { remote, canonical, url, stale, fix }. A transferred
 * or renamed repo keeps answering on the old name through a redirect, except label queries, which come back empty.
 * Asked once per process and folder. Fails soft: when git or GitHub cannot tell, canonical is null and stale is false
 * (unknown is never "moved"). run: the runner (tests pass one over a fake spawn).
 */
export function repoIdentity(cwd, { run: r = run, env = process.env } = {}) {
  const key = cwd ?? process.cwd();
  if (identities.has(key)) return identities.get(key);
  let id;
  try {
    const url = r('git', ['remote', 'get-url', 'origin'], { cwd, allowFail: true });
    const remote = url.code === 0 ? repoFromRemote(url.stdout, env) : null;
    let canonical = null;
    if (remote) {
      const v = r('gh', identityArgs(remote), { cwd, allowFail: true });
      try { canonical = v.code === 0 ? JSON.parse(v.stdout)?.nameWithOwner ?? null : null; } catch { canonical = null; }
      if (!/^[\w.-]+\/[\w.-]+$/.test(String(canonical ?? ''))) canonical = null;
    }
    const ghRepoEnv = !!(env.GH_REPO && remote === env.GH_REPO);
    id = identityOf({ remote, url: url.code === 0 ? url.stdout.trim() : null, canonical, ghRepoEnv });
  } catch {
    id = identityOf();
  }
  identities.set(key, id);
  return id;
}

/** Drop the cached identities and repairs (tests; a process that just changed the remote). */
export const forgetRepoIdentity = () => { identities.clear(); checks.clear(); };

const checks = new Map();

/**
 * Point origin at the canonical repo (#54): git remote set-url origin in the same URL form, only owner/name changes,
 * then read origin back. A push URL of its own that names the old repo is repaired the same way.
 * → { repaired: true, from, to, url, push_url?, push_failed? } or { repaired: false, reason }. Never throws.
 */
export function repairRemote(cwd, identity, { run: r = run } = {}) {
  if (!identity?.stale) return { repaired: false, reason: 'the remote is not stale' };
  if (String(identity.fix ?? '').startsWith('set GH_REPO=')) return { repaired: false, reason: 'GH_REPO names the old repo: an environment variable, not the clone' };
  const url = canonicalUrl(identity.url, identity.canonical);
  if (!url) return { repaired: false, reason: `the URL form of origin is not recognized: ${identity.url}` };
  try {
    const set = r('git', ['remote', 'set-url', 'origin', url], { cwd, allowFail: true });
    if (set.code !== 0) return { repaired: false, reason: `git remote set-url failed: ${(set.stderr || set.stdout || '').split('\n')[0]}` };
    const back = r('git', ['remote', 'get-url', 'origin'], { cwd, allowFail: true });
    const now = back.code === 0 ? repoFromRemote(back.stdout, {}) : null;
    if (!sameRepo(now, identity.canonical)) return { repaired: false, reason: `origin still names ${now ?? 'nothing readable'} after git remote set-url` };
    const done = { repaired: true, from: identity.remote, to: identity.canonical, url: back.stdout.trim() };
    // a separate push URL (remote.origin.pushurl) that names the old repo: the same repair, with --push
    const push = r('git', ['config', '--get', 'remote.origin.pushurl'], { cwd, allowFail: true });
    const pushUrl = push.code === 0 ? push.stdout.trim() : '';
    if (pushUrl && sameRepo(repoFromRemote(pushUrl, {}), identity.remote)) {
      const next = canonicalUrl(pushUrl, identity.canonical);
      const setPush = next ? r('git', ['remote', 'set-url', '--push', 'origin', next], { cwd, allowFail: true }) : null;
      const pushBack = setPush?.code === 0 ? r('git', ['config', '--get', 'remote.origin.pushurl'], { cwd, allowFail: true }) : null;
      if (pushBack?.code === 0 && sameRepo(repoFromRemote(pushBack.stdout, {}), identity.canonical)) done.push_url = pushBack.stdout.trim();
      else done.push_failed = `git remote set-url --push origin ${next ?? `<the push URL with ${identity.canonical}>`}`;
    }
    return done;
  } catch (e) {
    return { repaired: false, reason: String(e?.message ?? e) };
  }
}

/**
 * The repo identity, with a stale origin repaired once per process and folder (#54): → { identity, repaired }.
 * repaired: { from, to, url, push_url?, push_failed? } when crew pointed origin at the canonical name (identity is then
 * the fresh one), else null and identity as repoIdentity found it (stale or not).
 */
export function checkRemote(cwd, { run: r = run, env = process.env } = {}) {
  const key = cwd ?? process.cwd();
  if (checks.has(key)) return checks.get(key);
  const identity = repoIdentity(cwd, { run: r, env });
  let out = { identity, repaired: null };
  if (identity.stale) {
    const fix = repairRemote(cwd, identity, { run: r });
    if (fix.repaired) {
      const { repaired: _ok, ...repaired } = fix;
      const fresh = identityOf({ remote: identity.canonical, url: fix.url, canonical: identity.canonical });
      identities.set(key, fresh);
      out = { identity: fresh, repaired };
    }
  }
  checks.set(key, out);
  return out;
}

/**
 * The remote check of a command (#54). deps.repo: an identity given by a test (no repair is tried); deps.run: the runner
 * for git and gh (tests pass a fake); lookup: false when the command was given its data and must not look.
 */
export function remoteCheck(root, deps = {}, lookup = true) {
  if (deps.repo !== undefined) return { identity: deps.repo, repaired: null };
  if (deps.run) return checkRemote(root, { run: deps.run, ...(deps.env ? { env: deps.env } : {}) });
  return lookup ? checkRemote(root) : { identity: null, repaired: null };
}

const RUN_MANY = fileURLToPath(new URL('./run-many.js', import.meta.url));

/**
 * Run several commands at the same time, without a shell: one helper process (run-many.js) starts them all and hands
 * every answer back, so the callers stay synchronous. calls: [{ cmd, args, cwd }]. → [{ status, stdout, stderr } or
 * { error }] in the same order, or null when the helper itself failed (never a list of empty answers).
 * timeoutMs: a command that takes longer is stopped and answers { error }; 0 lets each take the time it needs.
 */
export function runMany(calls = [], { node = process.execPath, spawn = spawnSync, timeoutMs = 0 } = {}) {
  if (!calls.length) return [];
  const r = spawn(node, [RUN_MANY, String(timeoutMs)], {
    input: JSON.stringify(calls.map(({ cmd, args, cwd }) => ({ cmd, args, cwd }))),
    encoding: 'utf8', shell: false, windowsHide: true, maxBuffer: 256 * 1024 * 1024,
  });
  if (r.error || r.status !== 0) return null;
  try {
    const out = JSON.parse(r.stdout);
    return Array.isArray(out) && out.length === calls.length ? out : null;
  } catch {
    return null;
  }
}

/** Answers fetched in advance by warm(), per command line and folder; run() takes each one once. */
const warmed = new Map();
/** An answer nobody took within this time is dropped: a long-lived process (the MCP server) must not read old state. */
export const WARM_TTL_MS = 60_000;
const warmKey = (cmd, args, cwd) => JSON.stringify([cmd, args, resolve(cwd ?? process.cwd())]);

/**
 * Fetch the answers of independent read-only commands at the same time (#64): crew waits for gh, and eight reads
 * one after another take the sum of their times. Each answer is kept for the next run() of exactly that command in
 * that folder and used once; a command nobody warmed, a second read, or a call with input runs as before. Nothing is
 * kept when the helper fails or a command could not start: the live run then reports it the usual way.
 * calls: [{ cmd, args, cwd }]. → how many answers were kept.
 */
export function warm(calls = [], { many = runMany, now = Date.now() } = {}) {
  const todo = [];
  const seen = new Set();
  for (const c of calls) {
    if (!c || typeof c.cmd !== 'string' || !Array.isArray(c.args)) continue;
    if (c.cmd === 'gh' && c.args[0] !== 'api' && restMode()) continue; // run() answers that one over REST
    let args;
    try { args = c.cmd === 'gh' && wantsCanonical(c.args) ? scopeToCanonical(c.args, repoIdentity(c.cwd)) : c.args; } catch { continue; }
    const key = warmKey(c.cmd, args, c.cwd);
    if (seen.has(key)) continue;
    seen.add(key);
    todo.push({ cmd: c.cmd, args, cwd: c.cwd, key });
  }
  if (!todo.length) return 0;
  let results;
  try { results = many(todo.map(({ cmd, args, cwd }) => ({ cmd, args, cwd }))); } catch { results = null; }
  if (!Array.isArray(results)) return 0;
  let kept = 0;
  todo.forEach(({ key }, i) => {
    const r = results[i];
    if (!r || r.error || typeof r.status !== 'number') return;
    if (!warmed.has(key)) warmed.set(key, []);
    warmed.get(key).push({ at: now, res: { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') } });
    kept++;
  });
  return kept;
}

/** Forget every answer fetched in advance (the end of a command; tests). */
export const dropWarm = () => warmed.clear();

function takeWarm(cmd, args, cwd, now = Date.now()) {
  const key = warmKey(cmd, args, cwd);
  const queue = warmed.get(key);
  if (!queue) return null;
  const hit = queue.shift();
  if (!queue.length) warmed.delete(key);
  return hit && now - hit.at <= WARM_TTL_MS ? hit.res : null;
}

/**
 * The command as an error summary names it (#94): a text argument (a newline, or longer than 60 characters, such as a
 * comment or PR body) shows as <N chars>, a key=value one keeps its key; the whole label stops at 160 characters.
 */
export function commandLabel(cmd, args = []) {
  const short = (a) => {
    const s = String(a);
    if (!s.includes('\n') && s.length <= 60) return s;
    const key = /^[\w.[\]-]{1,30}=/.exec(s)?.[0] ?? '';
    return `${key}<${s.length - key.length} chars>`;
  };
  const chars = Array.from([cmd, ...args.map(short)].join(' '));
  return chars.length > 160 ? `${chars.slice(0, 159).join('')}…` : chars.join('');
}

/**
 * A gh or git failure that is the network or GitHub's front door, not the command (#94): running it again later can
 * work. Other tools (npm, hooks, scripts) never count: their "timed out" is their own.
 */
export const networkFailure = (stderr = '', cmd = 'gh') =>
  (cmd === 'gh' || cmd === 'git') &&
  /dial tcp|connectex|could not resolve host|no such host|error connecting to|forcibly closed|connection (?:reset|refused|timed out)|(?:operation|request) timed out|tls handshake timeout|i\/o timeout|failed to connect to|\bHTTP 50[234]\b|\b50[234] (?:bad gateway|service unavailable|gateway time-?out)/i.test(stderr);

/**
 * Run an external command without a shell (cross-platform, no injection).
 * spawn: the process runner (spawnSync; tests pass a fake). gh list queries go to the canonical repo name (#43).
 * An answer warm() fetched for exactly this command is used instead of a new process, once (#64).
 */
export function run(cmd, args = [], { cwd, allowFail = false, input, spawn = spawnSync } = {}) {
  if (cmd === 'gh' && wantsCanonical(args)) args = scopeToCanonical(args, repoIdentity(cwd, { run: (c, a, o) => run(c, a, { ...o, spawn }) }));
  // gh issue / gh pr where GraphQL is blocked: the same command over REST, the same JSON back
  const viaRest = cmd === 'gh' && args[0] !== 'api' && restMode() ? ghViaRest(args, { api: restApi(cwd), input }) : null;
  const ready = !viaRest && input === undefined ? takeWarm(cmd, args, cwd) : null;
  const res = viaRest ? { status: viaRest.code, stdout: viaRest.stdout, stderr: viaRest.stderr } : ready ?? spawn(cmd, args, {
    cwd,
    input,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) {
    if (allowFail) return { code: -1, stdout: '', stderr: String(res.error.message) };
    throw new CrewError('tool_missing', `failed to run ${cmd}`, {
      cause_hint: res.error.message,
      retry: 'crew doctor',
      stop_when: `${cmd} is not installed`,
    });
  }
  const out = { code: res.status ?? -1, stdout: res.stdout?.trim() ?? '', stderr: res.stderr?.trim() ?? '' };
  if (out.code !== 0 && !allowFail) {
    // git and gh both say this when crew is started outside the project folder (a common slip on Windows terminals).
    if (/not a git repository/i.test(out.stderr)) {
      throw new CrewError('not_a_repo', `crew must run inside the project folder (a git clone); here: ${cwd ?? process.cwd()}`, {
        cause_hint: out.stderr.split('\n')[0],
        retry: 'cd into the project folder (PowerShell: cd D:\\path\\to\\project, no /d; cmd: cd /d D:\\path\\to\\project), then run the command again',
        stop_when: 'you do not know where the project is: ask the human',
      });
    }
    // gh says this in a project that was created locally (crew init) but is not on GitHub yet.
    if (/no git remotes found|none of the git remotes configured for this repository point to a known GitHub host/i.test(out.stderr)) {
      throw new CrewError('no_remote', 'This project is not connected to a GitHub repo yet, and crew keeps its tasks and PRs there', {
        cause_hint: out.stderr.split('\n')[0],
        retry: 'connect it: crew up <folder> --repo <owner>/<name> (creates the GitHub repo and pushes), or git remote add origin https://github.com/<owner>/<name>.git',
        stop_when: 'which GitHub repo to use is a human decision: ask them',
      });
    }
    // Claude Code cloud sessions reach GitHub through a proxy that blocks GraphQL (gh issue / gh pr); only gh api (REST)
    // gets through. Say so instead of a bare 403, so the agent does not retry it or work around crew.
    const blocked = graphqlBlocked(cmd, args, out.stderr);
    if (blocked) throw blocked;
    // gh's own exit code for "not signed in", whatever the command
    if (cmd === 'gh' && out.code === 4) throw new CrewError('gh_auth', 'gh is not signed in to GitHub, and crew keeps its tasks and PRs there', authAdvice());
    const cause_hint = out.stderr.split('\n').slice(0, 5).join(' | ');
    throw new CrewError('command_failed', `${commandLabel(cmd, args)} exited with code ${out.code}`, networkFailure(out.stderr, cmd)
      ? {
          cause_hint,
          retry: 'the network or GitHub did not answer: wait a minute, check on GitHub that the last attempt did not already go through (a comment, issue or PR), then run the same crew command again',
          stop_when: 'it fails the same way 3 times in a row: tell the human GitHub is unreachable from here',
        }
      : { cause_hint, stop_when: 'the error repeats twice' });
  }
  return out;
}

/**
 * Run a config string (the user's check commands) through the shell.
 * timeout_s is how many seconds to wait; after that the process is killed (SIGKILL), timedOut: true.
 * Without a timeout a hung test or dev server blocks the agent forever.
 */
export function runShell(line, { cwd, timeout_s } = {}) {
  const timeoutMs = Number(timeout_s) > 0 ? Math.round(Number(timeout_s) * 1000) : undefined;
  // Via supervisor: on timeout the whole tree is killed (npm test, dev server), not just the shell.
  const r = runSupervised({ cmd: line, shell: true, cwd, timeoutMs });
  return { code: r.code, stdout: r.stdout ?? '', stderr: r.stderr || r.error || '', timedOut: !!r.timedOut };
}

/** Running inside a Claude Code cloud session (claude.ai/code)? */
export const cloudSession = (env = process.env) => env.CLAUDE_CODE_REMOTE === 'true';

/** What to do when gh is not signed in: a cloud session and a CI job cannot run gh auth login (#127, #266). */
export function authAdvice(env = process.env) {
  if (cloudSession(env)) {
    return {
      cause_hint: 'gh cannot reach GitHub from this cloud session: gh auth status and gh api user both fail',
      retry: "check the session's GitHub connection (the repository access of this cloud environment), then re-run crew doctor",
      stop_when: 'gh api user still fails after the connection is checked: stop and report; gh auth login does not help here',
    };
  }
  if (env.GITHUB_ACTIONS === 'true') {
    return { cause_hint: 'this step of the workflow has no token', retry: 'give the step env: { GH_TOKEN: "${{ github.token }}" }', stop_when: 'the step has GH_TOKEN and gh still answers this' };
  }
  return { cause_hint: 'gh is not authenticated', retry: 'gh auth login', stop_when: 'gh api user still fails after gh auth login: stop and report' };
}

/**
 * A gh failure that is the cloud session's GitHub proxy refusing GraphQL (gh issue / gh pr), not a crew or GitHub
 * problem. → a CrewError saying so, or null.
 */
export function graphqlBlocked(cmd, args = [], stderr = '', env = process.env) {
  if (cmd !== 'gh' || !cloudSession(env) || args[0] === 'api' || !/\b403\b|forbidden/i.test(stderr)) return null;
  return new CrewError('gh_graphql_blocked', `gh ${args.slice(0, 2).join(' ')} is blocked in this cloud session (GitHub GraphQL returns 403 here)`, {
    cause_hint: 'Claude Code on the web allows only REST calls (gh api) through its GitHub proxy; this crew command still uses gh issue / gh pr',
    retry: 'run this step on a machine with crew (crew up --join), or ask the human; do not bypass crew with plain git pushes',
    stop_when: 'immediately: tell the human that crew is not usable in this cloud session yet',
  });
}

export const git = (args, opts) => run('git', args, opts);

/**
 * The paths a git command lists (diff --name-only, ls-files), as they are on disk: → { code, paths }. Asked with -z:
 * without it git puts a non-ASCII name in quotes with octal codes, and no rule about paths matches it (#285).
 */
export function gitPaths([command, ...args], opts) {
  const r = git([command, '-z', ...args], opts);
  return { code: r.code, paths: r.stdout.split('\0').filter(Boolean) };
}

/** Current branch; also works in a new repo with no commits (unborn HEAD). */
export const currentBranch = (cwd) => git(['symbolic-ref', '--short', 'HEAD'], { cwd, allowFail: true }).stdout || 'HEAD';
export const gh = (args, opts) => run('gh', args, opts);
export const ghJson = (args, opts) => JSON.parse(gh(args, opts).stdout || 'null');
