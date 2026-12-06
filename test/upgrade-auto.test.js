// #55: hands-off project upgrade. crew upgrade --apply builds the PR in a temporary worktree (the caller's checkout is
// never touched), is idempotent, never downgrades; --auto is one idempotent pass that task next and tick run at most
// every few hours. Real temporary git repositories with a local bare repository as origin; gh and npm are stubs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import upgrade, { decideAuto } from '../src/commands/upgrade.js';
import { guardPolicyBody, GUARD_POLICY_NAME } from '../src/commands/github.js';
import { PRT_POLICY_URL } from '../src/core/guard.js';
import task, { autoUpgrade, AUTO_UPGRADE_HOURS } from '../src/commands/task.js';
import { defaultSteps, upgradeStep } from '../src/commands/tick.js';
import { LOCAL_VERSION, latestVersion, updateHint, npmView, isPublished } from '../src/core/version.js';

const BRANCH = `crew/upgrade-${LOCAL_VERSION}`;
const g = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
const out = (cwd, ...args) => (g(cwd, ...args).stdout ?? '').trim();
const norm = (s) => String(s).replace(/\r\n/g, '\n');

/** A crew project cloned from a local bare origin; tmp: where crew may make its temporary worktree. */
function fixture() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'crew-upg-')));
  const bare = join(dir, 'origin.git');
  g(dir, 'init', '-q', '--bare', '-b', 'main', bare);
  const root = join(dir, 'proj');
  g(dir, 'clone', '-q', bare, root);
  g(root, 'config', 'user.name', 't');
  g(root, 'config', 'user.email', 't@example.com');
  g(root, 'checkout', '-q', '-b', 'main');
  writeFileSync(join(root, 'crew.config.json'), JSON.stringify({ hosts: [] }, null, 2) + '\n');
  writeFileSync(join(root, 'AGENTS.md'), 'old rules\n');
  writeFileSync(join(root, 'app.txt'), 'app v1\n');
  g(root, 'add', '-A');
  g(root, 'commit', '-q', '-m', 'init');
  g(root, 'push', '-q', 'origin', 'main');
  const tmp = join(dir, 'tmp');
  mkdirSync(tmp);
  return { dir, bare, root, tmp };
}

const POLICIES = 'repos/o/proj/actions/policies';

/**
 * gh stub: the pin, the default branch, PRs (in any state), PR creation, the variable API, and what #70 reads and
 * writes: whether the repo is private (it is unless a test says otherwise) and its Actions policies.
 */
function fakeGh({ pin = '@gredescerber/agent-crew@0.1.0', prs = [], varFails = false, createFails = false, priv = true, policies = [], policyFails = false } = {}) {
  const calls = [];
  const api = [];
  const res = (stdout = '', code = 0, stderr = '') => ({ code, stdout, stderr });
  const fn = (args, opts = {}) => {
    calls.push({ args, input: opts.input });
    if (args[0] === 'variable' && args[1] === 'get') return pin === null ? res('', 1, 'variable CREW_HARNESS was not found') : res(pin);
    if (args[0] === 'repo' && args[1] === 'view') return args.join(' ').includes('defaultBranchRef') ? res('main') : res('o/proj');
    if (args[0] === 'pr' && args[1] === 'list') {
      const i = args.indexOf('--head');
      return res(JSON.stringify(i >= 0 ? prs.filter((p) => p.headRefName === args[i + 1]) : prs));
    }
    if (args[0] === 'pr' && args[1] === 'create') {
      if (createFails) return res('', 1, 'GraphQL: something went wrong');
      const head = args[args.indexOf('--head') + 1];
      const number = 100 + prs.length;
      const pr = { number, state: 'OPEN', url: `https://github.com/o/proj/pull/${number}`, headRefName: head };
      prs.push(pr);
      return res(pr.url);
    }
    if (args[0] === 'api') {
      const writes = args.includes('-X');
      const path = writes ? args[args.indexOf('-X') + 2] : args[1];
      api.push({ method: writes ? args[args.indexOf('-X') + 1] : 'GET', path, body: opts.input ? JSON.parse(opts.input) : null });
      const refused = res('', 1, 'HTTP 403: Must have admin rights to Repository.');
      if (path.includes('/actions/variables')) return varFails ? refused : res('{}');
      if (path === 'repos/o/proj') return res(JSON.stringify({ private: priv }));
      if (path === POLICIES) return writes ? (policyFails ? refused : res('{"id":7}')) : res(JSON.stringify({ total_count: policies.length, policies }));
      if (path.startsWith(`${POLICIES}/`)) return policyFails ? refused : res('{"id":7}');
      return res('{}');
    }
    return res('', 1, `unexpected gh ${args.join(' ')}`);
  };
  return { fn, calls, prs, api, policyCalls: () => api.filter((c) => c.path.startsWith(POLICIES)), created: () => calls.filter((c) => c.args[0] === 'pr' && c.args[1] === 'create').length };
}

