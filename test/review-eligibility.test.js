// #4: one review-eligibility decision for the queue, crew pr review and crew-guard (R5 and R7 of the RFC #9 review).
// Pure fixtures; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { reviewState, reviewMarker, commitWriters, reviewCountsNow } from '../src/core/guard.js';
import { prQueue } from '../src/core/queue.js';

const HEAD = 'c'.repeat(40);
const POLICY = { require: 'other-vendor', approvals: 1, approvals_high: 2, fallback_minutes: 30 };
const CREATED = '2026-12-01T00:00:00Z';
const SOON = Date.parse('2026-12-01T00:05:00Z');
const LATER = Date.parse('2026-12-01T01:00:00Z');
const said = (agent, verdict = 'approve', at = '2026-12-01T00:01:00Z') => ({ body: reviewMarker({ verdict, agent, sha: HEAD }), author: { login: 'human' }, authorAssociation: 'OWNER', createdAt: at });

test('commitWriters reads Agent: trailers in both shapes crew sees commits in', () => {
  assert.deepEqual(commitWriters([{ agent: 'claude/opus@pc' }, { agent: null }]), ['claude/opus@pc']);
  assert.deepEqual(commitWriters([
    { messageHeadline: 'feat: x', messageBody: 'body\n\nAgent: codex/gpt@pc\nIssue: #5' },
    { messageHeadline: 'fix: y', messageBody: '' },
  ]), ['codex/gpt@pc']);
});

test('R5: sessions and case variants of one reviewer are one principal and fill one approval slot', () => {
  const args = { headSha: HEAD, author: 'claude/opus@pc', policy: POLICY, prCreatedAt: CREATED, now: SOON };
  assert.deepEqual(reviewState([said('codex/gpt@pc'), said('codex/gpt@pc#2')], args).approvals.length, 1);
  assert.deepEqual(reviewState([said('codex/gpt@pc'), said('Codex/GPT@PC')], args).approvals.length, 1);
  assert.equal(reviewState([said('codex/gpt@pc'), said('gemini/pro@box')], args).approvals.length, 2, 'two principals still fill two slots');
});

test('the latest verdict of a principal wins, whichever of its sessions gave it', () => {
  const args = { headSha: HEAD, author: 'claude/opus@pc', policy: POLICY, prCreatedAt: CREATED, now: SOON };
  const rs = reviewState([said('codex/gpt@pc', 'approve', '2026-12-01T00:01:00Z'), said('codex/gpt@pc#2', 'changes', '2026-12-01T00:02:00Z')], args);
  assert.deepEqual(rs.approvals, []);
  assert.equal(rs.changes.length, 1);
});

test('R7: the queue sees every writer, so a commit writer is neither offered the review nor counted', () => {
  const pr = {
    number: 9, title: 't', body: 'Closes #5\n\n**Agent:** `claude/opus@pc`', headRefOid: HEAD, createdAt: CREATED, labels: [], isDraft: false,
    author: { login: 'human' }, mergeable: 'MERGEABLE', statusCheckRollup: [], comments: [said('codex/gpt@pc')],
    commits: [{ messageHeadline: 'feat', messageBody: 'Agent: claude/opus@pc' }, { messageHeadline: 'fix', messageBody: 'Agent: codex/gpt@pc' }],
  };
  const [mine] = prQueue([pr], { me: 'codex/gpt@pc', config: { review: POLICY }, now: SOON });
  assert.equal(mine.kind, 'review', 'the commit writer approval does not count, so the PR still waits for review');
  assert.equal(mine.have, 0);
  assert.equal(mine.reviewable, false);
  assert.equal(mine.why_not, 'own PR');
  // another Codex session of a different person: same vendor as one writer, so not before the fallback
  const [other] = prQueue([pr], { me: 'codex/gpt@laptop2', config: { review: POLICY }, now: SOON });
  assert.equal(other.why_not, 'needs a reviewer from another vendor');
});

test('crew pr review: counted_now comes from the same decision as crew-guard, mixed writers and the fallback included', () => {
  const base = { comments: [], headSha: HEAD, author: 'claude/opus@pc', commits: [{ agent: 'claude/opus@pc' }, { agent: 'codex/gpt@pc' }], policy: POLICY, prCreatedAt: CREATED };
  assert.equal(reviewCountsNow({ ...base, me: 'codex/gpt@laptop2', verdict: 'approve', now: SOON }), false, 'a Codex writer makes a Codex review same-vendor');
  assert.equal(reviewCountsNow({ ...base, me: 'codex/gpt@laptop2', verdict: 'approve', now: LATER }), true, 'after fallback_minutes any other agent counts');
  assert.equal(reviewCountsNow({ ...base, me: 'gemini/pro@box', verdict: 'approve', now: SOON }), true);
  assert.equal(reviewCountsNow({ ...base, me: 'codex/gpt@pc#3', verdict: 'approve', now: LATER }), false, 'a writer never counts, in any session');
  // and guard agrees with each answer
  const guardSays = (me, now) => reviewState([said(me)], { headSha: HEAD, author: base.author, authors: commitWriters(base.commits), policy: POLICY, prCreatedAt: CREATED, now }).approvals.length === 1;
  assert.equal(guardSays('codex/gpt@laptop2', SOON), false);
  assert.equal(guardSays('codex/gpt@laptop2', LATER), true);
  assert.equal(guardSays('gemini/pro@box', SOON), true);
});
