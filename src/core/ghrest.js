// gh issue / gh pr / gh repo / gh label over the REST API, for where GitHub GraphQL is not reachable (Claude Code
// cloud sessions: their GitHub proxy lets only `gh api` REST calls through). crew keeps calling `gh issue list ...`;
// exec.js routes the call here, and the answer has the same JSON shape `gh --json` gives (only the fields crew uses).
// api(method, path, body) → { code, data, stderr } is passed in, so this module has no I/O of its own and tests stub it.
// api.many(paths), when there, asks several GETs at the same time (#258): → the answers in the same order, or null.

import { newestOf } from './check-times.js';

const VALUE_FLAGS = new Set(['--state', '--label', '--limit', '--json', '--search', '--title', '--body', '--body-file', '--assignee',
  '--add-label', '--remove-label', '--add-assignee', '--remove-assignee', '--reason', '--comment', '--head', '--base', '--color',
  '--description', '-q', '--jq', '--match-head-commit', '-R', '--repo']);
const LIST_FLAGS = new Set(['--label', '--add-label', '--remove-label', '--add-assignee', '--remove-assignee', '--assignee']);

/** ['issue', 'list', '--label', 'a,b', '--json', 'x'] → { group, verb, target, flags: { '--label': ['a','b'], ... } } */
export function parseGhArgs(args) {
  const [group, verb, ...rest] = args;
  const flags = {};
  let target = null;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (VALUE_FLAGS.has(a)) {
      const v = rest[++i] ?? '';
      if (LIST_FLAGS.has(a)) (flags[a] ??= []).push(...String(v).split(',').map((s) => s.trim()).filter(Boolean));
      else flags[a] = v;
    } else if (a.startsWith('-')) flags[a] = true;
    else if (target === null) target = a;
  }
  return { group, verb, target, flags };
}

