// #46: the captain's last activity as a fact, shown by crew captain / digest / status, and a warning when captain-only
// steps wait for a silent captain with nobody else able to act. No network: gh and the data are stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { captainLastActive, captainSilence, CAPTAIN_QUIET_HOURS } from '../src/core/captain.js';
import captainCmds, { loadCaptainActivity } from '../src/commands/captain.js';
import { digestModel, renderDigest } from '../src/core/digest.js';
import digest from '../src/commands/digest.js';
import status from '../src/commands/status.js';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3_600_000).toISOString();
const OFF = { captain: 'Cap', captain_handover: { mode: 'off' } };
const ACTS = { login: 'Cap', why: 'captain' };
// the newest 100 issue comments, none of them the captain's
const busyComments = Array.from({ length: 100 }, (_, i) => ({ login: `dev${i % 5}`, at: hoursAgo(i / 10) }));

test('last activity: the newest of commits, comments, PRs opened or merged, and repo events; case-insensitive', () => {
  assert.equal(captainLastActive('Cap', {}), null, 'nothing known: null, never an invented time');
  assert.equal(captainLastActive('Cap', { comments: busyComments }), null, 'other people\'s comments do not count');
  assert.equal(captainLastActive('cap', { commits: [hoursAgo(30)] }), hoursAgo(30), 'commits are fetched by author already');
  assert.equal(captainLastActive('Cap', { comments: [{ user: { login: 'cap' }, updated_at: hoursAgo(7) }] }), hoursAgo(7), 'REST comment shape');
  assert.equal(captainLastActive('Cap', { events: [{ actor: { login: 'Cap' }, type: 'PushEvent', created_at: hoursAgo(3) }, { actor: { login: 'x' }, created_at: hoursAgo(1) }] }), hoursAgo(3), 'a push to any branch');
  const pr = { author: { login: 'cap' }, createdAt: hoursAgo(20), mergedAt: hoursAgo(10), mergedBy: { login: 'ami' }, comments: [{ author: { login: 'CAP' }, createdAt: hoursAgo(15) }] };
  assert.equal(captainLastActive('Cap', { prs: [pr] }), hoursAgo(15), 'their PR and their comment on a PR; ami merged it');
  assert.equal(captainLastActive('Cap', { prs: [{ author: { login: 'ami' }, createdAt: hoursAgo(9), mergedBy: { login: 'cap' }, mergedAt: hoursAgo(5) }] }), hoursAgo(5), 'a PR they merged');
  assert.equal(captainLastActive('Cap', { commits: [hoursAgo(50)], comments: [{ login: 'cap', at: 'not a date' }], prs: [{ author: { login: 'cap' }, createdAt: hoursAgo(40) }] }), hoursAgo(40), 'the newest wins; bad times are ignored');
});

