// #53: a captain's PR that changes the rules or CI (crew.config.json, .github/, AGENTS.md, ...) was red by design, so
// the only way in was an admin merge, which skips every rule and which agent hosts refuse. Review instead of bypass:
// such a PR, opened by the captain's GitHub account with only the captain's commits, waits for an approval that comes
// from another member's GitHub account. Everyone else's PR, and a solo project, stay as they were. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { evaluateGuard, reviewMarker, reviewPolicy, OUTSIDE_REVIEW } from '../src/core/guard.js';
import { prQueue } from '../src/core/queue.js';
import { prCommitList, prCommits } from '../src/commands/guard.js';

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const RULES = [{ filename: 'AGENTS.md', status: 'modified', additions: 2, deletions: 1, changes: 3 }];
const BODY = 'Closes #12\n\n**Agent:** `claude@cap-pc`';
// #84: the team turns this way in on itself; without the switch nothing below applies (the tests at the end)
const ON = { captain_rule_changes: true };
const TEAM = { captain: 'Cap', review: ON };
const says = (login, body, authorAssociation = 'MEMBER') => ({ body, author: { login }, authorAssociation, createdAt: '2026-12-06T10:00:00Z' });
const approve = (login, agent, assoc) => says(login, reviewMarker({ verdict: 'approve', agent, sha: HEAD }), assoc);
const names = (list) => list.map((x) => x.rule).sort();

/** The captain's own PR: opened by the captain's account, every commit from it. */
const mine = (extra = {}) => ({ files: RULES, body: BODY, headSha: HEAD, prLogin: 'cap', commits: [{ sha: HEAD, agent: 'claude@cap-pc', login: 'cap' }], config: TEAM, ...extra });

test('#53 the captain\'s PR that changes the rules is not failed: it waits for a review from another GitHub account', () => {
  const r = evaluateGuard(mine());
  assert.equal(r.state, 'pending', JSON.stringify(r.problems));
  assert.deepEqual(r.problems, []);
  assert.ok(r.description.startsWith(OUTSIDE_REVIEW), `the queue reads this start: ${r.description}`);
  const told = r.advisories.find((a) => a.rule === 'protected_by_captain');
  assert.deepEqual(told?.files, ['AGENTS.md'], 'the change stays reported');
});

test('#53 a second agent on the captain\'s own account does not lift it; an agent on another member\'s account does', () => {
  const own = evaluateGuard(mine({ comments: [approve('cap', 'codex@cap-pc')] }));
  assert.equal(own.state, 'pending', 'one person with two agents is not a second look');
  assert.ok(own.description.startsWith(OUTSIDE_REVIEW), own.description);
  assert.deepEqual(own.review.approvals, ['codex@cap-pc'], 'the ordinary review is counted as before');

  const other = evaluateGuard(mine({ comments: [approve('Ann', 'codex@ann-pc')] }));
  assert.equal(other.state, 'success', JSON.stringify(other));
  assert.deepEqual(other.problems, []);
  assert.ok(other.advisories.some((a) => a.rule === 'protected_by_captain'), 'still named after it passes: the digest and crew guard show it');
  assert.match(other.description, /protected_by_captain/);
});

test('#53 an approval from someone who is not a member of the repo counts for nothing', () => {
  const r = evaluateGuard(mine({ comments: [approve('stranger', 'codex@x', 'NONE')] }));
  assert.equal(r.state, 'pending');
});

test('#53 the waiting text comes first even when the PR has other things to report', () => {
  const r = evaluateGuard(mine({ body: 'no crew lines here', headRef: 'plan-change' }));
  assert.equal(r.state, 'pending');
  assert.ok(r.description.startsWith(OUTSIDE_REVIEW), r.description);
  assert.ok(r.description.length <= 140);
});

test('#53 anyone else\'s PR that changes the rules is failed as before, reviewed or not', () => {
  const r = evaluateGuard(mine({ prLogin: 'ann', commits: [{ sha: HEAD, agent: 'claude@ann-pc', login: 'ann' }], body: 'Closes #12\n\n**Agent:** `claude@ann-pc`', comments: [approve('cap', 'codex@cap-pc')] }));
  assert.equal(r.state, 'failure');
  assert.deepEqual(names(r.problems), ['protected_paths']);
});

