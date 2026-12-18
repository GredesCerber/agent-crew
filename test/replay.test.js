// #7, step 1: the discipline replay. Today's crew rules are run offline over a repository's merged PRs (fetched once
// into a local JSON file) and counted. Synthetic fixtures; no network: the fetch step's gh and git calls are stubs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { reviewMarker, waiveMarker } from '../src/core/guard.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { replay, guardInput, sample, inspect, renderMarkdown } from '../evals/replay/replay.js';
import { fetchReplayData, defaultOut } from '../evals/replay/fetch.js';

const T = (min) => new Date(Date.parse('2026-11-25T10:00:00Z') + min * 60_000).toISOString().replace('.000Z', 'Z');
const HEAD = (n) => `${String(n).padStart(2, '0')}${'a'.repeat(38)}`;
const CREW_BODY = (issue) => `Closes #${issue}\n\n**Agent:** \`claude/opus@pc\`\n<!-- crew:pr version=0.15.2 -->`;
const comment = (body, at, over = {}) => ({ author: { login: 'reviewer-login' }, authorAssociation: 'MEMBER', body, createdAt: at, ...over });
const approve = (n, { agent = 'codex/gpt@pc', at = T(20) } = {}) => comment(reviewMarker({ verdict: 'approve', agent, sha: HEAD(n) }), at);
const file = (filename, over = {}) => ({ filename, status: 'modified', additions: 2, deletions: 1, changes: 3, patch: '@@ -1 +1,2 @@\n-a\n+b\n+c', ...over });
const check = (conclusion, done = T(15)) => ({ __typename: 'CheckRun', name: 'check', workflowName: 'crew', status: 'COMPLETED', conclusion, startedAt: T(14), completedAt: done });
// gh's JSON export gives a status context's creation time as startedAt
const guardStatus = (state, at = T(21)) => ({ __typename: 'StatusContext', context: 'crew-guard', state, startedAt: at });

const pr = (number, over = {}) => ({
  number, body: CREW_BODY(100 + number), createdAt: T(0), mergedAt: T(30), mergedBy: true, headRefOid: HEAD(number), baseRefOid: 'b'.repeat(40),
  author: { login: 'author-login' }, labels: [], comments: [approve(number)], commits: [{ sha: HEAD(number), agent: 'claude/opus@pc' }],
  statusCheckRollup: [check('SUCCESS'), guardStatus('SUCCESS')], files: [file('web/src/a.js'), file('web/src/a.test.js')],
  issue: 100 + number, pendingFiles: [], ...over,
});

const PRS = [
  pr(1), // clean: opened by crew, reviewed by another vendor on the head, tests changed, gates green before the merge
  pr(2, { files: [file('.github/workflows/crew.yml'), file('web/src/a.js'), file('web/src/a.test.js')] }), // a blocking rule
  pr(3, { files: [file('web/src/a.js')] }), // source without a test change
  pr(4, { files: [file('web/src/b.js'), file('web/src/b.test.js'), file('web/src/old.test.js', { status: 'removed', additions: 0, deletions: 12, changes: 12 })] }),
  pr(5, { files: [file('api/server.js'), file('api/server.test.js')] }), // its task is area:web
  pr(6, { body: 'quick fix from a cloud session', issue: null, comments: [], commits: [{ sha: HEAD(6), agent: null }] }), // outside crew
  pr(7, { comments: [approve(7, { at: T(45) })] }), // approved only after the merge
  pr(8, { mergedAt: T(25), comments: [approve(8, { agent: 'claude/sonnet@other', at: T(10) })] }), // same vendor, the fallback was not open yet at the merge
  pr(9, { mergedAt: T(60), comments: [approve(9, { agent: 'claude/sonnet@other', at: T(40) })] }), // same vendor, the fallback was open at the merge
  pr(10, { statusCheckRollup: [check('FAILURE'), guardStatus('SUCCESS')] }), // merged with a required check already red
  pr(11, { files: [file('tools/gen.js'), file('tools/gen.test.js')] }), // source no check step looks at
  pr(12, { // outside crew, and a human waived the paperwork rules before the merge
    body: 'made by hand', issue: null, commits: [{ sha: HEAD(12), agent: null }],
    comments: ['closes', 'agent_trailer', 'not_crew_pr'].map((rule) => comment(waiveMarker({ rule, sha: HEAD(12) }), T(5), { authorAssociation: 'OWNER' })),
  }),
];
const issue = (labels = []) => ({ body: '## Task\nDo the thing.', labels, authorAssociation: 'MEMBER', isPullRequest: false });
const DATA = {
  schema: 'crew-replay-data/v1', repo: 'o/r', fetchedAt: '2026-12-02T08:00:00Z', fetch: { calls: 40, failures: [], skipped: [] },
  config: {
    phase: 'build', hosts: ['claude', 'codex'], areas: { web: ['web/**'], api: ['api/**'] },
    check: [{ name: 'web', run: 'npm test', cwd: 'web' }, { name: 'api', run: 'npm test', cwd: 'api' }],
    review: { require: 'other-vendor', approvals: 1, approvals_high: 1, fallback_minutes: 30 },
  },
  configCommits: [{ sha: 'c'.repeat(40), date: '2026-11-20T00:00:00Z' }],
  issues: Object.fromEntries(PRS.filter((p) => p.issue).map((p) => [p.issue, issue(p.number === 5 ? ['area:web'] : [])])),
  prs: PRS,
};
const numbers = (g) => g.prs;

