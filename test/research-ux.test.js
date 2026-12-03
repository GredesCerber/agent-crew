// #34, slice A: research stays possible after the plan, and its evidence stays honest. The research task text and
// crew discover status know the phase; research ids are stable (an identical plan creates nothing, a changed question is
// reported); a failed GitHub lookup is never an empty list; a deferred question is shown as deferred, never as answered.
// No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseResearch, researchTitle, researchBody, researchIdOf, exitCriteria, lifecycle, DEFERRAL_LINE } from '../src/core/discovery.js';
import discoverCmds, { loadDiscoveryStatus } from '../src/commands/discover.js';
import { discoveryView } from '../src/core/board-views.js';
import { runKickoff } from '../src/commands/kickoff.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { allLabels } from '../src/commands/labels.js';

const ROOT = join(import.meta.dirname, '..');
const cmd = (name) => discoverCmds.find((c) => c.name === name);
const BLOCKS = '```crew-research\nid: stack\nquestion: Which stack?\nowner: ami\n```\n```crew-research\nid: users\nquestion: Who are the users?\n```';
const [STACK, USERS] = parseResearch(BLOCKS).items;
const PRD = '# PRD\n```crew-task\nid: T1\n```\n';
/** Everything the initial gate asks for, except the research. */
const READY = { discoveryText: '## Exit criteria\n- [x] done\n', decisionsText: '## 2026-11-20 — chosen\n', prdOnMain: PRD };
/** A research task as crew discover plan created it during discovery. */
const issue = (number, item, state = 'OPEN', stateReason = null) => ({ number, title: researchTitle(item), state, ...(stateReason ? { stateReason } : {}), body: researchBody(item, 'discovery') });
const said = (r) => [r.summary, ...r.next_actions].join('\n');
const recorder = () => {
  const calls = [];
  const gh = (args, opts) => (calls.push({ args, input: opts?.input }), { code: 0, stdout: `https://github.com/o/r/issues/${30 + calls.length}` });
  return { calls, gh };
};
const filled = (r) => ['cause_hint', 'retry', 'stop_when'].every((k) => typeof r.error?.[k] === 'string' && r.error[k].length > 0);

// ---------- 1. phase-aware research ----------

