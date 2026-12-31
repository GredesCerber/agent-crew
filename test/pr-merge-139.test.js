// #139: crew pr merge merges exactly the checked commit and finishes the task. No network: gh and git are stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import prMerge, { checksVerdict } from '../src/commands/pr-merge.js';
import { agentCommands, findCommand } from '../src/core/registry.js';

const SHA = 'abc1234def5678900000000000000000000000ff';
const green = [
  { name: 'test (ubuntu-latest)', status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: '2026-12-13T10:00:00Z' },
  { context: 'crew-guard', state: 'SUCCESS', createdAt: '2026-12-13T10:01:00Z' },
];
const prView = (over = {}) => ({
  number: 7, title: 'Fix', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', headRefOid: SHA,
  headRefName: 'crew/42-fix', baseRefName: 'main', body: 'Closes #42', labels: [{ name: 'risk:med' }],
  statusCheckRollup: green, mergeCommit: null, ...over,
});

/** A fake gh/git: pr view answers before and after the merge, every call is recorded. */
function world({ pr = prView(), merge = { code: 0 }, mergedAfter = true, issueState = 'OPEN', close = { code: 0 }, branch = 'main', dirty = '', pull = { code: 0 } } = {}) {
  const calls = [];
  let merged = false;
  const gh = (args) => {
    calls.push(['gh', ...args]);
    if (args[0] === 'pr' && args[1] === 'view') {
      const v = merged && mergedAfter ? { ...pr, state: 'MERGED', mergeCommit: { oid: 'feedbeef00' } } : pr;
      return { code: 0, stdout: JSON.stringify(v) };
    }
    if (args[0] === 'pr' && args[1] === 'merge') { merged = true; return merge; }
    if (args[0] === 'issue' && args[1] === 'view') return { code: 0, stdout: JSON.stringify({ state: issueState }) };
    if (args[0] === 'issue' && args[1] === 'close') return close;
    return { code: 1, stderr: `unexpected gh ${args.join(' ')}` };
  };
  const git = (args) => {
    calls.push(['git', ...args]);
    if (args[0] === 'symbolic-ref') return { code: 0, stdout: branch };
    if (args[0] === 'status') return { code: 0, stdout: dirty };
    if (args[0] === 'pull') return pull;
    return { code: 0, stdout: '' };
  };
  const done = [];
  const deps = {
    root: '/repo', gh, git,
    setDone: (id) => { done.push(id); return { status: 'success', summary: `#${id} → done` }; },
    cleanup: () => ({ status: 'success', artifacts: { removed: ['/repo.worktrees/42'], kept: [] } }),
  };
  return { deps, calls, done, mergeCall: () => calls.find((c) => c[1] === 'pr' && c[2] === 'merge') };
}

