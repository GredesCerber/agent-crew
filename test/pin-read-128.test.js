// #128: in a Claude Code cloud session the GitHub proxy answers `gh variable get CREW_HARNESS` with HTTP 403, and every
// reader of the pin took that for "no pin" and skipped its guard without a word. Now "could not read" is its own state:
// each command says once that it could not read CREW_HARNESS and what that skipped, and none fails closed. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readPinVar } from '../src/core/guard.js';
import { pinGate } from '../src/commands/pr.js';
import { pinAhead } from '../src/commands/doctor.js';
import { pinGuard } from '../src/commands/github.js';
import upgrade from '../src/commands/upgrade.js';
import up from '../src/commands/up.js';
import init from '../src/commands/init.js';
import { run } from '../src/core/exec.js';
import { LOCAL_VERSION } from '../src/core/version.js';

const PROXY_403 = 'HTTP 403: Access to this GitHub Actions path is not permitted through this proxy\nsecond line';
const PIN = (v) => `@gredescerber/agent-crew@${v}`;
const res = (stdout = '', code = 0, stderr = '') => ({ code, stdout, stderr });
const answers = {
  set: (v = '9.9.9') => res(`${PIN(v)}\n`),
  notFound: () => res('', 1, 'variable CREW_HARNESS was not found'),
  http404: () => res('', 1, 'HTTP 404: Not Found (https://api.github.com/repos/o/p/actions/variables/CREW_HARNESS)'),
  proxy403: () => res('', 1, PROXY_403),
};

// ------------------------------------------------------------------ the helper

test('readPinVar: a value is set, 404 is unset, anything else is unreadable with the first line gh said', () => {
  assert.deepEqual(readPinVar(() => answers.set('1.2.3')), { state: 'set', pin: PIN('1.2.3') });
  assert.deepEqual(readPinVar(() => res('  \n')), { state: 'unset' }, 'an empty value is no pin');
  assert.deepEqual(readPinVar(() => answers.notFound()), { state: 'unset' });
  assert.deepEqual(readPinVar(() => answers.http404()), { state: 'unset' });
  assert.deepEqual(readPinVar(() => answers.proxy403()), {
    state: 'unreadable', reason: 'HTTP 403: Access to this GitHub Actions path is not permitted through this proxy',
  });
  assert.deepEqual(readPinVar(() => res('', 1, '')), { state: 'unreadable', reason: 'gh failed' });
  assert.deepEqual(readPinVar(() => { throw new Error('spawn gh ENOENT'); }), { state: 'unreadable', reason: 'spawn gh ENOENT' });
});

test('readPinVar: the runner gets the gh arguments (default or given), the folder, allowFail', () => {
  const seen = [];
  const gh = (args, opts) => { seen.push({ args, opts }); return answers.set(); };
  readPinVar(gh, { cwd: '/p' });
  readPinVar(gh, { args: ['variable', 'get', 'CREW_HARNESS', '-R', 'o/p'] });
  assert.deepEqual(seen[0], { args: ['variable', 'get', 'CREW_HARNESS'], opts: { cwd: '/p', allowFail: true } });
  assert.deepEqual(seen[1].args, ['variable', 'get', 'CREW_HARNESS', '-R', 'o/p']);
});

// ------------------------------------------------------------------ crew pr open

test('pr open: a 403 does not refuse; the answer says the version check is left to CI. A 404 says nothing', () => {
  const blocked = pinGate(() => answers.proxy403(), '/p');
  assert.equal(blocked.requiredVersion, null, 'never fails closed');
  assert.match(blocked.pinNote, /could not read CREW_HARNESS \(HTTP 403: Access to this GitHub Actions path is not permitted through this proxy\)/);
  assert.match(blocked.pinNote, /left to CI/);
  assert.match(blocked.pinNote, /crew-guard/);
  assert.doesNotMatch(blocked.pinNote, /second line/);

  for (const a of [answers.notFound, answers.http404]) assert.deepEqual(pinGate(() => a(), '/p'), { requiredVersion: null, pinNote: null });
  assert.deepEqual(pinGate(() => answers.set('9.9.9'), '/p'), { requiredVersion: '9.9.9', pinNote: null }, 'a readable newer pin still refuses');
});

// ------------------------------------------------------------------ crew doctor

test('doctor pinAhead: an unreadable pin is a note, not "no pin"; 404 stays silent', async () => {
  const never = async () => { throw new Error('files must not be compared'); };
  const note = await pinAhead('.', { gh: () => answers.proxy403(), local: LOCAL_VERSION, differs: never });
  assert.match(note, /^could not read CREW_HARNESS \(HTTP 403: Access to this GitHub Actions path is not permitted through this proxy\)/);
  assert.match(note, /adapters_stale/);
  assert.equal(await pinAhead('.', { gh: () => answers.notFound(), local: LOCAL_VERSION, differs: never }), null);
  assert.equal(await pinAhead('.', { gh: () => answers.http404(), local: LOCAL_VERSION, differs: never }), null);
});

// ------------------------------------------------------------------ crew github setup (the model, now on the helper)

test('github pinGuard: an unreadable pin is a warning and the variable is set as planned; 404 is silent', async () => {
  const sh = (answer) => () => answer();
  const g403 = await pinGuard({ repo: 'o/p', root: '.', sh: sh(answers.proxy403), local: '1.0.0' });
  assert.equal(g403.hold, false);
  assert.match(g403.warning, /could not read CREW_HARNESS \(HTTP 403: Access to this GitHub Actions path is not permitted through this proxy\)/);
  assert.deepEqual(await pinGuard({ repo: 'o/p', root: '.', sh: sh(answers.notFound), local: '1.0.0' }), { hold: false, pin: null, warning: null });
});

