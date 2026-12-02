// #34 (Slice C): a prerequisite closed as "not planned" must not unblock the work that waits for it.
// Promotion (crew task promote), repeat kickoff (planKickoff), the digest and the REST layer. No network: gh is stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import taskCmds, { decidePromotions } from '../src/commands/task.js';
import * as issues from '../src/core/issues.js';
import { planKickoff, parsePrd, taskHash } from '../src/core/prd.js';
import { runKickoff } from '../src/commands/kickoff.js';
import { digestModel, renderDigest } from '../src/core/digest.js';
import digest from '../src/commands/digest.js';
import { ghViaRest } from '../src/core/ghrest.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';

const promote = taskCmds.find((c) => c.name === 'task promote');
const after = (...ns) => `Goal\n<!-- crew:after issues=${ns.join(',')} -->`;
const fieldsOf = (args) => String(args[args.indexOf('--json') + 1]).split(',');

/* ---------- promotion: the decision ---------- */

test('decidePromotions: a dependency closed as "not planned" keeps the task waiting; unrelated tasks still move', () => {
  const waiting = [
    { number: 20, body: after(12) }, // the only dependency was cancelled
    { number: 21, body: after(13) }, // the dependency was completed
    { number: 22, body: after(12, 14) }, // one cancelled, one still open
    { number: 23, body: after(13, 15) }, // completed + closed long ago, with no reason recorded
  ];
  const states = new Map([
    [12, { state: 'CLOSED', stateReason: 'NOT_PLANNED' }],
    [13, { state: 'CLOSED', stateReason: 'COMPLETED' }],
    [14, { state: 'OPEN', stateReason: '' }],
    [15, { state: 'CLOSED' }],
  ]);
  assert.deepEqual(decidePromotions(waiting, states), {
    promote: [{ number: 21, after: [13] }, { number: 23, after: [13, 15] }],
    wait: [],
    cancelled: [
      { number: 20, cancelled: [{ number: 12, reason: 'not planned' }], pending: [] },
      { number: 22, cancelled: [{ number: 12, reason: 'not planned' }], pending: [14] },
    ],
    no_marker: [],
  });
});

test('compatibility: closed with no stateReason (old data, a host that does not return it) counts as completed', () => {
  const closedWithoutReason = ['CLOSED', 'closed', { state: 'CLOSED' }, { state: 'CLOSED', stateReason: null }, { state: 'CLOSED', stateReason: '' }];
  for (const state of closedWithoutReason) {
    const d = decidePromotions([{ number: 20, body: after(12) }], new Map([[12, state]]));
    assert.deepEqual(d.promote, [{ number: 20, after: [12] }], `promoted as before: ${JSON.stringify(state)}`);
    assert.deepEqual(d.cancelled, []);
  }
  // the reason is compared whatever its case (gh: COMPLETED / NOT_PLANNED, raw REST: completed / not_planned)
  assert.equal(decidePromotions([{ number: 20, body: after(12) }], new Map([[12, { state: 'closed', stateReason: 'completed' }]])).promote.length, 1);
  assert.deepEqual(decidePromotions([{ number: 20, body: after(12) }], new Map([[12, { state: 'closed', stateReason: 'not_planned' }]])).cancelled,
    [{ number: 20, cancelled: [{ number: 12, reason: 'not planned' }], pending: [] }]);
  // closed as a duplicate: the work was not done in that issue either
  assert.deepEqual(decidePromotions([{ number: 20, body: after(12) }], new Map([[12, { state: 'CLOSED', stateReason: 'DUPLICATE' }]])).cancelled,
    [{ number: 20, cancelled: [{ number: 12, reason: 'duplicate' }], pending: [] }]);
});

/* ---------- promotion: the command, with gh stubbed ---------- */

const WAITING = [
  { number: 20, title: 'Checkout page', body: after(12), labels: [{ name: 'status:waiting' }], assignees: [{ login: 'bob' }] },
  { number: 21, title: 'Profile page', body: after(13), labels: [{ name: 'status:waiting' }], assignees: [] },
  { number: 22, title: 'Search', body: after(14), labels: [{ name: 'status:waiting' }], assignees: [] },
];
const STATES = [
  { number: 12, state: 'CLOSED', stateReason: 'NOT_PLANNED' },
  { number: 13, state: 'CLOSED', stateReason: 'COMPLETED' },
  { number: 14, state: 'OPEN', stateReason: '' },
];
/** gh --json stub: the waiting list for --label status:waiting, every issue's state otherwise. Records the calls. */
function fakeGhJson({ waiting = WAITING, states = STATES } = {}) {
  const calls = [];
  const ghJson = (args) => { calls.push(args); return args.includes('status:waiting') ? waiting : states; };
  return { ghJson, calls };
}

