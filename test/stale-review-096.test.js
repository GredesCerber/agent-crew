// #96: a task stays in status:review after its PR was closed without merging. status and digest list it; sweep moves
// it back to claimed only on positive evidence. Fakes only: no network, no GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { findCommand } from '../src/core/registry.js';
import { staleReviews, reviewWithoutPr, linksTo } from '../src/core/stale-review.js';
import { digestModel } from '../src/core/digest.js';
import status from '../src/commands/status.js';
import digest from '../src/commands/digest.js';
import { marker } from '../src/core/issues.js';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const LEASE = 45;
const issue = (number, st, extra = {}) => ({ number, title: `Task ${number}`, labels: [{ name: `status:${st}` }], assignees: [{ login: 'ami' }], updatedAt: ago(5), ...extra });
const closedPr = (number, body, min, extra = {}) => ({ number, title: `PR ${number}`, body, headRefName: `x/${number}`, state: 'CLOSED', mergedAt: null, closedAt: ago(min), ...extra });
const openPr = (number, body = '', head = `x/${number}`) => ({ number, title: `PR ${number}`, body, headRefName: head, state: 'OPEN' });
const mergedPr = (number, body, extra = {}) => ({ number, title: `PR ${number}`, body, headRefName: `x/${number}`, state: 'MERGED', mergedAt: ago(100), closedAt: ago(100), ...extra });

test('staleReviews: closed unmerged longer than the lease moves; closed 5 minutes ago stays', () => {
  const issues = [issue(7, 'review')];
  assert.deepEqual(staleReviews(issues, [], [closedPr(20, 'Closes #7', 60)], { now: NOW, leaseMinutes: LEASE }).map((s) => [s.number, s.pr]), [[7, 20]]);
  assert.deepEqual(staleReviews(issues, [], [closedPr(20, 'Closes #7', 5)], { now: NOW, leaseMinutes: LEASE }), []);
  // an old closed PR and a second one closed minutes ago: the newest closing decides, so it stays
  assert.deepEqual(staleReviews(issues, [], [closedPr(20, 'Closes #7', 90), closedPr(21, 'Closes #7', 5)], { now: NOW, leaseMinutes: LEASE }), []);
});

test('staleReviews: a linked PR that is open (by body or by branch) or merged keeps the issue in review', () => {
  const issues = [issue(7, 'review')];
  const old = closedPr(20, 'Closes #7', 60);
  const o = { now: NOW, leaseMinutes: LEASE };
  assert.deepEqual(staleReviews(issues, [openPr(21, 'Closes #7')], [old], o), []);
  assert.deepEqual(staleReviews(issues, [openPr(21, '', 'crew/7-thing')], [old], o), []);
  assert.deepEqual(staleReviews(issues, [], [old, mergedPr(22, 'Closes #7')], o), []);
  assert.deepEqual(staleReviews(issues, [], [old, closedPr(23, '', 90, { state: 'CLOSED', mergedAt: ago(90), headRefName: 'crew/7-x' })], o), [], 'a merged PR by branch counts');
});

test('staleReviews: only open review issues, never ones without a closed PR, unrelated PRs ignored', () => {
  const o = { now: NOW, leaseMinutes: LEASE };
  assert.deepEqual(staleReviews([issue(7, 'claimed')], [], [closedPr(20, 'Closes #7', 60)], o), []);
  assert.deepEqual(staleReviews([issue(7, 'review')], [], [], o), []);
  assert.deepEqual(staleReviews([issue(7, 'review')], [], [closedPr(20, 'Closes #70', 60)], o), []);
  assert.deepEqual(staleReviews([issue(7, 'review')], [], [closedPr(20, 'Closes #7', 60, { closedAt: 'nonsense' })], o), [], 'no usable date: not moved');
});

test('linksTo: Closes #N in the body or a crew/<N>-* branch', () => {
  assert.ok(linksTo({ body: 'Closes #7' }, 7));
  assert.ok(linksTo({ body: '', headRefName: 'crew/7-x' }, 7));
  assert.ok(!linksTo({ body: 'Closes #70', headRefName: 'crew/70-x' }, 7));
  assert.ok(!linksTo({}, 7));
});