const up = (s) => (s == null ? null : String(s).toUpperCase());
const fieldsOf = (flags) => String(flags['--json'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const pick = (obj, fields) => (fields.length ? Object.fromEntries(fields.map((f) => [f, obj[f] ?? null])) : obj);
const numberOf = (target) => Number(/(\d+)\/?$/.exec(String(target ?? ''))?.[1]);

/** The subset of jq crew uses: '.a.b' paths. */
function jq(expr, value) {
  if (!/^(\.[A-Za-z_][\w]*)+$/.test(expr)) return { error: `jq expression not supported over REST: ${expr}` };
  let v = value;
  for (const k of expr.slice(1).split('.')) v = v?.[k];
  return { value: v };
}

function output(value, flags) {
  const expr = flags['-q'] ?? flags['--jq'];
  if (expr) {
    const r = jq(expr, value);
    if (r.error) return { code: 1, stdout: '', stderr: r.error };
    return { code: 0, stdout: typeof r.value === 'string' ? r.value : JSON.stringify(r.value ?? null), stderr: '' };
  }
  return { code: 0, stdout: JSON.stringify(value), stderr: '' };
}

const fail = (stderr) => ({ code: 1, stdout: '', stderr });

/**
 * Run one gh issue/pr/repo/label command over REST. → { code, stdout, stderr }, or null when the command is not one
 * this layer knows (the caller then runs the real gh).
 */
export function ghViaRest(args, { api, input } = {}) {
  const p = parseGhArgs(args);
  // -R owner/name (crew adds it for a moved or renamed repo, #43): every path addresses that repo, not the remote's
  const repo = p.flags['-R'] ?? p.flags['--repo'];
  const other = typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo) ? (path) => path.replace('{owner}/{repo}', repo) : null;
  const scoped = other ? (method, path, body) => api(method, other(path), body) : api;
  const many = api.many && other ? (paths) => api.many(paths.map(other)) : api.many;
  const ctx = new Ctx(scoped, many);
  const handler = HANDLERS[`${p.group} ${p.verb}`];
  if (!handler) return null;
  try {
    return handler(p, ctx, input);
  } catch (e) {
    return fail(String(e?.message ?? e));
  }
}

/** One page of a list endpoint: the same text for the call and for prefetch, which finds its answer by it. */
const pageOf = (path, page = 1) => `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`;
const PATHS = {
  pr: (n) => `repos/{owner}/{repo}/pulls/${n}`,
  commits: (n) => `repos/{owner}/{repo}/pulls/${n}/commits`,
  comments: (n) => `repos/{owner}/{repo}/issues/${n}/comments`,
  checkRuns: (sha) => `repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`,
  workflowRuns: (sha) => `repos/{owner}/{repo}/actions/runs?head_sha=${sha}&per_page=100`,
  // the latest status of each context: crew-guard posts again on every sweep, so the plain list grows long
  statuses: (sha) => `repos/{owner}/{repo}/commits/${sha}/status?per_page=100`,
};
/** Fewer reads than this: one after another is as fast as starting the helper. */
const PREFETCH_MIN = 3;

class Ctx {
  constructor(api, many) { this.live = api; this.many = many; this.cache = new Map(); this.ready = new Map(); this.unread = new Set(); }
  /**
   * Ask these GETs at the same time (#258). A list of 100 PRs needs up to four more reads for each, and one after
   * another they took minutes. The answers live as long as this one command. A failed answer is an answer too: asking
   * again one by one would bring the minutes back, for example after a rate limit. Only when the helper itself failed
   * does each read go its own way.
   */
  prefetch(paths) {
    const todo = [...new Set(paths)].filter((p) => !this.ready.has(p));
    if (!this.many || todo.length < PREFETCH_MIN) return;
    const got = this.many(todo);
    if (Array.isArray(got) && got.length === todo.length) todo.forEach((p, i) => this.ready.set(p, got[i]));
  }
  api(method, path, body) {
    return method === 'GET' && this.ready.has(path) ? this.ready.get(path) : this.live(method, path, body);
  }
  call(method, path, body) {
    const r = this.api(method, path, body);
    if (r.code !== 0) throw new Error((r.stderr || `gh api ${method} ${path} failed`).split('\n')[0]);
    return r.data;
  }
  tryCall(method, path, body) { return this.api(method, path, body); }
  once(key, fn) { if (!this.cache.has(key)) this.cache.set(key, fn()); return this.cache.get(key); }
  repo() { return this.once('repo', () => this.call('GET', 'repos/{owner}/{repo}')); }
  login() { return this.once('login', () => this.call('GET', 'user').login); }
  /** Every page of a list endpoint, up to limit items. */
  pages(path, limit = 1000, keep = () => true) {
    const out = [];
    for (let page = 1; out.length < limit && page <= 50; page++) {
      const batch = this.call('GET', pageOf(path, page));
      const items = Array.isArray(batch) ? batch : batch?.items ?? [];
      out.push(...items.filter(keep));
      if (items.length < 100) break;
    }
    return out.slice(0, limit);
  }
  comments(n) {
    return this.once(`comments ${n}`, () => this.pages(PATHS.comments(n)).map((c) => ({
      body: c.body ?? '', author: { login: c.user?.login ?? null }, authorAssociation: c.author_association ?? null, createdAt: c.created_at,
    })));
  }
  /** "a,b" or ['a'] with @me → logins */
  logins(list) { return (list ?? []).map((l) => (l === '@me' ? this.login() : l)); }
}

/* ---------- issues ---------- */

function issueShape(i, fields, ctx) {
  const all = {
    number: i.number,
    title: i.title,
    body: i.body ?? '',
    state: up(i.state),
    stateReason: up(i.state_reason),
    labels: (i.labels ?? []).map((l) => ({ name: typeof l === 'string' ? l : l.name })),
    assignees: (i.assignees ?? []).map((a) => ({ login: a.login })),
    author: { login: i.user?.login ?? null },
    createdAt: i.created_at,
    updatedAt: i.updated_at,
    closedAt: i.closed_at ?? null,
    url: i.html_url,
  };
  if (fields.includes('comments')) all.comments = ctx.comments(i.number);
  return pick(all, fields);
}

const stateParam = (s) => (s === 'all' || s === 'closed' ? s : 'open');

function issueList(p, ctx) {
  const fields = fieldsOf(p.flags);
  const limit = Number(p.flags['--limit']) || 30;
  const state = p.flags['--state'] ?? 'open';
  if (p.flags['--search']) {
    const q = [`repo:${ctx.repo().full_name}`, 'is:issue', state === 'all' ? '' : `is:${state}`, ...(p.flags['--label'] ?? []).map((l) => `label:"${l}"`), p.flags['--search']].filter(Boolean).join(' ');
    return output(ctx.pages(`search/issues?q=${encodeURIComponent(q)}`, limit).map((i) => issueShape(i, fields, ctx)), p.flags);
  }
  const labels = (p.flags['--label'] ?? []).join(',');
  const path = `repos/{owner}/{repo}/issues?state=${stateParam(state)}${labels ? `&labels=${encodeURIComponent(labels)}` : ''}`;
  // the issues endpoint returns PRs too: gh issue list does not
  const items = ctx.pages(path, limit, (i) => !i.pull_request);
  if (fields.includes('comments')) ctx.prefetch(items.map((i) => pageOf(PATHS.comments(i.number))));
  return output(items.map((i) => issueShape(i, fields, ctx)), p.flags);
}

function issueView(p, ctx) {
  const i = ctx.call('GET', `repos/{owner}/{repo}/issues/${numberOf(p.target)}`);
  return output(issueShape(i, fieldsOf(p.flags), ctx), p.flags);
}

const bodyOf = (p, input) => (p.flags['--body-file'] === '-' ? input ?? '' : p.flags['--body'] ?? '');

function issueCreate(p, ctx, input) {
  const i = ctx.call('POST', 'repos/{owner}/{repo}/issues', {
    title: p.flags['--title'] ?? '',
    body: bodyOf(p, input),
    labels: p.flags['--label'] ?? [],
    assignees: ctx.logins(p.flags['--assignee']),
  });
  return { code: 0, stdout: i.html_url, stderr: '' };
}

function issueEdit(p, ctx, input) {
  const n = numberOf(p.target);
  const base = `repos/{owner}/{repo}/issues/${n}`;
  const patch = {};
  if (p.flags['--title'] !== undefined) patch.title = p.flags['--title'];
  if (p.flags['--body'] !== undefined || p.flags['--body-file'] !== undefined) patch.body = bodyOf(p, input);
  if (Object.keys(patch).length) ctx.call('PATCH', base, patch);
  if (p.flags['--add-label']?.length) ctx.call('POST', `${base}/labels`, { labels: p.flags['--add-label'] });
  for (const l of p.flags['--remove-label'] ?? []) {
    const r = ctx.tryCall('DELETE', `${base}/labels/${encodeURIComponent(l)}`);
    if (r.code !== 0 && !/404|not found/i.test(r.stderr ?? '')) throw new Error(r.stderr);
  }
  if (p.flags['--add-assignee']?.length) ctx.call('POST', `${base}/assignees`, { assignees: ctx.logins(p.flags['--add-assignee']) });
  if (p.flags['--remove-assignee']?.length) ctx.call('DELETE', `${base}/assignees`, { assignees: ctx.logins(p.flags['--remove-assignee']) });
  return { code: 0, stdout: `https://github.com/${ctx.repo().full_name}/issues/${n}`, stderr: '' };
}

function comment(p, ctx, input) {
  const n = numberOf(p.target);
  const c = ctx.call('POST', `repos/{owner}/{repo}/issues/${n}/comments`, { body: bodyOf(p, input) });
  return { code: 0, stdout: c.html_url ?? '', stderr: '' };
}

function issueClose(p, ctx) {
  const n = numberOf(p.target);
  if (p.flags['--comment']) ctx.call('POST', `repos/{owner}/{repo}/issues/${n}/comments`, { body: p.flags['--comment'] });
  const reason = /not planned/i.test(String(p.flags['--reason'] ?? '')) ? 'not_planned' : 'completed';
  ctx.call('PATCH', `repos/{owner}/{repo}/issues/${n}`, { state: 'closed', state_reason: reason });
  return { code: 0, stdout: '', stderr: '' };
}

/** Pinning exists only in GraphQL: the issue stays unpinned, nothing else depends on it. */
const issuePin = () => ({ code: 0, stdout: '', stderr: 'pinning needs GitHub GraphQL: skipped here' });

/* ---------- pull requests ---------- */

const CHECK_PASSED = new Set(['success', 'neutral', 'skipped']);
/** The two checks a merge waits for (prChecks in queue.js). */
const GATES = new Set(['check', 'crew-guard']);

/** data[key] of every page (up to 1000 items) of an answer about a commit; ctx.unread when GitHub did not give it all. */
function allOf(ctx, sha, path, key) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const r = ctx.tryCall('GET', page === 1 ? path : `${path}&page=${page}`);
    const items = r.code === 0 ? r.data?.[key] : null;
    if (!Array.isArray(items)) break;
    out.push(...items);
    if (out.length >= (r.data.total_count ?? 0)) return out;
    if (!items.length) break;
  }
  ctx.unread.add(sha);
  return out;
}

