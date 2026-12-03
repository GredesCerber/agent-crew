// #47: PRD approval hygiene. One approval record (duplicates are read together, named, and never multiplied), an
// approval of a revision that is not main's PRD is visible, the dry run says with which powers the approver acted,
// --skip_discovery says what it skips, and unknown_area names the crew.config.json route. No network: gh is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runKickoff } from '../src/commands/kickoff.js';
import { boardHandler } from '../src/commands/board.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { allLabels } from '../src/commands/labels.js';
import { parsePrd, lintPrd, prdRevision, approvalComment, shortRev, PRD_APPROVAL_LABEL } from '../src/core/prd.js';

const ROOT = join(import.meta.dirname, '..');
const FORMAT = readFileSync(join(ROOT, 'skills', 'crew-kickoff', 'task-format.md'), 'utf8');
const REV = prdRevision(FORMAT);
const SIDE = `${FORMAT}\nA line added on a side branch.\n`;
const SIDE_REV = prdRevision(SIDE);

function project(prdText = FORMAT) {
  const root = mkdtempSync(join(tmpdir(), 'crew-047-'));
  writeFileSync(join(root, 'crew.config.json'), '{}');
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'prd.md'), prdText);
  return root;
}

const approvalBy = (login, rev) => ({ body: approvalComment({ rev, login }), author: { login }, authorAssociation: 'OWNER', createdAt: '2026-11-08T10:00:00Z' });

/** Fake gh: the approval issues, the repo labels and issues, creates numbered from 100, `gh api user` = me. */
function fakeGh({ approvals = [], me = 'alice' } = {}) {
  const calls = [];
  let n = 100;
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'issue' && args[1] === 'list' && args.includes(PRD_APPROVAL_LABEL)) return { code: 0, stdout: JSON.stringify(approvals), stderr: '' };
    if (args[0] === 'issue' && args[1] === 'list') return { code: 0, stdout: '[]', stderr: '' };
    if (args[0] === 'label' && args[1] === 'list') return { code: 0, stdout: JSON.stringify(allLabels(DEFAULT_CONFIG).map((l) => ({ name: l.name }))), stderr: '' };
    if (args[0] === 'api' && args[1] === 'user') return { code: 0, stdout: me, stderr: '' };
    if (args[0] === 'api') return { code: 0, stdout: '', stderr: '' };
    if (args[0] === 'issue' && args[1] === 'create') return { code: 0, stdout: `https://github.com/acme/app/issues/${n++}`, stderr: '' };
    return { code: 1, stdout: '', stderr: `unexpected gh ${args.join(' ')}` };
  };
  return { gh, calls, creates: () => calls.filter((a) => a[0] === 'issue' && a[1] === 'create') };
}

const kick = (opts, f, extra = {}) => runKickoff(opts, {
  root: project(extra.prd ?? FORMAT), areas: DEFAULT_CONFIG.areas, gh: f.gh, sleep: async () => {},
  captain: 'alice', acting: null, branch: 'main', phase: 'build', ...extra,
});
const said = (r) => [r.summary, ...(r.next_actions ?? []), ...(r.artifacts?.warnings ?? []), r.error?.cause_hint ?? ''].join('\n');

