// crew guard --pr N [--report] — PR rules without manual approval (see src/core/guard.js).
// In CI it runs from the crew-guard workflow (pull_request_target / issue_comment): the guard config and code come
// from main, not from the PR branch, so a PR cannot weaken the check for itself.
// --report sets the crew-guard commit status on the PR head (a required check of main protection).
// An agent can run it without --report to understand why its PR is not merging.
import { ok, warn, fail } from '../core/output.js';
import { gh, ghJson, git, warm, dropWarm } from '../core/exec.js';
import { loadConfig } from '../core/config.js';
import { buildFiles } from './adapters.js';
import { evaluateGuard, reviewPolicy, needsHumanMerge, pinnedVersion, linkedIssue, taskOfBranch, taskMarkers, GUARD_CONTEXT, PENDING_DIR } from '../core/guard.js';

const prViewArgs = (pr) => ['pr', 'view', String(pr), '--json', 'number,body,headRefOid,headRefName,baseRefOid,labels,createdAt,comments,state,author,autoMergeRequest'];
export const prFilesArgs = (pr) => ['api', '--paginate', `repos/{owner}/{repo}/pulls/${pr}/files`, '--jq', '.[] | {filename, status, previous_filename, additions, deletions, changes, patch}'];
// login: the GitHub account of the commit's author (null when GitHub knows none); see #80 and reviewState
export const prCommitsArgs = (pr) => ['api', '--paginate', `repos/{owner}/{repo}/pulls/${pr}/commits`, '--jq', '.[] | {sha, message: .commit.message, parents, login: .author.login}'];
const issueViewArgs = (issue) => ['issue', 'view', String(issue), '--json', 'body,labels'];
const issueAuthorArgs = (issue) => ['api', `repos/{owner}/{repo}/issues/${issue}`, '--jq', '.author_association'];

const labelOf = (labels, prefix) => (labels ?? []).map((l) => l?.name ?? l).find((n) => typeof n === 'string' && n.startsWith(prefix))?.slice(prefix.length) ?? null;

/** The task of a PR (#80): what its description closes; for a PR made outside crew, the task of its branch. */
export const guardTask = (view) => linkedIssue(view?.body) ?? taskOfBranch(view?.headRefName);

/** The risk of a PR: the label crew pr open copied to it; a PR made outside crew has none, so the task's label (#80). */
export const prRisk = (prLabels, issueLabels) => labelOf(prLabels, 'risk:') ?? labelOf(issueLabels, 'risk:') ?? 'med';

/**
 * What crew guard reads about a PR, as [{ cmd, args, cwd }] (#64): the PR, its files and its commits need only the PR
 * number, so they are asked at the same time. The same live reads as before, each answer used once; nothing is kept
 * between runs.
 */
export const guardReads = (pr, root) => [prViewArgs(pr), prFilesArgs(pr), prCommitsArgs(pr)].map((args) => ({ cmd: 'gh', args, cwd: root }));
/** The two reads about the task a PR names: its text with labels, and who wrote it. */
export const guardIssueReads = (issue, root) => [issueViewArgs(issue), issueAuthorArgs(issue)].map((args) => ({ cmd: 'gh', args, cwd: root }));

/**
 * PR files from the GitHub API (with status and previous_filename; gh pr view does not return them), and the patch so
 * crew-guard can scan added lines for secrets (#18; GitHub leaves the patch out of very large files).
 */
