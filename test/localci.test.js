// Local CI (crew tick with Actions down): the check job runs on a team machine and posts the `check` status; main
// protection can be told to count statuses from any source. git, gh and crew check are stubbed; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { needsLocalCheck, neverRan, installSteps, checkPr, localChecks, isOwnStatus } from '../src/core/localci.js';
import { planSetup, mergeProtection, ACTIONS_APP_ID } from '../src/commands/github.js';
import { defaultSteps } from '../src/commands/tick.js';

const pr = (over = {}) => ({ number: 7, headRefOid: 'h7', baseRefOid: 'b0', isDraft: false, isCrossRepository: false, statusCheckRollup: [], ...over });

test('which PRs get a local check: no drafts, no forks, nothing already reported on the head', () => {
  assert.equal(needsLocalCheck(pr()), true);
  assert.equal(needsLocalCheck(pr({ isDraft: true })), false);
  assert.equal(needsLocalCheck(pr({ checksUnread: true })), false, '#258: GitHub did not answer about the checks');
  assert.equal(needsLocalCheck(pr({ isCrossRepository: true })), false, 'a fork never runs on a team machine');
  assert.equal(needsLocalCheck(pr({ statusCheckRollup: [{ context: 'check', state: 'PENDING' }] })), false, 'running elsewhere');
  assert.equal(needsLocalCheck(pr({ statusCheckRollup: [{ name: 'check', conclusion: 'FAILURE' }] })), false);
  assert.equal(needsLocalCheck(pr({ statusCheckRollup: [{ context: 'crew-guard', state: 'FAILURE' }] })), true);
  const seen = new Set(['/w/web/package-lock.json', '/w/api/package.json'].map((p) => join(p)));
  assert.deepEqual(installSteps('/w', (p) => seen.has(join(p))).map((s) => `${s.cwd}: ${s.run}`), ['web: npm ci --no-audit --no-fund', 'api: npm install --no-audit --no-fund']);
  const root = (...files) => { const has = new Set(files.map((f) => join('/w', f))); return installSteps('/w', (p) => has.has(join(p)), () => files.includes('workspaces')).map((s) => `${s.cwd}: ${s.run.split(' --')[0]}`); };
  assert.deepEqual(root('package.json', 'package-lock.json', 'web/package.json'), ['.: npm ci', 'web: npm install'], '#266: a project in the root');
  assert.deepEqual(root('package.json', 'pnpm-lock.yaml', 'web/package-lock.json'), ['web: npm ci'], '#266: a pnpm root is left to its check step');
  assert.deepEqual(root('package.json', 'package-lock.json', 'yarn.lock'), [], '#266: a leftover package-lock.json does not make it an npm project');
  assert.deepEqual(root('package.json', 'package-lock.json', 'web/package.json', 'workspaces'), ['.: npm ci'], '#266: a workspace comes with the root');
  assert.deepEqual(root('package.json', 'yarn.lock', 'web/package.json', 'workspaces'), ['web: npm install'], '#266: not when npm did not install the root');
  assert.deepEqual(installSteps('/w', (p) => p === join('/w', 'package.json')).map((s) => s.run), ['npm install --no-package-lock --no-audit --no-fund'], '#266: no new lockfile in the checkout');
});

/** A fake git that records calls and answers the base config. */
const fakeGit = (calls, { fetch = 0 } = {}) => (args) => {
  calls.push(args.slice(0, 2).join(' '));
  if (args[0] === 'fetch') return { code: fetch, stdout: '' };
  if (args[0] === 'show') return { code: 0, stdout: '{"check":[{"name":"test","run":"npm test"}]}' };
  return { code: 0, stdout: '' };
};

test('one PR: pending, a throwaway worktree with the base crew.config.json, crew check, the result, cleanup', () => {
  const calls = [];
  const posted = [];
  const dir = mkdtempSync(join(tmpdir(), 'crew-lci-'));
  let config = null;
  const r = checkPr(pr(), '/repo', {
    git: fakeGit(calls), tmp: () => dir, exists: () => false,
    post: (sha, state, text) => posted.push([sha, state, text]),
    check: ({ cwd }) => { config = readFileSync(join(cwd, 'crew.config.json'), 'utf8'); return { status: 'success', summary: 'All checks green (test)' }; },
  });
  assert.equal(r.state, 'success');
  assert.deepEqual(posted.map((p) => p[1]), ['pending', 'success']);
  assert.equal(posted[1][0], 'h7');
  assert.match(posted[1][2], /All checks green/);
  assert.match(config, /npm test/, 'the check list comes from the base commit, as in crew.yml');
  assert.deepEqual(calls, ['fetch --quiet', 'worktree add', 'show b0:crew.config.json', 'worktree remove', 'worktree prune']);

  const red = checkPr(pr(), '/repo', { git: fakeGit([]), tmp: () => mkdtempSync(join(tmpdir(), 'crew-lci-')), exists: () => false, post: () => {}, check: () => ({ status: 'error', summary: 'Failed: test' }) });
  assert.deepEqual([red.state, red.description], ['failure', 'crew check: Failed: test']);
  const lost = checkPr(pr(), '/repo', { git: fakeGit([], { fetch: 1 }), tmp: () => mkdtempSync(join(tmpdir(), 'crew-lci-')), post: () => {}, check: () => assert.fail('no checkout, no check') });
  assert.equal(lost.state, 'error');
  const thrown = checkPr(pr(), '/repo', { git: fakeGit([]), tmp: () => mkdtempSync(join(tmpdir(), 'crew-lci-')), exists: () => false, post: () => {}, check: () => { throw new Error('not a crew project'); } });
  assert.equal(thrown.state, 'failure', 'a crash of crew check is a red check, not a silent pass');
});

