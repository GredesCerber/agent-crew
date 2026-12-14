// #80: crew-guard failed a PR for paperwork (not_crew_pr, closes, agent_trailer, outdated_crew), and teams answered with
// admin merges that skip every rule. The four are advisories now: reported, never failing. What protects the code stays:
// the task is taken from the branch, and a review never comes from the account behind unattributed work. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { evaluateGuard, reviewMarker, waiveMarker, taskOfBranch, WAIVABLE } from '../src/core/guard.js';
import { guardReads, prCommits, guardTask, prRisk } from '../src/commands/guard.js';

const HEAD = 'a'.repeat(40);
const RAW = 'b'.repeat(40);
const CODE = [
  { filename: 'src/app.js', status: 'modified', additions: 3, deletions: 1, changes: 4 },
  { filename: 'test/app.test.js', status: 'modified', additions: 5, deletions: 0, changes: 5 },
];
const NO_REVIEW = { review: { approvals: 0 } };
const says = (login, body, authorAssociation = 'MEMBER') => ({ body, author: { login }, authorAssociation, createdAt: '2026-12-05T10:00:00Z' });
const approve = (login, agent) => says(login, reviewMarker({ verdict: 'approve', agent, sha: HEAD }));
const waive = (rule) => says('cap', waiveMarker({ rule, sha: HEAD.slice(0, 12) }), 'OWNER');
const names = (list) => list.map((x) => x.rule).sort();
const advisory = (r, rule) => r.advisories.find((a) => a.rule === rule);

// what gh pr create leaves behind on a task branch: commits made with crew commit, a description with no crew lines
const BY_HAND = { files: CODE, body: 'Scientific Instrument pilot', headRef: 'crew/289-scientific-instrument-pilot', commits: [{ sha: HEAD, agent: 'claude@pc', login: 'dev' }], headSha: HEAD, prLogin: 'dev' };

