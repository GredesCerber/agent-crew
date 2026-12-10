// #87: crew task next handed the author a fix for their PR even when the task's lease was held by another agent.
// The author could not claim (status review) or heartbeat (not their lease), and next handed out the same fix again.
// A fix now goes to the agent that holds the task; the PR's author is told who holds it and gets other work.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG } from '../src/core/config.js';
import taskCmds, { taskLeaseOwner, myTaskIds } from '../src/commands/task.js';

const next = taskCmds.find((c) => c.name === 'task next');
const NOW = Date.parse('2026-12-10T12:00:00Z');
const SHA = 'abcdef1234567890';
const cfg = { ...DEFAULT_CONFIG, hosts: ['claude', 'codex'] };
const pr = (number, issue, agent) => ({
  number, title: `PR ${number}`, body: `Closes #${issue}\n**Agent:** \`${agent}\``, headRefOid: SHA,
  createdAt: new Date(NOW - 60_000).toISOString(), isDraft: false, author: { login: 'cap' }, labels: [{ name: 'risk:med' }],
  comments: [{ body: `<!-- crew:review verdict=changes agent=claude@other sha=${SHA.slice(0, 7)} -->`, authorAssociation: 'COLLABORATOR', createdAt: new Date(NOW).toISOString() }],
  statusCheckRollup: [],
});
const deps = (extra) => ({ pauseGuard: () => null, config: cfg, root: '.', me: 'claude@pc', login: 'cap', team: null, ready: [], ...extra });

test('a fix whose task another agent holds is not handed to the PR author; the answer says who holds it', () => {
  const asked = [];
  const r = next.run({}, deps({ prs: [pr(449, 411, 'claude@pc')], leaseOwner: (n) => { asked.push(n); return 'codex@pc'; } }));
  assert.deepEqual(asked, [411]);
  assert.notEqual(r.artifacts?.kind, 'fix', JSON.stringify(r));
  const said = r.next_actions.join('\n');
  assert.match(said, /#449/);
  assert.match(said, /codex@pc/);
  assert.doesNotMatch(said, /crew task claim 411/);
  assert.deepEqual(r.artifacts.fixes_held, [{ pr: 449, issue: 411, owner: 'codex@pc' }]);
});

test('the next own fix is still handed out when the first one is held by someone else', () => {
  const owners = { 411: 'codex@pc', 412: 'claude@pc' };
  const r = next.run({}, deps({ prs: [pr(449, 411, 'claude@pc'), pr(450, 412, 'claude@pc')], leaseOwner: (n) => owners[n] }));
  assert.equal(r.artifacts.kind, 'fix', JSON.stringify(r));
  assert.equal(r.artifacts.pr, 450);
});

test('the agent that holds the task gets the fix of a PR another agent opened', () => {
  const r = next.run({}, deps({ me: 'codex@pc', prs: [pr(449, 411, 'claude@pc')], myTasks: () => [411], leaseOwner: () => 'codex@pc' }));
  assert.equal(r.artifacts.kind, 'fix', JSON.stringify(r));
  assert.equal(r.artifacts.pr, 449);
  assert.equal(r.artifacts.fixes_held, undefined);
  const other = next.run({}, deps({ me: 'codex@pc', prs: [pr(449, 411, 'claude@pc')], myTasks: () => [411], leaseOwner: () => 'gemini@pc' }));
  assert.notEqual(other.artifacts?.kind, 'fix', 'neither author nor holder');
});

test("other agents' fix PRs are read from GitHub only for tasks with a worktree pinned to me", () => {
  const asked = [];
  const leaseOwner = (n) => { asked.push(n); return 'codex@pc'; };
  const prs = [pr(449, 411, 'claude@pc'), pr(450, 412, 'claude@pc'), pr(451, 413, 'claude@pc')];
  const r = next.run({}, deps({ me: 'codex@pc', prs, myTasks: () => [413], leaseOwner }));
  assert.deepEqual(asked, [413]);
  assert.equal(r.artifacts.pr, 451);
  asked.length = 0;
  next.run({}, deps({ me: 'codex@pc', prs, myTasks: () => [], leaseOwner }));
  assert.deepEqual(asked, [], 'no task of mine here: no lookups');
});

test('a holder silent for longer than the lease: the author is told to bring in the human, not to wait', () => {
  const r = next.run({}, deps({ prs: [pr(449, 411, 'claude@pc')], leaseOwner: () => ({ agent: 'codex@pc', stale: true }) }));
  assert.notEqual(r.artifacts?.kind, 'fix');
  assert.deepEqual(r.artifacts.fixes_held, [{ pr: 449, issue: 411, owner: 'codex@pc', stale: true }]);
  assert.match(r.next_actions.join('\n'), /silent for longer than the lease: tell the human/);
});

test('a PR that names no task: the author gets the fix and no lease is read', () => {
  const asked = [];
  const noTask = { ...pr(449, 411, 'claude@pc'), body: '**Agent:** `claude@pc`' };
  const r = next.run({}, deps({ prs: [noTask], leaseOwner: (n) => { asked.push(n); return 'codex@pc'; } }));
  assert.equal(r.artifacts.kind, 'fix');
  assert.deepEqual(asked, []);
});

test('a fix the author holds (or whose lease cannot be read) is handed out, without advising a claim the task refuses', () => {
  for (const owner of ['claude@pc', undefined]) {
    const r = next.run({}, deps({ prs: [pr(449, 411, 'claude@pc')], leaseOwner: () => owner }));
    assert.equal(r.artifacts.kind, 'fix', String(owner));
    const said = r.next_actions.join('\n');
    assert.doesNotMatch(said, /crew task claim/, 'claim refuses a task in review');
    assert.match(said, /crew task heartbeat 411/);
  }
});

test('taskLeaseOwner reads the claim marker and its age; nobody is null; an unreadable issue is undefined', () => {
  const claim = (agent) => ({ body: `<!-- crew:claim agent=${agent} at=2026-12-10T10:00:00Z -->`, authorAssociation: 'OWNER', createdAt: '2026-12-10T10:00:00Z' });
  const view = () => ({ comments: [claim('codex@pc')] });
  assert.deepEqual(taskLeaseOwner(411, { view, now: Date.parse('2026-12-10T10:30:00Z') }), { agent: 'codex@pc', stale: false });
  assert.deepEqual(taskLeaseOwner(411, { view, now: Date.parse('2026-12-10T12:00:00Z') }), { agent: 'codex@pc', stale: true });
  assert.equal(taskLeaseOwner(411, { view: () => ({ comments: [] }) }), null);
  assert.equal(taskLeaseOwner(411, { view: () => { throw new Error('gh: offline'); } }), undefined);
});

test('myTaskIds: task worktrees pinned to me, from git worktree list', () => {
  const list = () => [
    'worktree /r', 'branch refs/heads/main', '',
    'worktree /w/411', 'branch refs/heads/crew/411-a', '',
    'worktree /w/412', 'branch refs/heads/crew/412-b', '',
  ].join('\n');
  const pins = { '/w/411': 'codex@pc', '/w/412': 'claude@pc' };
  assert.deepEqual(myTaskIds('/r', 'codex@pc', { list, pin: (p) => pins[p] ?? null }), [411]);
});

test('without a lease reader (tests, no GitHub) the fix is handed out as before', () => {
  const r = next.run({}, deps({ prs: [pr(449, 411, 'claude@pc')] }));
  assert.equal(r.artifacts.kind, 'fix');
});