test('replay: only committed output of the audited hosts is protected (#181)', async () => {
  const data = { ...DATA, prs: [
    pr(40, { files: [file('.claude/settings.json')] }),
    pr(41, { files: [file('.claude/crew-drift-hook.mjs')] }),
    pr(42, { files: [file('.codex/config.toml')] }), // generated, but local
  ] };
  const enabled = await replay(data);
  assert.deepEqual(enabled.rules.protected_paths.prs, [40, 41]);
  assert.deepEqual((await inspect(data, 'protected_paths')).map((r) => r.flagged), [
    ['.claude/settings.json'], ['.claude/crew-drift-hook.mjs'],
  ]);
  assert.deepEqual(enabled.advisories.generated_files_unread.prs, []);
  const codexOnly = await replay({ ...data, config: { hosts: ['codex'] } });
  assert.deepEqual(codexOnly.rules.protected_paths.prs, []);
});

test('replay: incomplete adapter coverage reports uncertainty and uses the guard fallback (#181)', async () => {
  const data = { ...DATA, config: { hosts: ['claude', 'missing-host'] }, prs: [
    pr(40, { files: [file('.future/settings.json')] }), pr(41, { files: [file('web/readme.md')] }),
  ] };
  const s = await replay(data);
  assert.deepEqual(s.advisories.generated_files_unread.prs, [40, 41]);
  assert.deepEqual(s.rules.protected_paths.prs, [40]);
  const unavailable = await replay({ ...data, config: null, fetch: { failures: [{ call: 'api repos/o/r/contents/crew.config.json' }] } });
  assert.deepEqual(unavailable.advisories.generated_files_unread.prs, [40, 41], 'a failed config fetch is not the default host list');
  assert.match(unavailable.inputs.config, /unavailable/);
  const invalidHost = await replay({ ...data, config: { hosts: ['../untrusted'] } });
  assert.deepEqual(invalidHost.advisories.generated_files_unread.prs, [40, 41], 'audited data cannot select an adapter outside the shipped directory');
});