/** A project whose upgrade PR a person merged: the default branch matches the installed crew, the pin is still old. */
async function mergedFixture() {
  const fx = fixture();
  const gh = fakeGh();
  const opened = await upgrade.run({ auto: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp, published: () => true });
  assert.equal(opened.artifacts.action, 'open_pr', JSON.stringify(opened));
  g(fx.root, 'fetch', '-q', 'origin');
  g(fx.root, 'push', '-q', 'origin', `refs/remotes/origin/${BRANCH}:refs/heads/main`);
  g(fx.root, 'push', '-q', 'origin', `:refs/heads/${BRANCH}`);
  gh.prs[0].state = 'MERGED';
  return { ...fx, prs: gh.prs };
}

/** Everything about the caller's checkout that crew must not touch. */
function snapshot(root) {
  const files = {};
  for (const f of ['AGENTS.md', 'app.txt', 'notes.txt', 'crew.config.json']) files[f] = existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : null;
  return {
    branch: out(root, 'symbolic-ref', '--short', 'HEAD'),
    head: out(root, 'rev-parse', 'HEAD'),
    status: out(root, 'status', '--porcelain', '--untracked-files=all'),
    staged: out(root, 'diff', '--cached'),
    unstaged: out(root, 'diff'),
    files,
  };
}

/** Nothing crew made is left: no extra worktree, no local upgrade branch, no temporary folder. */
function assertNothingLeft({ root, tmp }) {
  assert.equal(out(root, 'worktree', 'list', '--porcelain').split(/\n\n/).filter(Boolean).length, 1, 'only the caller\'s worktree');
  assert.equal(out(root, 'branch', '--list', 'crew/upgrade-*'), '', 'no local upgrade branch');
  assert.deepEqual(readdirSync(tmp), [], 'the temporary worktree folder is gone');
}

const onOrigin = (root) => out(root, 'ls-remote', '--heads', 'origin', BRANCH);

test('upgrade --apply: a checkout with uncommitted changes on another branch stays byte-identical; the PR is opened from a temporary worktree', async () => {
  const fx = fixture();
  const { root } = fx;
  g(root, 'checkout', '-q', '-b', 'feature/wip');
  writeFileSync(join(root, 'app.txt'), 'app v2 (staged)\n');
  g(root, 'add', 'app.txt');
  writeFileSync(join(root, 'app.txt'), 'app v3 (not staged)\n');
  writeFileSync(join(root, 'AGENTS.md'), 'my local edit of the rules\n');
  writeFileSync(join(root, 'notes.txt'), 'untracked\n');
  const before = snapshot(root);
  const gh = fakeGh();
  const r = await upgrade.run({ apply: true, cwd: root }, { gh: gh.fn, tmp: fx.tmp });
  assert.equal(r.status, 'success', JSON.stringify(r));
  assert.equal(gh.created(), 1);
  assert.equal(r.artifacts.pr.number, 100);
  assert.deepEqual(snapshot(root), before, 'the caller\'s checkout, branch, index and files are untouched');
  assert.ok(onOrigin(root), 'the upgrade branch is on origin');
  g(root, 'fetch', '-q', 'origin');
  const pkgAgents = readFileSync(new URL('../templates/product/AGENTS.md', import.meta.url), 'utf8');
  assert.equal(norm(out(root, 'show', `origin/${BRANCH}:AGENTS.md`)), norm(pkgAgents).trim(), 'the PR carries the package rules, planned against origin/main');
  assert.equal(norm(out(root, 'show', `origin/${BRANCH}:app.txt`)), 'app v1', 'based on origin/main, not on the caller\'s work');
  const create = gh.calls.find((c) => c.args[1] === 'create').args;
  assert.equal(create[create.indexOf('--base') + 1], 'main');
  assertNothingLeft(fx);
});

