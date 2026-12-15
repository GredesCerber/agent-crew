// #158: crew-guard blocks what can weaken a rule and only reports the rest. One list (BLOCKING_RULES) drives the split.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { evaluateGuard, BLOCKING_RULES } from '../src/core/guard.js';
import { committedGenerated } from '../src/commands/guard.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';

const HEAD = 'a'.repeat(40);
const run = (files, extra = {}) => evaluateGuard({
  body: 'Closes #12\n\n**Agent:** `claude@pc`', headSha: HEAD, createdAt: '2026-12-01T10:00:00Z', now: Date.parse('2026-12-01T10:05:00Z'),
  commits: [{ sha: HEAD, agent: 'claude@pc', login: 'ann' }], config: { ...DEFAULT_CONFIG, review: { approvals: 0 } },
  files: files.map((filename) => ({ filename, status: 'modified', additions: 1, deletions: 0, changes: 1 })), ...extra,
});
const rules = (list) => list.map((x) => x.rule);

test('red: all of agents/, the event file, .github/actions and generated files', () => {
  for (const [path, extra] of [
    ['agents/skills/x/SKILL.md', {}],
    ['events/active.json', { config: { ...DEFAULT_CONFIG, event: 'events/active.json' } }],
    ['.github/actions/x/action.yml', {}],
    ['.github/CODEOWNERS', {}],
    ['.claude/settings.json', { generated: ['.claude/settings.json'] }],
  ]) {
    const r = run([path], extra);
    assert.equal(r.state, 'failure', path);
    assert.deepEqual(rules(r.problems), ['protected_paths'], path);
  }
});

test('advisory: an issue template, the PR template and other events/ files', () => {
  for (const path of ['.github/ISSUE_TEMPLATE/bug.yml', '.github/pull_request_template.md', 'events/other.json']) {
    const r = run([path], { config: { ...DEFAULT_CONFIG, event: 'events/active.json', review: { approvals: 0 } } });
    assert.notEqual(r.state, 'failure', path);
    assert.ok(rules(r.advisories).includes('protected_soft'), path);
    assert.deepEqual(r.problems, []);
  }
});

test('a soft hit never starts the captain flow', () => {
  const config = { ...DEFAULT_CONFIG, captain: 'cap', review: { approvals: 0, captain_rule_changes: true } };
  const r = run(['.github/ISSUE_TEMPLATE/bug.yml'], { config, prLogin: 'cap', commits: [{ sha: HEAD, agent: 'claude@pc', login: 'cap' }] });
  assert.equal(r.state, 'success');
  assert.ok(!rules(r.advisories).includes('protected_by_captain'));
  assert.ok(!r.description.startsWith('waiting for a review from another GitHub account'));
});

test('tests_task_scope and discovery_phase are advisories; the status stays green', () => {
  const t = run(['web/a.js'], { issueBody: '<!-- crew:tests-for task=T2 -->' });
  assert.deepEqual(t.problems, []);
  assert.ok(rules(t.advisories).includes('tests_task_scope'));
  assert.equal(t.state, 'success');
  const d = run(['api/main.py'], { config: { ...DEFAULT_CONFIG, phase: 'discovery', review: { approvals: 0 } } });
  assert.deepEqual(d.problems, []);
  assert.ok(rules(d.advisories).includes('discovery_phase'));
  assert.equal(d.state, 'success');
});

test('pending_tests_not_moved and spike_in_build still block', () => {
  const p = run(['src/a.js'], { pendingFiles: ['tests/pending/T2/test_a.js'] });
  assert.deepEqual(rules(p.problems), ['pending_tests_not_moved']);
  assert.equal(p.state, 'failure');
  const s = run(['spikes/x/a.js']);
  assert.deepEqual(rules(s.problems), ['spike_in_build']);
});

test('every problem is on BLOCKING_RULES', () => {
  const r = run(['AGENTS.md', 'spikes/x/a.js'], { pendingFiles: ['tests/pending/T2/a.js'], issueBody: '<!-- crew:tests-for task=T2 -->' });
  assert.ok(r.problems.length >= 3);
  for (const p of r.problems) assert.ok(BLOCKING_RULES.includes(p.rule), p.rule);
  assert.ok(!rules(r.problems).includes('tests_task_scope'));
});

test('#170: an unreadable generated list protects top-level dot paths and preserves .github rules', async () => {
  for (const build of [
    async () => { throw new Error('adapter failed'); },
    async () => ({ files: [], missing: ['missing-adapter'] }),
  ]) {
    const result = await committedGenerated('/x', {}, build);
    const extra = { generated: result.files, generatedUnread: result.unread, generatedFallback: result.fallback };
    for (const path of ['.claude/settings.json', '.other/file', '.hidden', '.github-tools/file']) {
      const r = run([path], extra);
      assert.equal(r.state, 'failure', path);
      assert.deepEqual(rules(r.problems), ['protected_paths']);
      assert.match(r.problems[0].message, /generated file list could not be built/);
    }
    const rename = run([], { ...extra, files: [{ filename: 'new', previous_filename: '.hidden', status: 'renamed' }] });
    assert.deepEqual(rules(rename.problems), ['protected_paths']);
    assert.equal(run(['src/x.js', 'src/.hidden'], extra).state, 'success');
    assert.equal(run(['.github/ISSUE_TEMPLATE/bug.yml'], extra).state, 'success');
    assert.equal(run(['.github/workflows/check.yml'], extra).state, 'failure');
  }
});

test('an unreadable generated list still reports the cause on unaffected paths', async () => {
  const bad = await committedGenerated('/x', {}, async () => { throw new Error('adapters claude and codex generate different a'); });
  assert.deepEqual(bad.files, []);
  assert.match(bad.unread, /generate different/);
  const r = run(['web/a.js'], { generatedUnread: bad.unread });
  assert.ok(rules(r.advisories).includes('generated_files_unread'));
  assert.equal(r.state, 'success');
  const good = await committedGenerated('/x', {}, async () => ({ files: [{ path: '.claude/settings.json', commit: true }, { path: '.claude/x', commit: false }] }));
  assert.deepEqual(good, { files: ['.claude/settings.json'], unread: null });
});