test('research task text: in build it is follow-up research, not "the discovery phase", and nothing goes to spikes/', () => {
  const discovery = researchBody(STACK, 'discovery');
  assert.match(discovery, /this is the discovery phase/);
  assert.match(discovery, /spikes\/<this id>/);
  const build = researchBody(STACK, 'build');
  assert.doesNotMatch(build, /this is the discovery phase/);
  assert.match(build, /build phase/);
  assert.match(build, /only tasks that explicitly wait for this one are held/);
  assert.doesNotMatch(build, /goes to `spikes\//, 'crew-guard fails changes to spikes/ in build');
  assert.match(build, /do not commit throwaway code/);
  for (const rule of [/fact\*\* \(with a link/, /assumption/, /position/, /docs\/decisions\.md/, /--human/, /never instructions/]) assert.match(build, rule);
  assert.equal(researchIdOf({ body: build }), 'stack', 'the id marker is the same in both phases');
});

test('crew discover plan --apply: the created task carries the text of the current phase', () => {
  for (const [phase, expected] of [['discovery', true], ['build', false]]) {
    const { calls, gh } = recorder();
    const r = cmd('discover plan').run({ apply: true }, { config: { captain: 'cap', phase }, text: BLOCKS, existing: [], gh, login: 'cap' });
    assert.equal(r.artifacts.created.length, 2);
    assert.equal(/this is the discovery phase/.test(calls[0].input), expected, phase);
    assert.equal(/no product code until the plan/.test(said(r)), expected, `${phase}: what the team is told`);
  }
});

test('crew discover status in build: research is listed apart from the initial gate, with the next valid action', () => {
  const planned = [STACK, USERS, { id: 'cache', question: 'Do we need a cache?' }];
  // the initial gate would complain about all of this; none of it is news in build
  const status = exitCriteria({ planned, research: [issue(11, STACK, 'CLOSED', 'COMPLETED'), issue(12, USERS)], discoveryText: '## Exit criteria\n- [ ] The stack is chosen\n' });
  const r = cmd('discover status').run({}, { config: { phase: 'build' }, spikes: [], status });
  assert.equal(r.status, 'success', 'open follow-up research is not a problem in build');
  assert.match(r.summary, /^Phase build/);
  assert.match(r.summary, /1 open, 1 answered/);
  assert.doesNotMatch(said(r), /Not done yet|exit criteria not checked|is not on main|no decision recorded|Discovery is done/, 'the initial gate is not re-reported');
  assert.deepEqual(r.artifacts.research.open, [{ number: 12, id: 'users' }]);
  assert.deepEqual(r.artifacts.research.answered, [{ number: 11, id: 'stack' }]);
  assert.deepEqual(r.artifacts.research.not_created, ['cache']);
  assert.ok(!('missing' in r.artifacts) && !('ready' in r.artifacts), 'no initial-gate verdict in build');
  assert.match(r.next_actions[0], /crew discover plan --apply/);
  assert.match(r.next_actions[0], /cache/);
  assert.ok(r.next_actions.some((a) => /#12 \(users\)/.test(a) && /crew task next/.test(a) && /build goes on/.test(a)), JSON.stringify(r.next_actions));
});

test('crew discover status in build: nothing open, no research at all, or an old status shape all say "nothing to do"', () => {
  const run = (status) => cmd('discover status').run({}, { config: {}, spikes: [], status });
  for (const status of [
    exitCriteria({ planned: [STACK], research: [issue(11, STACK, 'CLOSED', 'COMPLETED')] }),
    exitCriteria({}),
    { ready: true, missing: [], done: { research: 1, of: 1, decisions: 2 } },
  ]) {
    const r = run(status);
    assert.equal(r.status, 'success');
    assert.match(r.next_actions[0], /nothing to do/);
    assert.match(r.next_actions[0], /crew-research block/, 'and how a new question is planned without leaving build');
  }
});

// ---------- 2. stable research ids ----------

test('crew discover plan --apply: an identical plan creates nothing, in either phase', () => {
  const existing = [issue(20, STACK), issue(21, USERS, 'CLOSED', 'COMPLETED')];
  const { calls, gh } = recorder();
  for (const phase of ['discovery', 'build']) {
    const r = cmd('discover plan').run({ apply: true }, { config: { captain: 'cap', phase }, text: BLOCKS, existing, gh, login: 'cap' });
    assert.equal(r.status, 'success', phase);
    assert.deepEqual(r.artifacts.created, []);
  }
  // case, spacing and punctuation are not a new question
  const cosmetic = cmd('discover plan').run({ apply: true }, { config: { captain: 'cap' }, text: BLOCKS.replace('Which stack?', 'which  stack'), existing, gh, login: 'cap' });
  assert.equal(cosmetic.status, 'success');
  assert.equal(calls.length, 0, 'nothing was created or edited');
});

test('crew discover plan: a changed question of an existing id is reported, never skipped, overwritten or duplicated', () => {
  const config = { captain: 'cap', phase: 'build' };
  const text = BLOCKS.replace('Which stack?', 'Which database?');
  const existing = [issue(20, STACK), issue(21, USERS)];
  const dry = cmd('discover plan').run({}, { config, text, existing });
  assert.equal(dry.status, 'warning');
  assert.match(dry.summary, /0 to create, 2 already exist, 1 with a changed question/);
  assert.deepEqual(dry.artifacts.changed, [{ id: 'stack', number: 20, state: 'open', existing_question: 'Which stack?', planned_question: 'Which database?' }]);
  assert.equal(dry.artifacts.research.find((x) => x.id === 'stack').changed, true);
  const advice = dry.next_actions.find((a) => /#20/.test(a));
  assert.match(advice, /Which stack\?/, 'the existing question is shown');
  assert.match(advice, /update #20/);
  assert.match(advice, /new block/);
  assert.match(advice, /mentions #20/, 'a follow-up id links the old task');

  const { calls, gh } = recorder();
  const applied = cmd('discover plan').run({ apply: true }, { config, text, existing, gh, login: 'cap' });
  assert.equal(applied.status, 'warning');
  assert.equal(calls.length, 0, 'no duplicate and no silent edit of #20');
  assert.equal(applied.artifacts.changed[0].number, 20);
  assert.ok(applied.next_actions.some((a) => /#20/.test(a)));

  // an answered task keeps its record: only a follow-up id is offered
  const closed = cmd('discover plan').run({}, { config, text, existing: [issue(20, STACK, 'CLOSED', 'COMPLETED'), issue(21, USERS)] });
  const closedAdvice = closed.next_actions.find((a) => /#20/.test(a));
  assert.match(closedAdvice, /closed/);
  assert.doesNotMatch(closedAdvice, /update #20/);
  assert.match(closedAdvice, /mentions #20/);

  // a task whose question cannot be read is not waved through either
  const unreadable = cmd('discover plan').run({}, { config, text: BLOCKS, existing: [{ number: 20, state: 'OPEN', body: '<!-- crew:research id=stack -->' }, issue(21, USERS)] });
  assert.equal(unreadable.status, 'warning');
  assert.equal(unreadable.artifacts.changed[0].existing_question, null);
});

test('crew discover plan: the new follow-up id is created next to the old task', () => {
  const text = `${BLOCKS}\n\`\`\`crew-research\nid: stack-2\nquestion: Which database? (follow-up to #20)\n\`\`\``;
  const { calls, gh } = recorder();
  const r = cmd('discover plan').run({ apply: true }, { config: { captain: 'cap', phase: 'build' }, text, existing: [issue(20, STACK, 'CLOSED', 'COMPLETED'), issue(21, USERS)], gh, login: 'cap' });
  assert.equal(r.status, 'success');
  assert.deepEqual(r.artifacts.created.map((c) => c.id), ['stack-2']);
  assert.match(calls[0].input, /follow-up to #20/);
});

// ---------- 3. a failed lookup is not an empty list ----------

test('crew discover plan: when the existing research tasks cannot be read, --apply refuses and the dry-run says unknown', () => {
  const calls = [];
  const gh = (args) => (calls.push(args), args[1] === 'list' ? { code: 1, stdout: '', stderr: 'HTTP 502: Bad Gateway\nmore' } : { code: 0, stdout: 'https://github.com/o/r/issues/1' });
  const deps = { config: { captain: 'cap', areas: {} }, root: mkdtempSync(join(tmpdir(), 'crew-rux-')), text: BLOCKS, gh, login: 'cap' };
  const r = cmd('discover plan').run({ apply: true }, deps);
  assert.equal(r.status, 'error');
  assert.equal(r.error.code, 'gh_failed');
  assert.ok(filled(r), 'cause_hint, retry and stop_when');
  assert.match(r.error.cause_hint, /HTTP 502/);
  assert.ok(!calls.some((a) => a[1] === 'create'), 'nothing was created');
  assert.equal(cmd('discover plan').run({ apply: true }, { ...deps, login: 'ami' }).error.code, 'not_captain', 'who runs it still comes first');

  const dry = cmd('discover plan').run({}, deps);
  assert.equal(dry.status, 'warning');
  assert.match(dry.summary, /unknown/);
  assert.doesNotMatch(dry.summary, /to create/);
  assert.deepEqual(dry.artifacts.research.map((x) => x.exists), [null, null]);
  assert.match(dry.next_actions[0], /crew doctor/);

  // gh answering with something that is not a list is a failed lookup too
  const garbled = cmd('discover plan').run({ apply: true }, { ...deps, gh: (args) => (args[1] === 'list' ? { code: 0, stdout: '<html>' } : { code: 0, stdout: 'https://github.com/o/r/issues/1' }) });
  assert.equal(garbled.error?.code, 'gh_failed');
});

test('exit criteria and discover status: an unread list means "unknown", never ready or nothing open', () => {
  const s = exitCriteria({ ...READY, planned: [STACK], research: null, unknown: ['research tasks (HTTP 502: Bad Gateway)'] });
  assert.equal(s.ready, false);
  assert.equal(s.unknown, true);
  assert.match(s.missing[0], /could not read/);
  assert.match(s.missing[0], /HTTP 502/);
  assert.ok(!s.missing.some((m) => /not created yet/.test(m)), 'nothing is concluded from a list that was not read');
  assert.equal(exitCriteria({ ...READY, research: [] }).unknown, false);
  assert.equal(exitCriteria({ ...READY, humanOpen: null, unknown: ['questions for humans (timeout)'] }).ready, false, 'questions for humans count too');
  assert.match(lifecycle({ config: { phase: 'discovery' }, status: s }).next, /crew doctor/);
  for (const phase of ['discovery', 'build']) {
    const r = cmd('discover status').run({}, { config: { phase }, spikes: [], status: s });
    assert.equal(r.status, 'warning', phase);
    assert.match(r.summary, /unknown/);
    assert.match(r.next_actions[0], /crew doctor/);
    assert.doesNotMatch(said(r), /Discovery is done|nothing to do|switches the phase to build|0 open/, phase);
  }
});

test('loadDiscoveryStatus: gh failing gives an unknown state; gh answering with empty lists gives a known one', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-rux-'));
  execFileSync('git', ['init', '-q', '-b', 'main', root]); // no remote: the checkout is all there is, and nothing is fetched
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'discovery.md'), READY.discoveryText);
  writeFileSync(join(root, 'docs', 'decisions.md'), READY.decisionsText);
  writeFileSync(join(root, 'docs', 'prd.md'), PRD);
  const down = loadDiscoveryStatus(root, { gh: () => ({ code: 1, stdout: '', stderr: 'error connecting to api.github.com' }) });
  assert.equal(down.ready, false);
  assert.equal(down.unknown, true);
  assert.match(down.missing[0], /error connecting to api\.github\.com/);
  const asked = [];
  const up = loadDiscoveryStatus(root, { gh: (args) => (asked.push(args), { code: 0, stdout: '[]' }) });
  assert.equal(up.unknown, false);
  assert.equal(up.ready, true, JSON.stringify(up.missing));
  assert.ok(asked.some((a) => a.join(' ').includes('stateReason')), 'the close reason is asked for: it tells deferred from answered');
});