/** The check runs and the latest commit statuses of one commit, as far as GitHub gave them (ctx.unread: not all). */
const checksOf = (ctx, sha) => ctx.once(`checks ${sha}`, () => ({
  runs: allOf(ctx, sha, PATHS.checkRuns(sha), 'check_runs'),
  statuses: allOf(ctx, sha, PATHS.statuses(sha), 'statuses'),
}));

const suiteOf = (c) => c.check_suite?.id;
/**
 * The runs whose workflow has to be asked: their name occurs in several check suites, or as a commit status too.
 * workflows 'gates' (the list of open PRs): only for the two checks a merge waits for, and only when a run or a status
 * of the name did not pass, as nothing else could be hidden; one more request per PR would bring the minutes of #258 back.
 */
function sharedRuns({ runs, statuses }, workflows) {
  if (!workflows) return [];
  const matters = (name) => workflows !== 'gates' || (GATES.has(name) && (runs.some((x) => x.name === name && x.conclusion && !CHECK_PASSED.has(x.conclusion))
    || statuses.some((s) => s.context === name && s.state !== 'success')));
  return runs.filter((c) => suiteOf(c) != null && matters(c.name) && (statuses.some((s) => s.context === c.name) || runs.some((x) => x.name === c.name && suiteOf(x) !== suiteOf(c))));
}

