// #16: test reductions are visible, not assumed to be defects. Offline fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGuard, reviewMarker } from '../src/core/guard.js';

const HEAD = 'd'.repeat(40);
const BODY = 'Closes #5\n\n**Agent:** `claude/opus@pc`';
const approval = { body: reviewMarker({ verdict: 'approve', agent: 'codex/gpt@pc', sha: HEAD }), author: { login: 'reviewer' }, authorAssociation: 'MEMBER' };
const file = (filename, status, additions = 0, deletions = 0, extra = {}) => ({ filename, status, additions, deletions, changes: additions + deletions, ...extra });
const path = 'spikes/app/tests/workspace.spec.mjs';
const guard = (files, overrides = {}) => evaluateGuard({
  files, body: BODY, commits: [{ agent: 'claude/opus@pc' }], headSha: HEAD,
  comments: [approval], issueTrusted: true, risk: 'med',
  config: { phase: 'discovery', review: { require: 'other-vendor', approvals: 1 } },
  ...overrides,
});
const warning = (r) => r.advisories.find(a => a.rule === 'tests_weakened');

test('deletion or net shrink of non-acceptance tests is advisory only', () => {
  for (const f of [file(path, 'removed', 0, 66), file(path, 'modified', 10, 20)]) {
    const r = guard([f]);
    assert.equal(r.state, 'success');
    assert.deepEqual(warning(r).files, [path]);
    assert.match(r.description, /tests_weakened/);
  }
  const pending = guard([file(path, 'removed')], { comments: [] });
  assert.equal(pending.state, 'pending');
  assert.ok(warning(pending));
});
test('growing, adding and unchanged renames do not imply weakened tests', () => {
  for (const f of [file(path, 'added', 10), file(path, 'modified', 20, 10), file(path, 'modified', 5, 5), file(path, 'renamed', 0, 0, { previous_filename: 'spikes/app/tests/old.spec.mjs' })]) {
    assert.equal(warning(guard([f])), undefined);
  }
  assert.equal(warning(guard([file('spikes/app/src/main.js', 'modified', 0, 10)])), undefined);
  assert.ok(warning(guard([file('spikes/app/src/old.js', 'renamed', 0, 0, { previous_filename: path })])), 'rename out of the test convention loses discovery');
});
test('task section grants exact or directory permission, never broad untrusted permission', () => {
  const f = file(path, 'removed', 0, 66);
  for (const issueBody of ['## Changes acceptance\n- `' + path + '`', '## Changes acceptance\n- spikes/app/tests/**']) {
    const r = guard([f], { issueBody });
    assert.equal(warning(r), undefined);
    assert.deepEqual(r.allowed_test_reductions, [path]);
  }
  for (const overrides of [{ issueBody: '## Goal\n' + path }, { issueBody: '## Changes acceptance\n' + path, issueTrusted: false }, { issueBody: '## Changes acceptance\nspikes/app/test/**' }]) {
    assert.ok(warning(guard([f], overrides)));
  }
});
test('custom tests_pattern follows configured test directory and basename', () => {
  const config = { phase: 'build', review: { require: 'other-vendor', approvals: 1 }, check: [{ tests_dir: 'qa', tests_pattern: '^case_.*\\.js$' }] };
  assert.ok(warning(guard([file('qa/nested/case_login.js', 'removed')], { config })));
  assert.equal(warning(guard([file('src/case_login.js', 'removed')], { config })), undefined);
});
test('existing acceptance protection is unchanged and cannot be relaxed by the advisory', () => {
  const r = guard([file('tests/acceptance/login.test.js', 'removed')], { config: { phase: 'build', review: { require: 'other-vendor', approvals: 1 } } });
  assert.equal(r.state, 'failure');
  assert.ok(r.problems.some(p => p.rule === 'acceptance_changed'));
  assert.equal(warning(r), undefined);
});