test('reviewWithoutPr: lists review issues with no open PR, names a merged PR that mentions the issue', () => {
  const issues = [issue(7, 'review'), issue(8, 'review'), issue(9, 'review'), issue(10, 'claimed')];
  const out = reviewWithoutPr(issues, [openPr(30, 'Closes #9')], [mergedPr(40, 'part of #7', { title: 'Something' }), mergedPr(41, 'about #70')]);
  assert.deepEqual(out.map((x) => [x.number, x.merged]), [[7, 40], [8, null]]);
  assert.match(out[0].line, /^#7 Task 7: in review, but no open PR; PR #40 merged and mentions it: crew task status 7 done if it is finished$/);
  assert.match(out[1].line, /^#8 Task 8: in review, but no open PR: captain, crew task release 8 --force returns it to the queue .* crew task status 8 done if it is finished$/);
  assert.equal(reviewWithoutPr([issue(7, 'review')], [], [mergedPr(42, '', { title: 'fix (#7)' })])[0].merged, 42, 'the title counts too');
});

// ---- sweep ----

function sweepFixture({ review = [], claimed = [], open = [], closed = [], openFails = false, closedFails = false, comments = {} } = {}) {
  const calls = { status: [], comment: [], release: [], gh: [] };
  return {
    calls,
    deps: {
      config: { lease_minutes: LEASE },
      now: NOW,
      listIssues: ({ label }) => (label === 'status:review' ? review : label === 'status:claimed' ? claimed : []),
      viewIssue: (n) => ({ number: n, updatedAt: ago(500), comments: comments[n] ?? [] }),
      lastCommitAt: () => null,
      fetch: () => {},
      ghJson: (args) => {
        calls.gh.push(args);
        assert.ok(!args.includes('--search'), 'never --search');
        if (args.includes('open')) return openFails ? null : open;
        return closedFails ? null : closed;
      },
      setStatus: (n, to, o) => calls.status.push([n, to, o]),
      comment: (n, body) => calls.comment.push([n, body]),
      release: (o) => calls.release.push(o.id),
      promote: () => ({ artifacts: { promoted: [] } }),
    },
  };
}
const sweep = (opts, deps) => findCommand(['task', 'sweep']).run(opts, deps);

test('sweep: review whose only PR was closed unmerged past the lease goes back to claimed with a status marker', () => {
  const f = sweepFixture({ review: [issue(7, 'review')], closed: [closedPr(20, 'Closes #7', 60)] });
  const r = sweep({}, f.deps);
  assert.deepEqual(f.calls.status, [[7, 'claimed', { from: ['review'] }]]);
  assert.equal(f.calls.comment.length, 1);
  assert.match(f.calls.comment[0][1], /crew:status .*state=claimed/);
  assert.match(f.calls.comment[0][1], /PR #20/);
  assert.deepEqual(r.artifacts.back_to_claimed, [7]);
  assert.match(r.summary, /#7/);
  // the PRs are read with two lists, no search
  assert.ok(f.calls.gh.some((a) => a.includes('closed') || a.includes('all')));
  assert.ok(f.calls.gh.some((a) => a.includes('open')));
});

test('sweep: closed 5 minutes ago, an open linked PR, or a merged linked PR leave the issue in review', () => {
  for (const [name, o] of [
    ['recent', { closed: [closedPr(20, 'Closes #7', 5)] }],
    ['open', { closed: [closedPr(20, 'Closes #7', 60)], open: [openPr(21, 'Closes #7')] }],
    ['merged', { closed: [closedPr(20, 'Closes #7', 60), mergedPr(22, 'Closes #7')] }],
  ]) {
    const f = sweepFixture({ review: [issue(7, 'review')], ...o });
    const r = sweep({}, f.deps);
    assert.deepEqual(f.calls.status, [], name);
    assert.deepEqual(r.artifacts.back_to_claimed, [], name);
  }
});

test('sweep: a failed PR read moves nothing and says so', () => {
  for (const o of [{ openFails: true }, { closedFails: true }]) {
    const f = sweepFixture({ review: [issue(7, 'review')], closed: [closedPr(20, 'Closes #7', 60)], ...o });
    const r = sweep({}, f.deps);
    assert.deepEqual(f.calls.status, []);
    assert.deepEqual(f.calls.comment, []);
    assert.match(r.summary, /review tasks not checked: could not read PRs/);
  }
});

test('sweep: dry run moves nothing but reports', () => {
  const f = sweepFixture({ review: [issue(7, 'review')], closed: [closedPr(20, 'Closes #7', 60)] });
  const r = sweep({ dry_run: true }, f.deps);
  assert.deepEqual(f.calls.status, []);
  assert.deepEqual(r.artifacts.back_to_claimed, [7]);
  assert.match(r.summary, /dry run/);
});

test('sweep: no review issue means no PR read', () => {
  const f = sweepFixture({ review: [], claimed: [] });
  sweep({}, f.deps);
  assert.deepEqual(f.calls.gh, []);
});

test('sweep: a claimed task with an expired lease and an open linked PR is not released; one without it is', () => {
  const f = sweepFixture({ claimed: [issue(5, 'claimed'), issue(6, 'claimed')], open: [openPr(30, 'Closes #5')] });
  const r = sweep({}, f.deps);
  assert.deepEqual(f.calls.release, [6]);
  assert.deepEqual(r.artifacts.stale, [6]);
  const g = sweepFixture({ claimed: [issue(6, 'claimed')], open: [openPr(31, '', 'crew/6-other')] });
  sweep({}, g.deps);
  assert.deepEqual(g.calls.release, [], 'a PR from the task branch counts');
});

test('sweep: claimed expired leases are still released with no PRs, and an unreadable open list releases nothing', () => {
  const f = sweepFixture({ claimed: [issue(6, 'claimed')] });
  sweep({}, f.deps);
  assert.deepEqual(f.calls.release, [6]);
  const g = sweepFixture({ claimed: [issue(6, 'claimed')], openFails: true });
  const r = sweep({}, g.deps);
  assert.deepEqual(g.calls.release, []);
  assert.match(r.summary, /could not read PRs/);
});

// ---- status and digest ----

const CFG = { lease_minutes: LEASE };

test('crew status lists a review task without an open PR and names a merged PR that mentions it', () => {
  const r = status.run({}, { config: CFG, now: NOW, issues: [issue(7, 'review'), issue(8, 'review'), issue(9, 'review')], prs: [openPr(30, 'Closes #9')], merged: [mergedPr(40, 'see #7')], captainActiveAt: undefined });
  assert.equal(r.artifacts.stale_review.length, 2);
  assert.match(r.artifacts.stale_review[0], /^#7 .*PR #40 merged and mentions it: crew task status 7 done/);
  assert.match(r.artifacts.stale_review[1], /^#8 .*no open PR: captain, crew task release 8 --force/);
  assert.ok(r.next_actions.some((l) => l.includes('#8') && l.includes('no open PR')));
});

test('crew status says nothing about stale reviews when the open PRs could not be read', () => {
  const r = status.run({}, { config: CFG, now: NOW, issues: [issue(8, 'review')], readPrs: () => ({ prs: [], error: 'boom' }), merged: [] });
  assert.deepEqual(r.artifacts.stale_review ?? [], []);
  assert.ok(!r.next_actions.some((l) => /in review, but no open PR/.test(l)));
});

test('crew digest lists them in a section and counts them; digestModel stays quiet on a failed PR read', () => {
  const data = { issues: [issue(7, 'review'), issue(8, 'review')], prs: [], merged: [mergedPr(40, 'see #7')], config: CFG, now: NOW };
  const m = digestModel(data);
  const sec = m.sections.find((s) => s.key === 'review');
  assert.equal(sec.lines.length, 2);
  assert.match(sec.lines[0], /PR #40 merged and mentions it/);
  assert.equal(m.counts.stale_review, 2);
  const bad = digestModel({ ...data, prs_error: 'boom' });
  assert.equal(bad.sections.find((s) => s.key === 'review'), undefined);
  assert.equal(bad.counts.stale_review, 0);
  const r = digest.run({}, { config: CFG, now: NOW, data: { ...data, questions: [], ideas: [], collaborators: [], team: null, claimComments: {} }, lifecycle: null });
  assert.equal(r.status, 'warning');
  assert.match(r.artifacts.markdown, /in review, but no open PR/);
});

// ---- review findings ----

test('linksTo: every closing reference in the body counts, not only the first', () => {
  assert.ok(linksTo({ body: 'Closes #5\n\nAlso fixes #6' }, 6));
  assert.ok(linksTo({ body: 'Closes #5, resolves #6' }, 5));
});

test('staleReviews: a task below the lowest PR number of a cut list is left alone (its merged PR may be unseen)', () => {
  const o = { now: NOW, leaseMinutes: LEASE };
  assert.deepEqual(staleReviews([issue(7, 'review')], [], [closedPr(20, 'Closes #7', 60)], { ...o, seenFrom: 15 }), []);
  assert.deepEqual(staleReviews([issue(17, 'review')], [], [closedPr(20, 'Closes #17', 60)], { ...o, seenFrom: 15 }).map((s) => s.number), [17]);
});

test('sweep: a full list of all PRs leaves out the oldest tasks; a full open list moves nothing', () => {
  const many = Array.from({ length: 99 }, (_, k) => closedPr(200 + k, '', 300));
  const f = sweepFixture({ review: [issue(7, 'review'), issue(250, 'review')], closed: [closedPr(260, 'Closes #250', 60), closedPr(150, 'Closes #7', 60), ...many] });
  sweep({}, f.deps);
  assert.deepEqual(f.calls.status.map((s) => s[0]), [250], '#7 is below the lowest PR in the cut list: not moved');
  const g = sweepFixture({ review: [issue(250, 'review')], closed: [closedPr(260, 'Closes #250', 60)], open: Array.from({ length: 100 }, (_, k) => openPr(300 + k)) });
  const r = sweep({}, g.deps);
  assert.deepEqual(g.calls.status, []);
  assert.match(r.summary, /could not read all open PRs/);
});

test('sweep: an answer that is not a list, or a read that throws, counts as unread', () => {
  for (const bad of [() => ({ message: 'x' }), () => { throw new SyntaxError('Unexpected token'); }]) {
    const f = sweepFixture({ review: [issue(7, 'review')], closed: [closedPr(20, 'Closes #7', 60)] });
    f.deps.ghJson = bad;
    const r = sweep({}, f.deps);
    assert.deepEqual(f.calls.status, []);
    assert.match(r.summary, /review tasks not checked/);
  }
});

test('crew status says nothing about stale reviews when the open PR list is cut at its limit', () => {
  const prs = Array.from({ length: 40 }, (_, k) => openPr(300 + k));
  const r = status.run({}, { config: CFG, now: NOW, issues: [issue(8, 'review')], prs, merged: [] });
  assert.deepEqual(r.artifacts.stale_review ?? [], []);
  const m = digestModel({ issues: [issue(8, 'review')], prs, config: CFG, now: NOW });
  assert.equal(m.counts.stale_review, 0);
});