/**
 * Check runs do not say which workflow they belong to, and two workflows may both have a job "build" (#284). For the
 * runs of sharedRuns it is asked: → these runs, each with its workflowName; a suite GitHub gives no workflow for stands
 * for itself, so that its result is never taken for an older one of another suite. With no answer an old red run
 * cannot be told from a current one: the checks of this commit count as not read.
 */
function sharedNames(ctx, sha, shared) {
  if (!shared.length) return new Map();
  const list = allOf(ctx, sha, PATHS.workflowRuns(sha), 'workflow_runs');
  if (ctx.unread.has(sha)) return new Map();
  const names = new Map(list.map((w) => [w.check_suite_id, w.name]));
  return new Map(shared.map((c) => [c, names.get(suiteOf(c)) || `check suite ${suiteOf(c)}`]));
}

/** workflows: which same-named checks of different workflows to tell apart (sharedRuns): true for all, 'gates' or false. */
function rollup(ctx, sha, { workflows = false } = {}) {
  if (!sha) return [];
  const checks = checksOf(ctx, sha);
  const shared = sharedNames(ctx, sha, sharedRuns(checks, workflows));
  const row = (c) => ({
    name: c.name, ...(shared.has(c) ? { workflowName: shared.get(c) } : {}), status: up(c.status), conclusion: up(c.conclusion) ?? '', detailsUrl: c.details_url ?? c.html_url,
    startedAt: c.started_at ?? null, completedAt: c.completed_at ?? null,
  });
  // one row per check name, its latest run (gh pr checks does the same; reruns of a workflow add older runs here);
  // runs that overlapped each keep theirs, and one that waits for a runner has no start time but is the latest
  const byName = new Map();
  for (const c of checks.runs) if (!shared.has(c)) byName.set(c.name, [...(byName.get(c.name) ?? []), row(c)]);
  const out = [...[...byName.values()].flatMap(newestOf), ...[...shared.keys()].map(row)];
  return [...out, ...checks.statuses.map((s) => ({ context: s.context, state: up(s.state), description: s.description ?? '', targetUrl: s.target_url ?? null, createdAt: s.created_at ?? null }))];
}