export function prFiles(pr, cwd, fetch = gh) {
  const out = fetch(prFilesArgs(pr), { cwd }).stdout;
  return out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** PR commits without merge commits, including further API pages. PR code is not executed. */
/** Every commit of the PR as GitHub lists it, merge commits included: { sha, message, parents, login }. */
export function prCommitList(pr, cwd, fetch = gh) {
  return fetch(prCommitsArgs(pr), { cwd }).stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

/** The commits the Agent-trailer rule reads. list: the full list when the caller already has it (one read for both). */
export function prCommits(pr, cwd, fetch = gh, list = prCommitList(pr, cwd, fetch)) {
  // GitHub merge / Update branch commits need not have Agent; a regular commit titled Merge must.
  return list.filter((c) => (c.parents ?? []).length <= 1).map(({ sha, message, login }) => {
    // Git distinguishes a real trailer from an Agent: line in the subject or plain text.
    const trailers = git(['interpret-trailers', '--parse'], { cwd, input: message }).stdout;
    const agent = /^Agent:[ \t]*(\S[^\r\n]*)$/im.exec(trailers)?.[1]?.trim() ?? null;
    return { sha, agent, login: login ?? null };
  });
}

/** Files tests/pending/<T>/ in the base commit (the task with code must move them). */
function pendingInBase(baseSha, taskId, cwd) {
  if (!baseSha || !taskId) return [];
  const dir = `${PENDING_DIR}${taskId}/`;
  const r = gh(['api', `repos/{owner}/{repo}/git/trees/${baseSha}?recursive=1`, '--jq', '.tree[] | select(.type == "blob") | .path'], { cwd, allowFail: true });
  return r.code === 0 ? r.stdout.split('\n').filter((p) => p.startsWith(dir)) : [];
}

/**
 * The generated files the repo commits (.claude/settings.json: permissions and hooks), which crew-guard protects like
 * the rules they come from (#158). They come from the adapters, so core/ never names a host. A failure is an answer, not
 * a crash. If the list is incomplete, protect top-level dot paths except .github/, which has its own rules.
 */
export async function committedGenerated(root, config, build = buildFiles) {
  const fallback = /^\.(?!github\/)/;
  try {
    const { files, missing = [] } = await build(root, config);
    const committed = files.filter((f) => f.commit).map((f) => f.path);
    if (missing.length) return { files: committed, unread: `missing adapters for ${missing.join(', ')}`, fallback };
    return { files: committed, unread: null };
  } catch (e) {
    return { files: [], unread: String(e?.message ?? e).split('\n')[0] || 'adapter build failed', fallback };
  }
}

/** #225: who merges a PR that passed. "auto-merge" only when GitHub really has it enabled on the PR. */
function mergeNextAction({ risk, autoMergeRequest, config }) {
  if (autoMergeRequest) return 'auto-merge will merge the PR itself';
  if (needsHumanMerge(risk, reviewPolicy(config), config.solo)) return 'auto-merge is not enabled: the human merges';
  if (risk === 'high') return 'integrator merges first: gh pr merge <n> --merge --delete-branch';
  return 'auto-merge is not enabled: the PR waits for a merge: the human, or the agent `crew task next` hands kind: merge';
}

function runUrl() {
  const { GITHUB_SERVER_URL: s, GITHUB_REPOSITORY: r, GITHUB_RUN_ID: id } = process.env;
  return s && r && id ? `${s}/${r}/actions/runs/${id}` : undefined;
}

export default {
  name: 'guard',
  summary: 'Check a PR against the crew rules (protected files incl. generated host configs, acceptance tests, agent review); --report sets the crew-guard status',
  args: [
    { name: 'pr', type: 'number', required: true, description: 'PR number' },
    { name: 'report', type: 'boolean', description: 'write the crew-guard commit status (done by CI)' },
  ],
  // deps (tests): warm, the function that asks several reads at the same time
  async run({ pr, report = false }, deps = {}) {
    const { config, root } = loadConfig();
    const warmUp = deps.warm ?? warm;
    // #64: the guard waits for gh, so the reads that need only the PR number are asked at the same time; each reader
    // below finds its answer ready. Answers nobody took are dropped when the command ends.
    warmUp(guardReads(pr, root));
    try {
      const generated = await committedGenerated(root, config, deps.buildFiles);
      return decide({ pr, report, config, root, warmUp, generated });
    } finally {
      dropWarm();
    }
  },
};

function decide({ pr, report, config, root, warmUp, generated }) {
  const view = ghJson(prViewArgs(pr), { cwd: root });
  if (!view) return fail('pr_not_found', `PR #${pr} not found`, { retry: 'gh pr list', stop_when: 'PR is closed or belongs to another repo' });
  const files = prFiles(pr, root);
  const allCommits = prCommitList(pr, root);
  const commits = prCommits(pr, root, gh, allCommits);
  const issueNo = guardTask(view);
  if (issueNo) warmUp(guardIssueReads(issueNo, root));
  const issue = issueNo ? ghJson(issueViewArgs(issueNo), { cwd: root, allowFail: true }) : null;
  const risk = prRisk(view.labels, issue?.labels);
  const tm = taskMarkers(issue?.body ?? '');
  const pendingFiles = tm.testsIssue ? pendingInBase(view.baseRefOid, tm.taskId, root) : [];

  const res = evaluateGuard({
    pendingFiles,
    generated: generated.files,
    generatedUnread: generated.unread,
    generatedFallback: generated.fallback,
    files,
    commits,
    // #53: whose account each commit is from, merge commits included (a merge can carry a change of its own)
    commitAccounts: allCommits.map(({ sha, login }) => ({ sha, login: login ?? null })),
    body: view.body,
    headRef: view.headRefName ?? null,
    issueBody: issue?.body ?? '',
    issueRisk: labelOf(issue?.labels, 'risk:'),
    issueArea: labelOf(issue?.labels, 'area:'),
    // the task text may relax the acceptance rule only if a team member wrote the issue (templates label anyone's issue)
    issueTrusted: issueNo ? ['OWNER', 'MEMBER', 'COLLABORATOR'].includes((gh(issueAuthorArgs(issueNo), { cwd: root, allowFail: true }).stdout || '').trim()) : false,
    prLogin: view.author?.login ?? null,
    requiredVersion: pinnedVersion(process.env.CREW_HARNESS ?? ''),
    comments: view.comments ?? [],
    headSha: view.headRefOid,
    risk,
    createdAt: view.createdAt,
    config,
  });

  if (report) {
    const args = ['api', '-X', 'POST', `repos/{owner}/{repo}/statuses/${view.headRefOid}`, '-f', `state=${res.state}`, '-f', `context=${GUARD_CONTEXT}`, '-f', `description=${res.description}`];
    const url = runUrl();
    if (url) args.push('-f', `target_url=${url}`);
    gh(args, { cwd: root });
  }

  const artifacts = { pr, sha: view.headRefOid, state: res.state, risk, problems: res.problems, review: res.review, author: res.author, issue: res.issue, reported: report, advisories: res.advisories, test_change_exception: res.test_change_exception, allowed_test_reductions: res.allowed_test_reductions };
  const advisoryActions = res.advisories.map(a => a.message);
  const exceptionNote = res.test_change_exception ? `; no test change: ${res.test_change_exception}` : '';
  if (res.state === 'failure') {
    return fail('guard_failed', `PR #${pr}: ${res.problems.map((p) => p.message).join('; ')}`, {
      cause_hint: res.problems[0].message,
      retry: res.problems.some((p) => p.rule === 'changes_requested') ? 'apply the reviewer changes, crew commit, crew check, git push' : 'remove the forbidden changes from the PR, crew commit, git push',
      stop_when: 'cannot be done without changing the rules or other people tests → crew task status <id> blocked --note "need a task that changes acceptance"',
      artifacts,
    });
  }
  if (res.state === 'pending') {
    return warn(`PR #${pr}: ${res.description}${exceptionNote}`, {
      artifacts,
      next_actions: [...advisoryActions, `reviewer: skill crew-review → crew pr review ${pr} --verdict approve|changes --note "..."`],
    });
  }
  return ok(`PR #${pr}: ${res.description}${exceptionNote}`, {
    status: res.advisories.length ? 'warning' : 'success',
    artifacts,
    next_actions: [...advisoryActions, mergeNextAction({ risk, autoMergeRequest: view.autoMergeRequest, config })],
  });
}