test('#80 a PR opened with gh from a task branch is not failed: the task comes from the branch, the paperwork is reported', () => {
  const r = evaluateGuard({ ...BY_HAND, config: NO_REVIEW });
  assert.equal(r.state, 'success', JSON.stringify(r.problems));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(names(r.advisories), ['closes', 'not_crew_pr']);
  assert.equal(r.issue, 289, 'the rules that read the task still have one');
  assert.match(advisory(r, 'closes').message, /Closes #289/, 'it says what to add so that the merge closes the task');
  assert.match(r.description, /^advisory: .*not_crew_pr/);
});

test('#80 the review is still required: the same PR waits for another agent when the repo asks for an approval', () => {
  const r = evaluateGuard(BY_HAND);
  assert.equal(r.state, 'pending');
  assert.match(r.description, /waiting for review/);
});

test('#80 a PR that names no task at all is reported, not failed', () => {
  const r = evaluateGuard({ ...BY_HAND, headRef: 'fix-typo', config: NO_REVIEW });
  assert.equal(r.state, 'success');
  assert.equal(r.issue, null);
  assert.match(advisory(r, 'closes').message, /names no task/);
});

test('#80 the task from the branch keeps the task rules: a tests task still touches only its own folder', () => {
  const r = evaluateGuard({ ...BY_HAND, headRef: 'crew/7-tests-for-t2', issueBody: '<!-- crew:tests-for task=T2 -->', config: NO_REVIEW });
  assert.deepEqual(names(r.problems), []);
  assert.deepEqual(names(r.advisories).filter((n) => n === 'tests_task_scope'), ['tests_task_scope']);
});

test('#80 a commit without an Agent trailer is reported with its commits and does not fail the PR', () => {
  const r = evaluateGuard({ files: CODE, body: 'Closes #12\n\n**Agent:** `claude@pc`', headSha: HEAD, commits: [{ sha: HEAD, agent: 'claude@pc', login: 'ann' }, { sha: RAW, agent: null, login: 'bob' }], config: NO_REVIEW });
  assert.equal(r.state, 'success');
  assert.deepEqual(r.problems, []);
  assert.deepEqual(advisory(r, 'agent_trailer').commits, [RAW]);
});

test('#80 a review never comes from the GitHub account that wrote an unattributed commit; a human waiver lifts it', () => {
  const pr = { files: CODE, body: 'Closes #12\n\n**Agent:** `claude@pc`', headSha: HEAD, prLogin: 'ann', commits: [{ sha: HEAD, agent: 'claude@pc', login: 'ann' }, { sha: RAW, agent: null, login: 'bob' }] };
  const own = evaluateGuard({ ...pr, comments: [approve('bob', 'codex@lap')] });
  assert.equal(own.state, 'pending', 'bob wrote a commit nobody can attribute: an approval from bob\'s account is not a second pair of eyes');
  assert.deepEqual(own.review.approvals, []);

  const other = evaluateGuard({ ...pr, comments: [approve('carl', 'codex@lap')] });
  assert.equal(other.state, 'success');
  assert.deepEqual(other.review.approvals, ['codex@lap']);

  const waived = evaluateGuard({ ...pr, comments: [approve('bob', 'codex@lap'), waive('agent_trailer')] });
  assert.equal(waived.state, 'success', 'a human looked at the commit and recorded it');
  assert.deepEqual(waived.waived, ['agent_trailer']);
  assert.equal(advisory(waived, 'agent_trailer'), undefined);

  // GitHub does not always know the account of a commit: the account that opened the PR stands in for it
  const unknown = evaluateGuard({ ...pr, commits: [{ sha: HEAD, agent: 'claude@pc', login: 'ann' }, { sha: RAW, agent: null, login: null }], comments: [approve('ann', 'codex@lap')] });
  assert.equal(unknown.state, 'pending');
});

test('#80 a PR opened with a crew older than the repo pins is reported, not failed', () => {
  const body = 'Closes #1\n\n**Agent:** `claude@pc`\n<!-- crew:pr version=0.6.0 -->';
  const r = evaluateGuard({ files: CODE, body, headSha: HEAD, requiredVersion: '0.7.1', commits: [{ sha: HEAD, agent: 'claude@pc', login: 'ann' }], config: NO_REVIEW });
  assert.equal(r.state, 'success');
  assert.match(advisory(r, 'outdated_crew').message, /0\.6\.0.*0\.7\.1/);
});

test('#80 the rules that protect the code still fail the PR, and only they are its problems', () => {
  const r = evaluateGuard({ ...BY_HAND, files: [...CODE, { filename: '.github/workflows/ci.yml', status: 'modified', additions: 1, deletions: 1, changes: 2 }], config: NO_REVIEW });
  assert.equal(r.state, 'failure');
  assert.deepEqual(names(r.problems), ['protected_paths']);
  assert.equal(r.description, 'protected_paths');
  assert.deepEqual(names(r.advisories), ['closes', 'not_crew_pr'], 'the paperwork is still on record');
});

test('#80 crew pr waive still works: a waived paperwork rule leaves the report and is listed as waived', () => {
  assert.deepEqual(WAIVABLE, ['closes', 'agent_trailer', 'not_crew_pr'], 'the list a human may waive is unchanged');
  const r = evaluateGuard({ ...BY_HAND, headRef: 'fix-typo', comments: [waive('closes'), waive('not_crew_pr')], config: NO_REVIEW });
  assert.equal(r.state, 'success');
  assert.deepEqual(r.advisories, []);
  assert.deepEqual([...r.waived].sort(), ['closes', 'not_crew_pr']);
  assert.match(r.description, /\(waived: closes, not_crew_pr\)$/);
});

test('#80 taskOfBranch: the task number of a crew task branch, null for anything else', () => {
  assert.equal(taskOfBranch('crew/289-scientific-instrument-pilot'), 289);
  assert.equal(taskOfBranch('hk/7-old-prefix'), 7);
  assert.equal(taskOfBranch('crew/upgrade-0.19.0'), null);
  assert.equal(taskOfBranch('main'), null);
  assert.equal(taskOfBranch(null), null);
});

test('#80 crew guard reads what the new rules need: the branch of the PR and the account of each commit', () => {
  const view = guardReads(7, '/proj')[0].args;
  assert.ok(view[view.indexOf('--json') + 1].split(',').includes('headRefName'), 'the PR read asks for the branch');

  const lines = [
    { sha: HEAD, message: 'feat: x\n\nAgent: claude@pc\nIssue: #1', parents: [{ sha: 'p' }], login: 'ann' },
    { sha: RAW, message: 'fix by hand', parents: [{ sha: HEAD }], login: 'bob' },
    { sha: 'c'.repeat(40), message: 'no account behind this one', parents: [{ sha: RAW }], login: null },
  ];
  let asked = null;
  const commits = prCommits(7, import.meta.dirname, (args) => { asked = args; return { stdout: lines.map((l) => JSON.stringify(l)).join('\n') }; });
  assert.match(asked[asked.indexOf('--jq') + 1], /login: \.author\.login/, 'the commits read asks for the account');
  assert.deepEqual(commits, [{ sha: HEAD, agent: 'claude@pc', login: 'ann' }, { sha: RAW, agent: null, login: 'bob' }, { sha: 'c'.repeat(40), agent: null, login: null }]);
});

test('#80 the task and the risk of a PR made outside crew: the description first, then the branch and the task', () => {
  assert.equal(guardTask({ body: 'Closes #5', headRefName: 'crew/9-x' }), 5, 'what the description says wins');
  assert.equal(guardTask({ body: 'made by hand', headRefName: 'crew/9-x' }), 9);
  assert.equal(guardTask({ body: 'made by hand', headRefName: 'fix-typo' }), null);

  assert.equal(prRisk([{ name: 'risk:low' }], [{ name: 'risk:high' }]), 'low', 'the label crew pr open copied to the PR wins');
  assert.equal(prRisk([], [{ name: 'area:api' }, { name: 'risk:high' }]), 'high', 'gh pr create copies no label: the task says how risky the work is');
  assert.equal(prRisk([], null), 'med');
});
