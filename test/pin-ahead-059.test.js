// #59: crew github setup never moves CREW_HARNESS (the crew version CI installs) ahead of the project's crew files.
// When a pin exists and origin's default branch differs from the installed package, the variable step is left out and
// the result says what comes first (crew upgrade --apply). Every other step is unchanged. crew doctor reports a pin
// that is already ahead. Real temporary git repositories with a local bare repository as origin; gh is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import setup, { DEFAULT_HARNESS } from '../src/commands/github.js';
import upgrade, { differsFromPackage } from '../src/commands/upgrade.js';
import { pinAhead } from '../src/commands/doctor.js';
import { LOCAL_VERSION } from '../src/core/version.js';

const VAR = 'variable:CREW_HARNESS';
const OLD_PIN = '@gredescerber/agent-crew@0.1.0';
const g = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
const out = (cwd, ...args) => (g(cwd, ...args).stdout ?? '').trim();

/** A crew project cloned from a local bare origin whose files are older than the package; tmp: for crew's worktree. */
function fixture() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'crew-pin-')));
  const bare = join(dir, 'origin.git');
  g(dir, 'init', '-q', '--bare', '-b', 'main', bare);
  const root = join(dir, 'proj');
  g(dir, 'clone', '-q', bare, root);
  g(root, 'config', 'user.name', 't');
  g(root, 'config', 'user.email', 't@example.com');
  g(root, 'checkout', '-q', '-b', 'main');
  writeFileSync(join(root, 'crew.config.json'), JSON.stringify({ hosts: [] }, null, 2) + '\n');
  writeFileSync(join(root, 'AGENTS.md'), 'old rules\n');
  g(root, 'add', '-A');
  g(root, 'commit', '-q', '-m', 'init');
  g(root, 'push', '-q', 'origin', 'main');
  const tmp = join(dir, 'tmp');
  mkdirSync(tmp);
  return { dir, root, tmp };
}

/**
 * gh stub, in the shape crew github setup calls it (sh('gh', args, opts)) and crew upgrade calls it (gh(args, opts)).
 * pin: the CREW_HARNESS value, or null when the variable does not exist.
 */
function fakeGh({ pin = OLD_PIN } = {}) {
  const calls = [];
  const prs = [];
  const res = (stdout = '', code = 0, stderr = '') => ({ code, stdout, stderr });
  const gh = (args, opts = {}) => {
    calls.push({ args, input: opts.input });
    if (args[0] === 'variable' && args[1] === 'get') return pin === null ? res('', 1, 'variable CREW_HARNESS was not found') : res(pin);
    if (args[0] === 'repo' && args[1] === 'view') return args.join(' ').includes('defaultBranchRef') ? res('main') : res('o/proj');
    if (args[0] === 'auth') return res('');
    if (args[0] === 'pr' && args[1] === 'list') return res(JSON.stringify(prs));
    if (args[0] === 'pr' && args[1] === 'create') {
      const pr = { number: 100, state: 'OPEN', url: 'https://github.com/o/proj/pull/100', headRefName: args[args.indexOf('--head') + 1] };
      prs.push(pr);
      return res(pr.url);
    }
    // #70: a private repo, so the Actions policy step of setup (test/guard-policy-setup-070.test.js) stays out of these tests
    if (args[0] === 'api' && args[1] === 'repos/o/proj') return res('{"private":true}');
    if (args[0] === 'api' && !args.includes('-X')) return /\/protection$/.test(args[1]) ? res('', 1, 'gh: Branch not protected (HTTP 404)') : res('{}');
    if (args[0] === 'api') return res('{}');
    return res('', 1, `unexpected gh ${args.join(' ')}`);
  };
  const sh =(cmd, args, opts) => (cmd === 'gh' ? gh(args, opts) : res('', 1, `unexpected ${cmd}`));
  return {
    gh, sh, calls,
    writes: () => calls.filter((c) => c.args[0] === 'api' && c.args.includes('-X')).map((c) => `${c.args[c.args.indexOf('-X') + 1]} ${c.args[c.args.indexOf('-X') + 2]}`),
    compared: () => calls.some((c) => c.args.join(' ').includes('defaultBranchRef')),
  };
}

