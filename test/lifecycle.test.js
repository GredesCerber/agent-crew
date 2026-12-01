// #14: the captain sees the phase, what blocks the next phase and the next valid command; product-like code in spikes/
// during discovery is an advisory, never a block. Nothing here changes the phase or approves anything. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { lifecycle } from '../src/core/discovery.js';
import { digestModel, renderDigest } from '../src/core/digest.js';
import discover from '../src/commands/discover.js';

const statusCmd = discover.find((c) => c.name === 'discover status');
const PRD_MISSING = 'the PRD (docs/prd.md with crew-task blocks) is not on main yet: it gets there through a PR reviewed by an agent of another vendor';
const notReady = (missing) => ({ ready: false, missing, done: { research: 2, of: 2, decisions: 1 } });

test('lifecycle: in build there is nothing to decide', () => {
  const lc = lifecycle({ config: { phase: 'build' }, status: notReady([PRD_MISSING]), spikes: ['spikes/a/main.js'] });
  assert.deepEqual([lc.phase, lc.blocker, lc.next, lc.drift], ['build', null, null, null]);
});

test('lifecycle: in discovery, the first blocker and the command that moves it', () => {
  const prd = lifecycle({ config: { phase: 'discovery' }, status: notReady([PRD_MISSING, 'no decision recorded in docs/decisions.md yet']) });
  assert.match(prd.blocker, /PRD/);
  assert.match(prd.next, /docs\/prd\.md/);
  assert.match(prd.next, /crew-kickoff/);
  assert.match(lifecycle({ config: { phase: 'discovery' }, status: notReady(['research tasks not created yet: r1 (crew discover plan --apply)']) }).next, /crew discover plan --apply/);
  assert.match(lifecycle({ config: { phase: 'discovery' }, status: notReady(['questions waiting for a human (organizers/client): #4']) }).next, /crew answer/);
  const done = lifecycle({ config: { phase: 'discovery' }, status: { ready: true, missing: [], done: {} } });
  assert.equal(done.blocker, null);
  assert.match(done.next, /crew kickoff --apply/);
  assert.equal(lifecycle({ config: { phase: 'discovery' } }).next, 'crew discover status', 'without the status (no network) it points to the command that has it');
  assert.match(done.stay, /allowed/, 'staying in discovery is a legitimate choice, and it says so');
});

test('lifecycle: source files in spikes/ during discovery are a drift advisory; docs in spikes/ are not', () => {
  const lc = lifecycle({ config: { phase: 'discovery' }, status: notReady([PRD_MISSING]), spikes: ['spikes/app/main.tsx', 'spikes/app/notes.md', 'spikes/engine/sim.py'] });
  assert.match(lc.drift, /2 source file\(s\) in 2 spike folder\(s\)/);
  assert.match(lc.drift, /If this is research, keep going/);
  assert.equal(lifecycle({ config: { phase: 'discovery' }, spikes: ['spikes/app/notes.md'] }).drift, null);
});

test('crew discover status: names the blocker and the next command, adds the drift advisory, changes nothing', () => {
  const r = statusCmd.run({}, { config: { phase: 'discovery' }, root: '.', status: notReady([PRD_MISSING]), spikes: ['spikes/app/main.js'] });
  assert.equal(r.status, 'warning');
  assert.match(r.summary, /Next: write docs\/prd\.md/);
  assert.match(r.artifacts.lifecycle.blocker, /PRD/);
  assert.ok(r.next_actions.some((a) => /source file\(s\) in 1 spike folder/.test(a)), JSON.stringify(r.next_actions));
  assert.ok(r.next_actions.some((a) => /allowed/.test(a)), 'a long discovery stays a valid choice');
});

test('crew digest: the phase line carries the blocker, the next command and the drift advisory', () => {
  const lc = lifecycle({ config: { phase: 'discovery' }, status: notReady([PRD_MISSING]), spikes: ['spikes/app/main.js'] });
  const md = renderDigest(digestModel({ config: { phase: 'discovery' }, lifecycle: lc }), { now: Date.parse('2026-12-01T00:00:00Z') });
  assert.match(md, /\*\*Phase:\*\* discovery/);
  assert.match(md, /Next: write docs\/prd\.md/);
  assert.match(md, /Blocked by: the PRD/);
  assert.match(md, /Possible workflow drift/);
  const build = renderDigest(digestModel({ config: { phase: 'build' } }), { now: 0 });
  assert.doesNotMatch(build, /Phase:/);
});
