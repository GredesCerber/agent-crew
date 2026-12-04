// #69: a failed read of the open PRs was shown as "there are no open PRs" (`?? []`), which is how #67 stayed unnoticed
// for two releases. Now the readers say that the list could not be read, with the first line of gh's answer:
// crew task next and crew status / digest warn and go on, crew merge-ready fails so the scheduled job turns red.
// No network: gh is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readOpenPrs, prsUnreadLine, openPrsArgs } from '../src/core/queue.js';
import { digestModel, renderDigest } from '../src/core/digest.js';
import task from '../src/commands/task.js';
import mergeReady from '../src/commands/merge-ready.js';
import status from '../src/commands/status.js';
import digest from '../src/commands/digest.js';

const next = task.find((c) => c.name === 'task next');
const REFUSAL = 'GraphQL: This query requests up to 520,100 possible nodes which exceeds the maximum limit of 500,000.';
const refused = () => ({ code: 1, stdout: '', stderr: `${REFUSAL}\nsecond line` });
const failed = () => readOpenPrs({ gh: refused });

test('readOpenPrs: a failed read is an error with the first line of gh\'s answer, never an empty list', () => {
  const asked = [];
  const good = readOpenPrs({ cwd: '/proj', gh: (args, opts) => (asked.push([args, opts]), { code: 0, stdout: '[{"number":7}]', stderr: '' }) });
  assert.deepEqual(good, { prs: [{ number: 7 }], error: null });
  assert.deepEqual(asked, [[openPrsArgs(), { cwd: '/proj', allowFail: true }]], 'the one shared list, allowed to fail');
  assert.deepEqual(readOpenPrs({ gh: () => ({ code: 0, stdout: '[]', stderr: '' }) }), { prs: [], error: null }, 'no open PRs is not an error');

  assert.deepEqual(failed(), { prs: [], error: REFUSAL });
  assert.match(readOpenPrs({ gh: () => ({ code: 1, stdout: '', stderr: '' }) }).error, /exited with code 1/);
  assert.match(readOpenPrs({ gh: () => ({ code: 0, stdout: 'not json', stderr: '' }) }).error, /not a list/);
  assert.match(readOpenPrs({ gh: () => ({ code: 0, stdout: '', stderr: '' }) }).error, /not a list/);
  assert.match(prsUnreadLine(REFUSAL), /could not be read/);
  assert.ok(prsUnreadLine(REFUSAL).includes(REFUSAL));
  assert.match(prsUnreadLine(REFUSAL), /not an empty queue/);
});

test('crew task next: a failed read of the open PRs is said, and a task is still handed out', () => {
  const deps = {
    pauseGuard: () => null, config: { hosts: ['claude', 'codex'] }, root: '.', me: 'claude@cap', login: 'cap', team: null,
    ready: [{ number: 13, title: 'API', labels: [{ name: 'status:ready' }, { name: 'area:api' }, { name: 'tier:mid' }], assignees: [] }],
  };
  const r = next.run({}, { ...deps, readPrs: failed });
  assert.equal(r.artifacts.kind, 'task', 'the work does not stop');
  assert.equal(r.artifacts.issue, 13);
  assert.equal(r.next_actions[0], 'crew task claim 13', 'the next command stays first');
  assert.equal(r.artifacts.prs_unread, REFUSAL);
  const line = r.next_actions.find((a) => /open PRs could not be read/.test(a));
  assert.ok(line?.includes(REFUSAL), JSON.stringify(r.next_actions));

  // an empty queue also says it, so "No free tasks" is not read as "nothing waits"
  const idle = next.run({}, { ...deps, ready: [], readPrs: failed });
  assert.equal(idle.artifacts.idle, true);
  assert.ok(idle.next_actions.some((a) => a.includes(REFUSAL)));

  // a read that worked, and a worker that does not read the PRs at all, say nothing
  const fine = next.run({}, { ...deps, prs: [] });
  assert.ok(!('prs_unread' in fine.artifacts));
  assert.ok(!fine.next_actions.some((a) => /could not be read/.test(a)));
  const worker = next.run({ tasks_only: true }, { ...deps, readPrs: () => { throw new Error('tasks_only reads no PRs'); } });
  assert.equal(worker.artifacts.kind, 'task');
});

test('crew merge-ready: a failed read is an error with the cause, not "Ready to merge: none"', () => {
  const merges = [];
  const gh = (args) => (args[1] === 'list' ? refused() : (merges.push(args), { code: 0, stdout: '', stderr: '' }));
  for (const dry_run of [false, true]) {
    const r = mergeReady.run({ dry_run }, { config: { hosts: ['claude', 'codex'] }, gh });
    assert.equal(r.status, 'error', JSON.stringify(r));
    assert.equal(r.error.code, 'prs_unread');
    assert.equal(r.error.cause_hint, REFUSAL);
    assert.ok(r.error.retry && r.error.stop_when, 'the recovery contract');
    assert.doesNotMatch(r.summary, /none/);
  }
  assert.deepEqual(merges, [], 'nothing is merged from a list that was not read');
  const empty = mergeReady.run({ dry_run: true }, { config: { hosts: ['claude'] }, gh: (args) => (args[1] === 'list' ? { code: 0, stdout: '[]', stderr: '' } : refused()) });
  assert.equal(empty.status, 'success');
  assert.match(empty.summary, /Ready to merge: none/, 'a list that was read and is empty is still "none"');
});

test('crew status: a failed read of the open PRs is a warning, not silence', () => {
  const deps = { config: { lease_minutes: 45 }, issues: [], merged: [], acting: null, now: Date.parse('2026-12-04T10:00:00Z'), repo: null };
  const r = status.run({}, { ...deps, readPrs: failed });
  assert.equal(r.status, 'warning');
  assert.match(r.summary, /PRs: could not be read/);
  assert.ok(r.next_actions[0].includes(REFUSAL), JSON.stringify(r.next_actions));
  assert.equal(r.artifacts.prs_unread, REFUSAL);
  assert.deepEqual(r.artifacts.waiting_prs, []);

  const fine = status.run({}, { ...deps, prs: [] });
  assert.equal(fine.status, 'success');
  assert.ok(!('prs_unread' in fine.artifacts));
  assert.doesNotMatch(fine.summary, /could not be read/);
});

test('crew digest: a failed read of the open PRs is written into the digest and warned about', () => {
  const data = { issues: [], prs: [], prs_error: REFUSAL, questions: [], team: null };
  const model = digestModel({ ...data, config: {} });
  assert.equal(model.prs_unread, REFUSAL);
  const section = model.sections.find((s) => s.key === 'prs');
  assert.equal(section.lines.length, 1);
  assert.ok(section.lines[0].includes(REFUSAL));
  const md = renderDigest(model);
  assert.match(md, /PRs: could not be read/);
  assert.doesNotMatch(md, /\*\*0\*\* PRs waiting/, 'not counted as zero');

  const r = digest.run({}, { config: {}, data, now: Date.parse('2026-12-04T10:00:00Z') });
  assert.equal(r.status, 'warning');
  assert.match(r.summary, /PRs could not be read/);
  assert.ok(r.next_actions.some((a) => a.includes(REFUSAL)));
  assert.equal(r.artifacts.prs_unread, REFUSAL);

  const fine = digest.run({}, { config: {}, data: { issues: [], prs: [], questions: [], team: null }, now: Date.parse('2026-12-04T10:00:00Z') });
  assert.equal(fine.status, 'success');
  assert.match(fine.artifacts.markdown, /\*\*0\*\* PRs waiting/);
  assert.ok(!('prs_unread' in fine.artifacts));
});