test('a captain whose last comment is outside the newest 100 is still found through a PR or a commit', () => {
  // the comments window is full of other people; the captain opened a PR yesterday
  assert.equal(captainLastActive('Cap', { comments: busyComments, prs: [{ author: { login: 'Cap' }, createdAt: hoursAgo(26) }] }), hoursAgo(26));
  // through the fetcher: gh returns the busy comment window, no commit, no event; the PR comes from data the view has
  const calls = [];
  const gh = (args) => {
    calls.push(args.join(' '));
    const path = args[1] ?? '';
    if (path.includes('/issues/comments')) return { code: 0, stdout: JSON.stringify(busyComments) };
    if (path.includes('/commits')) return { code: 0, stdout: JSON.stringify(args.join(' ').includes('author=Cap') ? [{ login: 'Cap', at: hoursAgo(60) }] : []) };
    if (path.includes('/events')) return { code: 0, stdout: '[]' };
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  assert.equal(loadCaptainActivity('.', 'Cap', { gh, prs: [{ author: { login: 'cap' }, createdAt: hoursAgo(26) }] }), hoursAgo(26), 'found through the PR');
  assert.equal(loadCaptainActivity('.', 'Cap', { gh }), hoursAgo(60), 'found through the commit');
  assert.ok(calls.every((c) => c.startsWith('api ')), 'read-only API calls only');
  // every source fails or is empty: unknown, not a guess
  assert.equal(loadCaptainActivity('.', 'Cap', { gh: () => ({ code: 1, stdout: '', stderr: 'offline' }) }), null);
});

test('silence: the threshold is the fallback hours when set, else one named constant; warns only when nobody else acts', () => {
  assert.equal(CAPTAIN_QUIET_HOURS, 48);
  const off = captainSilence({ config: OFF, activeAt: hoursAgo(72), acting: ACTS, now: NOW });
  assert.equal(off.threshold, 48);
  assert.equal(off.hours, 72);
  assert.equal(off.waiting, true);
  assert.equal(captainSilence({ config: OFF, activeAt: hoursAgo(5), acting: ACTS, now: NOW }).waiting, false, 'an active captain');
  const unknown = captainSilence({ config: OFF, activeAt: null, acting: ACTS, now: NOW });
  assert.equal(unknown.hours, null);
  assert.equal(unknown.waiting, false, 'unknown activity is not called silence');
  // fallback configured but it has not fired (here: no deputy listed by hand), so the threshold is its hours
  const dep = { captain: 'Cap', captain_handover: { mode: 'team', fallback_hours: 6 } };
  const notFired = captainSilence({ config: dep, activeAt: hoursAgo(8), acting: ACTS, now: NOW });
  assert.equal(notFired.threshold, 6);
  assert.equal(notFired.waiting, true);
  assert.equal(captainSilence({ config: dep, activeAt: hoursAgo(8), acting: { login: 'ami', why: 'handoff', until: hoursAgo(-2) }, now: NOW }).waiting, false, 'someone acts as captain');
  assert.equal(captainSilence({ config: {}, activeAt: hoursAgo(80), now: NOW }), null, 'no captain: nothing to say');
  assert.equal(captainSilence({ config: OFF, activeAt: undefined, now: NOW }), null, 'not looked up: nothing to say');
});

const sectionOf = (m, key) => m.sections.find((s) => s.key === key).lines;

test('digest: handover off and a captain silent past the threshold -> one line in Needs a human, without a mention', () => {
  const m = digestModel({ config: OFF, acting: ACTS, captainActiveAt: hoursAgo(72), now: NOW });
  const human = sectionOf(m, 'human');
  assert.equal(human.length, 1);
  assert.match(human[0], /@Cap has shown no activity for 72 h/);
  assert.match(human[0], /kickoff, plan approval, ideas and handover/);
  assert.match(human[0], /crew captain/);
  assert.match(human[0], /crew captain policy/);
  assert.match(human[0], /repo admin can change captain in crew\.config\.json through a PR/);
  assert.equal(m.counts.human, 1);
  const md = renderDigest(m, { now: NOW });
  assert.match(md, /\*\*Captain:\*\* @​Cap, last active 72 h ago/);
  assert.doesNotMatch(md, /@(?=[\w-])/, 'no @mention survives');
  assert.ok(!m.sections.some((s) => /captain/i.test(s.title) && s.key !== 'ideas'), 'no new section');
  const r = digest.run({}, { config: OFF, data: { issues: [], prs: [], questions: [], team: null, acting: ACTS, captainActiveAt: hoursAgo(72) }, now: NOW });
  assert.equal(r.status, 'warning');
  assert.match(r.summary, /^1 need a human/);
});

test('digest: an active captain -> no warning; unknown activity -> "no activity found", no warning', () => {
  const active = digestModel({ config: OFF, acting: ACTS, captainActiveAt: hoursAgo(2.5), now: NOW });
  assert.deepEqual(sectionOf(active, 'human'), []);
  assert.match(renderDigest(active, { now: NOW }), /\*\*Captain:\*\* @​Cap, last active 2 h ago\n/);
  const fresh = digestModel({ config: OFF, acting: ACTS, captainActiveAt: hoursAgo(0.2), now: NOW });
  assert.match(renderDigest(fresh, { now: NOW }), /last active less than 1 h ago/);
  const unknown = digestModel({ config: OFF, acting: ACTS, captainActiveAt: null, now: NOW });
  assert.deepEqual(sectionOf(unknown, 'human'), []);
  assert.match(renderDigest(unknown, { now: NOW }), /\*\*Captain:\*\* @​Cap, no activity found\n/);
  // a deputy acts (handoff): the captain's silence does not block anything
  const handed = digestModel({ config: { captain: 'Cap', captain_handover: { mode: 'deputies', deputies: ['ami'] } }, acting: { login: 'ami', why: 'handoff', until: hoursAgo(-3) }, captainActiveAt: hoursAgo(90), now: NOW });
  assert.deepEqual(sectionOf(handed, 'human'), []);
});

const statusDeps = (extra = {}) => ({ config: { ...OFF, lease_minutes: 45 }, issues: [], prs: [], merged: [], acting: ACTS, now: NOW, repo: null, ...extra });

test('crew status: the captain line with last activity, and the warning when the captain is silent', () => {
  const quiet = status.run({}, statusDeps({ captainActiveAt: hoursAgo(72) }));
  assert.equal(quiet.status, 'warning');
  assert.match(quiet.artifacts.captain, /^@Cap, last active 72 h ago/);
  assert.equal(quiet.artifacts.captain_last_active, hoursAgo(72));
  assert.match(quiet.next_actions[0], /@Cap has shown no activity for 72 h/);
  assert.match(quiet.next_actions[0], /crew captain policy/);
  const active = status.run({}, statusDeps({ captainActiveAt: hoursAgo(3) }));
  assert.equal(active.status, 'success');
  assert.match(active.artifacts.captain, /last active 3 h ago/);
  assert.ok(!active.next_actions.some((a) => /no activity for/.test(a)));
  const unknown = status.run({}, statusDeps({ captainActiveAt: null }));
  assert.equal(unknown.status, 'success');
  assert.match(unknown.artifacts.captain, /no activity found/);
  assert.equal(unknown.artifacts.captain_last_active, null);
});

test('crew captain: last activity and the same warning', () => {
  const cap = captainCmds.find((c) => c.name === 'captain');
  const quiet = cap.run({}, { config: OFF, acting: ACTS, activeAt: hoursAgo(72), now: NOW });
  assert.equal(quiet.status, 'warning');
  assert.equal(quiet.artifacts.last_active, hoursAgo(72));
  assert.ok(quiet.next_actions.some((a) => /@Cap has shown no activity for 72 h/.test(a)), JSON.stringify(quiet.next_actions));
  assert.ok(quiet.next_actions.some((a) => /last active 72 h ago/.test(a)));
  const active = cap.run({}, { config: OFF, acting: ACTS, activeAt: hoursAgo(1), now: NOW });
  assert.equal(active.status, 'success');
  assert.ok(!active.next_actions.some((a) => /no activity for/.test(a)));
  const unknown = cap.run({}, { config: OFF, acting: ACTS, activeAt: null, now: NOW });
  assert.equal(unknown.artifacts.last_active, null);
  assert.ok(unknown.next_actions.some((a) => /no activity found/.test(a)));
});
