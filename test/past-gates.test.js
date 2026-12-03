// #11: merges that went past crew's gates are detected and reported, from timestamps and provenance, never guessed.
// Pure fixtures; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { pastGates, flow } from '../src/core/flow.js';
import { flowFromGithub } from '../src/commands/flow.js';
import { digestModel, renderDigest } from '../src/core/digest.js';
import { waiveMarker } from '../src/core/guard.js';
import setup from '../src/commands/github.js';

const T = (m) => `2026-11-25T10:${String(m).padStart(2, '0')}:00Z`;
const run = (name, conclusion, done) => ({ name, conclusion, completedAt: done });
const status = (context, state, at) => ({ context, state, createdAt: at });
const CREW_BODY = 'Closes #5\n\n**Agent:** `claude/opus@pc`\n<!-- crew:pr version=0.16.0 -->';
const pr = (number, over = {}) => ({
  number, mergedAt: T(30), mergedBy: { login: 'owner' }, headRefOid: `h${number}${'0'.repeat(38)}`, body: CREW_BODY, comments: [],
  statusCheckRollup: [run('check', 'SUCCESS', T(10)), status('crew-guard', 'SUCCESS', T(12))], ...over,
});

const PRS = [
  pr(1), // green before the merge: nothing to report
  pr(2, { statusCheckRollup: [run('check', 'FAILURE', T(10)), status('crew-guard', 'SUCCESS', T(12))] }),
  pr(3, { statusCheckRollup: [run('check', 'SUCCESS', T(40)), status('crew-guard', 'SUCCESS', T(12))] }), // finished after the merge
  pr(4, { body: 'quick fix from a cloud session' }), // not opened by crew pr open
  pr(5, { body: 'made outside crew', comments: [{ author: { login: 'owner' }, authorAssociation: 'OWNER', body: waiveMarker({ rule: 'not_crew_pr', sha: `h5${'0'.repeat(38)}` }) }] }),
  pr(6, { mergedAt: '2026-10-01T00:00:00Z', statusCheckRollup: [run('check', 'FAILURE', '2026-09-30T00:00:00Z')] }), // before the window
  pr(7, { statusCheckRollup: [run('check', 'SUCCESS', T(10))] }), // crew-guard never reported, while the project uses it
];
const SINCE = Date.parse('2026-11-20T00:00:00Z');

test('pastGates: red at merge, pending or missing at merge, outside crew; a waiver and old merges are not reported', () => {
  const g = pastGates(PRS, { since: SINCE });
  assert.deepEqual(g.red_at_merge.map((p) => p.number), [2]);
  assert.deepEqual(g.pending_at_merge.map((p) => p.number), [3, 7]);
  assert.deepEqual(g.pending_at_merge.find((p) => p.number === 7).missing, ['crew-guard']);
  assert.deepEqual(g.outside_crew.map((p) => p.number), [4], 'the human waiver of not_crew_pr on #5 is a decision, not a bypass');
  assert.equal(g.red_at_merge[0].mergedBy, 'owner');
});

test('pastGates: a project that never had a required context is not flagged for missing it', () => {
  const none = [pr(1, { statusCheckRollup: [] }), pr(2, { statusCheckRollup: [] })];
  assert.deepEqual(pastGates(none, { since: SINCE }).pending_at_merge, []);
});

test('flow carries past_gates, and flowFromGithub asks GitHub for what it needs', () => {
  const f = flow({ issues: [], prs: PRS, now: Date.parse('2026-11-26T00:00:00Z'), days: 14 });
  assert.deepEqual(f.past_gates.red_at_merge.map((p) => p.number), [2]);
  const asked = [];
  flowFromGithub({ j: (args) => { asked.push(args.join(' ')); return []; }, now: Date.parse('2026-11-26T00:00:00Z'), days: 14 });
  const merged = asked.find((a) => a.includes('--state merged'));
  for (const field of ['statusCheckRollup', 'mergedBy', 'headRefOid', 'comments']) assert.match(merged, new RegExp(field));
});

test('crew digest: a "Merged past the gates" section only when there is something to report', () => {
  const g = pastGates(PRS, { since: SINCE });
  const md = renderDigest(digestModel({ config: {}, pastGates: g }), { now: Date.parse('2026-11-26T00:00:00Z') });
  assert.match(md, /### Merged past the gates/);
  assert.match(md, /#2 .*red at merge.*owner/);
  assert.match(md, /#3 .*still running or missing at merge/);
  assert.match(md, /#4 .*not opened by crew pr open/);
  const clean = renderDigest(digestModel({ config: {}, pastGates: pastGates([pr(1)], { since: SINCE }) }), { now: 0 });
  assert.doesNotMatch(clean, /Merged past the gates/);
});

test('crew doctor: required checks that accept any source (local-checks mode) are named', async () => {
  const { anySourceChecks } = await import('../src/commands/doctor.js');
  assert.deepEqual(anySourceChecks({ required_status_checks: { checks: [{ context: 'check', app_id: -1 }, { context: 'crew-guard', app_id: -1 }] } }), ['check', 'crew-guard']);
  assert.deepEqual(anySourceChecks({ required_status_checks: { checks: [{ context: 'check', app_id: 15368 }] } }), []);
  assert.deepEqual(anySourceChecks(null), [], 'no protection or no access: nothing to say');
});

test('crew github setup --local_checks says the statuses become writable by any token, agent sessions included', async () => {
  const r = await setup.run({ repo: 'a/b', local_checks: true }, { run: () => ({ code: 0, stdout: '', stderr: '' }) });
  const text = JSON.stringify(r);
  assert.match(text, /any token/);
  assert.match(text, /agent sessions/);
});
