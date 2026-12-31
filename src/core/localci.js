// Local CI: when GitHub Actions do not run, `crew tick` runs the `check` job on this machine and posts its result as
// the `check` commit status. The job is the same as crew.yml's: a clean checkout of the PR head, crew.config.json from
// the base commit (an agent cannot go green by editing the check list), product dependencies, then crew check.
// Main protection counts such a status only after `crew github setup --local_checks --apply` (any source, not just
// GitHub Actions). Only same-repo PRs run: a fork's code never runs on a team member's machine.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ghJson, run, runShell } from './exec.js';
import { isRunning, newestOf, timeOf } from './check-times.js';

export const CHECK_CONTEXT = 'check';
/** The name of crew.yml: its job `check` is the run this one stands in for. */
export const CHECK_WORKFLOW = 'crew';

/** Is this commit status one that checkPr posted? Told by its text: whatever checkPr says has to match here. */
export const isOwnStatus = (s) => s?.context === CHECK_CONTEXT && /^(crew (tick|check)\b|dependencies: (\.|web|api): npm )/.test(s.description ?? '');

/** Longer than one local run can take: a `pending` status this old was left behind, e.g. the network dropped (#293). */
const LEFT_BEHIND_MS = 3 * 3600_000;
// npm's own error line only: a lifecycle script may fail the same way every time and must stay red
const NETWORK_ERROR = /^npm (?:error|ERR!) code (?:ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENETUNREACH|ERR_SOCKET_TIMEOUT|EIDLETIMEOUT)\b/m;

/** A status of crew tick that carries no verdict on the commit, so the check has to run again (#293). */
export function isLost(c, now = Date.now()) {
  if (!isOwnStatus(c)) return false;
  const state = String(c.state).toUpperCase();
  // a base without crew.config.json stays so for this head: running again would only repeat the message
  if (state === 'ERROR') return !/crew\.config\.json/.test(c.description);
  const posted = timeOf(c.startedAt) || timeOf(c.createdAt);
  return state === 'PENDING' && posted > 0 && now - posted > LEFT_BEHIND_MS;
}

/** `gh pr list` does not give the text of a commit status: ask for the newest `check` one. */
const readStatusText = (root) => (sha) => {
  const got = ghJson(['api', `repos/{owner}/{repo}/commits/${sha}/status?per_page=100`], { cwd: root, allowFail: true });
  return got?.statuses?.find((s) => s.context === CHECK_CONTEXT)?.description;
};

/**
 * Did GitHub fail this check run without running a step of its job? That is what it does while Actions are blocked by
 * billing (#286). Asked from GitHub, for a failed Actions job only; without a clear answer the failure counts as real.
 */
export function neverRan(c, { j = (args) => ghJson(args, { allowFail: true }) } = {}) {
  if (isRunning(c) || String(c.conclusion ?? '').toUpperCase() !== 'FAILURE') return false;
  const job = /\/actions\/runs\/\d+\/job\/(\d+)/.exec(c.detailsUrl ?? '')?.[1];
  if (!job) return false;
  let got = null;
  try { got = j(['api', `repos/{owner}/{repo}/actions/jobs/${job}`]); } catch { /* no answer */ }
  return got?.conclusion === 'failure' && Array.isArray(got.steps) && got.steps.length === 0;
}

/** Does this PR still need a local `check` run? Not a draft, not from a fork, and no check that ran on its head yet. */
export function needsLocalCheck(pr, { neverRan: idle = () => false, lost = isLost } = {}) {
  if (!pr || pr.isDraft || pr.isCrossRepository || !pr.headRefOid) return false;
  if (pr.checksUnread) return false; // #258: it may well have reported; the next run asks again
  const seen = (pr.statusCheckRollup ?? []).filter((c) => (c.name ?? c.context) === CHECK_CONTEXT);
  // the newest entry (a pending run here or on another machine, or a finished result) means it is taken care of, unless
  // it says nothing about the commit: a job GitHub never started (#286), or a run of crew tick that was cut short (#293)
  return newestOf(seen).every((c) => idle(c) || lost(c));
}

/** The setup steps crew.yml runs before crew check: npm dependencies in the root, web/ and api/. member(d): is d an npm workspace of the root? Then the root's install covers it, if npm installs the root. */
export function installSteps(dir, exists = existsSync, member = () => false) {
  const out = [];
  const npmRoot = !['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'].some((f) => exists(join(dir, f)));
  for (const d of ['.', 'web', 'api']) {
    if (d === '.' && !npmRoot) continue;
    if (exists(join(dir, d, 'package-lock.json'))) out.push({ cwd: d, run: 'npm ci --no-audit --no-fund' });
    else if (d === '.' && exists(join(dir, 'package.json'))) out.push({ cwd: d, run: 'npm install --no-package-lock --no-audit --no-fund' }); // a new lockfile would look like a change of the PR
    else if (npmRoot && exists(join(dir, d, 'package.json')) && exists(join(dir, 'package.json')) && member(d)) continue;
    else if (exists(join(dir, d, 'package.json'))) out.push({ cwd: d, run: 'npm install --no-audit --no-fund' });
  }
  return out;
}

