// crew pr merge <n> — a human's "merge it" in one step (#139): merge exactly the checked commit, then finish the task
// (done, issue closed, its folder removed) and fast-forward the main folder. Human only (agent: false): over MCP an
// agent cannot merge. The merge is decided by GitHub's answer, never by gh's exit code alone: --delete-branch can fail
// after a merge that already happened. A step after the merge that fails is a warning naming the command to run by
// hand; it never undoes or hides the merge.
import { ok, fail, CrewError } from '../core/output.js';
import { gh, git } from '../core/exec.js';
import { loadConfig } from '../core/config.js';
import { linkedIssue, taskOfBranch } from '../core/guard.js';
import { labelValue } from '../core/issues.js';
import { CHECK_CONTEXT, CHECK_WORKFLOW, isOwnStatus } from '../core/localci.js';
import { isRunning, newestOf, timeOf } from '../core/check-times.js';
import taskCommands, { keptForPerson, mainRepoRoot } from './task.js';

const GREEN = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);
const RED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED', 'CANCELLED', 'STARTUP_FAILURE', 'STALE']);
const FIELDS = 'number,title,state,isDraft,mergeable,headRefOid,headRefName,baseRefName,body,labels,statusCheckRollup,mergeCommit';
const firstLine = (r) => String(r?.stderr || r?.stdout || '').trim().split('\n')[0];

/**
 * crew tick checks a PR while GitHub Actions are down and posts the result as a commit status (localci.js). Nothing
 * updates that status later, so a green `check` of the crew workflow that started after it takes its place.
 */
const replacedByActions = (c, rollup) => {
  const at = isOwnStatus(c) ? timeOf(c.startedAt) || timeOf(c.createdAt) : 0;
  return at > 0 && rollup.some((x) => x.name === CHECK_CONTEXT && x.workflowName === CHECK_WORKFLOW
    && String(x.conclusion).toUpperCase() === 'SUCCESS' && timeOf(x.startedAt) > at);
};

/** gh pr view does not give the text of a commit status: read it for `check`, which only its text shows to be crew's own. */
function withCheckText(rollup, sha, sh) {
  if (!rollup.some((c) => c.context === CHECK_CONTEXT && c.description === undefined)) return rollup;
  const r = sh(['api', `repos/{owner}/{repo}/commits/${sha}/statuses?per_page=100`]);
  let list = null;
  try { list = r.code === 0 ? JSON.parse(r.stdout) : null; } catch { /* not read: the status counts as it is */ }
  const newest = Array.isArray(list) ? list.find((s) => s.context === CHECK_CONTEXT) : null; // GitHub lists the newest first
  return newest ? rollup.map((c) => (c.context === CHECK_CONTEXT ? { ...c, description: newest.description ?? '' } : c)) : rollup;
}

/**
 * Checks of one commit (pure): the current result of each check, since a rerun leaves the old one beside the new one.
 * A check is a name within its workflow: two workflows may both have a job "build", and each has to pass (#284). A
 * commit status is a check of its own too, except one of crew tick that Actions have replaced. Two runs of a check
 * that overlapped are no rerun (newestOf): both have to pass. A skipped or neutral run replaces no result.
 * -> { ok, green, red, pending }. No checks at all is not ok: nothing was verified.
 */
export function checksVerdict(rollup = []) {
  const byCheck = new Map();
  for (const c of rollup ?? []) {
    if (replacedByActions(c, rollup)) continue;
    const name = c.name ?? c.context ?? '?';
    const workflow = c.workflowName || (c.name == null ? 'status' : '');
    const key = JSON.stringify([c.name == null, c.workflowName ?? '', name]);
    if (!byCheck.has(key)) byCheck.set(key, { name, workflow, runs: [] });
    byCheck.get(key).runs.push(c);
  }
  const checks = [...byCheck.values()];
  const result = (c) => String(c.conclusion || c.state || '').toUpperCase();
  const colour = (c) => (isRunning(c) ? 'pending' : GREEN.has(result(c)) ? 'green' : RED.has(result(c)) ? 'red' : 'pending');
  const out = { green: [], red: [], pending: [] };
  for (const { name, workflow, runs } of checks) {
    const ran = runs.filter((c) => !['SKIPPED', 'NEUTRAL'].includes(result(c)));
    const colours = newestOf(ran.length ? ran : runs).map(colour);
    const shared = workflow && checks.filter((x) => x.name === name).length > 1;
    out[['red', 'pending'].find((x) => colours.includes(x)) ?? 'green'].push(shared ? `${workflow} / ${name}` : name);
  }
  return { ok: checks.length > 0 && !out.red.length && !out.pending.length, ...out };
}

