// #112: with review.approvals 0, zero approvals meet the requirement, and crew status / crew digest called a PR that
// nobody reviewed "approved, waiting for checks". They now say no review was needed. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { prQueue } from '../src/core/queue.js';
import { prLines } from '../src/commands/status.js';
import { digestModel } from '../src/core/digest.js';

const SHA = 'abcdef1234567890';
const now = Date.parse('2026-12-11T12:00:00Z');
const pending = [{ name: 'check', status: 'IN_PROGRESS' }, { context: 'crew-guard', state: 'SUCCESS' }];
const pr = (comments = []) => ({ number: 531, title: 'README', body: 'Closes #529\n**Agent:** `claude@cloud-1`', headRefOid: SHA, createdAt: '2026-12-11T11:00:00Z', isDraft: false, author: { login: 'a' }, labels: [{ name: 'risk:low' }], comments, statusCheckRollup: pending });
const approve = { body: `<!-- crew:review verdict=approve agent=codex@pc sha=${SHA.slice(0, 7)} -->`, authorAssociation: 'MEMBER', author: { login: 'b' } };
const none = { review: { approvals: 0, approvals_high: 0 } };
const one = { review: { require: 'other-vendor', approvals: 1, approvals_high: 1, fallback_minutes: 30 } };

test('#112: no review needed: the queue item says so and the lines never say approved', () => {
  const [x] = prQueue([pr()], { me: 'crew-digest', login: null, config: none, now });
  assert.equal(x.kind, 'checks');
  assert.equal(x.need, 0);
  const [line] = prLines([pr()], { config: none, now });
  assert.match(line, /^PR #531 README — no review needed, waiting for checks$/);
  const digest = digestModel({ issues: [], prs: [pr()], config: none, now }).sections.find((s) => s.key === 'prs').lines;
  assert.deepEqual(digest, ['#531 README: no review needed, waiting for checks']);
});

test('#112: with one approval needed and given, the line is unchanged', () => {
  const [line] = prLines([pr([approve])], { config: one, now });
  assert.match(line, /^PR #531 README — approved, waiting for checks$/);
  const digest = digestModel({ issues: [], prs: [pr([approve])], config: one, now }).sections.find((s) => s.key === 'prs').lines;
  assert.deepEqual(digest, ['#531 README: approved, waiting for checks']);
});