test('replay: a clean PR is flagged by nothing; each blocking rule and advisory names the PRs it flags', async () => {
  const s = await replay(DATA);
  assert.equal(s.total, 12);
  assert.equal(s.repo, 'o/r');
  assert.deepEqual(s.window, { first_merged_at: T(25), last_merged_at: T(60) });
  assert.deepEqual(numbers(s.flagged_by_nothing), [1, 9]);
  assert.equal(s.flagged_by_nothing.count, 2);
  // blocking rules (what makes crew-guard fail)
  assert.deepEqual(numbers(s.rules.protected_paths), [2]);
  assert.deepEqual(s.rules.secret_suspected, { count: 0, prs: [] }, 'a rule that flags nothing is still a row');
  // paperwork (#80): reported, never blocking; the human waivers on #12 take it out of the report
  assert.deepEqual(numbers(s.advisories.closes), [6]);
  assert.deepEqual(numbers(s.advisories.agent_trailer), [6]);
  assert.deepEqual(numbers(s.advisories.not_crew_pr), [6]);
  assert.equal(s.rules.not_crew_pr, undefined, 'paperwork is not a blocking rule');
  // advisories, one PR each
  assert.deepEqual(numbers(s.advisories.no_tests_changed), [3]);
  assert.deepEqual(numbers(s.advisories.tests_weakened), [4]);
  assert.deepEqual(numbers(s.advisories.outside_area), [5]);
  // crew check's uncovered-code report (#13), assuming every configured step ran
  assert.deepEqual(numbers(s.check.uncovered), [11]);
  // the state crew-guard would have had at the merge
  assert.deepEqual(numbers(s.guard_state.failure), [2]);
  assert.deepEqual(numbers(s.guard_state.pending), [6, 7, 8, 12], '#6, made outside crew, waits for a review instead of failing');
  assert.deepEqual(numbers(s.guard_state.success), [1, 3, 4, 5, 9, 10, 11]);
});

test('replay: the review is judged as it stood at the merge, not as it stands today', async () => {
  const s = await replay(DATA);
  assert.deepEqual(numbers(s.review.no_counted_approval), [6, 7, 8, 12]);
  assert.ok(!numbers(s.review.no_counted_approval).includes(9), 'a same-vendor review counts once the fallback was open at the merge');
  const seven = await guardInput(PRS[6], DATA);
  assert.deepEqual(seven.comments, [], 'a comment written after the merge is not part of what crew-guard saw');
  assert.equal(seven.now, Date.parse(T(30)), 'now is the merge time, so the fallback is evaluated at the merge');
});

test('replay: a PR outside crew, human waivers and merges past the gates', async () => {
  const s = await replay(DATA);
  assert.deepEqual(numbers(s.opened.via_crew), [1, 2, 3, 4, 5, 7, 8, 9, 10, 11]);
  assert.deepEqual(numbers(s.opened.outside_crew), [6, 12]);
  assert.deepEqual(numbers(s.waived.not_crew_pr), [12], 'a human waiver before the merge is a decision, and is counted apart');
  assert.deepEqual(numbers(s.past_gates.red_at_merge), [10]);
  assert.deepEqual(numbers(s.past_gates.pending_at_merge), [], 'a status context reported before the merge is not late');
  assert.deepEqual(numbers(s.past_gates.outside_crew), [6]);
  // the status crew-guard really reported at the time, against the replayed state
  assert.deepEqual(s.recorded_guard, { success: { failure: 1, pending: 4, success: 7 } });
  // without mapping gh's startedAt to the createdAt pastGates reads, every status context counts as late
  assert.equal(typeof (await replay(DATA, { statusTime: 'gh' })).past_gates.pending_at_merge.count, 'number');
});

test('replay: the cross-tab splits every count by "opened through crew pr open or not"', async () => {
  const { cross_tab: x } = await replay(DATA);
  assert.equal(x.via_crew.total, 10);
  assert.equal(x.outside_crew.total, 2);
  assert.equal(x.via_crew.flagged_by_nothing, 2);
  assert.equal(x.outside_crew.flagged_by_nothing, 0);
  assert.equal(x.outside_crew.advisories.not_crew_pr, 1);
  assert.equal(x.outside_crew.rules.protected_paths, 0);
  assert.equal(x.via_crew.rules.protected_paths, 1);
  assert.equal(x.via_crew.advisories.no_tests_changed, 1);
  assert.equal(x.via_crew.no_counted_approval, 2);
  assert.equal(x.outside_crew.no_counted_approval, 2);
  assert.deepEqual(x.via_crew.guard_state, { failure: 1, pending: 2, success: 7 });
  assert.deepEqual((await replay(DATA)).crew_versions, { '0.15.2': 10, none: 2 });
});

