// #98: crew status named the GitHub login of a claimed task, the same for every session under one account, and
// measured its age from updatedAt. It now names the agent from the claim marker and uses the owner's last marker,
// the rule sweep and digest use. Fakes only: no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import status from '../src/commands/status.js';
import { digestModel } from '../src/core/digest.js';
import { marker, holderText } from '../src/core/issues.js';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const CFG = { lease_minutes: 45 };
const claimed = (number, login = 'ami', updated = 1) => ({ number, title: `Task ${number}`, labels: [{ name: 'status:claimed' }], assignees: [{ login }], updatedAt: ago(updated) });
const claimBy = (agent, min) => [{ body: `${marker('claim', { agent, at: ago(min) })}\n🔒 claimed`, createdAt: ago(min), author: { login: 'ami' }, authorAssociation: 'OWNER' }];
const run = (issues, claimComments) => status.run({}, { config: CFG, now: NOW, issues, prs: [], merged: [], captainActiveAt: undefined, claimComments });

test('#98: the working line names the agent from the claim marker, then the login', () => {
  const r = run([claimed(5)], { 5: claimBy('claude/opus@pc1', 10) });
  assert.match(r.artifacts.working[0], /^#5 Task 5 — claude\/opus@pc1 \(@ami\), quiet 10 min$/);
});

test('#98: two sessions under one login are told apart', () => {
  const r = run([claimed(5, 'gred'), claimed(6, 'gred')], { 5: claimBy('claude/opus@pc1', 3), 6: claimBy('codex/gpt@pc2', 3) });
  assert.match(r.artifacts.working[0], /claude\/opus@pc1 \(@gred\)/);
  assert.match(r.artifacts.working[1], /codex\/gpt@pc2 \(@gred\)/);
});

test('#98: without a claim marker (label set by hand) the line names the login and ages from updatedAt', () => {
  const r = run([claimed(5, 'ami', 7)], {});
  assert.match(r.artifacts.working[0], /^#5 Task 5 — @ami, quiet 7 min$/);
});

test('#98: quiet time follows the owner marker, not updatedAt; past the lease it is going stale', () => {
  assert.match(run([claimed(5, 'ami', 1)], { 5: claimBy('claude/opus@pc1', 10) }).artifacts.working[0], /quiet 10 min$/);
  assert.match(run([claimed(5, 'ami', 1)], { 5: claimBy('claude/opus@pc1', 60) }).artifacts.working[0], /quiet 60 min ⚠ going stale$/);
});

test('#98: a failed comments read (no comments) still answers with the login lines', () => {
  const r = run([claimed(5, 'ami', 2)], undefined);
  assert.equal(r.status, 'success');
  assert.match(r.artifacts.working[0], /— @ami, quiet 2 min$/);
});

test('#98: holderText: agent and login, login only, nobody', () => {
  assert.equal(holderText(claimed(5), claimBy('claude/opus@pc1', 1)), 'claude/opus@pc1 (@ami)');
  assert.equal(holderText(claimed(5), []), '@ami');
  assert.equal(holderText({ assignees: [] }, null), 'no owner');
  assert.equal(holderText({ assignees: [] }, claimBy('claude/opus@pc1', 1)), 'claude/opus@pc1');
});

test('#98: the digest stale-lease line names the agent', () => {
  const m = digestModel({ issues: [claimed(5)], claimComments: { 5: claimBy('claude/opus@pc1', 90) }, config: CFG, now: NOW });
  const stale = m.sections.find((s) => s.key === 'stale').lines;
  assert.equal(stale.length, 1);
  assert.match(stale[0], /claude\/opus@pc1 \(@ami\)/);
});