test('#284: every text checkPr posts is known as its own', () => {
  const texts = (over = {}, base = pr()) => {
    const posted = [];
    checkPr(base, '/repo', { git: fakeGit([]), tmp: () => mkdtempSync(join(tmpdir(), 'crew-lci-')), exists: () => false, post: (sha, state, text) => posted.push(text), check: () => ({ status: 'success', summary: 'ok' }), ...over });
    return posted;
  };
  const all = [
    ...texts(),
    ...texts({ git: fakeGit([], { fetch: 1 }) }),
    ...texts({}, pr({ baseRefOid: null })),
    ...texts({ exists: (p) => p.endsWith(join('web', 'package.json')), sh: () => ({ code: 1 }) }),
    ...texts({ check: () => ({ status: 'error', summary: 'Failed: test' }) }),
    ...texts({ check: () => ({ status: 'success', summary: 'x', artifacts: { outcome: 'not_verified' } }) }),
    ...texts({ sh: () => { throw new Error('boom'); }, exists: () => true }),
  ];
  assert.ok(all.length >= 14 && all.some((t) => t.startsWith('dependencies: ')), all.join(' | '));
  for (const description of all) assert.equal(isOwnStatus({ context: 'check', description }), true, description);
  assert.equal(isOwnStatus({ context: 'check', description: 'dependencies: outdated' }), false);
});

const failed = (over = {}) => ({ name: 'check', status: 'COMPLETED', conclusion: 'FAILURE', startedAt: '2026-12-13T09:00:00Z', completedAt: '2026-12-13T09:00:02Z', detailsUrl: 'https://github.com/a/b/actions/runs/5/job/11', ...over });

test('#286: a check counts as never run only when GitHub says its job failed without a step', () => {
  const asked = [];
  const answer = (job) => ({ j: (args) => { asked.push(args); return job; } });
  assert.equal(neverRan(failed(), answer({ conclusion: 'failure', steps: [] })), true);
  assert.deepEqual(asked, [['api', 'repos/{owner}/{repo}/actions/jobs/11']]);
  assert.equal(neverRan(failed(), answer({ conclusion: 'failure', steps: [{ name: 'crew check', conclusion: 'failure' }] })), false, 'a real failure');
  for (const job of [null, {}, { conclusion: 'failure' }, { conclusion: null, steps: [] }]) assert.equal(neverRan(failed(), answer(job)), false, `no clear answer: ${JSON.stringify(job)}`);
  assert.equal(neverRan(failed(), { j: () => { throw new Error('HTTP 502'); } }), false);
  const unasked = { j: () => assert.fail('nothing to ask') };
  for (const c of [failed({ conclusion: 'SUCCESS' }), failed({ status: 'IN_PROGRESS', conclusion: '' }), failed({ detailsUrl: 'https://ci.example.com/11' }), failed({ detailsUrl: undefined }), { context: 'check', state: 'FAILURE' }]) {
    assert.equal(neverRan(c, unasked), false, JSON.stringify(c));
  }
});