// ------------------------------------------------------------------ crew upgrade

const g = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });

function fixture() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'crew-pin128-')));
  const bare = join(dir, 'origin.git');
  g(dir, 'init', '-q', '--bare', '-b', 'main', bare);
  const root = join(dir, 'proj');
  g(dir, 'clone', '-q', bare, root);
  // #146: crew upgrade --apply commits in a worktree of this repo, outside g(): the identity must be in the repo's config
  g(root, 'config', 'user.email', 't@example.com');
  g(root, 'config', 'user.name', 't');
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

/** A gh stub: the pin answer is the test's; the rest is what an upgrade pass reads (no PRs yet). */
function fakeGh(pinAnswer) {
  const calls = [];
  const fn = (args) => {
    calls.push(args);
    if (args[0] === 'variable' && args[1] === 'get') return pinAnswer();
    if (args[0] === 'repo' && args[1] === 'view') return args.join(' ').includes('defaultBranchRef') ? res('main') : res('o/proj');
    if (args[0] === 'pr' && args[1] === 'list') return res('[]');
    if (args[0] === 'pr' && args[1] === 'create') return res('https://github.com/o/proj/pull/100');
    return res('', 1, `unexpected gh ${args.join(' ')}`);
  };
  return { fn, calls };
}

test('upgrade --auto: an unreadable pin is not "the repo pins nothing", and nothing is done unattended', async () => {
  const fx = fixture();
  const gh = fakeGh(answers.proxy403);
  const r = await upgrade.run({ auto: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp, published: () => true });
  assert.equal(r.status, 'success', JSON.stringify(r));
  assert.match(r.summary, /could not read CREW_HARNESS \(HTTP 403: Access to this GitHub Actions path is not permitted through this proxy\)/);
  assert.doesNotMatch(r.summary, /pins no crew version/);
  assert.equal(r.artifacts.action, 'none');
  assert.ok(!gh.calls.some((a) => a[0] === 'pr' && a[1] === 'create'), 'no PR is opened on a guess');

  // 404: the old answer, unchanged
  const none = await upgrade.run({ auto: true, cwd: fx.root }, { gh: fakeGh(answers.notFound).fn, tmp: fx.tmp, published: () => true });
  assert.match(none.summary, /pins no crew version/);
});

test('upgrade --apply: an unreadable pin does not block, and the answer says the downgrade check was skipped', async () => {
  const fx = fixture();
  const r = await upgrade.run({ apply: true, cwd: fx.root }, { gh: fakeGh(answers.proxy403).fn, tmp: fx.tmp, published: () => true });
  assert.notEqual(r.status, 'error', JSON.stringify(r));
  assert.ok(r.next_actions.some((a) => /could not read CREW_HARNESS \(HTTP 403/.test(a) && /not older than the one the repo pins/.test(a)), r.next_actions.join(' | '));

  // a readable newer pin still refuses
  const fx3 = fixture();
  const refused = await upgrade.run({ apply: true, cwd: fx3.root }, { gh: fakeGh(() => answers.set('99.0.0')).fn, tmp: fx3.tmp, published: () => true });
  assert.equal(refused.error?.code, 'downgrade');
});

// ------------------------------------------------------------------ crew up

function fakeUp(pinAnswer, { clone }) {
  const sh = (cmd, args = [], opts = {}) => {
    if (cmd === 'git' && args[0] === 'ls-remote') return res('');
    if (cmd === 'git' && args[0] === 'pull') return res('');
    if (cmd === 'git') return run(cmd, args, opts);
    if (cmd === 'gh') {
      if (args[0] === 'variable') return pinAnswer();
      if (args[0] === 'api' && args[1] === 'user') return res('alice 42');
      if (args[0] === 'api' && args[1] === 'user/repository_invitations') return res('[]');
      if (args[0] === 'repo' && args[1] === 'clone') return clone(args[2], args[3]);
      if (args[0] === 'repo' && args[1] === 'view' && args.includes('viewerPermission')) return res('WRITE');
      if (args[0] === 'repo' && args[1] === 'view') return res('', 1, 'GraphQL: Could not resolve to a Repository');
      return res(args[0] === '--version' ? 'gh version 2.0' : '');
    }
    return res('1.0.0');
  };
  return sh;
}

test('up --join: an unreadable pin is a skipped step that says so, not "the repo pins no crew version"', async () => {
  const step = async (answer) => {
    const base = mkdtempSync(join(tmpdir(), 'crew-up128-'));
    const src = join(base, 'src');
    await init.run({ dir: src });
    run('git', ['add', '-A'], { cwd: src });
    run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init'], { cwd: src });
    const clone = (_repo, to) => {
      const r = run('git', ['clone', '-q', src, to]);
      run('git', ['remote', 'set-url', 'origin', 'https://github.com/Owner/Demo.git'], { cwd: to });
      return r;
    };
    const r = await up.run({ join: 'owner/demo', dir: join(base, 'mine') }, { run: fakeUp(answer, { clone }) });
    assert.ok(r.artifacts?.steps, JSON.stringify(r));
    return r.artifacts.steps.find((s) => s.id === 'version');
  };
  const blocked = await step(answers.proxy403);
  assert.equal(blocked.state, 'skipped');
  assert.match(JSON.stringify(blocked), /could not read CREW_HARNESS \(HTTP 403: Access to this GitHub Actions path is not permitted through this proxy\)/);
  assert.doesNotMatch(JSON.stringify(blocked), /pins no crew version/);
  const unset = await step(answers.notFound);
  assert.match(JSON.stringify(unset), /pins no crew version/);
});
