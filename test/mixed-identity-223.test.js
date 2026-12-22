// #223: a task claimed in the terminal and continued over MCP (or the other way round) runs under two names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fail } from '../src/core/output.js';
import { leaseLostError } from '../src/core/lease.js';
import { claimSlot, claimedUnderOtherName, pinId, repoSlotsDir } from '../src/core/session.js';
import { notOwner } from '../src/commands/task.js';
import commit from '../src/commands/commit.js';
import check from '../src/commands/check.js';

const OWNER = 'antigravity/some-model@pc';
const ME = 'gemini@pc';

function folder(t, owner = OWNER) {
  const dir = mkdtempSync(join(tmpdir(), 'crew-223-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: dir, encoding: 'utf8' }).status, 0, args.join(' '));
  git('init', '-q', '-b', 'crew/5-note');
  writeFileSync(join(dir, 'crew.config.json'), '{}');
  mkdirSync(join(dir, '.crew'));
  pinId(dir, owner);
  return dir;
}

const text = (r) => JSON.stringify(r);

function actAs(t, id) {
  const before = process.env.CREW_AGENT_ID;
  process.env.CREW_AGENT_ID = id; // what the MCP server does with its slot
  t.after(() => { if (before === undefined) delete process.env.CREW_AGENT_ID; else process.env.CREW_AGENT_ID = before; });
}

test('crew check warns about it before commit refuses', async (t) => {
  const dir = folder(t);
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify({ check: [{ name: 'noop', run: 'node --version' }] }));
  for (const args of [['add', 'crew.config.json'], ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'x']]) {
    assert.equal(spawnSync('git', args, { cwd: dir }).status, 0);
  }
  actAs(t, ME);
  const r = await check.run({ cwd: dir }, { checkLease: () => ({ state: 'lost', owner: OWNER, heartbeat: false }) });
  assert.match(r.next_actions[0], /claimed as antigravity\/some-model@pc, and this call runs as gemini@pc/);
  assert.match(r.next_actions[1], /in a terminal \(unset CREW_AGENT_ID.*repeat this crew command/);
  assert.doesNotMatch(text(r), /crew task claim 5/);
  assert.ok(!r.next_actions.includes('crew pr open'), 'it would refuse here');
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify({ check: [{ name: 'red', run: 'node -e "process.exit(1)"' }] }));
  const red = await check.run({ cwd: dir }, { checkLease: () => ({ state: 'lost', owner: OWNER, heartbeat: false }) });
  assert.equal(red.error.code, 'ci_red');
  assert.match(red.next_actions[0], /claimed as antigravity/, 'a red check says it too');
});

test('commit under the MCP name in a folder claimed in the terminal: both names and the way to finish', (t) => {
  const dir = folder(t);
  actAs(t, ME);
  const r = commit.run({ m: 'docs: x', cwd: dir }, { checkLease: () => ({ state: 'lost', owner: OWNER, heartbeat: false }) });
  assert.equal(r.error.code, 'lease_lost');
  assert.match(r.summary, /antigravity\/some-model@pc.*gemini@pc/);
  assert.match(r.error.retry, /terminal inside/);
  assert.doesNotMatch(text(r), /crew task claim/, 'claiming again would take the task over under a second name');
});

test('a live session with the owner name, a foreign folder or a returned task keep the old answer', (t) => {
  const dir = folder(t);
  const slot = claimSlot(OWNER, { dir: repoSlotsDir(dir) });
  t.after(() => slot.release());
  assert.equal(slot.id, OWNER);
  assert.match(leaseLostError(fail, 5, { owner: OWNER }, ME, { folder: dir }).error.retry, /crew task claim 5/, 'the owner is running: not mine to finish');
  slot.release();
  assert.match(leaseLostError(fail, 5, { owner: OWNER }, ME, { folder: dir }).error.retry, /terminal inside/);
  assert.match(leaseLostError(fail, 5, { owner: 'codex@pc' }, ME, { folder: dir }).error.retry, /crew task claim 5/, 'someone took it after the lease ended');
  assert.match(leaseLostError(fail, 5, { owner: null }, ME, { folder: dir }).error.retry, /crew task claim 5/);
  assert.match(leaseLostError(fail, 5, { owner: OWNER }, ME).error.retry, /crew task claim 5/, 'no folder known');
  assert.equal(claimedUnderOtherName({ folder: dir, owner: ME, me: ME }), false);
});

test('a running crew worker keeps its task: it holds no slot, its name carries the process', (t) => {
  const worker = 'codex/x@pc-w4242';
  const dir = folder(t, worker);
  const ask = (isAlive) => claimedUnderOtherName({ folder: dir, owner: worker, me: 'codex@pc', isAlive });
  assert.equal(ask((pid) => pid === 4242), false);
  assert.equal(ask(() => false), true);
});

test('task status / release name the folder too, and never suggest --force there', (t) => {
  const dir = folder(t);
  const r = notOwner(5, OWNER, ME, 'crew task status 5 blocked', { folder: dir });
  assert.equal(r.error.code, 'not_owner');
  assert.match(r.next_actions[0], /crew task status 5 blocked in a terminal inside .*unset CREW_AGENT_ID/);
  assert.doesNotMatch(text(r), /--force/);
  assert.match(text(notOwner(5, OWNER, ME, 'crew task status 5 blocked', { folder: null })), /--force/);
});
