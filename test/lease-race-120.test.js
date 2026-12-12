// #120: two agents could both win the takeover of a stale lease. Both read the stale owner X; A released X and claimed;
// B, from the same old read, released X too, which cleared A's new claim, then claimed and also saw itself as the owner.
// Now a release crew writes names the lease it clears (of + lease), and currentOwner applies it only to that lease.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { currentOwner, marker, leaseOf, ownsLease } from '../src/core/issues.js';
import { releaseTask, adoptTask } from '../src/commands/task.js';
import { findCommand } from '../src/core/registry.js';

const c = (kind, fields) => ({ body: marker(kind, fields) });
const X = { agent: 'claude@x', at: '2026-12-12T08:00:00Z' };
const claimX = c('claim', X);
const relBy = (agent) => c('release', { agent, at: '2026-12-12T09:00:00Z', ...leaseOf(X) });
const claimA = c('claim', { agent: 'claude@a', at: '2026-12-12T09:00:01Z' });
const claimB = c('claim', { agent: 'codex@b', at: '2026-12-12T09:00:02Z' });

test('#120: every interleaving of two takeovers of one stale lease has exactly one owner', () => {
  const orders = {
    'A then B': [relBy('claude@a'), claimA, relBy('codex@b'), claimB],
    'both releases first, A claims first': [relBy('claude@a'), relBy('codex@b'), claimA, claimB],
    'both releases first, B claims first': [relBy('claude@a'), relBy('codex@b'), claimB, claimA],
    'B then A': [relBy('codex@b'), claimB, relBy('claude@a'), claimA],
    "B's release first, A's claim first": [relBy('codex@b'), relBy('claude@a'), claimA, claimB],
    "A's claim between B's release and claim": [relBy('codex@b'), relBy('claude@a'), claimA, relBy('codex@b'), claimB],
  };
  const want = {
    'A then B': 'claude@a', 'both releases first, A claims first': 'claude@a', 'both releases first, B claims first': 'codex@b',
    'B then A': 'codex@b', "B's release first, A's claim first": 'claude@a', "A's claim between B's release and claim": 'claude@a',
  };
  for (const [name, rest] of Object.entries(orders)) {
    const owner = currentOwner([claimX, ...rest]);
    assert.equal(owner?.agent, want[name], name);
    // the loser's claim check fails: it is not the owner of its own lease
    const loser = owner.agent === 'claude@a' ? { agent: 'codex@b', at: '2026-12-12T09:00:02Z' } : { agent: 'claude@a', at: '2026-12-12T09:00:01Z' };
    assert.equal(ownsLease(owner, loser.agent, loser.at), false, name);
  }
});

test('#120: an unbound release clears any owner (older crew, crew board); a bound one only its own lease', () => {
  assert.equal(currentOwner([claimX, c('release', { agent: 'crew-board', at: '2026-12-12T09:00:00Z' })]), null, 'unbound');
  assert.equal(currentOwner([claimX, c('release', { agent: 'claude@a', at: 'z', of: 'claude@x' })]), null, 'of without lease: the 0.21 format');
  assert.equal(currentOwner([claimX, relBy('claude@a')]), null, 'bound to the current lease');
  assert.equal(currentOwner([claimX, c('release', { agent: 'a', at: 'z', of: 'claude@x', lease: 'another-at' })])?.agent, 'claude@x', 'bound to another lease: ignored');
  assert.equal(currentOwner([c('release', { agent: 'a', at: 'z', ...leaseOf(X) }), claimA])?.agent, 'claude@a', 'a bound release with no owner changes nothing');
  assert.deepEqual(leaseOf(null), {});
  assert.deepEqual(leaseOf({ agent: 'hk/old' }), {}, 'a claim without at cannot be bound');
  assert.equal(ownsLease(null, 'a', 'b'), false, 'no owner is never a successful claim');
});

function issueStore(comments, assignees = [{ login: 'alice' }]) {
  const full = { assignees, comments: [...comments] };
  const writes = [];
  return {
    full, writes,
    deps: {
      me: 'github-actions',
      view: () => full,
      post: (id, body) => { writes.push({ kind: 'comment', body }); full.comments.push({ body }); },
      updateStatus: (id, state) => writes.push({ kind: 'status', state }),
      execute: (cmd, args) => { writes.push({ kind: 'exec', args }); return { code: 0 }; },
    },
  };
}