test('upgrade --apply twice for the same version: one PR; the second run reports the first and creates nothing', async () => {
  const fx = fixture();
  const gh = fakeGh();
  const first = await upgrade.run({ apply: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp });
  assert.equal(first.status, 'success', JSON.stringify(first));
  const second = await upgrade.run({ apply: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp });
  assert.notEqual(second.status, 'error', JSON.stringify(second));
  assert.equal(gh.created(), 1, 'one PR');
  assert.equal(second.artifacts.pr.number, 100);
  assert.equal(second.artifacts.pr.state, 'OPEN');
  assert.equal(second.artifacts.created, false);
  assertNothingLeft(fx);
  // a person closed it without merging: that is a "no" for this version, never reopened or recreated
  gh.prs[0].state = 'CLOSED';
  const third = await upgrade.run({ apply: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp });
  assert.equal(gh.created(), 1);
  assert.match(third.summary, /declined|closed/i);
});

test('upgrade --apply: a branch already on origin (no PR) is reported, nothing is created', async () => {
  const fx = fixture();
  g(fx.root, 'push', '-q', 'origin', `main:refs/heads/${BRANCH}`);
  const gh = fakeGh();
  const r = await upgrade.run({ apply: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp });
  assert.equal(gh.created(), 0);
  assert.match(r.summary, new RegExp(BRANCH.replace(/[.]/g, '\\.')));
  assertNothingLeft(fx);
});

test('upgrade --apply: a failure at any step leaves no worktree, no local branch and the caller untouched', async () => {
  // writing the generated configs fails
  const a = fixture();
  writeFileSync(join(a.root, 'notes.txt'), 'untracked\n');
  const beforeA = snapshot(a.root);
  const ra = await upgrade.run({ apply: true, cwd: a.root }, { gh: fakeGh().fn, tmp: a.tmp, buildFiles: async () => { throw new Error('adapter boom'); } });
  assert.equal(ra.status, 'error');
  assert.match(ra.error.cause_hint, /adapter boom/);
  assert.deepEqual(snapshot(a.root), beforeA);
  assert.equal(onOrigin(a.root), '');
  assertNothingLeft(a);

  // the push is refused
  const b = fixture();
  g(b.root, 'remote', 'set-url', '--push', 'origin', join(b.dir, 'no-such-remote.git'));
  const beforeB = snapshot(b.root);
  const gb = fakeGh();
  const rb = await upgrade.run({ apply: true, cwd: b.root }, { gh: gb.fn, tmp: b.tmp });
  assert.equal(rb.status, 'error', JSON.stringify(rb));
  assert.equal(gb.created(), 0);
  assert.deepEqual(snapshot(b.root), beforeB);
  assertNothingLeft(b);

  // gh pr create fails after the push: a warning naming the command; still nothing left locally
  const c = fixture();
  const gc = fakeGh({ createFails: true });
  const rc = await upgrade.run({ apply: true, cwd: c.root }, { gh: gc.fn, tmp: c.tmp });
  assert.equal(rc.status, 'warning', JSON.stringify(rc));
  assert.ok(rc.next_actions.some((l) => /gh pr create/.test(l)));
  assertNothingLeft(c);
});

test('upgrade --apply refuses a downgrade: the repo pins a newer crew than the installed one; no branch, no PR', async () => {
  const fx = fixture();
  const gh = fakeGh({ pin: '@gredescerber/agent-crew@99.0.0' });
  const r = await upgrade.run({ apply: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp });
  assert.equal(r.status, 'error');
  assert.equal(r.error.code, 'downgrade');
  assert.match(r.error.retry, /npm i -g @gredescerber\/agent-crew@99\.0\.0/);
  assert.ok(r.error.cause_hint && r.error.stop_when);
  assert.equal(gh.created(), 0);
  assert.equal(onOrigin(fx.root), '');
  assertNothingLeft(fx);
});

