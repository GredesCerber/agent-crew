// #112: with review.approvals 0, zero approvals meet the requirement, and crew status / crew digest called a PR that
// nobody reviewed "approved, waiting for checks". They now say no review was needed. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { prQueue } from '../src/core/queue.js';
import { prLines } from '../src/commands/status.js';
import { digestModel } from '../src/core/digest.js';
import mergeReady from '../src/commands/merge-ready.js';
import task from '../src/commands/task.js';

const SHA = 'abcdef1234567890';
const now = Date.parse('2026-12-11T12:00:00Z');
const pending = [{ name: 'check', status: 'IN_PROGRESS' }, { context: 'crew-guard', state: 'SUCCESS' }];
const pr = (comments = []) => ({ number: 531, title: 'README', body: 'Closes #529\n**Agent:** `claude@cloud-1`', headRefOid: SHA, createdAt: '2026-12-11T11:00:00Z', isDraft: false, author: { login: 'a' }, labels: [{ name: 'risk:low' }], comments, statusCheckRollup: pending });
const approve = { body: `<!-- crew:review verdict=approve agent=codex@pc sha=${SHA.slice(0, 7)} -->`, authorAssociation: 'MEMBER', author: { login: 'b' } };
const none = { review: { approvals: 0, approvals_high: 0 } };
const one = { review: { require: 'other-vendor', approvals: 1, approvals_high: 1, fallback_minutes: 30 } };

test('#221: green low/med PRs without required reviews wait for a human unless explicitly opted in', () => {
  const green = [{ name: 'check', conclusion: 'SUCCESS' }, { context: 'crew-guard', state: 'SUCCESS' }];
  const prs = ['low', 'med'].map((risk, i) => ({ ...pr(), number: i + 1, labels: [`risk:${risk}`], autoMergeRequest: null, statusCheckRollup: green }));
  const next = task.find((c) => c.name === 'task next');
  for (const auto_merge of [undefined, false, 'true', true]) {
    const config = { review: { approvals: 0, auto_merge } };
    const queue = prQueue(prs, { config, me: 'crew-digest', now });
    assert.equal(queue.length, 2);
    for (const item of queue) {
      assert.equal(item.kind, 'merge');
      assert.equal(item.human, auto_merge === true ? undefined : true);
    }
    const r = mergeReady.run({ dry_run: true }, { config, prs });
    assert.deepEqual(r.artifacts.ready, auto_merge === true ? [1, 2] : []);
    const result = next.run({}, { pauseGuard: () => null, config, root: '.', me: 'codex@pc', login: 'b', team: null, prs, ready: [] });
    if (auto_merge === true) assert.equal(result.artifacts.kind, 'merge');
    else assert.equal(result.artifacts.idle, true);
  }
  assert.doesNotMatch(prLines(prs, { config: none, now }).join(), /solo/);
  const digest = digestModel({ issues: [], prs, config: none, now }).sections.find((s) => s.key === 'prs');
  assert.doesNotMatch(digest.lines.join(), /risk:high|solo/);
});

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