test('#53 a commit from another account, or from no known account, on the captain\'s PR keeps the rule', () => {
  for (const login of ['ann', null, undefined]) {
    const r = evaluateGuard(mine({ commits: [{ sha: HEAD, agent: 'claude@cap-pc', login: 'cap' }, { sha: OTHER, agent: 'claude@ann-pc', login }], comments: [approve('ann', 'codex@ann-pc')] }));
    assert.equal(r.state, 'failure', `login ${login}`);
    assert.deepEqual(names(r.problems), ['protected_paths']);
    assert.ok(r.problems[0].message.includes(OTHER.slice(0, 7)), `it names the commit: ${r.problems[0].message}`);
  }
});

test('#53 a merge commit from another account keeps the rule too: a merge can carry a change of its own', () => {
  // crew-guard leaves merge commits out of the Agent-trailer rule, so the accounts are read from the full list
  const r = evaluateGuard(mine({ commitAccounts: [{ sha: HEAD, login: 'cap' }, { sha: OTHER, login: 'ann' }], comments: [approve('ann', 'codex@ann-pc')] }));
  assert.equal(r.state, 'failure');
  assert.ok(r.problems[0].message.includes(OTHER.slice(0, 7)), r.problems[0].message);

  const list = [
    JSON.stringify({ sha: HEAD, message: 'docs: rules\n\nAgent: claude@cap-pc', parents: [{ sha: 'p1' }], login: 'cap' }),
    JSON.stringify({ sha: OTHER, message: 'Merge branch main', parents: [{ sha: 'p1' }, { sha: 'p2' }], login: 'ann' }),
  ].join('\n');
  const fetch = () => ({ stdout: list });
  const all = prCommitList(7, process.cwd(), fetch);
  assert.deepEqual(all.map((c) => [c.sha, c.login]), [[HEAD, 'cap'], [OTHER, 'ann']], 'the full list keeps the merge and its account');
  assert.deepEqual(prCommits(7, process.cwd(), fetch, all).map((c) => c.sha), [HEAD], 'the trailer rule still skips it');
});

test('#53 a PR whose commits could not be read is not taken for the captain\'s', () => {
  const r = evaluateGuard(mine({ commits: [] }));
  assert.equal(r.state, 'failure');
  assert.deepEqual(names(r.problems), ['protected_paths']);
});

test('#53 a solo project and a project with no captain are unchanged', () => {
  const solo = evaluateGuard(mine({ config: { captain: 'cap', solo: true, review: { approvals: 0, approvals_high: 0, ...ON } } }));
  assert.equal(solo.state, 'failure');
  assert.deepEqual(names(solo.problems), ['protected_paths']);
  const none = evaluateGuard(mine({ config: { review: ON } }));
  assert.equal(none.state, 'failure');
  assert.deepEqual(names(none.problems), ['protected_paths']);
});

test('#53 a repo that asks for no agent review still asks for the other account', () => {
  const cfg = { captain: 'cap', review: { approvals: 0, approvals_high: 0, ...ON } };
  assert.equal(evaluateGuard(mine({ config: cfg })).state, 'pending');
  assert.equal(evaluateGuard(mine({ config: cfg, comments: [approve('ann', 'codex@ann-pc')] })).state, 'success');
});

test('#53 the other rules still fail the captain\'s PR', () => {
  const secret = evaluateGuard(mine({ files: [...RULES, { filename: '.env', status: 'added', additions: 1, deletions: 0, changes: 1, patch: '+KEY=1' }], comments: [approve('ann', 'codex@ann-pc')] }));
  assert.equal(secret.state, 'failure');
  assert.ok(names(secret.problems).includes('secret_suspected'), JSON.stringify(secret.problems));
  assert.ok(!names(secret.problems).includes('protected_paths'));

  const changes = evaluateGuard(mine({ comments: [says('ann', reviewMarker({ verdict: 'changes', agent: 'codex@ann-pc', sha: HEAD }))] }));
  assert.equal(changes.state, 'failure');
  assert.deepEqual(names(changes.problems), ['changes_requested']);
});