test('upgrade --auto decision: a pure table over the facts', () => {
  const L = '0.17.0';
  const rows = [
    // [facts, action, notable]
    [{ pinned: null }, 'none', false],
    [{ pinned: '0.17.0' }, 'none', false],
    [{ pinned: '0.18.0' }, 'none', false],
    [{ pinned: '0.16.0', newer: { version: '0.18.0', state: 'MERGED', number: 7 } }, 'none', false],
    [{ pinned: '0.16.0', pr: null, differs: true, published: false }, 'none', false],
    [{ pinned: '0.16.0', pr: null, differs: false, published: false }, 'none', false],
    [{ pinned: '0.16.0', pr: { number: 5, state: 'MERGED' }, differs: false, published: null }, 'none', false],
    [{ pinned: '0.16.0', pr: null, branchOnOrigin: false }, 'need_differs', false],
    [{ pinned: '0.16.0', pr: null, branchOnOrigin: false, differs: true }, 'open_pr', true],
    [{ pinned: '0.16.0', pr: { number: 5, state: 'OPEN' } }, 'wait_merge', true],
    [{ pinned: '0.16.0', pr: { number: 5, state: 'CLOSED' } }, 'declined', false],
    [{ pinned: '0.16.0', pr: null, branchOnOrigin: true }, 'branch_without_pr', true],
    [{ pinned: '0.16.0', pr: null, branchOnOrigin: false, differs: false }, 'set_pin', true],
    [{ pinned: '0.16.0', pr: { number: 5, state: 'MERGED' }, differs: false }, 'set_pin', true],
    [{ pinned: '0.16.0', pr: { number: 5, state: 'MERGED' }, differs: false, canSetVariable: false }, 'needs_admin', true],
    [{ pinned: '0.16.0', pr: { number: 5, state: 'MERGED' }, differs: true }, 'merged_but_differs', true],
  ];
  for (const [facts, action, notable] of rows) {
    const d = decideAuto({ local: L, published: true, ...facts });
    assert.equal(d.action, action, JSON.stringify(facts));
    assert.equal(d.notable, notable, JSON.stringify(facts));
    assert.equal(typeof d.summary, 'string');
  }
  assert.match(decideAuto({ local: L, published: true, pinned: '0.16.0', pr: { number: 5, state: 'MERGED' }, differs: false, canSetVariable: false }).summary, /crew github setup --apply/);
  assert.match(decideAuto({ local: L, pinned: '0.16.0', published: false }).summary, /not published on npm/);
  assert.equal(decideAuto({ local: L, pinned: '0.16.0', pr: null, differs: false }).action, 'none', 'published is unknown unless a fact says so');
  assert.match(decideAuto({ local: L, published: true, pinned: '0.16.0', pr: { number: 5, state: 'CLOSED' } }).summary, /declined/);
});

test('upgrade --auto, end to end: opens the PR, waits for the merge, then moves CREW_HARNESS; an admin is named when the caller may not', async () => {
  const fx = fixture();
  const { root } = fx;
  writeFileSync(join(root, 'notes.txt'), 'untracked\n');
  const before = snapshot(root);
  const gh = fakeGh({ pin: '@gredescerber/agent-crew@0.1.0' });
  const opened = await upgrade.run({ auto: true, cwd: root }, { gh: gh.fn, tmp: fx.tmp, published: () => true });
  assert.equal(opened.artifacts.action, 'open_pr', JSON.stringify(opened));
  assert.equal(gh.created(), 1);
  assert.deepEqual(snapshot(root), before);
  assertNothingLeft(fx);

  const waiting = await upgrade.run({ auto: true, cwd: root }, { gh: gh.fn, tmp: fx.tmp, published: () => true });
  assert.equal(waiting.artifacts.action, 'wait_merge');
  assert.equal(gh.created(), 1);

  // a person merges the PR: main now matches the installed package
  g(root, 'fetch', '-q', 'origin');
  g(root, 'push', '-q', 'origin', `refs/remotes/origin/${BRANCH}:refs/heads/main`);
  g(root, 'push', '-q', 'origin', `:refs/heads/${BRANCH}`);
  gh.prs[0].state = 'MERGED';
  const pinned = await upgrade.run({ auto: true, cwd: root }, { gh: gh.fn, tmp: fx.tmp, published: () => true });
  assert.equal(pinned.artifacts.action, 'set_pin', JSON.stringify(pinned));
  const api = gh.calls.find((c) => c.args[0] === 'api');
  assert.ok(api, 'the variable is set through the API');
  assert.match(api.args.join(' '), /actions\/variables\/CREW_HARNESS/);
  assert.equal(JSON.parse(api.input).value, `@gredescerber/agent-crew@${LOCAL_VERSION}`);
  assert.equal(gh.created(), 1);
  assert.deepEqual(snapshot(root), before);
  assertNothingLeft(fx);

  const noAdmin = fakeGh({ pin: '@gredescerber/agent-crew@0.1.0', prs: gh.prs, varFails: true });
  const refused = await upgrade.run({ auto: true, cwd: root }, { gh: noAdmin.fn, tmp: fx.tmp, published: () => true });
  assert.equal(refused.artifacts.action, 'needs_admin', JSON.stringify(refused));
  assert.notEqual(refused.status, 'error', 'an unattended pass reports, it does not fail');
  assert.match(JSON.stringify(refused), /crew github setup --apply/);
  assertNothingLeft(fx);
});