test('checksVerdict: the latest entry per name wins; running, red and none are not ok', () => {
  assert.equal(checksVerdict(green).ok, true);
  assert.equal(checksVerdict([]).ok, false);
  const rerun = [
    { name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', completedAt: '2026-12-13T09:00:00Z' },
    { name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: '2026-12-13T09:30:00Z' },
  ];
  assert.equal(checksVerdict(rerun).ok, true);
  assert.deepEqual(checksVerdict([{ name: 'test', status: 'IN_PROGRESS', conclusion: '' }]).pending, ['test']);
  assert.deepEqual(checksVerdict([{ context: 'ci', state: 'PENDING' }]).pending, ['ci']);
  assert.deepEqual(checksVerdict([{ name: 'lint', status: 'COMPLETED', conclusion: 'SKIPPED' }, { name: 'x', status: 'COMPLETED', conclusion: 'CANCELLED' }]).red, ['x']);
});

test('#284: checks of the same name in two workflows both count; a rerun of one of them replaces only its own result', () => {
  const run = (workflowName, conclusion, startedAt, completedAt) => ({ name: 'build', workflowName, status: 'COMPLETED', conclusion, startedAt, completedAt });
  const red = run('api', 'FAILURE', '2026-12-13T09:00:00Z', '2026-12-13T09:05:00Z');
  const ok = run('web', 'SUCCESS', '2026-12-13T09:00:00Z', '2026-12-13T09:30:00Z');
  const r = checksVerdict([red, ok]);
  assert.equal(r.ok, false);
  assert.deepEqual([r.red, r.green], [['api / build'], ['web / build']], 'the names say which is which');
  assert.deepEqual(checksVerdict([red, ok, run('api', 'SUCCESS', '2026-12-13T10:00:00Z', '2026-12-13T10:05:00Z')]), { ok: true, green: ['api / build', 'web / build'], red: [], pending: [] });
  // the older run ended later: the one that started last is the current one
  assert.deepEqual(checksVerdict([run('api', 'SUCCESS', '2026-12-13T09:00:00Z', '2026-12-13T11:00:00Z'), run('api', 'FAILURE', '2026-12-13T10:00:00Z', '2026-12-13T10:05:00Z')]).red, ['build']);
  // a commit status and a check run of the same name are two checks, as main protection counts them
  assert.deepEqual(checksVerdict([{ name: 'check', workflowName: 'crew', status: 'COMPLETED', conclusion: 'FAILURE', startedAt: '2026-12-13T09:00:00Z' }, { context: 'check', state: 'SUCCESS', startedAt: '2026-12-13T10:00:00Z' }]).red, ['crew / check']);
});

test('#284: a check that has not finished is pending, also next to an older green result', () => {
  const none = '0001-01-01T00:00:00Z'; // what gh prints for a missing time
  const done = { name: 'check', workflowName: 'crew', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-13T09:00:00Z', completedAt: '2026-12-13T09:05:00Z' };
  for (const [status, startedAt] of [['IN_PROGRESS', '2026-12-13T10:00:00Z'], ['QUEUED', none]]) {
    const again = { ...done, status, conclusion: '', startedAt, completedAt: none };
    for (const rollup of [[done, again], [again, done]]) assert.deepEqual(checksVerdict(rollup), { ok: false, green: [], red: [], pending: ['check'] }, status);
  }
});

test('two runs of one check at the same time both have to pass; a rerun starts after the old one ended', () => {
  const at = (t) => `2026-12-13T10:${t}Z`;
  const run = (conclusion, from, to, over = {}) => ({ name: 'check', workflowName: 'crew', status: 'COMPLETED', conclusion, startedAt: at(from), completedAt: at(to), ...over });
  const red = { ok: false, green: [], red: ['check'], pending: [] };
  const ok = { ok: true, green: ['check'], red: [], pending: [] };
  const cases = [
    ['the red one started first and ended last', [run('FAILURE', '00:00', '10:00'), run('SUCCESS', '00:03', '05:00')], red],
    ['the red one started first and ended first', [run('FAILURE', '00:00', '02:00'), run('SUCCESS', '00:03', '05:00')], red],
    ['the red one started last', [run('SUCCESS', '00:00', '05:00'), run('FAILURE', '00:03', '02:00')], red],
    ['started in the same second', [run('FAILURE', '00:00', '02:00'), run('SUCCESS', '00:00', '05:00')], red],
    ['both green', [run('SUCCESS', '00:00', '10:00'), run('SUCCESS', '00:03', '05:00')], ok],
    ['a rerun after the red one ended', [run('FAILURE', '00:00', '02:00'), run('SUCCESS', '02:10', '05:00')], ok],
    ['a run that starts the second the old one ends', [run('CANCELLED', '00:00', '02:00'), run('SUCCESS', '02:00', '05:00')], ok],
    ['two at the same time, then a rerun of the red one', [run('FAILURE', '00:00', '02:00'), run('SUCCESS', '00:03', '01:00'), run('SUCCESS', '03:00', '05:00')], ok],
    ['a red one without times', [run('FAILURE', '00:00', '02:00', { startedAt: null, completedAt: null }), run('SUCCESS', '03:00', '05:00')], red],
    ['a later run that was skipped', [run('FAILURE', '00:00', '02:00'), run('SKIPPED', '03:00', '03:00')], red],
    ['only skipped', [run('SKIPPED', '00:00', '00:00')], ok],
    // GitHub starts the next run of a concurrency group first and then notes the end of the one it cancels
    ['cancelled by a run that started before it ended', [run('CANCELLED', '52:39', '52:40'), run('SUCCESS', '52:39', '52:42')], ok],
    ['the same, a second apart', [run('CANCELLED', '52:38', '52:40'), run('SUCCESS', '52:39', '52:42')], ok],
    ['the same, and that run is red', [run('CANCELLED', '52:39', '52:40'), run('FAILURE', '52:39', '52:42')], red],
    ['the same, and that run has not finished', [run('CANCELLED', '52:39', '52:40'), run('', '52:39', '52:42', { status: 'IN_PROGRESS' })], { ok: false, green: [], red: [], pending: ['check'] }],
    ['cancelled one after another', [run('CANCELLED', '52:30', '52:35'), run('CANCELLED', '52:34', '52:40'), run('SUCCESS', '52:39', '52:42')], ok],
    ['the newest one was cancelled', [run('SUCCESS', '52:30', '52:40'), run('CANCELLED', '52:39', '52:42')], red],
    ['both cancelled, in the same second', [run('CANCELLED', '52:39', '52:40'), run('CANCELLED', '52:39', '52:42')], red],
    ['cancelled, and the next one was skipped', [run('CANCELLED', '52:39', '52:40'), run('SKIPPED', '52:40', '52:40')], red],
    ['a cancelled one without times', [run('CANCELLED', '52:39', '52:40', { startedAt: null, completedAt: null }), run('SUCCESS', '52:39', '52:42')], red],
  ];
  for (const [name, rollup, want] of cases) for (const order of [rollup, [...rollup].reverse()]) assert.deepEqual(checksVerdict(order), want, name);
});

const OWN = 'crew check: Failed: test';
const local = (state, description, startedAt = '2026-12-13T09:00:00Z') => ({ context: 'check', state, startedAt, description });
const actions = (conclusion, startedAt, workflowName = 'crew') => ({ name: 'check', workflowName, status: 'COMPLETED', conclusion, startedAt });

test("#284: a later green check of the crew workflow replaces the check status crew tick posted, nothing else does", () => {
  const later = actions('SUCCESS', '2026-12-13T10:00:00Z');
  for (const s of [local('FAILURE', OWN), local('PENDING', 'crew tick: running crew check on a team machine'), local('FAILURE', 'dependencies: web: npm ci --no-audit --no-fund failed')]) {
    assert.deepEqual(checksVerdict([s, later]), { ok: true, green: ['check'], red: [], pending: [] }, s.description);
  }
  const red = (...rollup) => checksVerdict(rollup).red;
  assert.deepEqual(red(local('FAILURE', 'Build failed'), later), ['status / check'], "someone else's status");
  assert.deepEqual(red(local('FAILURE', undefined), later), ['status / check'], 'a status without its text');
  assert.deepEqual(red({ ...local('FAILURE', OWN), context: 'ci' }, later), ['ci'], 'another context');
  assert.deepEqual(red(local('FAILURE', OWN), actions('SUCCESS', '2026-12-13T08:00:00Z')), ['status / check'], 'an older run');
  assert.deepEqual(red(local('FAILURE', OWN), actions('SUCCESS', '2026-12-13T10:00:00Z', 'docs')), ['status / check'], 'a job of another workflow');
  assert.deepEqual(red(local('FAILURE', OWN), actions('SKIPPED', '2026-12-13T10:00:00Z')), ['status / check'], 'a skipped job checked nothing');
  assert.deepEqual(red(local('SUCCESS', 'crew check: ok'), actions('FAILURE', '2026-12-13T10:00:00Z')), ['crew / check'], 'a red run stays red');
});

test("#284: gh pr view leaves out the text of a status, so crew pr merge asks for it; without a newer run the message says what clears it", async () => {
  const { description: _text, ...stuck } = local('PENDING', '');
  const statuses = { code: 0, stdout: JSON.stringify({ statuses: [{ context: 'check', state: 'pending', description: 'crew tick: running crew check on a team machine' }] }) };
  const merge = async (rollup, api = statuses) => {
    const w = world({ pr: prView({ statusCheckRollup: rollup }) });
    const { gh } = w.deps;
    const asked = [];
    w.deps.gh = (args) => (args[0] === 'api' ? (asked.push(args[1]), api) : gh(args));
    return { r: await prMerge.run({ pr: 7 }, w.deps), asked, w };
  };
  const cleared = await merge([...green, stuck, actions('SUCCESS', '2026-12-13T10:00:00Z')]);
  assert.equal(cleared.r.status, 'success', cleared.r.summary);
  assert.deepEqual(cleared.asked, [`repos/{owner}/{repo}/commits/${SHA}/status?per_page=100`], 'the latest status of each context');
  assert.deepEqual((await merge(green)).asked, [], 'nothing to ask when all is green');

  const alone = await merge([...green, stuck]);
  assert.equal(alone.r.error.code, 'checks_not_green');
  assert.match(alone.r.error.cause_hint, /crew tick/);
  assert.match(alone.r.error.retry, /push a commit/);
  assert.equal(alone.w.mergeCall(), undefined);

  const unread = await merge([...green, stuck, actions('SUCCESS', '2026-12-13T10:00:00Z')], { code: 1, stderr: 'HTTP 502' });
  assert.equal(unread.r.error.code, 'checks_not_green', 'the text was not read: the status counts');
});

test('happy path: merges the head it checked, marks done, closes, cleans, pulls', async () => {
  const w = world();
  const r = await prMerge.run({ pr: 7 }, w.deps);
  assert.equal(r.status, 'success', r.summary);
  assert.deepEqual(w.mergeCall().slice(1), ['pr', 'merge', '7', '--merge', '--delete-branch', '--match-head-commit', SHA]);
  assert.deepEqual(w.done, [42]);
  assert.ok(w.calls.some((c) => c[1] === 'issue' && c[2] === 'close' && c[3] === '42'));
  assert.ok(w.calls.some((c) => c[0] === 'git' && c[1] === 'pull'));
  assert.equal(r.artifacts.merge_commit, 'feedbeef00');
  assert.match(r.summary, /Merged PR #7 at abc1234 .*task #42 done, main updated/);
});

for (const [name, over, code] of [
  ['red checks', { statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }] }, 'checks_not_green'],
  ['running checks', { statusCheckRollup: [{ name: 'test', status: 'IN_PROGRESS' }] }, 'checks_not_green'],
  ['no checks', { statusCheckRollup: [] }, 'checks_not_green'],
  ['green, but not all checks were read (#258)', { checksUnread: true }, 'checks_unread'],
  ['not open', { state: 'CLOSED' }, 'pr_not_open'],
  ['a draft', { isDraft: true }, 'pr_draft'],
  ['a conflict', { mergeable: 'CONFLICTING' }, 'conflict'],
]) {
  test(`refuses without merging: ${name}`, async () => {
    const w = world({ pr: prView(over) });
    const r = await prMerge.run({ pr: 7 }, w.deps);
    assert.equal(r.error?.code, code, r.summary);
    assert.equal(w.mergeCall(), undefined);
  });
}

test('refuses when the head moved past the commit the human checked', async () => {
  const w = world();
  const r = await prMerge.run({ pr: 7, expected_head: '1111111' }, w.deps);
  assert.equal(r.error.code, 'head_moved');
  assert.equal(w.mergeCall(), undefined);
  assert.equal((await prMerge.run({ pr: 7, expected_head: 'ABC1234' }, world().deps)).status, 'success');
});

test('head_moved prints the full head and the exact requested prefix when the first seven characters match', async () => {
  const w = world();
  const expected = 'ABC1234C';
  assert.equal(expected.slice(0, 7).toLowerCase(), SHA.slice(0, 7));
  const r = await prMerge.run({ pr: 7, expected_head: expected }, w.deps);
  assert.equal(r.error.code, 'head_moved');
  assert.equal(r.summary, `PR #7 head is ${SHA}, not ${expected}: something was pushed after you checked it`);
  assert.equal(r.error.retry, 'look at the new commits (gh pr view 7 --json commits), then crew pr merge 7 --expected-head abc1234');
  assert.equal(w.mergeCall(), undefined);
  assert.deepEqual(w.done, []);
});

test('the merge is judged by GitHub state, not by the exit code of gh', async () => {
  const refused = world({ merge: { code: 1, stderr: 'Required status check "check" is expected' }, mergedAfter: false });
  const r = await prMerge.run({ pr: 7 }, refused.deps);
  assert.equal(r.error.code, 'merge_failed');
  assert.match(r.summary, /Required status check/);
  assert.deepEqual(refused.done, [], 'no follow-up after a refused merge');

  const branchStuck = world({ merge: { code: 1, stderr: 'failed to delete local branch crew/42-fix: checked out at worktree' } });
  const b = await prMerge.run({ pr: 7 }, branchStuck.deps);
  assert.equal(b.status, 'warning');
  assert.match(b.summary, /^Merged PR #7/);
  assert.ok(b.next_actions.some((a) => /git push origin --delete crew\/42-fix/.test(a)));
  assert.deepEqual(branchStuck.done, [42], 'the task is still finished');
});

test('a follow-up step that fails is a warning that names the command; the merge stands', async () => {
  const w = world({ close: { code: 1, stderr: 'HTTP 502' } });
  w.deps.setDone = () => ({ status: 'error', summary: 'not_owner' });
  w.deps.cleanup = () => { throw new Error('disk'); };
  const r = await prMerge.run({ pr: 7 }, w.deps);
  assert.equal(r.status, 'warning');
  assert.match(r.summary, /^Merged PR #7/);
  for (const cmd of [/crew task status 42 done --force/, /gh issue close 42/, /crew task cleanup/]) assert.ok(r.next_actions.some((a) => cmd.test(a)), String(cmd));
});

test('#287: the folder of the merged task stays: the reason is said; folders of other tasks are not listed', async () => {
  const w = world();
  w.deps.cleanup = () => ({ status: 'success', artifacts: { removed: [], kept: ['/repo.worktrees/142 — has uncommitted changes', '/repo.worktrees/42 — has git-ignored files that would be lost with it: .env', '/repo.worktrees/5 — task #5 is still open'] } });
  const r = await prMerge.run({ pr: 7 }, w.deps);
  assert.deepEqual(r.next_actions, ['the task folder stays: /repo.worktrees/42 — has git-ignored files that would be lost with it: .env']);
});

test('an issue GitHub already closed is not closed again', async () => {
  const w = world({ issueState: 'CLOSED' });
  const r = await prMerge.run({ pr: 7 }, w.deps);
  assert.equal(r.status, 'success');
  assert.equal(w.calls.some((c) => c[2] === 'close'), false);
});

test('the task comes from the branch when the body has no Closes; none at all is a warning', async () => {
  const fromBranch = world({ pr: prView({ body: 'no link' }) });
  await prMerge.run({ pr: 7 }, fromBranch.deps);
  assert.deepEqual(fromBranch.done, [42]);
  const none = world({ pr: prView({ body: '', headRefName: 'feature/x' }) });
  const r = await prMerge.run({ pr: 7 }, none.deps);
  assert.equal(r.status, 'warning');
  assert.ok(r.next_actions.some((a) => /no linked task/.test(a)));
  assert.deepEqual(none.done, []);
});

test('the main folder is fast-forwarded only on the base branch and clean', async () => {
  for (const [opts, why] of [[{ branch: 'crew/9-x' }, /on crew\/9-x, not main: not pulled/], [{ dirty: ' M a.js' }, /uncommitted changes: not pulled/]]) {
    const w = world(opts);
    const r = await prMerge.run({ pr: 7 }, w.deps);
    assert.equal(r.status, 'warning');
    assert.ok(r.next_actions.some((a) => why.test(a)), String(why));
    assert.equal(w.calls.some((c) => c[1] === 'pull'), false);
  }
});

test('dry run merges nothing; the command is human only (not over MCP)', async () => {
  const w = world();
  const r = await prMerge.run({ pr: 7, dry_run: true }, w.deps);
  assert.match(r.summary, /^Would merge PR #7 at abc1234 \(risk:med, checks green: .*\), then finish task #42/);
  assert.equal(w.mergeCall(), undefined);
  assert.equal(findCommand(['pr', 'merge', '7']).name, 'pr merge');
  assert.equal(agentCommands.some((c) => c.name === 'pr merge'), false);
});