test('replay: the summary is deterministic and carries aggregates and PR numbers only', async (t) => {
  const a = JSON.stringify(await replay(DATA));
  assert.equal(JSON.stringify(await replay({ ...DATA, prs: [...PRS].reverse() })), a, 'the order of the input does not matter');
  for (const secret of ['author-login', 'reviewer-login', 'quick fix', 'claude/opus@pc', 'web/src/a.js', 'Do the thing']) assert.ok(!a.includes(secret), secret);
  // the wall clock is never read: one minute after the first PR was opened the result is the same
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(T(1)) });
  const early = JSON.stringify(await replay(DATA));
  t.mock.timers.reset();
  assert.equal(early, a);
});

test('guardInput: the mapping of crew guard, from the fetched data', async () => {
  const five = await guardInput(PRS[4], DATA);
  assert.equal(five.issueArea, 'web');
  assert.equal(five.issueTrusted, true);
  assert.equal(five.issueBody, '## Task\nDo the thing.');
  assert.equal(five.risk, 'med');
  assert.equal(five.headSha, HEAD(5));
  assert.equal(five.prLogin, 'author-login');
  assert.equal(five.requiredVersion, null, 'the pin at each merge is not in the data, so outdated_crew is not replayed');
  assert.equal(five.config.lease_minutes, DEFAULT_CONFIG.lease_minutes, 'defaults under the repo config, as loadConfig does');
  assert.deepEqual(five.config.areas, { web: ['web/**'], api: ['api/**'] });
  assert.equal((await guardInput(pr(20, { labels: ['bug', 'risk:high'] }), DATA)).risk, 'high');
  // an outsider's issue, a missing issue and a PR without a task never relax a rule
  const outsider = { ...DATA, issues: { 121: { ...issue(['area:web', 'risk:low']), authorAssociation: 'NONE' } } };
  assert.equal((await guardInput(pr(21), outsider)).issueTrusted, false);
  assert.equal((await guardInput(pr(22), DATA)).issueTrusted, false, 'the linked issue could not be fetched');
  assert.equal((await guardInput(pr(22), DATA)).issueBody, '');
  assert.equal((await guardInput(PRS[5], DATA)).issueTrusted, false);
  assert.deepEqual((await guardInput(pr(23), { ...DATA, config: null })).config.hosts, DEFAULT_CONFIG.hosts, 'no crew.config.json: the defaults');
});

test('sample and inspect: a deterministic spread of flagged PRs with their files, for the false-positive reading', async () => {
  const all = Array.from({ length: 25 }, (_, i) => 25 - i);
  const s = sample(all, 10);
  assert.equal(s.length, 10);
  assert.deepEqual(s, [...s].sort((a, b) => a - b));
  assert.deepEqual(sample(all, 10), s);
  assert.equal(s[0], 1);
  assert.ok(s.at(-1) > 20, 'spread over the whole list, not the first ten');
  assert.deepEqual(sample([3, 1, 2], 10), [1, 2, 3]);
  assert.deepEqual(await inspect(DATA, 'tests_weakened'), [{
    number: 4, flagged: ['web/src/old.test.js'],
    files: [{ filename: 'web/src/b.js', status: 'modified', additions: 2, deletions: 1 }, { filename: 'web/src/b.test.js', status: 'modified', additions: 2, deletions: 1 }, { filename: 'web/src/old.test.js', status: 'removed', additions: 0, deletions: 12 }],
  }]);
  assert.deepEqual((await inspect(DATA, 'uncovered')).map((p) => [p.number, p.flagged]), [[11, ['tools/gen.js', 'tools/gen.test.js']]]);
  assert.deepEqual((await inspect(DATA, 'outside_area')).map((p) => p.number), [5]);
});