// #70: in a public repository GitHub does not start crew-guard from pull_request_target until an Actions policy allows
// it. crew github setup --apply creates that policy, but a project that only follows the unattended upgrade never runs
// setup again. So the pass that moves the pin creates the policy too: no manual step is left.
test('upgrade --auto in a public repo: after it moves CREW_HARNESS it creates the Actions policy crew-guard needs', async () => {
  const fx = await mergedFixture();
  const gh = fakeGh({ prs: fx.prs, priv: false });
  const r = await upgrade.run({ auto: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp, published: () => true });
  assert.equal(r.artifacts.action, 'set_pin', JSON.stringify(r));
  assert.equal(r.status, 'success', JSON.stringify(r));
  const created = gh.policyCalls().filter((c) => c.method === 'POST');
  assert.equal(created.length, 1, JSON.stringify(gh.api));
  assert.deepEqual(created[0].body, guardPolicyBody(), 'the same policy crew github setup --apply creates');
  const order = gh.api.map((c) => c.path);
  assert.ok(order.findIndex((p) => p.includes('/actions/variables')) < order.indexOf(POLICIES), `the pin first, then the policy: ${order.join(', ')}`);
  assert.equal(r.artifacts.policy, 'created');
  assert.ok(r.summary.includes(GUARD_POLICY_NAME), r.summary);
  assert.equal(r.artifacts.notable, true, 'crew task next shows the line');
  assertNothingLeft(fx);
});

test('upgrade --auto leaves Actions policies alone in a private repo and next to policies a person made', async () => {
  const fx = await mergedFixture();
  const priv = fakeGh({ prs: fx.prs, priv: true });
  const a = await upgrade.run({ auto: true, cwd: fx.root }, { gh: priv.fn, tmp: fx.tmp, published: () => true });
  assert.equal(a.artifacts.action, 'set_pin', JSON.stringify(a));
  assert.equal(a.status, 'success');
  assert.deepEqual(priv.policyCalls(), [], 'a private repo needs no policy: none is read or written');
  assert.equal(a.artifacts.policy, 'private');
  assert.ok(!a.summary.includes(GUARD_POLICY_NAME), a.summary);

  const own = fakeGh({ prs: fx.prs, priv: false, policies: [{ id: 3, name: 'org rule', source_type: 'Repository' }] });
  const b = await upgrade.run({ auto: true, cwd: fx.root }, { gh: own.fn, tmp: fx.tmp, published: () => true });
  assert.equal(b.artifacts.action, 'set_pin', JSON.stringify(b));
  assert.deepEqual(own.policyCalls().map((c) => c.method), ['GET'], 'read, never changed');
  assert.equal(b.artifacts.policy, 'kept');
  assert.equal(b.status, 'success', 'an unattended pass does not nag about policies a person owns; crew doctor says whether crew-guard starts');
});

test('upgrade --auto: a policy GitHub refuses does not undo the pin; the line names the manual way', async () => {
  const fx = await mergedFixture();
  const gh = fakeGh({ prs: fx.prs, priv: false, policyFails: true });
  const r = await upgrade.run({ auto: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp, published: () => true });
  assert.equal(r.artifacts.action, 'set_pin', JSON.stringify(r));
  assert.ok(gh.api.some((c) => c.path.includes('/actions/variables')), 'the pin was moved');
  assert.equal(r.artifacts.policy, 'failed');
  assert.equal(r.status, 'warning', JSON.stringify(r));
  assert.ok(r.summary.includes(PRT_POLICY_URL), `crew task next shows only the summary, so the manual way is in it: ${r.summary}`);
  assert.ok(r.next_actions.some((a) => a.startsWith('tell the human:') && a.includes(PRT_POLICY_URL)), JSON.stringify(r.next_actions));
});