/** origin's default branch brought to the installed package: crew upgrade --apply, then a person merges its PR. */
async function matchPackage(fx) {
  const up = fakeGh();
  const r = await upgrade.run({ apply: true, cwd: fx.root }, { gh: up.gh, tmp: fx.tmp });
  assert.equal(r.status, 'success', JSON.stringify(r));
  const branch = `crew/upgrade-${LOCAL_VERSION}`;
  g(fx.root, 'fetch', '-q', 'origin');
  g(fx.root, 'push', '-q', 'origin', `refs/remotes/origin/${branch}:refs/heads/main`);
  g(fx.root, 'push', '-q', 'origin', `:refs/heads/${branch}`);
}

function assertNothingLeft({ root, tmp }) {
  assert.equal(out(root, 'worktree', 'list', '--porcelain').split(/\n\n/).filter(Boolean).length, 1, 'only the caller\'s worktree');
  assert.deepEqual(readdirSync(tmp), [], 'the temporary worktree folder is gone');
}

const ids = (r) => r.artifacts.plan.map((s) => s.id);
const text = (r) => JSON.stringify(r);
const dry = (fx, gh, extra = {}) => setup.run({ repo: 'o/proj', cwd: fx.root, ...extra }, { run: gh.sh, tmp: fx.tmp });
const apply = (fx, gh, extra = {}) => setup.run({ repo: 'o/proj', cwd: fx.root, apply: true, ...extra }, { run: gh.sh, tmp: fx.tmp });

test('differsFromPackage: origin\'s default branch against the installed package, true / false / null, nothing left behind', async () => {
  const fx = fixture();
  assert.equal(await differsFromPackage({ root: fx.root, gh: fakeGh().gh, tmp: fx.tmp }), true, 'older files differ');
  assertNothingLeft(fx);
  await matchPackage(fx);
  assert.equal(await differsFromPackage({ root: fx.root, gh: fakeGh().gh, tmp: fx.tmp }), false, 'after the upgrade PR is merged');
  assertNothingLeft(fx);
  g(fx.root, 'remote', 'remove', 'origin');
  assert.equal(await differsFromPackage({ root: fx.root, gh: fakeGh().gh, tmp: fx.tmp }), null, 'no origin: not compared');
  assertNothingLeft(fx);
});