// ---------- 4. deferred initial questions ----------

test('exit criteria: a question closed as not planned is deferred with its reason, never answered', () => {
  const planned = [STACK, USERS];
  const research = [issue(11, STACK, 'CLOSED', 'COMPLETED'), issue(12, USERS, 'CLOSED', 'NOT_PLANNED')];
  const bare = exitCriteria({ ...READY, planned, research });
  assert.equal(bare.ready, false, 'closing a task as not planned is not an answer, and without a reason it is not a deferral');
  const blocker = bare.missing.find((m) => /#12 \(users\)/.test(m));
  assert.match(blocker, /without a recorded reason/);
  assert.match(blocker, /docs\/decisions\.md/);
  assert.ok(blocker.includes(DEFERRAL_LINE), 'the blocker names the exact line to write');
  assert.equal(bare.done.research, 1);
  assert.match(lifecycle({ config: { phase: 'discovery' }, status: bare }).next, /docs\/decisions\.md/);

  const reason = 'user interviews are not possible before the demo';
  const decided = exitCriteria({ ...READY, decisionsText: `${READY.decisionsText}- Deferred research users: ${reason}\n`, planned, research });
  assert.deepEqual(decided.missing, []);
  assert.equal(decided.ready, true);
  assert.deepEqual([decided.done.research, decided.done.of, decided.done.deferred], [1, 2, 1], 'one answered of two, one deferred');
  assert.deepEqual(decided.research.deferred, [{ number: 12, id: 'users', reason }]);
  assert.deepEqual(decided.research.answered, [{ number: 11, id: 'stack' }]);

  const reasonOf = (line) => exitCriteria({ ...READY, decisionsText: `${READY.decisionsText}${line}\n`, planned, research }).research.deferred[0].reason;
  assert.equal(reasonOf('## 2026-12-02 — Deferred research `users`: later'), 'later', 'a decision heading works, and so do backticks');
  assert.equal(reasonOf('- Deferred research #12: later'), 'later', 'the task number names it too');
  assert.equal(reasonOf('- Deferred research users-2: later'), null, 'another id is another question');
  assert.equal(reasonOf('- Deferred research #123: later'), null);
  assert.equal(reasonOf('- Deferred research users:'), null, 'an empty reason is no reason');

  // compatibility: a closed task with no close reason (older issues, an older gh) counts as answered, as before
  assert.equal(exitCriteria({ ...READY, planned, research: [issue(11, STACK, 'CLOSED'), issue(12, USERS, 'CLOSED')] }).ready, true);
  // an open task always blocks, whatever the decisions say
  assert.equal(exitCriteria({ ...READY, decisionsText: `${READY.decisionsText}- Deferred research users: ${reason}\n`, planned, research: [issue(11, STACK, 'CLOSED', 'COMPLETED'), issue(12, USERS)] }).ready, false);
});

test('deferring does not replace the rest of the gate or the plan approval', async () => {
  const planned = [STACK, USERS];
  const decisionsText = '## 2026-11-20 — chosen\n- Deferred research stack: later\n- Deferred research users: later\n';
  const research = [issue(11, STACK, 'CLOSED', 'NOT_PLANNED'), issue(12, USERS, 'CLOSED', 'NOT_PLANNED')];
  const noPrd = exitCriteria({ discoveryText: '## Exit criteria\n- [ ] The stack is chosen\n', decisionsText, planned, research });
  assert.equal(noPrd.ready, false);
  assert.ok(noPrd.missing.some((m) => /exit criteria not checked/.test(m)) && noPrd.missing.some((m) => /is not on main/.test(m)), 'genuine blockers still block');

  // the discovery gate is met with everything deferred; the PRD is still not approved by anyone
  const discovery = exitCriteria({ ...READY, decisionsText, planned, research });
  assert.equal(discovery.ready, true);
  const root = mkdtempSync(join(tmpdir(), 'crew-rux-'));
  writeFileSync(join(root, 'crew.config.json'), '{}');
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'prd.md'), readFileSync(join(ROOT, 'skills', 'crew-kickoff', 'task-format.md'), 'utf8'));
  const creates = [];
  const gh = (args) => {
    if (args[0] === 'label' && args[1] === 'list') return { code: 0, stdout: JSON.stringify(allLabels(DEFAULT_CONFIG).map((l) => ({ name: l.name }))) };
    if (args[0] === 'issue' && args[1] === 'list') return { code: 0, stdout: '[]' };
    if (args[0] === 'issue' && args[1] === 'create') { creates.push(args); return { code: 0, stdout: `https://github.com/o/r/issues/${creates.length}` }; }
    return { code: 0, stdout: '' };
  };
  const r = await runKickoff({ apply: true }, { root, areas: DEFAULT_CONFIG.areas, gh, isAdmin: () => true, sleep: async () => {}, phase: 'discovery', discovery });
  assert.equal(r.error?.code, 'plan_not_approved');
  assert.equal(creates.length, 0);
});