test('upgrade --auto asks nothing about Actions policies when it cannot move the pin, or has no pin to move', async () => {
  const fx = await mergedFixture();
  const noAdmin = fakeGh({ prs: fx.prs, priv: false, varFails: true });
  const refused = await upgrade.run({ auto: true, cwd: fx.root }, { gh: noAdmin.fn, tmp: fx.tmp, published: () => true });
  assert.equal(refused.artifacts.action, 'needs_admin', JSON.stringify(refused));
  assert.deepEqual(noAdmin.api.filter((c) => !c.path.includes('/actions/variables')), [], 'no visibility read, no policy call');

  // the pin already equals the installed crew: the cheap path, no GitHub call beyond reading the pin
  const same = fakeGh({ pin: `@gredescerber/agent-crew@${LOCAL_VERSION}`, prs: fx.prs, priv: false });
  const none = await upgrade.run({ auto: true, cwd: fx.root }, { gh: same.fn, tmp: fx.tmp, published: () => true });
  assert.equal(none.artifacts.action, 'none', JSON.stringify(none));
  assert.deepEqual(same.api, []);
});

test('upgrade --auto does nothing when the pin is unknown or not older than the installed crew', async () => {
  for (const pin of [null, `@gredescerber/agent-crew@${LOCAL_VERSION}`, '@gredescerber/agent-crew@99.0.0']) {
    const fx = fixture();
    const gh = fakeGh({ pin });
    const r = await upgrade.run({ auto: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp, published: () => { throw new Error('npm must not be asked when the pin settles it'); } });
    assert.equal(r.artifacts.action, 'none', String(pin));
    assert.notEqual(r.status, 'error');
    assert.equal(gh.created(), 0);
    assert.ok(!gh.calls.some((c) => c.args[0] === 'api'));
    assert.equal(onOrigin(fx.root), '');
    assertNothingLeft(fx);
  }
});

test('upgrade --auto never moves a project to a crew that is not published on npm: no PR, no pin, no fetch', async () => {
  // a pushed tag whose npm release is not approved yet, or a local build: CI could not install it
  for (const published of [false, null]) {
    const fx = fixture();
    const before = snapshot(fx.root);
    const gh = fakeGh({ pin: '@gredescerber/agent-crew@0.1.0' });
    const r = await upgrade.run({ auto: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp, published: () => published });
    assert.equal(r.artifacts.action, 'none', JSON.stringify(r));
    assert.notEqual(r.status, 'error');
    assert.equal(gh.created(), 0);
    assert.ok(!gh.calls.some((c) => c.args[0] === 'api'), 'the pin is not moved');
    assert.ok(!gh.calls.some((c) => c.args[0] === 'pr'), 'GitHub is not asked about PRs');
    assert.equal(onOrigin(fx.root), '');
    assert.deepEqual(snapshot(fx.root), before);
    assertNothingLeft(fx);
  }
});

test('isPublished: the exact version is on npm, is not, or npm could not tell', () => {
  const asked = [];
  const sh = (cmd, args) => (asked.push([cmd, ...args].join(' ')), { code: 0, stdout: '0.17.0\n', stderr: '' });
  assert.equal(isPublished('0.17.0', { fetch: () => npmView({ platform: 'linux', sh, spec: '@gredescerber/agent-crew@0.17.0' }) }), true);
  assert.deepEqual(asked, ['npm view @gredescerber/agent-crew@0.17.0 version']);
  assert.equal(isPublished('9.9.9', { fetch: () => ({ code: 0, stdout: '', stderr: '' }) }), false, 'npm answers a missing version with nothing');
  assert.equal(isPublished('0.17.0', { fetch: () => ({ code: 1, stdout: '', stderr: 'ENOTFOUND' }) }), null);
  assert.equal(isPublished('0.17.0', { fetch: () => { throw new Error('no npm'); } }), null);
});