test('github setup: a pin exists and the default branch differs from the package: the pin is not moved, the result says what comes first', async () => {
  const fx = fixture();
  const gh = fakeGh();
  const done = await apply(fx, gh);
  assert.equal(done.status, 'warning', text(done));
  assert.ok(!gh.writes().some((w) => /actions\/variables/.test(w)), 'CREW_HARNESS is not written');
  assert.ok(gh.writes().some((w) => /\/protection$/.test(w)), 'protection is still set');
  assert.ok(gh.writes().some((w) => /labels\//.test(w)), 'labels are still set');
  assert.match(text(done), new RegExp(OLD_PIN.replace(/[.]/g, '[.]')), 'names the current pin');
  assert.match(text(done), /crew upgrade --apply/);
  assert.match(text(done), /adapters_stale/);
  assert.match(text(done), /crew upgrade --auto|crew github setup --apply/);
  assert.deepEqual(done.artifacts.pin, { current: OLD_PIN, held: true });
  assertNothingLeft(fx);
});

test('github setup: the dry run makes no GitHub calls and fetches nothing, whatever the pin; it says what --apply does with an existing pin', async () => {
  const differs = fixture();
  const noOrigin = fixture();
  g(noOrigin.root, 'remote', 'remove', 'origin');
  const matches = fixture();
  await matchPackage(matches);
  for (const [fx, pin] of [[differs, OLD_PIN], [differs, null], [matches, OLD_PIN], [noOrigin, OLD_PIN]]) {
    const gh = fakeGh({ pin });
    const plan = await dry(fx, gh);
    assert.deepEqual(gh.calls, [], 'no gh call in the dry run');
    assert.equal(plan.status, 'success', text(plan));
    assert.ok(ids(plan).includes(VAR), 'the variable step is in the plan');
    assert.match(plan.summary, /CREW_HARNESS/, 'the summary says what --apply does with an existing pin');
    assert.match(plan.summary, /crew upgrade --apply/);
    assert.equal(plan.artifacts.pin, undefined, 'the dry run does not claim to know the pin');
    assertNothingLeft(fx);
  }
});

test('github setup: no pin yet (a new project): the variable step is planned and applied, nothing is compared', async () => {
  const fx = fixture();
  const ga = fakeGh({ pin: null });
  const done = await apply(fx, ga);
  assert.equal(done.status, 'success', text(done));
  assert.equal(ga.compared(), false, 'no comparison without a pin');
  const v = ga.calls.find((c) => c.args.includes('-X') && /actions\/variables/.test(c.args.join(' ')));
  assert.equal(JSON.parse(v.input).value, DEFAULT_HARNESS);
  assertNothingLeft(fx);
});

test('github setup: the default branch matches the package: the pin moves as before', async () => {
  const fx = fixture();
  await matchPackage(fx);
  const gh = fakeGh();
  const done = await apply(fx, gh);
  assert.equal(done.status, 'success', text(done));
  assert.ok(gh.writes().some((w) => /actions\/variables\/CREW_HARNESS$/.test(w)));
  assertNothingLeft(fx);
});

test('github setup: the files cannot be compared: the pin moves as before, and one warning says the files were not compared', async () => {
  const fx = fixture();
  g(fx.root, 'remote', 'remove', 'origin');
  const gh = fakeGh();
  const done = await apply(fx, gh);
  assert.ok(gh.writes().some((w) => /actions\/variables\/CREW_HARNESS$/.test(w)));
  assert.equal(done.status, 'warning', text(done));
  assert.equal(done.artifacts.warnings.filter((w) => /not compared/.test(w)).length, 1, text(done));
  assertNothingLeft(fx);
});

test('github setup: an explicit --harness is applied as given, with no comparison', async () => {
  const fx = fixture();
  const gh = fakeGh();
  const done = await apply(fx, gh, { harness: '@gredescerber/agent-crew@0.9.9' });
  assert.equal(gh.compared(), false, 'nothing compared');
  const v = gh.calls.find((c) => c.args.includes('-X') && /actions\/variables/.test(c.args.join(' ')));
  assert.equal(JSON.parse(v.input).value, '@gredescerber/agent-crew@0.9.9');
  assert.equal(done.status, 'success', text(done));
});

test('github setup: every step other than the variable is identical in all four cases', async () => {
  const differs = fixture();
  const noOrigin = fixture();
  g(noOrigin.root, 'remote', 'remove', 'origin');
  const matches = fixture();
  await matchPackage(matches);
  const cases = [[differs, OLD_PIN], [differs, null], [matches, OLD_PIN], [noOrigin, OLD_PIN]];
  const plans = [];
  const writes = [];
  for (const [fx, pin] of cases) {
    const p = await dry(fx, fakeGh({ pin }));
    plans.push(p.artifacts.plan.filter((s) => s.id !== VAR).map((s) => [s.id, s.method, s.path, JSON.stringify(s.body)]));
    const gh = fakeGh({ pin });
    await apply(fx, gh);
    writes.push(gh.writes().filter((w) => !/actions\/variables/.test(w)));
  }
  for (let i = 1; i < cases.length; i++) {
    assert.deepEqual(plans[i], plans[0], `plan of case ${i}`);
    assert.deepEqual(writes[i], writes[0], `writes of case ${i}`);
  }
  assert.ok(writes[0].length >= 3, 'repo settings, labels and protection are written');
});

test('crew doctor: a pin equal to the installed crew while the default branch differs is reported with the fix', async () => {
  const gh = (pin) => (args) => (args[0] === 'variable' ? { code: pin ? 0 : 1, stdout: pin ?? '', stderr: pin ? '' : 'not found' } : { code: 1, stdout: '', stderr: 'unexpected' });
  const cur = `@gredescerber/agent-crew@${LOCAL_VERSION}`;
  const note = await pinAhead('.', { gh: gh(cur), differs: async () => true });
  assert.match(note, /CREW_HARNESS/);
  assert.match(note, /adapters_stale/);
  assert.match(note, /crew upgrade --apply/);
  assert.equal(await pinAhead('.', { gh: gh(cur), differs: async () => false }), null, 'files match');
  assert.equal(await pinAhead('.', { gh: gh(cur), differs: async () => null }), null, 'not compared: silent');
  assert.equal(await pinAhead('.', { gh: gh(cur), differs: async () => { throw new Error('boom'); } }), null, 'an error: silent');
  const never = async () => { throw new Error('files must not be compared'); };
  assert.equal(await pinAhead('.', { gh: gh(OLD_PIN), differs: never }), null, 'an older pin: crew is outdated already covers it');
  assert.equal(await pinAhead('.', { gh: gh('@gredescerber/agent-crew@99.0.0'), differs: never }), null);
  assert.equal(await pinAhead('.', { gh: gh(null), differs: never }), null, 'no pin');
});