test('#286: a PR whose newest check never ran gets a local check; one that ran, or runs, is left alone', async () => {
  const idle = failed();
  const needs = (...rollup) => needsLocalCheck(pr({ statusCheckRollup: rollup }), { neverRan: (c) => c === idle });
  assert.equal(needs(idle, { context: 'crew-guard', state: 'PENDING' }), true);
  assert.equal(needs(failed({ detailsUrl: 'https://github.com/a/b/actions/runs/5/job/12' })), false, 'a real failure');
  for (const state of ['PENDING', 'SUCCESS', 'FAILURE']) assert.equal(needs(idle, { context: 'check', state, startedAt: '2026-12-13T10:00:00Z' }), false, `checked here already: ${state}`);
  assert.equal(needs(failed({ status: 'QUEUED', conclusion: '', startedAt: '0001-01-01T00:00:00Z' }), idle), false, 'waits for a runner');
  assert.equal(needs({ context: 'check', state: 'SUCCESS', startedAt: '2026-12-13T08:00:00Z' }, idle), true, 'the PR was reopened while Actions were blocked: its newest result is a job that never ran');
  assert.equal(needs(idle, failed({ detailsUrl: undefined })), false, 'times that tell nothing: the failure counts');

  const posted = [];
  const out = await localChecks({ root: '/repo', prs: [pr({ statusCheckRollup: [idle] }), pr({ number: 8, statusCheckRollup: [failed({ detailsUrl: undefined })] })], deps: {
    git: fakeGit([]), tmp: () => mkdtempSync(join(tmpdir(), 'crew-lci-')), exists: () => false, post: (sha, state) => posted.push(state),
    neverRan: (c) => c === idle, check: () => ({ status: 'error', summary: 'Failed: test' }),
  } });
  assert.match(out.summary, /checked 1 PR\(s\): #7 failure/, 'what fails here is posted as a failure');
  assert.deepEqual(posted, ['pending', 'failure']);
});

test('all open PRs: only the ones that need it; tick adds the step only when asked or while Actions are down', async () => {
  const ran = [];
  const out = await localChecks({ root: '/repo', prs: [pr(), pr({ number: 8, isDraft: true }), pr({ number: 9, headRefOid: 'h9' })], deps: {
    git: fakeGit([]), tmp: () => mkdtempSync(join(tmpdir(), 'crew-lci-')), exists: () => false, post: () => {},
    check: () => { ran.push(1); return { status: 'success', summary: 'ok' }; },
  } });
  assert.equal(ran.length, 2);
  assert.match(out.summary, /checked 2 PR\(s\): #7 success, #9 success/);
  assert.deepEqual(defaultSteps().map(([n]) => n), ['sweep', 'guard', 'merge-ready', 'promote', 'digest', 'upgrade']);
  assert.deepEqual(defaultSteps({ checks: true }).map(([n]) => n).slice(0, 3), ['sweep', 'checks', 'guard'], 'checks before crew-guard and merges');
});

test('github setup --local_checks: required checks from any source; switching back restores GitHub Actions', () => {
  const sources = (plan) => plan.at(-1).body.required_status_checks.checks.map((c) => c.app_id);
  assert.deepEqual(sources(planSetup({ repo: 'a/b' })), [ACTIONS_APP_ID, ACTIONS_APP_ID]);
  const local = planSetup({ repo: 'a/b', localChecks: true });
  assert.deepEqual(sources(local), [-1, -1]);
  const fromActions = { required_status_checks: { checks: [{ context: 'check', app_id: ACTIONS_APP_ID }, { context: 'crew-guard', app_id: ACTIONS_APP_ID }] } };
  assert.deepEqual(mergeProtection(local.at(-1).body, fromActions).blockers, [], 'loosening our own checks is allowed');
  const back = mergeProtection(planSetup({ repo: 'a/b' }).at(-1).body, { required_status_checks: { checks: [{ context: 'check', app_id: -1 }] } });
  assert.deepEqual([back.blockers, back.body.required_status_checks.checks.map((c) => c.app_id)], [[], [ACTIONS_APP_ID, ACTIONS_APP_ID]]);
  const other = mergeProtection(planSetup({ repo: 'a/b' }).at(-1).body, { required_status_checks: { checks: [{ context: 'check', app_id: 999 }] } });
  assert.equal(other.blockers.length, 1, 'a check of the same name from another app is still a conflict');
});

test('#293: a check a network failure cut short runs again', async () => {
  const at = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600_000).toISOString();
  const status = (state, description, hoursAgo = 0) => pr({ statusCheckRollup: [{ context: 'check', state, startedAt: at(hoursAgo) }], text: description });
  const run = async (p) => (await localChecks({ root: '/repo', prs: [p], deps: {
    statusText: () => p.text, git: fakeGit([], { fetch: 1 }), tmp: () => mkdtempSync(join(tmpdir(), 'crew-lci-')), post: () => {}, check: () => assert.fail('no checkout'),
  } })).runs.length;

  assert.equal(await run(status('ERROR', 'crew tick could not fetch the PR head')), 1);
  assert.equal(await run(status('PENDING', 'crew tick: running crew check on a team machine', 4)), 1, 'left behind');
  assert.equal(await run(status('PENDING', 'crew tick: running crew check on a team machine', 0)), 0, 'may be running elsewhere');
  assert.equal(await run(status('FAILURE', 'crew check: Failed: test', 4)), 0, 'a verdict stays');
  assert.equal(await run(status('ERROR', 'crew tick: the base commit has no crew.config.json, so this PR cannot be checked against the rules of main')), 0);
  assert.equal(await run(status('ERROR', 'another service', 4)), 0, 'not crew\'s own');
});

test('#293: npm failing on the network is no verdict on the commit', () => {
  const install = (stderr) => checkPr(pr(), '/repo', {
    git: fakeGit([]), tmp: () => mkdtempSync(join(tmpdir(), 'crew-lci-')), exists: (p) => p.endsWith('package-lock.json') && !/web|api/.test(p),
    sh: () => ({ code: 1, stdout: '', stderr }), post: () => {}, check: () => assert.fail('install failed'),
  }).state;
  assert.equal(install('npm error code ENOTFOUND'), 'error');
  assert.equal(install('npm error code ERESOLVE'), 'failure');
  assert.equal(install('Error: connect ECONNREFUSED 127.0.0.1:5432\nnpm error code 1'), 'failure', 'a postinstall of the project');
});