// #84: the way in is a switch the team turns on (crew.config.json → review.captain_rule_changes). It is off unless the
// config on main says true, and crew.config.json is itself a protected file, so a human turns it on.
test('#84 without the switch the captain\'s PR that changes the rules is failed as before #53, reviewed or not', () => {
  for (const config of [{ captain: 'cap' }, { captain: 'cap', review: {} }, { captain: 'cap', review: { captain_rule_changes: false } }, { captain: 'cap', review: { captain_rule_changes: 'yes' } }]) {
    const r = evaluateGuard(mine({ config, comments: [approve('ann', 'codex@ann-pc')] }));
    assert.equal(r.state, 'failure', JSON.stringify(config));
    assert.deepEqual(names(r.problems), ['protected_paths']);
    assert.ok(!r.advisories.some((a) => a.rule === 'protected_by_captain'));
    assert.ok(!r.description.startsWith(OUTSIDE_REVIEW), 'the queue is told nothing new');
  }
});

test('#84 the failure tells the captain about the switch, and nobody else', () => {
  const cap = evaluateGuard(mine({ config: { captain: 'cap' } }));
  assert.match(cap.problems[0].message, /review\.captain_rule_changes/);
  assert.match(cap.problems[0].message, /merges as admin/, 'what works today comes first');
  const ann = evaluateGuard(mine({ config: { captain: 'cap' }, prLogin: 'ann', commits: [{ sha: HEAD, agent: 'claude@ann-pc', login: 'ann' }] }));
  assert.doesNotMatch(ann.problems[0].message, /captain_rule_changes/);
});

test('#84 the switch is part of the review policy, off by default', () => {
  assert.equal(reviewPolicy({}).captain_rule_changes, false);
  assert.equal(reviewPolicy({ review: { captain_rule_changes: true } }).captain_rule_changes, true);
  assert.equal(reviewPolicy({ review: { captain_rule_changes: 1 } }).captain_rule_changes, false, 'only true turns it on');
});

// The queue has no file list. It follows crew-guard: a pending status that starts with OUTSIDE_REVIEW is a PR that
// still needs the other account, however many approvals it has.
const queued = (comments, guard) => ({
  number: 7, title: 'plan change', body: BODY, headRefOid: HEAD, createdAt: '2026-12-06T09:00:00Z', isDraft: false, author: { login: 'cap' }, labels: [], comments,
  commits: [{ oid: HEAD, messageHeadline: 'docs: rules', messageBody: 'Agent: claude@cap-pc' }],
  statusCheckRollup: [{ name: 'check', conclusion: 'SUCCESS' }, { context: 'crew-guard', state: 'PENDING', description: guard }],
});
const NOW = Date.parse('2026-12-06T09:10:00Z');

test('#53 the queue hands the captain\'s PR to an agent on another account, even when the captain\'s second agent approved it', () => {
  const pr = queued([approve('cap', 'codex@cap-pc')], `${OUTSIDE_REVIEW} (the PR changes rules or CI): 0/1`);
  const ann = prQueue([pr], { me: 'claude@ann-pc', login: 'ann', config: TEAM, now: NOW })[0];
  assert.equal(ann.kind, 'review', JSON.stringify(ann));
  assert.equal(ann.reviewable, true);

  const cap = prQueue([pr], { me: 'gemini@cap-pc', login: 'CAP', config: TEAM, now: NOW })[0];
  assert.equal(cap.kind, 'review');
  assert.equal(cap.reviewable, false);
  assert.match(cap.why_not, /another GitHub account/);
});

test('#53 an ordinary approved PR whose crew-guard is still pending is left alone', () => {
  const pr = queued([approve('cap', 'codex@cap-pc')], 'waiting for review by another agent: 0/1');
  const q = prQueue([pr], { me: 'claude@ann-pc', login: 'ann', config: TEAM, now: NOW })[0];
  assert.equal(q.kind, 'checks', JSON.stringify(q));
});