test('two approval issues: an approval on either counts, the result names both, nothing new is created', async () => {
  for (const [onFirst, onSecond] of [[[], [approvalBy('alice', REV)]], [[approvalBy('alice', REV)], []]]) {
    const two = [{ number: 34, state: 'OPEN', comments: onSecond }, { number: 12, state: 'OPEN', comments: onFirst }];
    const dry = await kick({}, fakeGh({ approvals: two }));
    assert.equal(dry.artifacts.approved, true, JSON.stringify(dry));
    assert.deepEqual(dry.artifacts.approval.issues, [12, 34]);
    assert.equal(dry.artifacts.approval.issue, 12, 'the oldest open issue is the record');
    assert.deepEqual(dry.artifacts.approval.duplicates, [34]);
    assert.match(said(dry), /#12/);
    assert.match(said(dry), /close #34 as a duplicate/);
    const f = fakeGh({ approvals: two });
    const applied = await kick({ apply: true }, f);
    assert.notEqual(applied.status, 'error', JSON.stringify(applied));
    assert.ok(applied.artifacts.created.length > 0);
    assert.ok(!f.creates().some((a) => a.includes(PRD_APPROVAL_LABEL)), 'no third approval issue');
    assert.match(said(applied), /#12.*#34|close #34/s);
  }
});

test('an approval for a revision that is not the PRD on origin/main: a warning names both, --apply still refuses', async () => {
  const approvals = [{ number: 12, comments: [approvalBy('alice', SIDE_REV)] }];
  const dry = await kick({}, fakeGh({ approvals }), { mainPrd: FORMAT });
  assert.equal(dry.artifacts.approved, false);
  assert.equal(dry.status, 'warning');
  const w = said(dry);
  assert.ok(w.includes(shortRev(SIDE_REV)) && w.includes(shortRev(REV)), w);
  assert.match(w, /origin\/main/);
  assert.deepEqual(dry.artifacts.approval.not_on_main, [SIDE_REV]);
  const applied = await kick({ apply: true }, fakeGh({ approvals }), { mainPrd: FORMAT });
  assert.equal(applied.error?.code, 'plan_not_approved');
  assert.ok(applied.error.cause_hint.includes(shortRev(SIDE_REV)) && applied.error.cause_hint.includes(shortRev(REV)), applied.error.cause_hint);
  assert.match(applied.error.cause_hint, /origin\/main/);
  // the approved local text that is not on main yet is named too (it still counts: the approval rule is unchanged)
  const local = await kick({}, fakeGh({ approvals }), { prd: SIDE, mainPrd: FORMAT });
  assert.equal(local.artifacts.approved, true);
  assert.ok(said(local).includes(shortRev(SIDE_REV)) && said(local).includes(shortRev(REV)), said(local));
  // main's PRD approved: no such warning
  const same = await kick({}, fakeGh({ approvals: [{ number: 12, comments: [approvalBy('alice', REV)] }] }), { mainPrd: FORMAT });
  assert.equal(same.status, 'success', JSON.stringify(same));
  assert.deepEqual(same.artifacts.approval.not_on_main, []);
});

test('the dry run says who approved and with which powers; an approval resting on the automatic fallback warns and names the fix', async () => {
  const by = (login) => [{ number: 12, comments: [approvalBy(login, REV)] }];
  const cap = await kick({}, fakeGh({ approvals: by('alice') }));
  assert.equal(cap.artifacts.approval.powers, 'captain');
  assert.match(said(cap), /@alice, the captain/);

  const until = '2026-12-04T10:00:00.000Z';
  const handoff = await kick({}, fakeGh({ approvals: by('carol') }), { acting: { login: 'carol', why: 'handoff', until } });
  assert.equal(handoff.artifacts.approval.powers, 'handoff');
  assert.ok(said(handoff).includes(`acting captain by handoff until ${until}`), said(handoff));

  const fallback = await kick({}, fakeGh({ approvals: by('dep') }), { acting: { login: 'dep', why: 'fallback' } });
  assert.equal(fallback.artifacts.approved, true);
  assert.equal(fallback.artifacts.approval.powers, 'fallback');
  assert.equal(fallback.status, 'warning');
  const w = said(fallback);
  assert.match(w, /automatic fallback/);
  assert.match(w, /next activity/);
  assert.match(w, /stops counting/);
  assert.ok(w.includes('crew captain set @dep --apply'), w);

  // the captain approved too: the approval does not rest on the fallback
  const both = await kick({}, fakeGh({ approvals: [{ number: 12, comments: [approvalBy('alice', REV), approvalBy('dep', REV)] }] }), { acting: { login: 'dep', why: 'fallback' } });
  assert.equal(both.artifacts.approval.powers, 'captain');
  assert.doesNotMatch(said(both), /stops counting/);

  const noCaptain = await kick({}, fakeGh({ approvals: by('root') }), { captain: null, isAdmin: (l) => l === 'root' });
  assert.equal(noCaptain.artifacts.approval.powers, 'admin');
});

test('--skip_discovery says what it skips, the PRD review check included, in the dry run and in --apply', async () => {
  const approvals = [{ number: 12, comments: [approvalBy('alice', REV)] }];
  const discovery = { ready: false, missing: ['the PRD (docs/prd.md with crew-task blocks) is not on main yet'] };
  const dry = await kick({ skip_discovery: true }, fakeGh({ approvals }), { phase: 'discovery', discovery });
  assert.match(said(dry), /--skip_discovery/);
  assert.match(said(dry), /PRD reached main through a reviewed PR/);
  const applied = await kick({ apply: true, skip_discovery: true }, fakeGh({ approvals }), { phase: 'discovery', discovery });
  assert.ok(applied.artifacts.created.length > 0, JSON.stringify(applied));
  assert.equal(applied.status, 'warning');
  assert.match(said(applied), /PRD reached main through a reviewed PR/);
  assert.ok(applied.artifacts.skipped_checks?.length, 'the skipped checks are listed');
});

test('unknown_area names both fixes: the PRD, or crew.config.json -> areas through a maintainer PR', () => {
  const block = ['```crew-task', 'id: T1', 'title: Skeleton', 'area: mobile', 'tier: high', 'skeleton: true', 'goal: g', 'acceptance:', '  - Given a When b Then c', '```'].join('\n');
  const team = '```crew-team\nalice: mobile, review\n```';
  for (const text of [block, `${block}\n\n${team}`]) {
    const e = lintPrd(parsePrd(text), { areas: DEFAULT_CONFIG.areas }).errors.find((x) => x.rule === 'unknown_area');
    assert.ok(e, JSON.stringify(lintPrd(parsePrd(text), { areas: DEFAULT_CONFIG.areas }).errors));
    assert.match(e.message, /docs\/prd\.md/);
    assert.match(e.message, /add it to crew\.config\.json -> areas/);
    assert.match(e.message, /maintainer PR/);
  }
});

/** A board server over a fake GitHub (approvals as given; edits recorded). */
async function board(t, state) {
  const edits = [];
  const source = {
    issues: () => [],
    prs: () => [],
    members: () => ['cap', 'bob'],
    login: () => state.login,
    prdLocal: () => state.prd,
    approvals: () => state.approvals,
    doc: () => state.main ?? '',
    edit: (args) => { edits.push(args); return { code: 0, stdout: args[1] === 'create' ? 'https://github.com/a/b/issues/99' : '', stderr: '' }; },
  };
  let port;
  let h;
  const server = createServer((req, res) => (h ??= boardHandler({ source, token: 'tok', repo: 'a/b', config: { captain: 'cap' }, allowedHosts: [`127.0.0.1:${port}`], cacheMs: 0 }))(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  return {
    edits,
    plan: async () => (await (await fetch(`${base}/api/discovery`, { headers: { 'x-crew-token': 'tok' } })).json()).plan,
    approve: (rev) => fetch(`${base}/api/action`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-crew-token': 'tok' }, body: JSON.stringify({ op: 'approve-plan', rev }) }),
  };
}

test('crew board: with two approval issues it names both, comments on the record, and never creates a third', async (t) => {
  const prd = '# Plan\n```crew-task\nid: T1\ntitle: x\n```\n';
  const rev = prdRevision(prd);
  const state = { login: 'cap', prd, approvals: [{ number: 34, state: 'OPEN', comments: [] }, { number: 12, state: 'OPEN', comments: [] }] };
  const b = await board(t, state);
  const plan = await b.plan();
  assert.deepEqual([plan.approval_issue, plan.duplicate_issues], [12, [34]]);
  const r = await b.approve(rev);
  assert.equal(r.status, 200, await r.clone().text());
  assert.ok(!b.edits.some((a) => a[1] === 'create'), 'no new approval issue');
  assert.ok(b.edits.some((a) => a[1] === 'comment' && a[2] === '12'), JSON.stringify(b.edits));
  // an approval already on the duplicate counts on the board too
  state.approvals[0].comments.push({ ...approvalBy('cap', rev) });
  assert.equal((await b.plan()).approved, true);
});

test('crew board: a closed approval issue is still the record: commented on, not reopened, no new one', async (t) => {
  const prd = '# Plan\n```crew-task\nid: T1\ntitle: x\n```\n';
  const state = { login: 'cap', prd, approvals: [{ number: 7, state: 'CLOSED', comments: [] }] };
  const b = await board(t, state);
  const r = await b.approve(prdRevision(prd));
  assert.equal(r.status, 200, await r.clone().text());
  assert.ok(!b.edits.some((a) => a[1] === 'create' || a[1] === 'reopen'), JSON.stringify(b.edits));
  assert.ok(b.edits.some((a) => a[1] === 'comment' && a[2] === '7'));
});
