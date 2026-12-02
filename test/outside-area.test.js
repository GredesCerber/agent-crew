// #15: files outside the task's area are reported (advisory in this release), unless the task lists them.
// Pure fixtures; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { evaluateGuard, reviewMarker } from '../src/core/guard.js';

const HEAD = 'e'.repeat(40);
const BODY = 'Closes #5\n\n**Agent:** `claude/opus@pc`\n<!-- crew:pr version=0.16.0 -->';
const approved = { body: reviewMarker({ verdict: 'approve', agent: 'codex/gpt@pc', sha: HEAD }), author: { login: 'human' }, authorAssociation: 'OWNER', createdAt: '2026-12-02T00:01:00Z' };
const AREAS = { web: ['web/**'], api: ['api/**'] };
const file = (filename) => ({ filename, status: 'modified', additions: 1, deletions: 0, changes: 1 });
const guard = (files, { issueArea = 'web', issueBody = '', issueTrusted = true, areas = AREAS } = {}) => evaluateGuard({
  files, body: BODY, issueBody, issueTrusted, issueArea, comments: [approved], commits: [{ agent: 'claude/opus@pc' }], headSha: HEAD, risk: 'med',
  createdAt: '2026-12-02T00:00:00Z', config: { phase: 'build', areas, review: { require: 'other-vendor', approvals: 1, approvals_high: 1, fallback_minutes: 30 } },
  now: Date.parse('2026-12-02T00:05:00Z'),
});
const outside = (v) => v.advisories.find((a) => a.rule === 'outside_area');

test('an area:web task that edits api/ gets an outside_area advisory naming the file; the state is unchanged', () => {
  const v = guard([file('web/src/a.ts'), file('api/server.ts'), file('web/src/a.test.ts')]);
  assert.deepEqual(outside(v)?.files, ['api/server.ts']);
  assert.equal(v.state, 'success', 'advisory in this release, per the ADR rollout');
});

test('files the task lists under "Other areas" are fine; an untrusted task body cannot list them', () => {
  const body = '## Acceptance\n- x\n\n## Other areas\n- `api/server.ts` (the new endpoint)\n';
  assert.equal(outside(guard([file('web/a.ts'), file('api/server.ts')], { issueBody: body })), undefined);
  assert.deepEqual(outside(guard([file('web/a.ts'), file('api/server.ts')], { issueBody: body, issueTrusted: false }))?.files, ['api/server.ts']);
});

test('every task may touch its own acceptance tests and the changelog', () => {
  assert.equal(outside(guard([file('web/a.ts'), file('tests/acceptance/web.test.mjs'), file('CHANGELOG.md')])), undefined);
});

test('inactive without an area label or without configured areas', () => {
  assert.equal(outside(guard([file('api/server.ts')], { issueArea: null })), undefined);
  assert.equal(outside(guard([file('api/server.ts')], { areas: undefined })), undefined);
  assert.equal(outside(guard([file('api/server.ts')], { issueArea: 'design' })), undefined, 'an area with no globs configured is not checked');
});