const byName = (name) => taskCommands.find((c) => c.name === name);

/** Run a crew command as a function: a thrown CrewError is its crew/v1 result. */
async function call(fn) {
  try {
    return await fn();
  } catch (e) {
    return e instanceof CrewError ? e.toResult() : fail('internal', e.message);
  }
}

export default {
  name: 'pr merge',
  summary: 'Human: merge a PR whose checks are green on its head, then mark its task done, close it, remove its folder and fast-forward main',
  agent: false,
  args: [
    { name: 'pr', type: 'number', positional: true, required: true, description: 'PR number' },
    { name: 'expected_head', type: 'string', description: 'the commit you checked (full or short SHA): refuse if the PR head moved since' },
    { name: 'dry_run', type: 'boolean', description: 'only show what would happen' },
  ],
  async run({ pr, expected_head, dry_run = false } = {}, deps = {}) {
    const root = deps.root ?? mainRepoRoot(loadConfig().root);
    const sh = deps.gh ?? ((args) => gh(args, { cwd: root, allowFail: true }));
    const sg = deps.git ?? ((args) => git(args, { cwd: root, allowFail: true }));
    const read = () => {
      const r = sh(['pr', 'view', String(pr), '--json', FIELDS]);
      if (r.code !== 0) return { error: firstLine(r) };
      try { return JSON.parse(r.stdout || 'null') ?? { error: 'empty answer' }; } catch { return { error: 'unreadable answer' }; }
    };

    const view = read();
    if (view.error) return fail('pr_unread', `Could not read PR #${pr}: ${view.error}`, { retry: `gh pr view ${pr}`, stop_when: 'the PR does not exist in this repository' });
    if (view.state !== 'OPEN') return fail('pr_not_open', `PR #${pr} is ${String(view.state).toLowerCase()}, not open`, { retry: 'gh pr list' });
    if (view.isDraft) return fail('pr_draft', `PR #${pr} is a draft`, { cause_hint: 'a draft was opened without a green crew check, so crew does not merge it', retry: `the author: crew check (green), then crew pr open without --draft (marks it ready); then crew pr merge ${pr}`, stop_when: 'the author cannot get a green crew check: stop and report in the issue' });
    if (String(view.mergeable).toUpperCase() === 'CONFLICTING') {
      return fail('conflict', `PR #${pr} conflicts with ${view.baseRefName}`, { cause_hint: 'the author resolves it: rebase or merge the base into the branch, then push', retry: `crew pr merge ${pr} after the fix is pushed and checked` });
    }
    const sha = view.headRefOid;
    if (expected_head && !sha.toLowerCase().startsWith(expected_head.toLowerCase())) {
      return fail('head_moved', `PR #${pr} head is ${sha}, not ${expected_head}: something was pushed after you checked it`, {
        retry: `look at the new commits (gh pr view ${pr} --json commits), then crew pr merge ${pr} --expected-head ${sha.slice(0, 7)}`,
      });
    }
    let rollup = view.statusCheckRollup ?? [];
    let checks = checksVerdict(rollup);
    if (!checks.ok) checks = checksVerdict(rollup = withCheckText(rollup, sha, sh));
    // #258: over REST the checks come in two reads; with one of them unanswered the rest may look all green
    if (view.checksUnread && !checks.red.length) {
      return fail('checks_unread', `Not merged: GitHub did not answer about all the checks of PR #${pr} at ${sha.slice(0, 7)}`, {
        cause_hint: 'a check that was not read may be red',
        retry: `crew pr merge ${pr} in a minute`,
        stop_when: 'it stays so: tell the human, who can see the checks on GitHub',
        artifacts: { pr, sha, ...checks },
      });
    }
    if (!checks.ok) {
      const why = checks.red.length ? `red: ${checks.red.join(', ')}` : checks.pending.length ? `still running: ${checks.pending.join(', ')}` : 'no checks reported';
      const own = rollup.find((c) => isOwnStatus(c) && !GREEN.has(String(c.state).toUpperCase()) && !replacedByActions(c, rollup));
      return fail('checks_not_green', `Not merged: the checks of PR #${pr} at ${sha.slice(0, 7)} are not all green (${why})`, {
        cause_hint: `crew merges only a commit every reported check passed on${own ? '; the status "check" comes from crew tick on a team machine, and nothing updates it once that run has ended' : ''}`,
        retry: own ? `push a commit: its checks start anew; when they are green, crew pr merge ${pr}` : checks.red.length ? `crew pr logs ${pr}` : checks.pending.length ? `gh pr checks ${pr} --watch, then crew pr merge ${pr}` : `gh pr checks ${pr}`,
        stop_when: 'the repository has no CI at all: merge by hand with gh pr merge, knowing nothing was checked',
        artifacts: { pr, sha, ...checks },
      });
    }
    const issue = linkedIssue(view.body) ?? taskOfBranch(view.headRefName);
    const risk = labelValue(view, 'risk') ?? null;
    const plan = { pr, sha, risk, issue, checks: checks.green };
    if (dry_run) {
      return ok(`Would merge PR #${pr} at ${sha.slice(0, 7)} (${risk ? `risk:${risk}, ` : ''}checks green: ${checks.green.join(', ')})${issue ? `, then finish task #${issue}` : ', no linked task'}`, { artifacts: plan, next_actions: [`crew pr merge ${pr} --expected-head ${sha.slice(0, 7)}`] });
    }

    const m = sh(['pr', 'merge', String(pr), '--merge', '--delete-branch', '--match-head-commit', sha]);
    const after = read();
    if (after.state !== 'MERGED') {
      return fail('merge_failed', `PR #${pr} was not merged: ${firstLine(m) || after.error || `state ${after.state}`}`, {
        cause_hint: 'GitHub refused it: branch protection, a required review, or a push since the checks',
        retry: `gh pr view ${pr} --json state,mergeStateStatus`,
        artifacts: plan,
      });
    }
    const notes = [];
    if (m.code !== 0) notes.push(`merged, but gh then said: ${firstLine(m)}. If the branch is still on GitHub: git push origin --delete ${view.headRefName}`);
    const res = { ...plan, merge_commit: after.mergeCommit?.oid ?? null, done: false, closed: false, cleaned: [], pulled: false };

    if (!issue) {
      notes.push('no linked task (no Closes #N, not a crew/<n>- branch): set its status by hand');
    } else {
      const status = await call(() => (deps.setDone ?? ((id) => byName('task status').run({ id, state: 'done', force: true, note: `merged in PR #${pr}` })))(issue));
      res.done = status.status !== 'error';
      if (!res.done) notes.push(`task #${issue} not marked done (${status.summary}): crew task status ${issue} done --force`);
      // GitHub closes a Closes #N issue on its own, but later; cleanup removes only closed tasks' folders
      const state = sh(['issue', 'view', String(issue), '--json', 'state']);
      const open = state.code === 0 && /"OPEN"/.test(state.stdout ?? '');
      const closed = open ? sh(['issue', 'close', String(issue), '--reason', 'completed']) : { code: state.code };
      res.closed = closed.code === 0;
      if (!res.closed) notes.push(`task #${issue} not closed (${firstLine(closed) || 'could not read it'}): gh issue close ${issue}`);
      const clean = await call(() => (deps.cleanup ?? (() => byName('task cleanup').run({ cwd: root })))());
      res.cleaned = clean.artifacts?.removed ?? [];
      if (clean.status === 'error') notes.push(`task folders not cleaned (${clean.summary}): crew task cleanup`);
      for (const k of clean.artifacts?.kept ?? []) if (/this is the current folder/.test(k)) notes.push(`not removed, you are standing in it: ${k.split(' — ')[0]}; cd out and run crew task cleanup`);
      for (const k of keptForPerson(clean.artifacts?.kept)) if (new RegExp(`[\\\\/-]${issue}$`).test(k.split(' — ')[0])) notes.push(`the task folder stays: ${k}`);
    }

    const branch = String(sg(['symbolic-ref', '--short', 'HEAD']).stdout ?? '').trim();
    if (branch !== view.baseRefName) notes.push(`the main folder is on ${branch || 'a detached HEAD'}, not ${view.baseRefName}: not pulled`);
    else if (String(sg(['status', '--porcelain']).stdout ?? '').trim()) notes.push(`the main folder has uncommitted changes: not pulled (git pull --ff-only when it is clean)`);
    else {
      const p = sg(['pull', '--ff-only']);
      res.pulled = p.code === 0;
      if (!res.pulled) notes.push(`git pull --ff-only failed: ${firstLine(p)}`);
    }

    const tail = [issue && res.done ? `task #${issue} done` : null, res.pulled ? `${view.baseRefName} updated` : null].filter(Boolean).join(', ');
    return ok(`Merged PR #${pr} at ${sha.slice(0, 7)}${res.merge_commit ? ` → ${res.merge_commit.slice(0, 7)}` : ''}${tail ? `; ${tail}` : ''}`, {
      status: notes.length ? 'warning' : 'success',
      artifacts: res,
      next_actions: notes.length ? notes : ['crew task next'],
    });
  },
};