const needs = (fields) => (f) => fields.length === 0 || fields.includes(f);
const prDetail = (ctx, n) => ctx.once(`pr ${n}`, () => ctx.call('GET', PATHS.pr(n)));

/** Every PR of a list with its fields; what each still needs from GitHub is asked at the same time. */
function prShapes(prs, fields, ctx, opts = {}) {
  const need = needs(fields);
  ctx.prefetch(prs.flatMap((pr) => [
    ...((need('mergeable') || need('mergedBy')) && !ctx.cache.has(`pr ${pr.number}`) ? [PATHS.pr(pr.number)] : []),
    ...(need('comments') ? [pageOf(PATHS.comments(pr.number))] : []),
    ...(need('statusCheckRollup') && pr.head?.sha ? [PATHS.checkRuns(pr.head.sha), PATHS.statuses(pr.head.sha)] : []),
    ...(need('commits') ? [pageOf(PATHS.commits(pr.number))] : []),
  ]));
  if (need('statusCheckRollup') && opts.workflows) {
    ctx.prefetch(prs.map((pr) => pr.head?.sha).filter((sha) => sha && sharedRuns(checksOf(ctx, sha), opts.workflows).length).map(PATHS.workflowRuns));
  }
  return prs.map((pr) => prShape(pr, fields, ctx, opts));
}

function prShape(pr, fields, ctx, opts) {
  const need = needs(fields);
  const detail = need('mergeable') || need('mergedBy') ? prDetail(ctx, pr.number) : pr;
  const all = {
    number: pr.number,
    title: pr.title,
    body: pr.body ?? '',
    state: pr.merged_at ? 'MERGED' : up(pr.state),
    url: pr.html_url,
    headRefOid: pr.head?.sha ?? null,
    headRefName: pr.head?.ref ?? null,
    baseRefOid: pr.base?.sha ?? null,
    baseRefName: pr.base?.ref ?? null,
    createdAt: pr.created_at,
    mergedAt: pr.merged_at ?? null,
    closedAt: pr.closed_at ?? null,
    isDraft: !!pr.draft,
    changedFiles: pr.changed_files ?? null,
    author: { login: pr.user?.login ?? null },
    labels: (pr.labels ?? []).map((l) => ({ name: l.name })),
    // null: the fork was deleted; its text is still an outsider's (#241)
    isCrossRepository: pr.head?.repo === null || !!pr.head?.repo && !!pr.base?.repo && pr.head.repo.full_name !== pr.base.repo.full_name,
    autoMergeRequest: pr.auto_merge ? { enabledAt: null, mergeMethod: up(pr.auto_merge.merge_method) } : null,
    mergeable: detail.mergeable === true ? 'MERGEABLE' : detail.mergeable === false ? 'CONFLICTING' : 'UNKNOWN',
    mergedBy: detail.merged_by ? { login: detail.merged_by.login } : null,
    // on a PR that is not merged, merge_commit_sha is GitHub's own test merge
    mergeCommit: pr.merged_at && pr.merge_commit_sha ? { oid: pr.merge_commit_sha } : null,
  };
  if (need('comments')) all.comments = ctx.comments(pr.number);
  if (need('statusCheckRollup')) all.statusCheckRollup = rollup(ctx, pr.head?.sha, opts);
  if (need('commits')) {
    all.commits = ctx.pages(PATHS.commits(pr.number)).map((c) => {
      const [headline, ...rest] = String(c.commit?.message ?? '').split('\n');
      return { oid: c.sha, messageHeadline: headline, messageBody: rest.join('\n').trim() };
    });
  }
  // checksUnread: GitHub did not answer about the checks, so the list is short or empty; crew must not keep it (#258)
  return { ...pick(all, fields), ...(need('statusCheckRollup') && ctx.unread.has(pr.head?.sha) ? { checksUnread: true } : {}) };
}

