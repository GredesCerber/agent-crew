// #18: crew-guard scans the PR for secrets at merge, so a plain git commit + push cannot skip the crew commit scan.
// Pure fixtures; no network. Token-shaped strings are built at runtime so this file itself holds none.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { evaluateGuard, waiveMarker, reviewMarker } from '../src/core/guard.js';
import { prFiles } from '../src/commands/guard.js';

const HEAD = 'd'.repeat(40);
const BODY = 'Closes #5\n\n**Agent:** `claude/opus@pc`\n<!-- crew:pr version=0.16.0 -->';
const approved = { body: reviewMarker({ verdict: 'approve', agent: 'codex/gpt@pc', sha: HEAD }), author: { login: 'human' }, authorAssociation: 'OWNER', createdAt: '2026-12-01T00:01:00Z' };
const guard = (files, comments = [approved]) => evaluateGuard({
  files, body: BODY, issueBody: '', comments, commits: [{ agent: 'claude/opus@pc' }], headSha: HEAD, risk: 'med',
  createdAt: '2026-12-01T00:00:00Z', config: { phase: 'build', review: { require: 'other-vendor', approvals: 1, approvals_high: 1, fallback_minutes: 30 } },
  now: Date.parse('2026-12-01T00:05:00Z'),
});
const rules = (v) => v.problems.map((p) => p.rule);
const TOKEN = ['ghp', '_', 'a'.repeat(36)].join('');

test('a committed .env file fails crew-guard (secret_suspected)', () => {
  const v = guard([{ filename: '.env', status: 'added', additions: 1, deletions: 0, changes: 1, patch: '@@ -0,0 +1 @@\n+API_URL=http://localhost' }]);
  assert.equal(v.state, 'failure');
  assert.ok(rules(v).includes('secret_suspected'));
  assert.match(v.problems.find((p) => p.rule === 'secret_suspected').message, /\.env/);
});

test('a token-shaped string in an added line fails it, and the message never echoes the value', () => {
  const v = guard([{ filename: 'src/client.js', status: 'modified', additions: 1, deletions: 0, changes: 1, patch: `@@ -1,0 +2 @@\n+const token = "${TOKEN}";` }]);
  assert.ok(rules(v).includes('secret_suspected'));
  const p = v.problems.find((x) => x.rule === 'secret_suspected');
  assert.match(p.message, /src\/client\.js/);
  assert.match(p.message, /GitHub token/);
  assert.doesNotMatch(JSON.stringify(v), new RegExp(TOKEN), 'the value itself is never in the output');
});

test('.env.example with empty values, a removed .env and a removed token line are fine', () => {
  const v = guard([
    { filename: '.env.example', status: 'added', additions: 1, deletions: 0, changes: 1, patch: '@@ -0,0 +1 @@\n+GH_TOKEN=' },
    { filename: '.env', status: 'removed', additions: 0, deletions: 1, changes: 1, patch: '@@ -1 +0,0 @@\n-API=1' },
    { filename: 'src/old.js', status: 'modified', additions: 0, deletions: 1, changes: 1, patch: `@@ -2 +1,0 @@\n-const token = "${TOKEN}";` },
  ]);
  assert.equal(v.state, 'success', JSON.stringify(v.problems));
});

test('a human waiver cannot lift secret_suspected', () => {
  const waive = { body: waiveMarker({ rule: 'secret_suspected', sha: HEAD }), author: { login: 'human' }, authorAssociation: 'OWNER', createdAt: '2026-12-01T00:02:00Z' };
  const v = guard([{ filename: 'deploy/key.pem', status: 'added', additions: 1, deletions: 0, changes: 1, patch: '@@ -0,0 +1 @@\n+x' }], [approved, waive]);
  assert.equal(v.state, 'failure');
  assert.ok(rules(v).includes('secret_suspected'));
});

test('crew guard asks the files API for the patch, so added lines can be scanned', () => {
  let asked = '';
  prFiles(5, '.', (args) => { asked = args.join(' '); return { stdout: '' }; });
  assert.match(asked, /patch/);
});