test('renderMarkdown: one table row per rule and advisory, with the PR numbers', async () => {
  const md = renderMarkdown(await replay(DATA));
  assert.match(md, /\| `protected_paths` \| blocking \| 1 \| #2 \|/);
  assert.match(md, /\| `no_tests_changed` \| advisory \| 1 \| #3 \|/);
  assert.match(md, /\| `secret_suspected` \| blocking \| 0 \|/);
  assert.match(md, /flagged by nothing[^\n]*\| 2 \| #1, #9 \|/i);
});

// ---------- the fetch step: gh and git are injected ----------

const out = (v) => ({ code: 0, stdout: typeof v === 'string' ? v : JSON.stringify(v), stderr: '' });
const rows = (list) => out(list.map((r) => JSON.stringify(r)).join('\n'));
const view = (n, over = {}) => ({
  number: n, state: 'MERGED', body: `Closes #5\n\n**Agent:** \`claude/opus@pc\`\n<!-- crew:pr version=0.15.2 -->`, createdAt: T(0), mergedAt: T(30),
  mergedBy: { id: 'U_1', is_bot: false, login: 'merger-login', name: 'Merger Name' }, author: { id: 'U_2', is_bot: false, login: 'author-login', name: 'Author Name' },
  headRefOid: HEAD(n), baseRefOid: 'b'.repeat(40), labels: [{ id: 'L1', name: 'risk:high', color: 'ff0000', description: '' }],
  comments: [{ id: 'C1', author: { login: 'reviewer-login' }, authorAssociation: 'MEMBER', body: reviewMarker({ verdict: 'approve', agent: 'codex/gpt@pc', sha: HEAD(n) }), createdAt: T(20), url: 'https://example.invalid/c1', viewerDidAuthor: false, reactionGroups: [] }],
  statusCheckRollup: [
    { __typename: 'CheckRun', name: 'check', workflowName: 'crew', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: T(14), completedAt: T(15), detailsUrl: 'https://example.invalid/run' },
    { __typename: 'StatusContext', context: 'crew-guard', state: 'SUCCESS', startedAt: T(21), targetUrl: 'https://example.invalid/status' },
  ],
  ...over,
});
const FILES = [{ filename: 'web/src/a.js', status: 'modified', previous_filename: null, additions: 2, deletions: 1, changes: 3, patch: '@@ -1 +1,2 @@\n-a\n+b\n+c' }, { filename: 'web/src/a.test.js', status: 'added', previous_filename: null, additions: 5, deletions: 0, changes: 5, patch: '@@ -0,0 +1 @@\n+t' }];
const COMMITS = [
  { sha: 'c1'.padEnd(40, '0'), message: 'feat: a\n\nAgent: claude/opus@pc', parents: 1 },
  { sha: 'c2'.padEnd(40, '0'), message: 'fix by hand', parents: 1 },
  { sha: 'c3'.padEnd(40, '0'), message: "Merge branch 'main' into x", parents: 2 },
];

function stub(routes) {
  const calls = [];
  const gh = (args, opts) => {
    calls.push({ args, opts });
    const line = args.join(' ');
    const hit = routes.find(([needle]) => line.includes(needle));
    return hit ? hit[1] : { code: 1, stdout: '', stderr: `gh: Not Found (HTTP 404) for ${line}` };
  };
  // git interpret-trailers --parse: only a real trailer block counts
  const git = (args, { input = '' } = {}) => ({ code: 0, stdout: args[0] === 'interpret-trailers' ? (/\n\n(Agent: [^\n]+)$/.exec(input)?.[1] ?? '') : '', stderr: '' });
  return { gh, git, calls };
}
const ROUTES = [
  ['contents/crew.config.json', out({ phase: 'discovery', hosts: ['claude', 'codex'] })],
  ['commits?path=crew.config.json', rows([{ sha: 'c'.repeat(40), date: '2026-11-20T00:00:00Z' }])],
  ['pr list', out([{ number: 8, mergedAt: T(30) }, { number: 10, mergedAt: T(30) }, { number: 7, mergedAt: T(30) }, { number: 9, mergedAt: T(30) }])],
  ['pr view 7', out(view(7))],
  ['pr view 8', out(view(8, { body: 'Closes #6\n\n**Agent:** `claude/opus@pc`', mergedBy: null }))],
  ['pr view 9', out(view(9))],
  ['pr view 10', out(view(10))],
  ['pulls/7/files', rows(FILES)],
  ['pulls/8/files', rows(FILES)],
  ['pulls/9/files', { code: 1, stdout: '', stderr: 'gh: Server Error (HTTP 502)' }],
  ['pulls/10/files', rows(FILES)],
  ['pulls/7/commits', rows(COMMITS)],
  ['pulls/8/commits', rows(COMMITS.slice(0, 1))],
  ['pulls/9/commits', rows(COMMITS.slice(0, 1))],
  ['pulls/10/commits', rows(COMMITS.slice(0, 1))],
  ['issues/5', out({ body: '## Task', labels: ['area:web'], authorAssociation: 'MEMBER', isPullRequest: false })],
  ['issues/6', out({ body: '<!-- crew:task id=T3 -->\n<!-- crew:tests issue=41 -->', labels: [], authorAssociation: 'OWNER', isPullRequest: false })],
  [`git/trees/${'b'.repeat(40)}`, out(['README.md', 'tests/pending/T3/a.test.mjs', 'tests/pending/T4/b.test.mjs'].join('\n'))],
];
const fetched = (routes = ROUTES) => {
  const s = stub(routes);
  return { ...s, data: fetchReplayData({ repo: 'o/r', gh: s.gh, git: s.git, now: () => new Date('2026-12-02T08:00:00Z') }) };
};

test('fetch: read-only gh calls that name the repository, no search, every call counted', () => {
  const { data, calls } = fetched();
  assert.equal(data.schema, 'crew-replay-data/v1');
  assert.equal(data.repo, 'o/r');
  assert.equal(data.fetchedAt, '2026-12-02T08:00:00.000Z');
  assert.equal(data.fetch.calls, calls.length);
  for (const { args, opts } of calls) {
    const line = args.join(' ');
    assert.ok(!/--search|search\/issues/.test(line), `no GitHub search: ${line}`);
    assert.ok(!args.some((a) => ['-X', '--method', '-f', '-F', '--field', '--raw-field', '--input'].includes(a)), `read-only: ${line}`);
    assert.ok(line.includes('-R o/r') || line.includes('repos/o/r/'), `names the repository, never the folder it runs in: ${line}`);
    assert.ok(!line.includes('{owner}'), line);
    assert.equal(opts?.allowFail, true, 'a failed call is recorded, it does not throw');
  }
  assert.equal(calls.filter((c) => c.args.join(' ').includes('issues/5')).length, 1, 'PRs #7 and #10 share a task: fetched once');
  assert.deepEqual(calls.filter((c) => c.args[0] === 'pr' && c.args[1] === 'view').map((c) => c.args[2]), ['7', '8', '9', '10'], 'one PR after another, by number');
});

test('fetch: what is stored is what the pure functions read, in their shape', () => {
  const { data } = fetched();
  assert.deepEqual(data.config, { phase: 'discovery', hosts: ['claude', 'codex'] });
  assert.deepEqual(data.configCommits, [{ sha: 'c'.repeat(40), date: '2026-11-20T00:00:00Z' }]);
  assert.deepEqual(data.prs.map((p) => p.number), [7, 8, 10]);
  const seven = data.prs[0];
  assert.deepEqual(Object.keys(seven).sort(), ['author', 'baseRefOid', 'body', 'comments', 'commits', 'createdAt', 'files', 'headRefName', 'headRefOid', 'issue', 'labels', 'mergedAt', 'mergedBy', 'number', 'pendingFiles', 'statusCheckRollup']);
  assert.equal(seven.mergedBy, true, 'who merged is not stored, only that someone did');
  assert.equal(data.prs[1].mergedBy, false);
  assert.deepEqual(seven.author, { login: 'author-login' });
  assert.deepEqual(seven.labels, ['risk:high']);
  assert.deepEqual(seven.comments, [{ author: { login: 'reviewer-login' }, authorAssociation: 'MEMBER', body: reviewMarker({ verdict: 'approve', agent: 'codex/gpt@pc', sha: HEAD(7) }), createdAt: T(20) }]);
  assert.deepEqual(seven.commits, [{ sha: 'c1'.padEnd(40, '0'), agent: 'claude/opus@pc', login: null }, { sha: 'c2'.padEnd(40, '0'), agent: null, login: null }], 'merge commits are left out, as crew guard does');
  assert.deepEqual(seven.statusCheckRollup, [
    { __typename: 'CheckRun', name: 'check', workflowName: 'crew', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: T(14), completedAt: T(15) },
    { __typename: 'StatusContext', context: 'crew-guard', state: 'SUCCESS', startedAt: T(21) },
  ]);
  assert.equal(seven.files[0].patch, '@@ -1 +1,2 @@\n-a\n+b\n+c');
  assert.equal(seven.issue, 5);
  assert.deepEqual(data.issues[5], { body: '## Task', labels: ['area:web'], authorAssociation: 'MEMBER', isPullRequest: false });
  assert.deepEqual(seven.pendingFiles, []);
  assert.deepEqual(data.prs[1].pendingFiles, ['tests/pending/T3/a.test.mjs'], 'the tests of the task, from the base tree, as crew guard reads them');
  assert.ok(!JSON.stringify(data).includes('merger-login') && !JSON.stringify(data).includes('Author Name'));
});

test('fetch: a PR that could not be read completely is reported and left out; a missing config or issue is null', () => {
  const { data } = fetched();
  assert.deepEqual(data.fetch.skipped, [9]);
  assert.equal(data.fetch.failures.length, 1);
  assert.equal(data.fetch.failures[0].pr, 9);
  assert.match(data.fetch.failures[0].call, /pulls\/9\/files/);
  assert.match(data.fetch.failures[0].error, /502/);
  const bare = fetched(ROUTES.filter(([needle]) => !['contents/crew.config.json', 'issues/5'].includes(needle))).data;
  assert.equal(bare.config, null);
  assert.equal(bare.issues[5], null);
  assert.deepEqual(bare.prs.map((p) => p.number), [7, 8, 10], 'a missing task or config does not drop the PR');
  assert.equal(bare.fetch.failures.length, 1, 'not found is an answer, not a failed call');
  // a transient error on the task leaves the PR out too: its replay would silently lose the task's exceptions
  const flaky = fetched(ROUTES.map(([needle, reply]) => (needle === 'issues/6' ? [needle, { code: 1, stdout: '', stderr: 'gh: Server Error (HTTP 500)' }] : [needle, reply]))).data;
  assert.deepEqual(flaky.fetch.skipped, [8, 9]);
  assert.deepEqual(flaky.prs.map((p) => p.number), [7, 10]);
});

test('fetch then replay: the stored shape replays without further mapping', async () => {
  const f = fetched();
  const s = await replay(f.data);
  assert.equal(s.total, 3);
  assert.deepEqual(s.fetch, { calls: f.calls.length, failures: 1, skipped: [9] });
  assert.deepEqual(s.advisories.agent_trailer.prs, [7], 'the commit without an Agent trailer');
  assert.deepEqual(s.advisories.discovery_phase.prs, [7, 8, 10], 'an advisory since #158: the repo config says discovery, and the PRs touch web/');
  assert.deepEqual(s.rules.pending_tests_not_moved.prs, [8]);
});

test('fetch: the default output path is inside the gitignored .crew/ folder', () => {
  assert.match(defaultOut('o/r').replace(/\\/g, '/'), /^\.crew\/replay\/o__r\.json$/);
  const ignored = readFileSync(new URL('../.gitignore', import.meta.url), 'utf8').split(/\r?\n/);
  assert.ok(ignored.includes('.crew/'), '.crew/ must stay gitignored: the fetched file holds PR bodies, patches and logins');
});
