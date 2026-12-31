// gh issue / gh pr / gh repo / gh label over REST (Claude Code cloud sessions block GraphQL): the same JSON shape as
// gh --json, the same writes. A recording fake of `gh api` stands in for GitHub; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ghViaRest, parseGhArgs, REST_COMMANDS } from '../src/core/ghrest.js';
import { restMode } from '../src/core/exec.js';
import { pastGates } from '../src/core/flow.js';
import { checksVerdict } from '../src/commands/pr-merge.js';
import mergeReadyCmd from '../src/commands/merge-ready.js';

/** 100 per page, as GitHub answers; a list under a key comes with the count of all. */
function page(path, data) {
  const n = Number(/[?&]page=(\d+)/.exec(path)?.[1] ?? 1);
  const cut = (list) => list.slice((n - 1) * 100, n * 100);
  const key = ['check_runs', 'statuses'].find((k) => Array.isArray(data?.[k]));
  return key ? { total_count: data[key].length, ...data, [key]: cut(data[key]) } : /\/statuses\?/.test(path) && Array.isArray(data) ? cut(data) : data;
}
/** A fake GitHub REST API: routes by "METHOD path" (query string stripped), records every call. */
function fakeApi(routes) {
  const calls = [];
  const api = (method, path, body) => {
    calls.push({ method, path, body });
    const key = `${method} ${path.split('?')[0]}`;
    // the combined status of a commit is the latest of each context; made here from its list of statuses, newest first
    const latest = (list) => (Array.isArray(list) ? { statuses: list.filter((s, i) => list.findIndex((x) => x.context === s.context) === i) } : list);
    const combined = key.endsWith('/status');
    const hit = routes[combined ? `${key}es` : key];
    if (hit === undefined) return { code: 1, data: null, stderr: `HTTP 404: Not Found (${key})` };
    const got = typeof hit === 'function' ? hit(path, body) : hit;
    const r = page(path, combined ? latest(got) : got);
    return r && r.__error ? { code: 1, data: null, stderr: r.__error } : { code: 0, data: r, stderr: '' };
  };
  return { api, calls };
}
const REPO = { full_name: 'acme/shop', default_branch: 'main', visibility: 'public', permissions: { admin: false, push: true, pull: true } };
const user = (login) => ({ login });
const run = (args, routes, input) => {
  const f = fakeApi({ 'GET repos/{owner}/{repo}': REPO, 'GET user': user('alice'), ...routes });
  return { r: ghViaRest(args, { api: f.api, input }), calls: f.calls };
};
const json = (r) => JSON.parse(r.stdout);

test('args: flags with values, comma lists, booleans, the target', () => {
  assert.deepEqual(parseGhArgs(['issue', 'edit', '12', '--add-label', 'a,b', '--remove-label', 'c', '--add-label', 'd', '--force']), {
    group: 'issue', verb: 'edit', target: '12', flags: { '--add-label': ['a', 'b', 'd'], '--remove-label': ['c'], '--force': true },
  });
  assert.equal(ghViaRest(['repo', 'clone', 'a/b'], { api: () => ({}) }), null, 'not translated: the real gh runs');
  assert.ok(REST_COMMANDS.includes('issue list') && REST_COMMANDS.includes('pr merge'));
});

test('issue list: labels, state, no PRs, the fields gh --json gives, comments when asked', () => {
  const issues = [
    { number: 5, title: 'Task', body: 'b', state: 'open', state_reason: null, labels: [{ name: 'status:ready' }], assignees: [user('bob')], user: user('cap'), created_at: 'c', updated_at: 'u', html_url: 'h5' },
    { number: 6, title: 'A PR', state: 'open', pull_request: {}, labels: [] },
  ];
  const { r, calls } = run(['issue', 'list', '--state', 'open', '--label', 'status:ready', '--limit', '50', '--json', 'number,title,labels,assignees,updatedAt,comments'], {
    'GET repos/{owner}/{repo}/issues': issues,
    'GET repos/{owner}/{repo}/issues/5/comments': [{ body: '<!-- crew:claim agent=a -->', user: user('bob'), author_association: 'MEMBER', created_at: 't' }],
  });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(json(r), [{ number: 5, title: 'Task', labels: [{ name: 'status:ready' }], assignees: [{ login: 'bob' }], updatedAt: 'u', comments: [{ body: '<!-- crew:claim agent=a -->', author: { login: 'bob' }, authorAssociation: 'MEMBER', createdAt: 't' }] }]);
  assert.match(calls.find((c) => c.path.startsWith('repos/{owner}/{repo}/issues?')).path, /state=open&labels=status%3Aready&per_page=100&page=1/);
});