const short = (s, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Post the `check` commit status with the caller's gh account. */
export const postStatus = (root) => (sha, state, description) => run('gh', [
  'api', '-X', 'POST', `repos/{owner}/{repo}/statuses/${sha}`,
  '-f', `state=${state}`, '-f', `context=${CHECK_CONTEXT}`, '-f', `description=${description}`,
], { cwd: root, allowFail: true });

/**
 * Run the check job for one PR in a throwaway worktree and post the status. → { pr, sha, state, description }
 * deps: git(args) → { code, stdout }, sh(line, opts), check({ cwd }) → crew envelope, post(sha, state, text), tmp() → dir.
 */
export function checkPr(pr, root, deps) {
  const git = deps.git ?? ((args) => run('git', args, { cwd: root, allowFail: true }));
  const sh = deps.sh ?? runShell;
  const post = deps.post ?? postStatus(root);
  const sha = pr.headRefOid;
  const dir = (deps.tmp ?? (() => mkdtempSync(join(tmpdir(), `crew-check-${pr.number}-`))))();
  const result = (state, description) => {
    post(sha, state, short(description));
    return { pr: pr.number, sha, state, description };
  };
  post(sha, 'pending', 'crew tick: running crew check on a team machine');
  let added = false;
  try {
    if (git(['fetch', '--quiet', 'origin', `pull/${pr.number}/head`]).code !== 0) return result('error', 'crew tick could not fetch the PR head');
    if (git(['worktree', 'add', '--detach', '--force', dir, sha]).code !== 0) return result('error', 'crew tick could not check out the PR head');
    added = true;
    // as in crew.yml: the check list comes from the base commit, so a PR cannot make itself green by editing it.
    // No base config means no rules to check against: an error, never the PR's own crew.config.json (#10).
    const base = pr.baseRefOid ? git(['show', `${pr.baseRefOid}:crew.config.json`]) : { code: 1 };
    if (base.code !== 0 || !base.stdout) return result('error', 'crew tick: the base commit has no crew.config.json, so this PR cannot be checked against the rules of main');
    writeFileSync(join(dir, 'crew.config.json'), base.stdout + '\n');
    for (const s of installSteps(dir, deps.exists, (d) => sh(`npm pkg get name -w ./${d}`, { cwd: dir, timeout_s: 60 }).code === 0)) {
      const r = sh(s.run, { cwd: join(dir, s.cwd), timeout_s: 900 });
      if (r.code !== 0) return result(NETWORK_ERROR.test(`${r.stderr}\n${r.stdout}`) ? 'error' : 'failure', `dependencies: ${s.cwd}: ${s.run} failed`);
    }
    let env;
    try { env = deps.check({ cwd: dir }, { base: pr.baseRefOid }); } catch (e) { env = { status: 'error', summary: String(e?.message ?? e) }; }
    if (env.status === 'error') return result('failure', `crew check: ${env.summary}`);
    // this machine is the CI: a step deferred for a missing tool, or a run that verified nothing, is not a pass (#10)
    const outcome = env.artifacts?.outcome;
    if (outcome && !['pass', 'not_applicable'].includes(outcome)) return result('failure', `crew check (${outcome}): ${env.summary}`);
    return result('success', `crew check: ${env.summary}`);
  } catch (e) {
    return result('error', `crew tick: ${String(e?.message ?? e).split('\n')[0]}`);
  } finally {
    if (added) git(['worktree', 'remove', '--force', dir]);
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* a locked file on Windows: git worktree prune clears it later */ }
    git(['worktree', 'prune']);
  }
}

/** Every open PR that needs it gets a local check run, one at a time. → { status, summary, runs } */
export async function localChecks({ root = process.cwd(), prs, deps = {} } = {}) {
  const check = deps.check ?? (await import('../commands/check.js')).default.run;
  const list = prs ?? JSON.parse(run('gh', ['pr', 'list', '--state', 'open', '--limit', '50', '--json', 'number,headRefOid,baseRefOid,isDraft,isCrossRepository,statusCheckRollup'], { cwd: root }).stdout || '[]');
  const idle = deps.neverRan ?? ((c) => neverRan(c, { j: (args) => ghJson(args, { cwd: root, allowFail: true }) }));
  const textOf = deps.statusText ?? readStatusText(root);
  const lost = (pr) => (c) => {
    if (c.context !== CHECK_CONTEXT || !['ERROR', 'PENDING'].includes(String(c.state).toUpperCase())) return false;
    return isLost({ ...c, description: c.description ?? textOf(pr.headRefOid) });
  };
  const todo = list.filter((pr) => needsLocalCheck(pr, { neverRan: idle, lost: lost(pr) }));
  const runs = todo.map((pr) => checkPr(pr, root, { ...deps, check }));
  const bad = runs.filter((r) => r.state !== 'success');
  return {
    status: bad.length ? 'warning' : 'success',
    summary: todo.length ? `checked ${todo.length} PR(s): ${runs.map((r) => `#${r.pr} ${r.state}`).join(', ')}` : 'no PR waits for a check',
    runs,
  };
}