test('#120: sweep releases only the lease it saw; a task claimed again since is left alone', () => {
  const s = issueStore([claimX, relBy('claude@a'), claimA]);
  const r = releaseTask({ id: 7, force: true, expect: X, note: 'lease expired' }, s.deps);
  assert.equal(r.status, 'warning');
  assert.equal(r.artifacts.released, false);
  assert.deepEqual(s.writes, [], 'no marker, no label, no assignee change');
  assert.equal(currentOwner(s.full.comments).agent, 'claude@a');

  const same = issueStore([claimX]);
  assert.equal(releaseTask({ id: 7, force: true, expect: X }, same.deps).status, 'success');
  assert.equal(currentOwner(same.full.comments), null);
  assert.ok(same.writes.some((w) => w.kind === 'status' && w.state === 'ready'));
});

test('#120: a claim posted between the read and the release keeps the task, its label and its assignee', () => {
  const s = issueStore([claimX]);
  const post = s.deps.post;
  // another agent takes the stale lease over right after releaseTask read the issue
  s.deps.post = (id, body) => { s.full.comments.push(relBy('codex@b'), claimB); post(id, body); };
  const r = releaseTask({ id: 7, force: true }, s.deps);
  assert.equal(r.status, 'warning');
  assert.match(r.summary, /codex@b holds it now/);
  assert.equal(currentOwner(s.full.comments).agent, 'codex@b');
  assert.ok(!s.writes.some((w) => w.kind === 'status' || w.kind === 'exec'));
});

test('#120: a re-read that does not list the release yet is lag, not a new owner: the task is still returned', () => {
  const s = issueStore([claimX]);
  const view = s.deps.view;
  let reads = 0;
  s.deps.view = () => (++reads <= 2 ? { ...s.full, comments: [claimX] } : view()); // the release shows up only later
  const r = releaseTask({ id: 7, force: true, expect: X }, s.deps);
  assert.equal(r.status, 'success');
  assert.ok(s.writes.some((w) => w.kind === 'status' && w.state === 'ready'));
  assert.equal(currentOwner(s.full.comments), null, 'the posted release frees it once listed');
});

test('#120: sweep passes the lease it saw and counts a task claimed again since as kept, not returned', () => {
  const sweep = findCommand(['task', 'sweep']);
  const calls = [];
  const r = sweep.run({}, {
    config: { lease_minutes: 45 },
    now: Date.parse('2026-12-12T12:00:00Z'),
    fetch: () => {},
    listIssues: ({ label }) => (label === 'status:claimed' ? [{ number: 7 }, { number: 8 }] : []),
    viewIssue: (n) => ({ number: n, comments: [n === 7 ? claimX : c('claim', { agent: 'codex@y', at: '2026-12-12T08:30:00Z' })] }),
    lastCommitAt: () => null,
    ghJson: () => [],
    release: (o) => { calls.push(o); return o.id === 7 ? { status: 'warning', artifacts: { released: false } } : { status: 'success' }; },
    promote: { run: () => ({ artifacts: { promoted: [] } }) }.run,
  });
  assert.deepEqual(calls.map((o) => [o.id, o.expect]), [[7, X], [8, { agent: 'codex@y', at: '2026-12-12T08:30:00Z' }]]);
  assert.deepEqual(r.artifacts.stale, [8], 'only the task actually returned');
  assert.match(r.summary, /Expired leases: 1, returned/);
  assert.match(r.summary, /claimed again since it was read, kept: #7/);
});

test('#120: adopting my own task binds the release to the adopted lease', () => {
  const posted = [];
  adoptTask({ id: 5, path: '/wt', adopt_from: 'claude@pc#2', adopt_at: '2026-12-12T07:00:00Z' }, 'claude@pc', { post: (id, b) => posted.push(b), pinTo: () => {}, now: () => '2026-12-12T10:00:00Z' });
  assert.match(posted[0], /crew:release agent=claude@pc at=2026-12-12T10:00:00Z of=claude@pc#2 lease=2026-12-12T07:00:00Z/);
  const before = c('claim', { agent: 'claude@pc#2', at: '2026-12-12T07:00:00Z' });
  assert.equal(currentOwner([before, { body: posted[0] }]).agent, 'claude@pc');
  // someone else took it meanwhile: the adoption does not clear them
  assert.equal(currentOwner([before, c('release', { agent: 'b', at: 't', of: 'claude@pc#2', lease: '2026-12-12T07:00:00Z' }), claimB, { body: posted[0] }]).agent, 'codex@b');
});
