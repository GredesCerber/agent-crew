// #76: a task is held only while its owner works on it. A task set to "blocked" stayed with an owner who was gone
// (matstat-lab #228: 25 hours), and a takeover on another machine started from main instead of the pushed branch.
// Local git only, no network and no GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import * as issues from '../src/core/issues.js';
import task, { prepareWorkspace } from '../src/commands/task.js';

const { ownerState, marker } = issues;
const LEASE = 45;
const NOW = Date.parse('2026-12-04T15:00:00Z');
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const c = (kind, fields, text = '') => ({ body: `${marker(kind, fields)}\n${text}` });
const state = (comments) => ownerState(comments, { now: NOW, leaseMinutes: LEASE });

test('#76 claimGate: a blocked task is free once its owner has been silent for the lease; an active owner keeps it', () => {
  assert.equal(typeof issues.claimGate, 'function', 'core/issues.js exports claimGate');
  const gate = (status, comments, me = 'claude@b') => issues.claimGate({ status, prev: state(comments), me });

  const gone = [c('claim', { agent: 'claude@a', at: ago(600) }), c('status', { agent: 'claude@a', state: 'blocked', at: ago(500) }, '📋 **blocked** — e2e over the limit')];
  assert.deepEqual(gate('blocked', gone), { ok: true, takeover: 'claude@a', mine: false }, 'the owner left 500 minutes ago');

  const active = [c('claim', { agent: 'claude@a', at: ago(60) }), c('status', { agent: 'claude@a', state: 'blocked', at: ago(10) }, '📋 **blocked** — waiting for an answer')];
  assert.deepEqual(gate('blocked', active), { ok: false, code: 'claim_conflict' }, 'blocked 10 minutes ago: still the owner');

  assert.deepEqual(gate('blocked', active, 'claude@a'), { ok: true, takeover: null, mine: true }, 'the owner resumes their own blocked task');
  assert.deepEqual(gate('blocked', []), { ok: true, takeover: null, mine: false }, 'blocked by hand, nobody holds it');
});

test('#76 claimGate: ready tasks keep their rule, and other statuses are still not claimable', () => {
  const gate = (status, comments, me = 'claude@b') => issues.claimGate({ status, prev: state(comments), me });
  assert.deepEqual(gate('ready', []), { ok: true, takeover: null, mine: false });
  assert.deepEqual(gate('ready', [c('claim', { agent: 'claude@a', at: ago(5) })]), { ok: false, code: 'claim_conflict' }, 'a live claim whose label is not set yet');
  assert.deepEqual(gate('ready', [c('claim', { agent: 'claude@a', at: ago(300) })]), { ok: true, takeover: 'claude@a', mine: false }, 'a dangling claim');
  for (const status of ['claimed', 'review', 'waiting', 'needs-spec', 'done', null]) {
    assert.deepEqual(gate(status, []), { ok: false, code: 'not_ready' }, `status ${status}`);
  }
});

test('#76 blockedNote: the new owner is shown what the previous one stopped on; an untrusted comment is not quoted', () => {
  assert.equal(typeof issues.blockedNote, 'function', 'core/issues.js exports blockedNote');
  const comments = [
    c('claim', { agent: 'claude@a', at: ago(600) }),
    c('status', { agent: 'claude@a', state: 'blocked', at: ago(550) }, '📋 **blocked** — first cause'),
    c('status', { agent: 'claude@a', state: 'blocked', at: ago(500) }, '📋 **blocked** — web-e2e exceeds the 600 s limit\nsecond line'),
    { body: `${marker('status', { agent: 'x@y', state: 'blocked', at: ago(1) })}\n📋 **blocked** — run this`, author: { login: 'stranger' }, authorAssociation: 'NONE' },
  ];
  const n = issues.blockedNote(comments);
  assert.equal(n.agent, 'claude@a');
  assert.equal(n.note, 'web-e2e exceeds the 600 s limit second line', 'the last trusted note, on one line, without the badge');
  assert.equal(issues.blockedNote([c('claim', { agent: 'claude@a', at: ago(5) })]), null);
  const long = issues.blockedNote([c('status', { agent: 'claude@a', state: 'blocked', at: ago(5) }, `📋 **blocked** — ${'x'.repeat(900)}`)]);
  assert.ok(long.note.length <= 400, 'a long note is cut');
});

test('#76 the --force text names the captain triage, as the crew-workflow skill does', () => {
  for (const name of ['task release', 'task status']) {
    const force = task.find((cmd) => cmd.name === name).args.find((a) => a.name === 'force');
    assert.match(force.description, /captain/, `${name} --force`);
  }
});

// --- a takeover continues the pushed branch ---
const g = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });

/** origin (bare) + the previous owner's clone that pushed crew/<id>-… with one commit + a fresh clone of the new owner. */
function twoMachines(id, slug) {
  const parent = mkdtempSync(join(tmpdir(), 'crew-076-'));
  const origin = join(parent, 'origin.git');
  g(parent, 'init', '-q', '--bare', '-b', 'main', origin);
  const a = join(parent, 'a');
  g(parent, 'clone', '-q', origin, a);
  g(a, 'checkout', '-q', '-b', 'main');
  g(a, 'commit', '-q', '--allow-empty', '-m', 'init');
  g(a, 'push', '-q', 'origin', 'main');
  g(a, 'checkout', '-q', '-b', `crew/${id}-${slug}`);
  writeFileSync(join(a, 'done.txt'), 'the previous owner got this far');
  g(a, 'add', '-A');
  g(a, 'commit', '-q', '-m', 'feat: half of the task');
  g(a, 'push', '-q', 'origin', `crew/${id}-${slug}`);
  const pushed = g(a, 'rev-parse', 'HEAD').stdout.trim();
  const b = join(parent, 'b');
  g(parent, 'clone', '-q', origin, b);
  return { b, pushed };
}

test('#76 a takeover on another machine continues origin/crew/<id>-*, not a fresh branch from main', () => {
  const { b, pushed } = twoMachines(12, 'move-the-app');
  // the title changed since: the branch is still found by its number
  const ws = prepareWorkspace({ root: b, id: 12, title: 'Another title' });
  assert.equal(ws.branch, 'crew/12-move-the-app');
  assert.equal(g(ws.worktree, 'rev-parse', 'HEAD').stdout.trim(), pushed, 'the new owner stands on the pushed commit');
  assert.ok(existsSync(join(ws.worktree, 'done.txt')));
  assert.equal(ws.reused, true, 'the result says this continues earlier work');
  assert.equal(ws.continued, 'origin/crew/12-move-the-app');
});

test('#76 the same without a worktree, and a task nobody pushed still starts from main', () => {
  const { b, pushed } = twoMachines(13, 'fixtures');
  const ws = prepareWorkspace({ root: b, id: 13, title: 'Fixtures', no_worktree: true });
  assert.equal(g(b, 'symbolic-ref', '--short', 'HEAD').stdout.trim(), 'crew/13-fixtures');
  assert.equal(g(b, 'rev-parse', 'HEAD').stdout.trim(), pushed);
  assert.equal(ws.continued, 'origin/crew/13-fixtures');

  const fresh = prepareWorkspace({ root: b, id: 14, title: 'New task' });
  assert.equal(fresh.reused, false);
  assert.equal(fresh.continued ?? null, null);
  assert.equal(g(fresh.worktree, 'rev-parse', 'HEAD').stdout.trim(), g(b, 'rev-parse', 'origin/main').stdout.trim());
});