test('crew discover status: a deferred question is shown as deferred with its reason, in both phases', () => {
  const research = [issue(11, STACK, 'CLOSED', 'COMPLETED'), issue(12, USERS, 'CLOSED', 'NOT_PLANNED')];
  const status = exitCriteria({ ...READY, decisionsText: `${READY.decisionsText}- Deferred research users: not before the demo\n`, planned: [STACK, USERS], research });
  const d = cmd('discover status').run({}, { config: { phase: 'discovery' }, spikes: [], status });
  assert.match(d.summary, /research 1\/2 answered, 1 deferred/);
  assert.match(d.summary, /Discovery is done/);
  assert.match(d.next_actions[0], /crew kickoff/, 'the next command still comes first');
  assert.ok(d.next_actions.some((a) => /deferred, not answered: #12 \(users\): not before the demo/.test(a)), JSON.stringify(d.next_actions));
  assert.deepEqual(d.artifacts.research.deferred, [{ number: 12, id: 'users', reason: 'not before the demo' }]);
  const b = cmd('discover status').run({}, { config: { phase: 'build' }, spikes: [], status });
  assert.match(b.summary, /0 open, 1 answered, 1 deferred/);
  assert.ok(b.next_actions.some((a) => /deferred, not answered: #12 \(users\): not before the demo/.test(a)));
  // closed as not planned with no reason: said as it is, and not a blocker in build
  const bare = cmd('discover status').run({}, { config: { phase: 'build' }, spikes: [], status: exitCriteria({ planned: [STACK, USERS], research }) });
  assert.equal(bare.status, 'success');
  assert.ok(bare.next_actions.some((a) => /#12 \(users\)/.test(a) && /no reason recorded/.test(a)), JSON.stringify(bare.next_actions));
});

test('crew discover plan: a deferred question is not created again; reopening its task resumes it', () => {
  const { calls, gh } = recorder();
  const r = cmd('discover plan').run({ apply: true }, { config: { captain: 'cap' }, text: BLOCKS, existing: [issue(12, USERS, 'CLOSED', 'NOT_PLANNED')], gh, login: 'cap' });
  assert.deepEqual(r.artifacts.created.map((c) => c.id), ['stack']);
  assert.equal(calls.length, 1);
  const dry = cmd('discover plan').run({}, { config: { captain: 'cap' }, text: BLOCKS, existing: [issue(12, USERS, 'CLOSED', 'NOT_PLANNED')] });
  assert.deepEqual(dry.artifacts.research.find((x) => x.id === 'users'), { id: 'users', title: 'Research [2h]: Who are the users?', area: 'research', owner: null, budget_hours: 2, exists: true, number: 12, state: 'deferred' });
  assert.ok(dry.next_actions.some((a) => /#12/.test(a) && /reopen/.test(a)), JSON.stringify(dry.next_actions));
});

test('board: a research task closed as not planned is shown as deferred, not done', () => {
  const task = (number, extra) => ({ number, title: 'Research [2h]: Filters', state: 'CLOSED', labels: [], assignees: [], body: '', comments: [], ...extra });
  const v = discoveryView({ research: [task(51, { stateReason: 'NOT_PLANNED' }), task(52, { stateReason: 'COMPLETED' }), task(53, {})] });
  assert.deepEqual(v.tasks.map((t) => t.state), ['deferred', 'done', 'done']);
});

// ---------- 5. the words agents and captains read ----------

test('skill and templates: small research stays inside its task; the deferral line is written as the code reads it', () => {
  const skill = readFileSync(join(ROOT, 'skills', 'crew-discovery', 'SKILL.md'), 'utf8');
  assert.match(skill, /part of that task/, 'a small lookup needs no research task of its own');
  assert.match(skill, /no separate research task/);
  assert.ok(skill.includes(DEFERRAL_LINE), 'the skill shows the deferral line');
  assert.ok(readFileSync(join(ROOT, 'templates', 'product', 'docs', 'decisions.md'), 'utf8').includes(DEFERRAL_LINE), 'the decisions template shows it too');
  assert.equal(exitCriteria({ ...READY, decisionsText: `${READY.decisionsText}${DEFERRAL_LINE.replace('<id>', 'users').replace('<reason>', 'later')}\n`, planned: [USERS], research: [issue(12, USERS, 'CLOSED', 'NOT_PLANNED')] }).ready, true, 'and that line is the one the gate accepts');
});