test('issue list --search uses the search API with the repo; states are upper-case like gh', () => {
  const { r, calls } = run(['issue', 'list', '--state', 'closed', '--search', 'closed:>=2026-11-20', '--json', 'number,stateReason,closedAt'], {
    'GET search/issues': { items: [{ number: 9, state: 'closed', state_reason: 'not_planned', closed_at: 'x' }] },
  });
  assert.deepEqual(json(r), [{ number: 9, stateReason: 'NOT_PLANNED', closedAt: 'x' }]);
  assert.match(decodeURIComponent(calls.find((c) => c.path.startsWith('search/')).path), /repo:acme\/shop is:issue is:closed closed:>=2026-11-20/);
});

test('issue create, edit, comment, close: the REST writes crew needs', () => {
  const created = run(['issue', 'create', '--title', 'Q', '--label', 'crew:question,area:web', '--body-file', '-', '--assignee', '@me'], {
    'POST repos/{owner}/{repo}/issues': (p, body) => ({ html_url: 'https://github.com/acme/shop/issues/42', echo: body }),
  }, 'the body from stdin');
  assert.equal(created.r.stdout, 'https://github.com/acme/shop/issues/42', 'crew reads the number from the URL');
  assert.deepEqual(created.calls.find((c) => c.method === 'POST').body, { title: 'Q', body: 'the body from stdin', labels: ['crew:question', 'area:web'], assignees: ['alice'] });

  const edited = run(['issue', 'edit', '7', '--add-label', 'status:claimed', '--remove-label', 'status:ready', '--remove-label', 'status:gone', '--add-assignee', '@me'], {
    'POST repos/{owner}/{repo}/issues/7/labels': [],
    'DELETE repos/{owner}/{repo}/issues/7/labels/status%3Aready': [],
    'POST repos/{owner}/{repo}/issues/7/assignees': {},
  });
  assert.equal(edited.r.code, 0, 'a label that is not there (404) is fine, as with gh');
  assert.deepEqual(edited.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`), [
    'POST repos/{owner}/{repo}/issues/7/labels', 'DELETE repos/{owner}/{repo}/issues/7/labels/status%3Aready', 'DELETE repos/{owner}/{repo}/issues/7/labels/status%3Agone', 'POST repos/{owner}/{repo}/issues/7/assignees',
  ]);

  const closed = run(['issue', 'close', '40', '--reason', 'not planned', '--comment', 'Not now'], {
    'POST repos/{owner}/{repo}/issues/40/comments': { html_url: 'c' },
    'PATCH repos/{owner}/{repo}/issues/40': {},
  });
  assert.deepEqual(closed.calls.map((c) => c.method), ['POST', 'PATCH'], 'the comment first, then the close');
  assert.deepEqual(closed.calls[1].body, { state: 'closed', state_reason: 'not_planned' });

  const said = run(['issue', 'comment', '7', '--body', '<!-- crew:heartbeat agent=a -->'], { 'POST repos/{owner}/{repo}/issues/7/comments': { html_url: 'x' } });
  assert.equal(said.r.code, 0);
  assert.equal(run(['issue', 'pin', '3'], {}).r.code, 0, 'pinning is GraphQL-only: skipped, not a failure');
});

const started = '2026-11-26T10:00:00Z';
const completed = '2026-11-26T10:01:00Z';
const reported = '2026-11-26T10:02:00Z';
const merged = '2026-11-26T10:03:00Z';
const mergedPr = { number: 12, state: 'closed', head: { sha: 'abc' }, closed_at: merged, merged_at: merged };
const gateRoutes = {
  'GET search/issues': { items: [{ number: 12 }] },
  'GET repos/{owner}/{repo}/pulls': [mergedPr],
  'GET repos/{owner}/{repo}/pulls/12': mergedPr,
  'GET repos/{owner}/{repo}/commits/abc/check-runs': { check_runs: [
    { name: 'check', status: 'completed', conclusion: 'success', started_at: started, completed_at: completed },
  ] },
  'GET repos/{owner}/{repo}/commits/abc/statuses': [{ context: 'crew-guard', state: 'success', created_at: reported }],
};

test('#258: the merged PRs come from the list, 100 per request, not one request each', () => {
  const closed = Array.from({ length: 230 }, (_, i) => ({ number: 500 - i, title: 't', state: 'closed', head: { sha: 's' }, merged_at: i % 10 === 3 ? null : merged }));
  const page = (path) => { const n = Number(/[?&]page=(\d+)/.exec(path)[1]); return closed.slice((n - 1) * 100, n * 100); };
  const { r, calls } = run(['pr', 'list', '--state', 'merged', '--limit', '100', '--json', 'number,mergedAt'], { 'GET repos/{owner}/{repo}/pulls': page });
  const got = json(r);
  assert.equal(got.length, 100, 'the limit counts merged PRs');
  assert.ok(got.every((p) => p.mergedAt === merged), 'a PR closed without a merge is not in the list');
  assert.deepEqual(got.slice(0, 5).map((p) => p.number), [500, 499, 498, 496, 495], 'newest first');
  assert.deepEqual(calls.map((c) => c.path.split('?')[0]), ['repos/{owner}/{repo}/pulls', 'repos/{owner}/{repo}/pulls']);
  assert.match(calls[0].path, /state=closed/);

  const searched = run(['pr', 'list', '--state', 'merged', '--search', 'merged:>=2026-11-01', '--json', 'number'], gateRoutes);
  assert.deepEqual(json(searched.r), [{ number: 12 }]);
  assert.ok(searched.calls.some((c) => c.path.startsWith('search/issues')), 'a search stays a search');
});

/** 40 merged PRs behind an api with many: what was asked one by one and what at the same time. */
function manyApi({ many, routes = {} } = {}) {
  const prs = Array.from({ length: 40 }, (_, i) => ({ number: 100 + i, title: 't', state: 'closed', body: '', user: user('a'), head: { sha: `s${100 + i}` }, merged_at: merged }));
  const f = fakeApi({
    'GET repos/{owner}/{repo}': REPO,
    'GET repos/{owner}/{repo}/pulls': prs,
    ...Object.fromEntries(prs.flatMap((p) => [
      [`GET repos/{owner}/{repo}/pulls/${p.number}`, { ...p, merged_by: user(`m${p.number}`) }],
      [`GET repos/{owner}/{repo}/issues/${p.number}/comments`, [{ body: `c${p.number}`, user: user('a') }]],
      [`GET repos/{owner}/{repo}/commits/s${p.number}/check-runs`, { check_runs: [{ name: 'check', status: 'completed', conclusion: 'success' }] }],
      [`GET repos/{owner}/{repo}/commits/s${p.number}/statuses`, [{ context: 'crew-guard', state: 'success' }]],
    ])),
    ...routes,
  });
  const live = [];
  const batches = [];
  const api = (method, path, body) => { live.push(`${method} ${path}`); return f.api(method, path, body); };
  api.many = many ?? ((paths) => { batches.push(paths); return paths.map((p) => f.api('GET', p)); });
  return { api, live, batches };
}
const MERGED = ['pr', 'list', '--state', 'merged', '--limit', '100', '--json', 'number,mergedBy,statusCheckRollup,comments'];

test('#258: what each PR of a list still needs is asked at the same time, not one after another', () => {
  const g = manyApi();
  const got = json(ghViaRest(MERGED, { api: g.api }));
  assert.equal(got.length, 40);
  assert.deepEqual(g.live.map((c) => c.split('?')[0]), ['GET repos/{owner}/{repo}/pulls'], 'one by one: only the list itself');
  assert.deepEqual(g.batches.map((b) => b.length), [160], 'details, comments, check runs and statuses of 40 PRs in one batch');
  assert.deepEqual([got[7].number, got[7].mergedBy.login, got[7].comments[0].body, got[7].statusCheckRollup.map((c) => c.name ?? c.context)], [107, 'm107', 'c107', ['check', 'crew-guard']], 'each answer reaches its own PR');
  assert.ok(got.every((p) => !('checksUnread' in p)));

  const plain = manyApi();
  delete plain.api.many;
  assert.deepEqual(json(ghViaRest(MERGED, { api: plain.api })), got, 'the same answer without many');

  // -R names another repo: the batch asks about that one
  const other = manyApi();
  ghViaRest([...MERGED, '-R', 'acme/other'], { api: Object.assign((m, p) => other.api(m, p.replace('acme/other', '{owner}/{repo}')), { many: (paths) => { other.batches.push(paths); return null; } }) });
  assert.ok(other.batches[0].every((p) => p.startsWith('repos/acme/other/')));
});

test('#258: comments past the first hundred are still read', () => {
  const all = Array.from({ length: 130 }, (_, i) => ({ body: `n${i}`, user: user('a') }));
  const page = (path) => { const n = Number(/[?&]page=(\d+)/.exec(path)[1]); return all.slice((n - 1) * 100, n * 100); };
  const g = manyApi({ routes: { 'GET repos/{owner}/{repo}/issues/105/comments': page } });
  const got = json(ghViaRest(MERGED, { api: g.api }));
  assert.equal(got.find((p) => p.number === 105).comments.length, 130);
  assert.equal(g.live.length, 2, 'the list and the second page of one PR');
});

test('#258: a failed answer is not asked again one by one; a failed helper is', () => {
  const limited = manyApi({ routes: { 'GET repos/{owner}/{repo}/pulls/103': { __error: 'HTTP 403: rate limit exceeded' } } });
  const r = ghViaRest(MERGED, { api: limited.api });
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /rate limit/);
  assert.equal(limited.live.length, 1);

  const broken = manyApi({ many: () => null });
  assert.equal(json(ghViaRest(MERGED, { api: broken.api })).length, 40);
  assert.equal(broken.live.length, 161, 'each read went its own way');
});

test('#258: checks GitHub did not answer about are marked, also when only half of them came', () => {
  const g = manyApi({ routes: { 'GET repos/{owner}/{repo}/commits/s104/check-runs': { __error: 'HTTP 502' } } });
  const got = json(ghViaRest(MERGED, { api: g.api }));
  assert.deepEqual(got.filter((p) => p.checksUnread).map((p) => p.number), [104]);
  assert.deepEqual(got.find((p) => p.number === 104).statusCheckRollup.map((c) => c.context), ['crew-guard']);
  const listed = ghViaRest(['pr', 'checks', '104', '--json', 'name,bucket'], { api: g.api });
  assert.notEqual(listed.code, 0, 'gh pr checks does not list only the half that came');
  // an answer that is not the expected shape is no answer
  const odd = manyApi({ routes: { 'GET repos/{owner}/{repo}/commits/s104/statuses': () => null } });
  assert.deepEqual(json(ghViaRest(MERGED, { api: odd.api })).filter((p) => p.checksUnread).map((p) => p.number), [104]);
});

test('#258: the workflows of the open PRs that need them are asked at the same time too; closed PRs do without', () => {
  const twice = { check_runs: [checkRun(1, 'failure', 10, 11), checkRun(2, 'success', 12, 13)] };
  const shas = [101, 102, 103, 104];
  const g = manyApi({ routes: Object.fromEntries(shas.map((n) => [`GET repos/{owner}/{repo}/commits/s${n}/check-runs`, twice])) });
  const list = (state) => json(ghViaRest(['pr', 'list', '--state', state, '--limit', '40', '--json', 'number,statusCheckRollup'], { api: g.api }));
  list('open');
  assert.deepEqual(g.batches.map((b) => b.length), [80, 4]);
  assert.ok(g.batches[1].every((p) => p.includes('/actions/runs')));
  assert.equal(g.live.length, 1, 'one by one: only the list itself');
  list('merged');
  assert.deepEqual(g.batches.map((b) => b.length), [80, 4, 80]);
});

test('#258: one PR by number is read once', () => {
  const g = manyApi();
  const got = json(ghViaRest(['pr', 'view', '107', '--json', 'number,mergedBy,statusCheckRollup,comments'], { api: g.api }));
  assert.equal(got.mergedBy.login, 'm107');
  assert.deepEqual(g.live, ['GET repos/{owner}/{repo}/pulls/107']);
  assert.deepEqual(g.batches.map((b) => b.length), [3]);
});

test('pr list and view expose closure, check run and status timestamps', () => {
  const fields = ['--json', 'closedAt,statusCheckRollup'];
  const [listed] = json(run(['pr', 'list', '--state', 'closed', ...fields], gateRoutes).r);
  const viewed = json(run(['pr', 'view', '12', ...fields], gateRoutes).r);
  assert.deepEqual(listed, viewed);
  assert.equal(viewed.closedAt, merged);
  const [check, status] = viewed.statusCheckRollup;
  assert.equal(check.startedAt, started);
  assert.equal(check.completedAt, completed);
  assert.equal(status.createdAt, reported);
});

test('pastGates accepts REST checks and statuses that succeeded before merge', () => {
  const prs = json(run(['pr', 'list', '--state', 'merged', '--json', 'number,mergedAt,statusCheckRollup'], gateRoutes).r);
  const gates = pastGates(prs);
  assert.deepEqual(gates.outside_crew.map((p) => p.number), [12]);
  assert.deepEqual(gates.red_at_merge, []);
  assert.deepEqual(gates.pending_at_merge, []);
});

test('pr list: checks from check runs (latest per name) and statuses, mergeable, the author', () => {
  const pr = { number: 12, title: 'Fix', body: 'Closes #5', state: 'open', head: { sha: 'abc', ref: 'crew/5-x', repo: { full_name: 'acme/shop' } }, base: { sha: 'b0', repo: { full_name: 'acme/shop' } }, draft: false, user: user('bob'), labels: [{ name: 'risk:med' }], created_at: 't', html_url: 'u', auto_merge: null };
  const { r } = run(['pr', 'list', '--state', 'open', '--limit', '50', '--json', 'number,headRefOid,isDraft,author,labels,statusCheckRollup,mergeable,isCrossRepository,autoMergeRequest'], {
    'GET repos/{owner}/{repo}/pulls': [pr],
    'GET repos/{owner}/{repo}/pulls/12': { ...pr, mergeable: false },
    'GET repos/{owner}/{repo}/commits/abc/check-runs': { check_runs: [
      { name: 'check', status: 'completed', conclusion: 'failure', started_at: '2026-11-26T10:00:00Z' },
      { name: 'check', status: 'completed', conclusion: 'success', started_at: '2026-11-26T11:00:00Z' },
    ] },
    'GET repos/{owner}/{repo}/commits/abc/statuses': [
      { context: 'crew-guard', state: 'pending', description: 'waiting for review' },
      { context: 'crew-guard', state: 'failure', description: 'older' },
    ],
  });
  const [p] = json(r);
  assert.deepEqual(p.statusCheckRollup.map((c) => [c.name ?? c.context, c.conclusion || c.state]), [['check', 'SUCCESS'], ['crew-guard', 'PENDING']]);
  assert.equal(p.statusCheckRollup[1].description, 'waiting for review');
  assert.deepEqual([p.mergeable, p.isDraft, p.author, p.isCrossRepository, p.autoMergeRequest], ['CONFLICTING', false, { login: 'bob' }, false, null]);
});

/** What crew merge-ready merges over REST: one PR of the open list, whose checks GitHub reports as given. */
function mergeReady(routes) {
  const pr = { number: 12, title: 'Fix', body: 'Closes #5', state: 'open', head: { sha: 'abc', ref: 'crew/5-x', repo: { full_name: 'acme/shop' } }, base: { sha: 'b0', repo: { full_name: 'acme/shop' } }, user: user('bob'), labels: [{ name: 'risk:low' }], created_at: '2026-11-26T09:00:00Z', mergeable: true };
  const f = fakeApi({
    'GET repos/{owner}/{repo}/pulls': [pr],
    'GET repos/{owner}/{repo}/pulls/12': pr,
    'GET repos/{owner}/{repo}/pulls/12/commits': [],
    'GET repos/{owner}/{repo}/issues/12/comments': [],
    'GET repos/{owner}/{repo}/commits/abc/check-runs': { check_runs: [] },
    'GET repos/{owner}/{repo}/commits/abc/statuses': [{ context: 'crew-guard', state: 'success', created_at: '2026-11-26T09:00:00Z' }],
    ...routes,
  });
  const r = mergeReadyCmd.run({ dry_run: true }, { config: { review: { approvals: 0, auto_merge: true } }, gh: (args) => ghViaRest(args, { api: f.api }) });
  return { ready: r.artifacts.ready, asked: f.calls.filter((c) => c.path.includes('/actions/runs')).length };
}
/** A `check` run as the REST API lists it; hours of one day, or a queued one without them. */
const checkRun = (suite, conclusion, from, to) => ({
  name: 'check', check_suite: { id: suite }, status: conclusion ? 'completed' : 'queued', conclusion,
  started_at: from ? `2026-11-26T${from}:00:00Z` : null, completed_at: to ? `2026-11-26T${to}:00:00Z` : null,
});
const checkRuns = (...check_runs) => ({ 'GET repos/{owner}/{repo}/commits/abc/check-runs': { check_runs } });

test('merge-ready over REST waits for a check that is queued again and for each of two that overlapped', () => {
  const ci = { 'GET repos/{owner}/{repo}/actions/runs': { workflow_runs: [1, 2].map((id) => ({ check_suite_id: id, name: 'crew' })) } };
  const ready = (...runs) => [runs, [...runs].reverse()].map((order) => mergeReady({ ...ci, ...checkRuns(...order) }).ready);
  assert.deepEqual(ready(checkRun(1, 'success', 10, 11)), [[12], [12]]);
  assert.deepEqual(ready(checkRun(1, 'success', 10, 11), checkRun(2, null)), [[], []], 'queued: GitHub gives no start time yet');
  assert.deepEqual(ready(checkRun(1, 'failure', 10, 12), checkRun(2, 'success', 11, 13)), [[], []], 'at the same time');
  assert.deepEqual(ready(checkRun(1, 'failure', 10, 11), checkRun(2, 'success', 12, 13)), [[12], [12]], 'a rerun');
});

test('pr view over REST: a later run that was skipped does not take the place of a red one', () => {
  const pr = { 'GET repos/{owner}/{repo}/pulls/12': { number: 12, state: 'open', head: { sha: 'abc' } }, 'GET repos/{owner}/{repo}/commits/abc/statuses': [] };
  const red = (...runs) => checksVerdict(json(run(['pr', 'view', '12', '--json', 'statusCheckRollup'], { ...pr, ...checkRuns(...runs) }).r).statusCheckRollup).red;
  for (const later of ['skipped', 'neutral']) assert.deepEqual(red(checkRun(1, 'failure', 10, 11), checkRun(1, later, 12, 13)), ['check'], later);
  assert.deepEqual(red(checkRun(1, 'failure', 10, 11), checkRun(1, 'success', 12, 13)), []);
});

test('merge-ready over REST tells a check of another workflow from a rerun, and asks only when one of them did not pass', () => {
  const workflows = (...names) => ({ 'GET repos/{owner}/{repo}/actions/runs': { workflow_runs: names.map((name, i) => ({ check_suite_id: i + 1, name })) } });
  const runs = checkRuns(checkRun(1, 'failure', 10, 11), checkRun(2, 'success', 12, 13));
  assert.deepEqual(mergeReady({ ...workflows('api', 'crew'), ...runs }), { ready: [], asked: 1 }, 'both workflows have to pass');
  assert.deepEqual(mergeReady({ ...workflows('crew', 'crew'), ...runs }), { ready: [12], asked: 1 }, 'the same workflow ran again');
  assert.deepEqual(mergeReady({ ...workflows('api', 'crew'), ...checkRuns(checkRun(1, 'success', 10, 11), checkRun(2, 'success', 12, 13)) }), { ready: [12], asked: 0 });
  // the status crew tick posts stands for the check of the crew workflow only
  const status = { 'GET repos/{owner}/{repo}/commits/abc/statuses': ['check', 'crew-guard'].map((context) => ({ context, state: 'success', description: '', created_at: '2026-11-26T12:00:00Z' })) };
  const one = checkRuns(checkRun(1, 'failure', 10, 11));
  assert.deepEqual(mergeReady({ ...workflows('api'), ...one, ...status }), { ready: [], asked: 1 });
  assert.deepEqual(mergeReady({ ...workflows('crew'), ...one, ...status }), { ready: [12], asked: 1 });
  // and the other way round: a status that is not green, then a green run
  for (const state of ['failure', 'pending']) {
    const before = { 'GET repos/{owner}/{repo}/commits/abc/statuses': [['check', state], ['crew-guard', 'success']].map(([context, s]) => ({ context, state: s, created_at: '2026-11-26T09:00:00Z' })) };
    const green = checkRuns(checkRun(1, 'success', 10, 11));
    assert.deepEqual(mergeReady({ ...workflows('api'), ...green, ...before }), { ready: [], asked: 1 }, state);
    assert.deepEqual(mergeReady({ ...workflows('crew'), ...green, ...before }), { ready: [12], asked: 1 }, state);
  }
});

test('every check of a commit is read over REST, also when there are more than one page of results', () => {
  const routes = (check_runs, statuses = []) => ({
    'GET repos/{owner}/{repo}/pulls/12': { number: 12, state: 'open', head: { sha: 'abc' } },
    'GET repos/{owner}/{repo}/commits/abc/check-runs': typeof check_runs === 'function' ? check_runs : { check_runs },
    'GET repos/{owner}/{repo}/commits/abc/statuses': statuses,
  });
  const view = (...args) => json(run(['pr', 'view', '12', '--json', 'statusCheckRollup'], routes(...args)).r);
  const verdict = (...args) => checksVerdict(view(...args).statusCheckRollup);
  const row = (name, conclusion = 'success') => ({ name, check_suite: { id: 1 }, status: 'completed', conclusion, started_at: started, completed_at: completed });
  const many = (n) => Array.from({ length: n }, (_, i) => row(`job ${i}`));

  // crew-guard posts its status again on every sweep, so an older one of another context moves off the first page
  const guard = Array.from({ length: 150 }, () => ({ context: 'crew-guard', state: 'success', created_at: reported }));
  assert.deepEqual(verdict([row('test')], [...guard, { context: 'deploy', state: 'failure', created_at: started }]).red, ['deploy']);
  assert.deepEqual(verdict([...many(230), row('last', 'failure')]).red, ['last']);
  assert.equal(view(many(230)).checksUnread, undefined);
  const short = (path) => ({ total_count: 130, check_runs: /[?&]page=/.test(path.replace('per_page', '')) ? [] : many(100) });
  assert.equal(view(short).checksUnread, true, 'GitHub has more than it gave');
  const failed = (path) => (/&page=2/.test(path) ? { __error: 'HTTP 502' } : { total_count: 130, check_runs: many(100) });
  assert.equal(view(failed).checksUnread, true, 'the second page was not read');
});

test('merge-ready over REST waits when GitHub did not answer about some of the checks', () => {
  const statuses = ['check', 'crew-guard'].map((context) => ({ context, state: 'success', description: '', created_at: '2026-11-26T12:00:00Z' }));
  const local = { 'GET repos/{owner}/{repo}/commits/abc/statuses': statuses };
  assert.deepEqual(mergeReady(local).ready, [12]);
  assert.deepEqual(mergeReady({ ...local, 'GET repos/{owner}/{repo}/commits/abc/check-runs': { __error: 'HTTP 502' } }).ready, [], 'the check runs');
  const runs = checkRuns(checkRun(1, 'failure', 10, 11), checkRun(2, 'success', 12, 13));
  assert.deepEqual(mergeReady(runs), { ready: [], asked: 1 }, 'the workflows of the check runs');
});

test('#284: pr view names the workflow of same-named checks, asked only when a name occurs in several suites', () => {
  const pr = { number: 12, state: 'open', head: { sha: 'abc' } };
  const check = (name, suite, conclusion, hour) => ({ name, check_suite: { id: suite }, status: 'completed', conclusion, started_at: `2026-11-26T${hour}:00:00Z`, completed_at: `2026-11-26T${hour}:01:00Z` });
  const routes = (check_runs, more = {}) => ({
    'GET repos/{owner}/{repo}/pulls': [pr],
    'GET repos/{owner}/{repo}/pulls/12': pr,
    'GET repos/{owner}/{repo}/commits/abc/check-runs': { check_runs },
    'GET repos/{owner}/{repo}/commits/abc/statuses': [],
    ...more,
  });
  const runs = [check('build', 1, 'failure', 10), check('build', 2, 'success', 11), check('lint', 2, 'success', 11)];
  const workflows = { 'GET repos/{owner}/{repo}/actions/runs': { workflow_runs: [{ check_suite_id: 1, name: 'api' }, { check_suite_id: 2, name: 'web' }] } };
  const VIEW = ['pr', 'view', '12', '--json', 'statusCheckRollup'];
  const verdict = ({ r }) => checksVerdict(json(r).statusCheckRollup);
  const asked = ({ calls }) => calls.filter((c) => c.path.includes('/actions/runs')).length;

  const two = run(VIEW, routes(runs, workflows));
  assert.deepEqual(verdict(two), { ok: false, green: ['lint', 'web / build'], red: ['api / build'], pending: [] });
  assert.equal(asked(two), 1);
  const rerun = run(VIEW, routes(runs, { 'GET repos/{owner}/{repo}/actions/runs': { workflow_runs: [1, 2].map((id) => ({ check_suite_id: id, name: 'ci' })) } }));
  assert.equal(verdict(rerun).ok, true, 'the same workflow ran again: its newer result counts');
  const oneNamed = { 'GET repos/{owner}/{repo}/actions/runs': { workflow_runs: [{ check_suite_id: 2, name: 'web' }] } };
  assert.deepEqual(verdict(run(VIEW, routes(runs, oneNamed))).red, ['check suite 1 / build'], 'GitHub did not name one workflow: nothing is hidden');
  const unnamed = run(VIEW, routes(runs));
  assert.equal(json(unnamed.r).checksUnread, true, 'the workflows were not read: neither are the checks, so crew pr merge stops');
  assert.deepEqual(verdict(unnamed).red, [], 'and a result that may be an old one is not shown as red');
  assert.equal(asked(run(VIEW, routes([check('build', 1, 'success', 10), check('lint', 1, 'success', 10)], workflows))), 0, 'no shared name, no extra request');
  const own = { 'GET repos/{owner}/{repo}/commits/abc/statuses': [{ context: 'check', state: 'failure', description: 'crew check: Failed: test', created_at: '2026-11-26T09:00:00Z' }] };
  const crew = { 'GET repos/{owner}/{repo}/actions/runs': { workflow_runs: [{ check_suite_id: 1, name: 'crew' }] } };
  assert.equal(verdict(run(VIEW, routes([check('check', 1, 'success', 10)], { ...own, ...crew }))).ok, true, 'a check run beside a status of its name gets its workflow too');
  assert.equal(asked(run(['pr', 'list', '--json', 'number,statusCheckRollup'], routes(runs, workflows))), 0, 'a list stays as quick as before (#258)');
});

test('#287: baseRefName, and mergeCommit of a merged PR only: crew pr merge pulls main by them', () => {
  const view = (over) => json(run(['pr', 'view', '12', '--json', 'baseRefName,mergeCommit'], { 'GET repos/{owner}/{repo}/pulls/12': { number: 12, base: { ref: 'main', sha: 'b0' }, head: { sha: 'abc' }, merge_commit_sha: 'feed', ...over } }).r);
  assert.deepEqual(view({ state: 'closed', merged_at: merged }), { baseRefName: 'main', mergeCommit: { oid: 'feed' } });
  assert.deepEqual(view({ state: 'open', merged_at: null }), { baseRefName: 'main', mergeCommit: null }, 'an open PR has only a test merge');
});

test('#170: a malformed branch lookup over REST is distinct from an empty PR list', () => {
  const lookup = data => run(['pr', 'view', 'crew/7-thing', '--json', 'url,state'], { 'GET repos/{owner}/{repo}/pulls': data }).r;
  assert.equal(lookup([]).stderr, 'no pull requests found for branch "crew/7-thing"');
  for (const data of [null, { message: 'unavailable' }]) {
    const r = lookup(data);
    assert.notEqual(r.code, 0);
    assert.doesNotMatch(r.stderr, /no pull requests found/);
  }
});

test('pr view by branch, pr create, pr merge (no auto-merge over REST), repo view with --jq, label create --force', () => {
  const pr = { number: 12, title: 'Fix', body: 'b', state: 'closed', merged_at: 'm', head: { sha: 'abc', ref: 'crew/5-x' }, html_url: 'https://github.com/acme/shop/pull/12' };
  const view = run(['pr', 'view', 'crew/5-x', '--json', 'url,state,number,body'], { 'GET repos/{owner}/{repo}/pulls': [pr] });
  assert.deepEqual(json(view.r), { url: pr.html_url, state: 'MERGED', number: 12, body: 'b' });
  assert.match(decodeURIComponent(view.calls.at(-1).path), /head=acme:crew\/5-x/);
  assert.match(run(['pr', 'view', 'nope', '--json', 'url'], { 'GET repos/{owner}/{repo}/pulls': [] }).r.stderr, /no pull requests found/);

  const created = run(['pr', 'create', '--head', 'crew/5-x', '--title', 'T (#5)', '--body', 'Closes #5'], { 'POST repos/{owner}/{repo}/pulls': { html_url: 'https://github.com/acme/shop/pull/13' } });
  assert.equal(created.r.stdout, 'https://github.com/acme/shop/pull/13');
  assert.equal(created.calls.find((c) => c.method === 'POST').body.base, 'main', 'the default branch');

  assert.match(run(['pr', 'merge', '12', '--auto', '--merge'], {}).r.stderr, /auto-merge needs GitHub GraphQL/);
  const merged = run(['pr', 'merge', '12', '--merge', '--delete-branch', '--match-head-commit', 'abc'], {
    'GET repos/{owner}/{repo}/pulls/12': pr, 'PUT repos/{owner}/{repo}/pulls/12/merge': { merged: true },
  });
  assert.equal(merged.r.code, 0, 'a refused branch deletion does not fail the merge');
  assert.deepEqual(merged.calls.find((c) => c.method === 'PUT').body, { merge_method: 'merge', sha: 'abc' });

  assert.equal(run(['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], {}).r.stdout, 'acme/shop');
  assert.equal(run(['repo', 'view', '--json', 'viewerPermission', '--jq', '.viewerPermission'], {}).r.stdout, 'WRITE');
  const label = run(['label', 'create', 'crew:pause', '--color', '000000', '--description', 'stop', '--force'], {
    'POST repos/{owner}/{repo}/labels': { __error: 'HTTP 422: Validation Failed (already_exists)' },
    'PATCH repos/{owner}/{repo}/labels/crew%3Apause': {},
  });
  assert.equal(label.r.code, 0, '--force updates a label that exists');
});

test('REST mode: in Claude Code cloud sessions, or on request; CREW_GH_REST=0 turns it off', () => {
  assert.equal(restMode({ CLAUDE_CODE_REMOTE: 'true' }), true);
  assert.equal(restMode({ CREW_GH_REST: '1' }), true);
  assert.equal(restMode({ CLAUDE_CODE_REMOTE: 'true', CREW_GH_REST: '0' }), false);
  assert.equal(restMode({}), false);
});

test('Claude adapter: a committed SessionStart hook installs crew in cloud sessions and does nothing elsewhere', async () => {
  const { default: claude, CLOUD_SETUP } = await import('../adapters/claude/adapter.js');
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const files = Object.fromEntries(claude.generate({ config: {}, roles: [], skills: [], frontmatter: () => ({ meta: {}, body: '' }), platform: 'linux' }).map((f) => [f.path, f]));
  const hook = JSON.parse(files['.claude/settings.json'].content).hooks.SessionStart[0].hooks[0];
  assert.equal(hook.type, 'command');
  assert.match(hook.command, /\.claude\/crew-cloud-setup\.mjs/);
  assert.equal(files['.claude/crew-cloud-setup.mjs'].commit, true, 'a cloud session starts from the committed repo');
  assert.equal(files['.claude/crew-cloud-setup.mjs'].content, CLOUD_SETUP);
  // outside a cloud session it exits at once, without calling gh or npm
  const script = join(mkdtempSync(join(tmpdir(), 'crew-cloud-')), 'setup.mjs');
  writeFileSync(script, CLOUD_SETUP);
  const env = { ...process.env, PATH: '' };
  delete env.CLAUDE_CODE_REMOTE;
  const r = spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
});
