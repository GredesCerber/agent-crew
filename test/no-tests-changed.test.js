// #17: an advisory about source changes without a test change. This is not a test-quality gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGuard, reviewMarker } from '../src/core/guard.js';

const HEAD = 'd'.repeat(40);
const BODY = 'Closes #5\n\n**Agent:** `claude/opus@pc`';
const approval = { body: reviewMarker({ verdict: 'approve', agent: 'codex/gpt@pc', sha: HEAD }), author: { login: 'reviewer' }, authorAssociation: 'MEMBER', createdAt: '2026-12-01T00:01:00Z' };
const file = (filename, status = 'modified', extra = {}) => ({ filename, status, changes: 2, ...extra });
const source = file('web/src/client.ts');
const guard = (files, overrides = {}) => evaluateGuard({
  files, body: BODY, commits: [{ agent: 'claude/opus@pc' }], headSha: HEAD,
  comments: [approval], issueTrusted: true, risk: 'med', issueRisk: 'med',
  createdAt: '2026-12-01T00:00:00Z', now: Date.parse('2026-12-01T00:05:00Z'),
  config: { phase: 'build', review: { require: 'other-vendor', approvals: 1 } },
  ...overrides,
});
const advisory = (r) => r.advisories.find((a) => a.rule === 'no_tests_changed');

test('source-only change is advisory, not failure or review bypass', () => {
  const good = guard([source]);
  assert.equal(good.state, 'success');
  assert.equal(good.problems.length, 0);
  assert.deepEqual(advisory(good).files, ['web/src/client.ts']);
  assert.match(good.description, /no_tests_changed/);
  assert.ok(good.description.length <= 140);
  const pending = guard([source], { comments: [] });
  assert.equal(pending.state, 'pending');
  assert.ok(advisory(pending));
  const blocked = guard([source, file('crew.config.json')]);
  assert.equal(blocked.state, 'failure');
  assert.ok(blocked.problems.some(p => p.rule === 'protected_paths'));
  assert.ok(advisory(blocked));
});

test('actual test changes and documentation-only changes need no advisory', () => {
  for (const name of ['web/src/client.test.ts', 'tests/test_client.py', 'tests/acceptance/login.js', 'pkg/client_test.go']) {
    assert.equal(advisory(guard([source, file(name, 'added')])), undefined, name);
  }
  assert.equal(advisory(guard([source, file('web/src/client.spec.ts')])), undefined);
  assert.equal(advisory(guard([file('README.md'), file('docs/example.js')])), undefined);
  assert.equal(advisory(guard([file('web/src/client.test.ts')])), undefined);
});

test('deleting or merely renaming a test is not evidence of adding or changing a test', () => {
  assert.ok(advisory(guard([source, file('web/src/client.test.ts', 'removed')])));
  assert.ok(advisory(guard([source, file('web/src/client.spec.ts', 'renamed', { previous_filename: 'web/src/client.test.ts', changes: 0 })])));
  assert.equal(advisory(guard([source, file('web/src/client.spec.ts', 'renamed', { previous_filename: 'web/src/client.test.ts', changes: 4 })])), undefined);
  assert.ok(advisory(guard([file('web/src/client.ts', 'removed')])));
});

test('pure pending-to-acceptance promotion counts as supplied test evidence', () => {
  assert.equal(advisory(guard([source, file('tests/acceptance/login.js', 'renamed', { previous_filename: 'tests/pending/T1/login.js', changes: 0 })])), undefined);
});

test('only a trusted linked task may record a low-risk or reasoned exception', () => {
  const low = guard([source], { issueRisk: 'low' });
  assert.equal(advisory(low), undefined);
  assert.match(low.test_change_exception, /risk:low/);
  assert.ok(advisory(guard([source], { risk: 'low' })), 'PR label alone is not the task label');
  const reason = guard([source], { issueBody: 'No test change: existing test exercises the refactor' });
  assert.equal(advisory(reason), undefined);
  assert.equal(reason.test_change_exception, 'existing test exercises the refactor');
  assert.ok(advisory(guard([source], { issueBody: 'No test change:   ' })));
  assert.ok(advisory(guard([source], { issueBody: 'No test change:\n## Other section' })));
  assert.ok(advisory(guard([source], { issueTrusted: false, issueRisk: 'low', issueBody: 'No test change: skip' })));
});