test('autoUpgrade runs the pass at most once per interval, returns one line only when it matters, and never throws', async () => {
  const fx = fixture();
  const t0 = Date.parse('2026-12-01T08:00:00Z');
  let runs = 0;
  const notable = () => (runs++, { status: 'success', summary: 'opened upgrade PR #100', artifacts: { action: 'open_pr', notable: true } });
  assert.match(await autoUpgrade(fx.root, { now: t0, pass: notable }), /opened upgrade PR #100/);
  assert.equal(autoUpgrade(fx.root, { now: t0 + 3600_000, pass: notable }), null, 'an hour later: not due');
  assert.equal(runs, 1);
  assert.ok(existsSync(join(fx.root, '.crew', 'last-upgrade-check')), 'the stamp lives next to last-cleanup');
  const quiet = () => ({ status: 'success', summary: 'nothing to do', artifacts: { action: 'none', notable: false } });
  assert.equal(await autoUpgrade(fx.root, { now: t0 + AUTO_UPGRADE_HOURS * 3600_000 + 1, pass: quiet }), null);
  assert.equal(await autoUpgrade(fx.root, { now: t0 + 99 * 3600_000, pass: () => { throw new Error('gh down'); } }), null, 'an error is swallowed');
  assert.equal(await autoUpgrade(fx.root, { now: t0 + 199 * 3600_000, pass: async () => { throw new Error('later'); } }), null, 'a rejected pass too');
  assert.ok(AUTO_UPGRADE_HOURS >= 1);
});

test('task next: the upgrade pass adds one line when it matters; an error in it changes neither status nor output', async () => {
  const next = task.find((c) => c.name === 'task next');
  const base = { pauseGuard: () => null, config: {}, root: '.', me: 'claude@x', login: 'x', team: null, prs: [], ready: [], updateHint: () => null, ideasWaiting: () => 0, unfinished: () => [], questions: { open: [], closed: [] } };
  const plain = next.run({}, { ...base, autoUpgrade: () => null });
  const broken = next.run({}, { ...base, autoUpgrade: () => { throw new Error('boom'); } });
  assert.deepEqual(broken, plain);
  const rejected = await next.run({}, { ...base, autoUpgrade: () => Promise.reject(new Error('boom')) });
  assert.deepEqual(rejected, plain);
  const told = await next.run({}, { ...base, autoUpgrade: () => Promise.resolve('crew upgrade: opened PR #100') });
  assert.equal(told.status, plain.status);
  assert.deepEqual(told.next_actions.slice(0, plain.next_actions.length), plain.next_actions);
  assert.equal(told.next_actions.length, plain.next_actions.length + 1);
  assert.match(told.next_actions.at(-1), /opened PR #100/);
  let called = 0;
  next.run({}, { ...base, autoUpgrade: () => { called++; return null; } });
  assert.equal(called, 1, 'one pass per task next, the throttle lives in autoUpgrade');
});

test('tick: the upgrade pass is a step of one pass; a failure inside it does not fail the step', async () => {
  assert.ok(defaultSteps().some(([name]) => name === 'upgrade'));
  const fine = await upgradeStep({ auto: () => null });
  assert.equal(fine.status, 'success');
  const told = await upgradeStep({ auto: async () => 'crew upgrade: CREW_HARNESS set' });
  assert.equal(told.status, 'success');
  assert.match(told.summary, /CREW_HARNESS set/);
  const broken = await upgradeStep({ auto: () => { throw new Error('boom'); } });
  assert.equal(broken.status, 'success');
});

test('update advice names the npm package; "latest" is the version published on npm (npm.cmd through cmd /c on Windows)', () => {
  assert.match(updateHint({ local: '0.17.0', latest: '0.18.0' }), /npm i -g @gredescerber\/agent-crew@0\.18\.0/);
  assert.doesNotMatch(updateHint({ local: '0.17.0', latest: '0.18.0' }), /git -C|checkout v/);
  const cache = join(mkdtempSync(join(tmpdir(), 'crew-ver-')), 'latest.json');
  assert.equal(latestVersion({ now: 5, fetch: () => ({ code: 0, stdout: '0.18.0\n', stderr: '' }), cache }), '0.18.0');
  const calls = [];
  const sh = (cmd, args) => (calls.push([cmd, ...args].join(' ')), cmd === 'npm' ? { code: -1, stdout: '', stderr: 'spawn npm ENOENT' } : { code: 0, stdout: '0.18.0', stderr: '' });
  assert.equal(npmView({ platform: 'win32', sh }).stdout, '0.18.0');
  assert.deepEqual(calls, ['npm view @gredescerber/agent-crew version', 'cmd /c npm view @gredescerber/agent-crew version']);
  calls.length = 0;
  assert.equal(npmView({ platform: 'linux', sh }).code, -1, 'no cmd fallback off Windows');
  assert.deepEqual(calls, ['npm view @gredescerber/agent-crew version']);
});