test('gh path: the dependency listing asks GitHub for stateReason', () => {
  const f = fakeGhJson();
  const d = issues.loadDependencies(f.ghJson);
  assert.deepEqual(d, { waiting: WAITING, states: STATES });
  const all = f.calls.find((a) => a.includes('all'));
  assert.ok(all, 'every issue is listed, closed ones too');
  assert.ok(fieldsOf(all).includes('state') && fieldsOf(all).includes('stateReason'), `--json ${fieldsOf(all)}`);
  assert.ok(fieldsOf(f.calls.find((a) => a.includes('status:waiting'))).includes('body'), 'the crew:after marker is in the body');
  // nothing waits: nothing to look up
  const none = fakeGhJson({ waiting: [] });
  assert.deepEqual(issues.loadDependencies(none.ghJson), { waiting: [], states: [] });
  assert.equal(none.calls.length, 1);
});

test('crew task promote: the task behind a cancelled dependency is not promoted, and the captain is told what to do', () => {
  const f = fakeGhJson();
  const moved = [];
  const comments = [];
  const deps = { ghJson: f.ghJson, setStatus: (n, to) => moved.push([n, to]), comment: (n) => comments.push(n) };
  const data = issues.loadDependencies(f.ghJson);
  const decided = decidePromotions(data.waiting, new Map(data.states.map((i) => [i.number, i])));
  const r = promote.run({}, deps);
  assert.deepEqual(moved, [[21, 'ready']], 'only the task whose dependency was completed');
  assert.deepEqual(comments, [21], 'no comment on the stuck task: it is reported, not repeated on every run');
  assert.equal(r.status, 'warning', JSON.stringify(r));
  assert.match(r.summary, /To ready: #21/);
  assert.match(r.summary, /#20/);
  assert.match(r.summary, /#12 \(closed as not planned\)/);
  assert.deepEqual(r.artifacts.promoted, [21]);
  assert.deepEqual(r.artifacts.cancelled, decided.cancelled);
  assert.deepEqual(r.artifacts.cancelled, [{ number: 20, cancelled: [{ number: 12, reason: 'not planned' }], pending: [] }]);
  assert.deepEqual(r.artifacts.waiting, [{ number: 22, pending: [14] }], 'an open dependency is ordinary waiting');
  const next = r.next_actions.join('\n');
  assert.match(next, /#20/);
  assert.match(next, /captain/i);
  assert.match(next, /re-plan/);
  assert.match(next, /crew task status 20 ready/);

  // a dry run reports the same and changes nothing
  moved.length = 0;
  const dry = promote.run({ dry_run: true }, deps);
  assert.deepEqual(moved, []);
  assert.equal(dry.status, 'warning');
  assert.deepEqual(dry.artifacts.cancelled.map((c) => c.number), [20]);

  // the plain case: nothing cancelled, nothing extra reported
  const plain = fakeGhJson({ states: [{ number: 12, state: 'CLOSED' }, { number: 13, state: 'CLOSED', stateReason: 'COMPLETED' }, { number: 14, state: 'OPEN' }] });
  const ok = promote.run({ dry_run: true }, { ...deps, ghJson: plain.ghJson });
  assert.equal(ok.status, 'success', JSON.stringify(ok));
  assert.deepEqual(ok.artifacts.promoted, [20, 21], '#12 was closed with no reason recorded: completed, as before');
  assert.deepEqual(ok.artifacts.cancelled, []);
  assert.deepEqual(ok.next_actions, []);
});

/* ---------- REST mode (cloud sessions) ---------- */

test('REST mode: issue list and issue view give stateReason like gh, and the decision is the same', () => {
  const rest = [
    { number: 12, state: 'closed', state_reason: 'not_planned', labels: [] },
    { number: 13, state: 'closed', state_reason: 'completed', labels: [] },
    { number: 15, state: 'closed', labels: [] }, // a host that does not return the reason
    { number: 20, title: 'Checkout page', body: after(12), state: 'open', state_reason: null, labels: [{ name: 'status:waiting' }], assignees: [] },
    { number: 23, title: 'Old dependency', body: after(13, 15), state: 'open', state_reason: null, labels: [{ name: 'status:waiting' }], assignees: [] },
    { number: 30, state: 'closed', pull_request: {}, labels: [] },
  ];
  const api = (method, path) => {
    const [p, query = ''] = path.split('?');
    if (method === 'GET' && p === 'repos/{owner}/{repo}/issues') {
      return { code: 0, data: query.includes('labels=') ? rest.filter((i) => i.state === 'open') : rest, stderr: '' };
    }
    if (method === 'GET' && p === 'repos/{owner}/{repo}/issues/12') return { code: 0, data: rest[0], stderr: '' };
    return { code: 1, data: null, stderr: `HTTP 404: Not Found (${method} ${p})` };
  };
  const j = (args) => JSON.parse(ghViaRest(args, { api }).stdout);
  assert.deepEqual(j(['issue', 'list', '--state', 'all', '--limit', '1000', '--json', 'number,state,stateReason']).slice(0, 3), [
    { number: 12, state: 'CLOSED', stateReason: 'NOT_PLANNED' },
    { number: 13, state: 'CLOSED', stateReason: 'COMPLETED' },
    { number: 15, state: 'CLOSED', stateReason: null },
  ]);
  assert.deepEqual(j(['issue', 'view', '12', '--json', 'number,state,stateReason']), { number: 12, state: 'CLOSED', stateReason: 'NOT_PLANNED' });
  // the same loader and the same decision as on the gh path
  const d = issues.loadDependencies(j);
  const decided = decidePromotions(d.waiting, new Map(d.states.map((i) => [i.number, i])));
  assert.deepEqual(decided.cancelled, [{ number: 20, cancelled: [{ number: 12, reason: 'not planned' }], pending: [] }]);
  assert.deepEqual(decided.promote, [{ number: 23, after: [13, 15] }], 'no reason from the host: completed, as before');
});

/* ---------- repeat kickoff ---------- */

const block = (lines) => ['```crew-task', ...lines, '```'].join('\n');
const SKELETON = block(['id: T1', 'title: Skeleton', 'area: infra', 'tier: high', 'risk: high', 'skeleton: true', 'goal: Everything builds', 'acceptance:', '  - Given a repo When crew check Then green', 'tests: [e2e]']);
const task = (id, extra = []) => block([`id: ${id}`, `title: Task ${id}`, 'area: web', 'tier: mid', 'goal: goal', 'acceptance:', '  - Given a When b Then c', ...extra]);
// T3 needs T2; T4 needs only the skeleton
const PRD = ['# PRD', '', SKELETON, '', task('T2'), '', task('T3', ['after: [T2]']), '', task('T4'), ''].join('\n');
const parsed = parsePrd(PRD);
const byId = Object.fromEntries(parsed.tasks.map((t) => [t.id, t]));
const marker = (id) => `<!-- crew:task id=${id} hash=${taskHash(byId[id])} prd=docs/prd.md -->`;
const done = (number, id) => ({ number, title: id, state: 'CLOSED', stateReason: 'COMPLETED', body: marker(id), labels: [] });
const ops = (plan) => Object.fromEntries(plan.ops.map((o) => [o.id, o]));

test('repeat kickoff: a task whose dependency was closed as "not planned" is not created as ready, and the plan says so', () => {
  const existing = [done(1, 'T1'), { number: 2, title: 'T2', state: 'CLOSED', stateReason: 'NOT_PLANNED', body: marker('T2'), labels: [] }];
  const plan = planKickoff(parsed, existing);
  const by = ops(plan);
  assert.equal(by.T3.op, 'create');
  assert.equal(by.T3.labels[0], 'status:waiting', 'T2 was cancelled, not done');
  assert.equal(by.T4.labels[0], 'status:ready', 'an unrelated task stays available');
  const report = plan.warnings.find((w) => /T2/.test(w) && /#2/.test(w) && /not planned/.test(w));
  assert.ok(report, JSON.stringify(plan.warnings));
  assert.match(report, /T3/, 'the plan names the task that waits because of it');
  assert.doesNotMatch(report, /T4/);
});

test('repeat kickoff: an existing waiting task that points at the cancelled issue is named, not rewritten', () => {
  const t3 = (labels) => ({ number: 3, title: 'T3', state: 'OPEN', body: `${marker('T3')}\n<!-- crew:after issues=1,2 -->`, labels: labels.map((name) => ({ name })) });
  const cancelledT2 = { number: 2, title: 'T2', state: 'CLOSED', stateReason: 'NOT_PLANNED', body: marker('T2'), labels: [] };
  const plan = planKickoff(parsed, [done(1, 'T1'), cancelledT2, t3(['status:waiting', 'area:web'])]);
  assert.equal(ops(plan).T3.op, 'skip', 'the issue is left alone');
  const report = plan.warnings.find((w) => /T3/.test(w) && /#3/.test(w) && /#2/.test(w));
  assert.ok(report, JSON.stringify(plan.warnings));
  assert.match(report, /not planned/);
  assert.match(report, /by hand/);
  assert.match(report, /crew:after/);
  // the captain already resolved it (moved it to ready by hand): no more reminders
  const resolved = planKickoff(parsed, [done(1, 'T1'), cancelledT2, t3(['status:ready', 'area:web'])]);
  assert.ok(!resolved.warnings.some((w) => /#3/.test(w)), JSON.stringify(resolved.warnings));
});

test('repeat kickoff, compatibility: a dependency closed with no stateReason, or as completed, is satisfied', () => {
  for (const reason of [undefined, null, '', 'COMPLETED']) {
    const t2 = { number: 2, title: 'T2', state: 'CLOSED', body: marker('T2'), labels: [], ...(reason === undefined ? {} : { stateReason: reason }) };
    const plan = planKickoff(parsed, [{ number: 1, title: 'T1', state: 'CLOSED', body: marker('T1'), labels: [] }, t2]);
    assert.equal(ops(plan).T3.labels[0], 'status:ready', `stateReason ${JSON.stringify(reason)}`);
    assert.deepEqual(plan.warnings, []);
  }
});

test('repeat kickoff: a dependency closed as a duplicate is not done either; its task is not created twice', () => {
  const plan = planKickoff(parsed, [done(1, 'T1'), { number: 2, title: 'T2', state: 'CLOSED', stateReason: 'DUPLICATE', body: marker('T2'), labels: [] }]);
  const by = ops(plan);
  assert.equal(by.T2.op, 'skip', 'only "not planned" means the task is gone and is created anew');
  assert.equal(by.T3.labels[0], 'status:waiting');
  const report = plan.warnings.find((w) => /T3/.test(w) && /#2/.test(w));
  assert.ok(report, JSON.stringify(plan.warnings));
  assert.match(report, /duplicate/);
});

test('crew kickoff (dry-run): the gh listing carries stateReason and the report reaches the result', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-cancelled-'));
  writeFileSync(join(root, 'crew.config.json'), '{}');
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'prd.md'), PRD);
  const existing = [done(1, 'T1'), { number: 2, title: 'T2', state: 'CLOSED', stateReason: 'NOT_PLANNED', body: marker('T2'), labels: [] }];
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const listsApprovals = args.some((a) => String(a).startsWith('crew:prd-approval'));
    return { code: 0, stdout: JSON.stringify(args[0] === 'issue' && args[1] === 'list' && !listsApprovals ? existing : []), stderr: '' };
  };
  const r = await runKickoff({}, { root, areas: DEFAULT_CONFIG.areas, isAdmin: () => true, gh });
  assert.equal(r.status, 'warning', JSON.stringify(r));
  const listing = calls.find((a) => a[0] === 'issue' && a[1] === 'list' && a.includes('all') && fieldsOf(a).includes('body'));
  assert.ok(fieldsOf(listing).includes('stateReason'), `--json ${fieldsOf(listing)}`);
  assert.deepEqual(r.artifacts.plan.find((o) => o.id === 'T3').labels.slice(0, 1), ['status:waiting']);
  assert.ok(r.artifacts.warnings.some((w) => /T2/.test(w) && /not planned/.test(w) && /T3/.test(w)), JSON.stringify(r.artifacts.warnings));
});

/* ---------- digest: detected without running promote ---------- */

const NOW = Date.parse('2026-12-02T12:00:00Z');

test('crew digest: a task behind a cancelled dependency is one line under "Needs a human"', () => {
  const m = digestModel({ waiting: WAITING, states: STATES, now: NOW });
  const human = m.sections.find((s) => s.key === 'human');
  assert.equal(human.title, 'Needs a human');
  assert.equal(human.lines.length, 1, JSON.stringify(human.lines));
  assert.match(human.lines[0], /^#20 Checkout page/);
  assert.match(human.lines[0], /#12 \(closed as not planned\)/);
  assert.match(human.lines[0], /@bob/);
  assert.match(human.lines[0], /re-plan/);
  assert.equal(m.counts.human, 1);
  assert.deepEqual(m.sections.map((s) => s.key), ['human', 'stale', 'prs', 'ideas', 'questions', 'idle', 'newcomers', 'research'], 'no new section');
  const md = renderDigest(m, { now: NOW });
  assert.match(md, /### Needs a human\n- #20 Checkout page/);
  assert.match(md, /\*\*1\*\* need a human/);
  // completed, still open, or closed with no reason recorded: nothing for a human here
  const plain = digestModel({ waiting: WAITING, states: [{ number: 12, state: 'CLOSED' }, { number: 13, state: 'CLOSED', stateReason: 'COMPLETED' }, { number: 14, state: 'OPEN' }], now: NOW });
  assert.equal(plain.counts.human, 0);
  assert.equal(digestModel({ now: NOW }).counts.human, 0, 'no waiting data (the board, old callers): as before');
});

test('crew digest command: the cancelled dependency makes the status a warning', () => {
  const r = digest.run({}, { config: {}, data: { issues: [], prs: [], questions: [], team: null, waiting: WAITING, states: STATES }, now: NOW });
  assert.equal(r.status, 'warning');
  assert.match(r.summary, /^1 need a human/);
  assert.match(r.artifacts.markdown, /#20 Checkout page/);
});