function prList(p, ctx) {
  const fields = fieldsOf(p.flags);
  const limit = Number(p.flags['--limit']) || 30;
  const state = p.flags['--state'] ?? 'open';
  // crew merge-ready decides by the open PRs
  const opts = { workflows: state === 'open' ? 'gates' : false };
  if (p.flags['--search']) {
    const q = [`repo:${ctx.repo().full_name}`, 'is:pr', state === 'merged' ? 'is:merged' : state === 'all' ? '' : `is:${state}`, p.flags['--search'] ?? ''].filter(Boolean).join(' ');
    const found = ctx.pages(`search/issues?q=${encodeURIComponent(q)}`, limit);
    ctx.prefetch(found.map((i) => PATHS.pr(i.number)));
    return output(prShapes(found.map((i) => prDetail(ctx, i.number)), fields, ctx, opts), p.flags);
  }
  // merged is not a state of this list: a merged PR is a closed one with merged_at. A search would answer with numbers
  // only and take one more request for each PR, which stopped crew status in cloud sessions (#258).
  const merged = state === 'merged';
  const prs = ctx.pages(`repos/{owner}/{repo}/pulls?state=${merged ? 'closed' : stateParam(state)}`, limit, merged ? (pr) => !!pr.merged_at : undefined);
  return output(prShapes(prs, fields, ctx, opts), p.flags);
}

/** A PR by number, URL or head branch. */
function findPr(ctx, target) {
  const n = numberOf(target);
  if (Number.isInteger(n) && /^\d+$|\/pull\/\d+/.test(String(target))) return prDetail(ctx, n);
  const owner = ctx.repo().full_name.split('/')[0];
  const list = ctx.call('GET', `repos/{owner}/{repo}/pulls?state=all&head=${encodeURIComponent(`${owner}:${target}`)}&per_page=10`);
  if (!Array.isArray(list)) throw new Error(`invalid pull request list for branch "${target}"`);
  if (!list.length) throw new Error(`no pull requests found for branch "${target}"`);
  return list[0];
}

function prView(p, ctx) {
  // crew pr merge decides by this answer, and by every check in it
  return output(prShapes([findPr(ctx, p.target)], fieldsOf(p.flags), ctx, { workflows: true })[0], p.flags);
}

function prCreate(p, ctx, input) {
  const pr = ctx.call('POST', 'repos/{owner}/{repo}/pulls', {
    title: p.flags['--title'] ?? '',
    head: p.flags['--head'],
    base: p.flags['--base'] ?? ctx.repo().default_branch,
    body: bodyOf(p, input),
    draft: !!p.flags['--draft'],
  });
  return { code: 0, stdout: pr.html_url, stderr: '' };
}

function prEdit(p, ctx, input) {
  const pr = findPr(ctx, p.target);
  return issueEdit({ ...p, target: String(pr.number) }, ctx, input);
}

function prComment(p, ctx, input) {
  const pr = findPr(ctx, p.target);
  return comment({ ...p, target: String(pr.number) }, ctx, input);
}

