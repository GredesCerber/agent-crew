// #86: agent-crew is developed through its own crew. The commands that write the product templates over a project
// (crew upgrade, crew adapters build, crew github setup --apply) refuse in the agent-crew source repo, and the
// automatic upgrade line of crew task next stays quiet when there is nothing for a person to fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isHarnessSource } from '../src/core/config.js';
import { fail, ok } from '../src/core/output.js';
import upgrade from '../src/commands/upgrade.js';
import adapters from '../src/commands/adapters.js';
import setup from '../src/commands/github.js';
import init from '../src/commands/init.js';
import { autoUpgrade } from '../src/commands/task.js';

const NAME = '@gredescerber/agent-crew';
const temp = () => realpathSync.native(mkdtempSync(join(tmpdir(), 'crew-harness-')));

/** A git repo with a crew.config.json and a package.json named `name` (null: no package.json). */
function repo(name = NAME) {
  const dir = temp();
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify({ hosts: ['claude'] }));
  if (name) writeFileSync(join(dir, 'package.json'), JSON.stringify({ name }));
  return dir;
}

/** Every file under root except .git, with its content: a refusal must leave all of it as it was. */
function snapshot(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? e.path, e.name))
    .filter((p) => !/^\.git([\\/]|$)/.test(p.slice(root.length + 1)))
    .sort()
    .map((p) => [p, readFileSync(p, 'utf8')]);
}

function refused(r) {
  assert.equal(r.status, 'error');
  assert.equal(r.error.code, 'harness_repo');
  assert.ok(r.error.retry, 'retry');
  assert.ok(r.error.stop_when, 'stop_when');
  assert.ok(r.error.cause_hint, 'cause_hint');
}

test('isHarnessSource: only a package.json with the harness name', () => {
  const a = temp(); writeFileSync(join(a, 'package.json'), JSON.stringify({ name: NAME }));
  assert.equal(isHarnessSource(a), true);
  const b = temp(); writeFileSync(join(b, 'package.json'), JSON.stringify({ name: 'other' }));
  assert.equal(isHarnessSource(b), false);
  assert.equal(isHarnessSource(temp()), false);
  const c = temp(); writeFileSync(join(c, 'package.json'), '{not json');
  assert.equal(isHarnessSource(c), false);
});

for (const [label, args] of [['plain', {}], ['apply', { apply: true }], ['auto', { auto: true }]]) {
  test(`upgrade ${label} refuses in the agent-crew source repo and writes nothing`, async () => {
    const root = repo();
    const before = snapshot(root);
    const gh = () => { throw new Error('gh must not be called'); };
    const r = await upgrade.run({ ...args, cwd: root }, { gh, local: '9.9.9', published: () => true });
    refused(r);
    assert.deepEqual(snapshot(root), before);
    assert.equal(existsSync(join(root, 'AGENTS.md')), false);
  });
}

test('upgrade still reaches the crew project check in another repo', async () => {
  const root = repo('other');
  const r = await upgrade.run({ cwd: root }, { gh: () => { throw new Error('no gh'); }, local: '9.9.9' });
  assert.notEqual(r.error?.code, 'harness_repo');
});

for (const check of [false, true]) {
  test(`adapters build${check ? ' --check' : ''} refuses in the agent-crew source repo`, async () => {
    const root = repo();
    const before = snapshot(root);
    refused(await adapters.run({ check, cwd: root }));
    assert.deepEqual(snapshot(root), before);
  });
}

test('init --force refuses in the agent-crew source repo and writes nothing', async () => {
  const root = repo();
  writeFileSync(join(root, 'AGENTS.md'), '# our own dev rules\n');
  const before = snapshot(root);
  refused(await init.run({ dir: root, force: true }));
  assert.deepEqual(snapshot(root), before);
});

test('github setup --apply refuses before any gh call; the dry run still shows the plan', async () => {
  const root = repo();
  const calls = [];
  const run = (...a) => { calls.push(a); return { code: 1, stdout: '', stderr: '' }; };
  refused(await setup.run({ repo: 'o/n', apply: true, cwd: root }, { run }));
  assert.equal(calls.length, 0);
  const dry = await setup.run({ repo: 'o/n', cwd: root }, { run });
  assert.notEqual(dry.error?.code, 'harness_repo');
});

test('autoUpgrade: no line when there is nothing for a person to fix', async () => {
  const root = repo('other');
  let now = 1_000_000_000_000;
  const line = async (code) => autoUpgrade(root, { now: (now += 7 * 3600_000), pass: () => fail(code, 'x', { cause_hint: 'h', retry: 'r', stop_when: 's' }) });
  for (const code of ['not_a_repo', 'not_a_crew_project', 'harness_repo']) assert.equal(await line(code), null, code);
  const other = await line('gh_failed');
  assert.match(other, /^crew upgrade --auto failed/);
  const done = autoUpgrade(root, { now: (now += 7 * 3600_000), pass: () => ok('fine') });
  assert.equal(await done, null);
});