function prMerge(p, ctx) {
  // auto-merge is a GraphQL-only feature: crew merge-ready (CI or crew tick) merges the PR once it is ready
  if (p.flags['--auto']) return fail('auto-merge needs GitHub GraphQL, which this environment blocks: crew merge-ready merges the PR when its checks and review are green');
  const pr = findPr(ctx, p.target);
  const method = p.flags['--squash'] ? 'squash' : p.flags['--rebase'] ? 'rebase' : 'merge';
  const body = { merge_method: method, ...(p.flags['--match-head-commit'] ? { sha: p.flags['--match-head-commit'] } : {}) };
  ctx.call('PUT', `repos/{owner}/{repo}/pulls/${pr.number}/merge`, body);
  // --delete-branch: branch deletion is refused by some proxies; a leftover branch is harmless
  if (p.flags['--delete-branch'] && pr.head?.ref) ctx.tryCall('DELETE', `repos/{owner}/{repo}/git/refs/heads/${encodeURIComponent(pr.head.ref)}`);
  return { code: 0, stdout: '', stderr: '' };
}

function prChecks(p, ctx) {
  const pr = findPr(ctx, p.target);
  const bucket = (c) => {
    const s = String(c.conclusion || c.state || c.status || '').toUpperCase();
    if (['SUCCESS', 'NEUTRAL'].includes(s)) return 'pass';
    if (['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(s)) return 'fail';
    if (s === 'SKIPPED') return 'skipping';
    if (s === 'CANCELLED') return 'cancel';
    return 'pending';
  };
  const checks = rollup(ctx, pr.head?.sha);
  if (ctx.unread.has(pr.head?.sha)) return fail(`GitHub did not answer about all the checks of PR #${pr.number}`);
  const rows = checks.map((c) => ({ name: c.name ?? c.context, state: c.conclusion || c.state || c.status, bucket: bucket(c), link: c.detailsUrl ?? c.targetUrl ?? '' }));
  return output(rows.map((r) => pick(r, fieldsOf(p.flags))), p.flags);
}

/* ---------- repo, labels ---------- */

const PERMISSION = (perms = {}) => (perms.admin ? 'ADMIN' : perms.maintain ? 'MAINTAIN' : perms.push ? 'WRITE' : perms.triage ? 'TRIAGE' : perms.pull ? 'READ' : null);

function repoView(p, ctx) {
  const r = p.target ? ctx.call('GET', `repos/${p.target}`) : ctx.repo();
  const all = {
    nameWithOwner: r.full_name,
    defaultBranchRef: { name: r.default_branch },
    visibility: up(r.visibility ?? (r.private ? 'private' : 'public')),
    viewerPermission: PERMISSION(r.permissions),
  };
  return output(pick(all, fieldsOf(p.flags)), p.flags);
}

function labelList(p, ctx) {
  const labels = ctx.pages('repos/{owner}/{repo}/labels', Number(p.flags['--limit']) || 1000);
  return output(labels.map((l) => pick({ name: l.name, color: l.color, description: l.description ?? '' }, fieldsOf(p.flags))), p.flags);
}

function labelCreate(p, ctx) {
  const body = { name: p.target, color: String(p.flags['--color'] ?? 'ededed').replace(/^#/, ''), description: p.flags['--description'] ?? '' };
  const r = ctx.tryCall('POST', 'repos/{owner}/{repo}/labels', body);
  if (r.code === 0) return { code: 0, stdout: '', stderr: '' };
  if (p.flags['--force'] && /422|already_exists|already exists/i.test(r.stderr ?? '')) {
    ctx.call('PATCH', `repos/{owner}/{repo}/labels/${encodeURIComponent(p.target)}`, { new_name: p.target, color: body.color, description: body.description });
    return { code: 0, stdout: '', stderr: '' };
  }
  return fail(r.stderr);
}

const HANDLERS = {
  'issue list': issueList,
  'issue view': issueView,
  'issue create': issueCreate,
  'issue edit': issueEdit,
  'issue comment': comment,
  'issue close': issueClose,
  'issue pin': issuePin,
  'pr list': prList,
  'pr view': prView,
  'pr create': prCreate,
  'pr edit': prEdit,
  'pr comment': prComment,
  'pr merge': prMerge,
  'pr checks': prChecks,
  'repo view': repoView,
  'label list': labelList,
  'label create': labelCreate,
};

/** Which gh commands this layer answers (for docs and tests). */
export const REST_COMMANDS = Object.keys(HANDLERS);
