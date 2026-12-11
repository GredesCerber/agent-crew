// #92: a task worktree starts without dependencies: claim names the install, check fails fast / warns.
// Temp folders only; no network, no real npm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, utimesSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { depsState } from '../src/core/deps.js';
import { claimNextActions } from '../src/commands/task.js';
import check from '../src/commands/check.js';

const CREW = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'crew.js');
const tmp = () => mkdtempSync(join(tmpdir(), 'crew-deps-'));
const put = (root, p, text = '') => { mkdirSync(join(root, dirname(p)), { recursive: true }); writeFileSync(join(root, p), text); };
const LOCK = JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'x' }, 'node_modules/a': { version: '1.0.0' } } });
const EMPTY_LOCK = JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'x' } } });
const at = (path, secondsAgo) => { const t = new Date(Date.now() - secondsAgo * 1000); utimesSync(path, t, t); };
const webStep = { name: 'web', run: 'npm --prefix web test' };
const cfg = (...check) => ({ check });
const state = (root, config, env = {}) => depsState(root, config, { env, hasTool: () => true });

test('prefix web + web/package-lock.json and no node_modules: missing, with the npm ci command', () => {
  const root = tmp();
  put(root, 'web/package-lock.json', LOCK);
  const r = state(root, cfg(webStep));
  assert.deepEqual(r, [{ dir: 'web', lockfile: 'web/package-lock.json', state: 'missing', install: 'npm --prefix web ci' }]);
});

test('cwd of a step is its folder; root folder uses plain npm ci', () => {
  const root = tmp();
  put(root, 'package-lock.json', LOCK);
  put(root, 'api/package-lock.json', LOCK);
  const r = state(root, cfg({ name: 'a', run: 'npm test', cwd: 'api' }, { name: 'r', run: 'npm test' }));
  assert.deepEqual(r.map((e) => [e.dir, e.install]).sort(), [['.', 'npm ci'], ['api', 'npm --prefix api ci']]);
});

test('root folder does not count when every step runs elsewhere', () => {
  const root = tmp();
  put(root, 'package-lock.json', LOCK);
  assert.deepEqual(state(root, cfg(webStep)), []);
});

test('stale: node_modules/.package-lock.json older than package-lock.json; newer is ok; CI is never stale', () => {
  const root = tmp();
  put(root, 'web/package-lock.json', LOCK);
  put(root, 'web/node_modules/.package-lock.json', '{}');
  at(join(root, 'web/package-lock.json'), 10);
  at(join(root, 'web/node_modules/.package-lock.json'), 100);
  const stale = state(root, cfg(webStep));
  assert.equal(stale[0].state, 'stale');
  assert.equal(stale[0].install, 'npm --prefix web ci');
  assert.deepEqual(state(root, cfg(webStep), { CI: 'true' }), [], 'CI: nothing reported');
  at(join(root, 'web/node_modules/.package-lock.json'), 1);
  assert.equal(state(root, cfg(webStep))[0].state, 'ok');
});

test('node_modules without .package-lock.json is stale', () => {
  const root = tmp();
  put(root, 'web/package-lock.json', LOCK);
  mkdirSync(join(root, 'web/node_modules'));
  assert.equal(state(root, cfg(webStep))[0].state, 'stale');
});

test('a lockfile no step uses reports nothing', () => {
  const root = tmp();
  put(root, 'spikes/x/package-lock.json', LOCK);
  assert.deepEqual(state(root, cfg(webStep, { name: 'r', run: 'npm test' })), []);
});

test('node_modules in a parent folder (workspaces) is not missing', () => {
  const root = tmp();
  put(root, 'web/package-lock.json', LOCK);
  mkdirSync(join(root, 'node_modules'));
  put(root, 'node_modules/.package-lock.json', '{}');
  assert.equal(state(root, cfg(webStep))[0].state, 'ok');
});

test('yarn PnP (.pnp.cjs) counts as installed, here and in an ancestor', () => {
  const root = tmp();
  put(root, 'web/yarn.lock', '# yarn');
  put(root, 'web/.pnp.cjs', '');
  assert.deepEqual(state(root, cfg({ name: 'w', run: 'yarn --cwd web test' })).map((e) => e.state), ['ok']);
  const root2 = tmp();
  put(root2, 'web/yarn.lock', '# yarn');
  put(root2, '.pnp.cjs', '');
  assert.deepEqual(state(root2, cfg({ name: 'w', run: 'yarn --cwd web test' })).map((e) => e.state), ['ok']);
});

test('a lockfile without packages is skipped', () => {
  const root = tmp();
  put(root, 'web/package-lock.json', EMPTY_LOCK);
  assert.deepEqual(state(root, cfg(webStep)), []);
  const root2 = tmp();
  put(root2, 'web/package-lock.json', '{"lockfileVersion":1}');
  assert.deepEqual(state(root2, cfg(webStep)), []);
});

test('pnpm and yarn map to their frozen installs; npm wins over pnpm over yarn', () => {
  const root = tmp();
  put(root, 'p/pnpm-lock.yaml', 'x');
  put(root, 'y/yarn.lock', 'x');
  put(root, 'both/package-lock.json', LOCK);
  put(root, 'both/pnpm-lock.yaml', 'x');
  const r = state(root, cfg(
    { name: 'p', run: 'pnpm --dir p test' },
    { name: 'p2', run: 'pnpm -C p test' },
    { name: 'y', run: 'yarn --cwd "y" test' },
    { name: 'b', run: 'npm --prefix both test' },
  ));
  const by = Object.fromEntries(r.map((e) => [e.dir, e.install]));
  assert.equal(by.p, 'pnpm --dir p install --frozen-lockfile');
  assert.equal(by.y, 'yarn --cwd y install --immutable');
  assert.equal(by.both, 'npm --prefix both ci');
  assert.equal(r.filter((e) => e.dir === 'p').length, 1);
});

test('uv is not reported (uv run syncs by itself)', () => {
  const root = tmp();
  put(root, 'api/uv.lock', 'x');
  assert.deepEqual(state(root, cfg({ name: 'u', run: 'uv run --directory api pytest' })), []);
});

test('a step skipped by when_exists, tests_dir or a missing tool does not count its folder', () => {
  const root = tmp();
  put(root, 'web/package-lock.json', LOCK);
  put(root, 'api/package-lock.json', LOCK);
  put(root, 'doc/package-lock.json', LOCK);
  const config = cfg(
    { name: 'w', run: 'npm --prefix web test', when_exists: 'web/package.json' },
    { name: 'a', run: 'npm --prefix api test', tests_dir: 'api/tests' },
    { name: 'd', run: 'npm --prefix doc test', requires: ['nosuchtool'] },
  );
  assert.deepEqual(depsState(root, config, { env: {}, hasTool: () => false }), []);
  put(root, 'web/package.json', '{}');
  assert.deepEqual(depsState(root, config, { env: {}, hasTool: () => false }).map((e) => e.dir), ['web']);
  assert.deepEqual(depsState(root, config, { env: {}, hasTool: () => true }).map((e) => e.dir).sort(), ['doc', 'web']);
});

test('a step that runs no Node tool needs no node_modules, even next to a lockfile', () => {
  const root = tmp();
  put(root, 'package-lock.json', LOCK);
  assert.deepEqual(state(root, cfg({ name: 'py', run: 'uv run pytest -q' }, { name: 'rs', run: 'cargo test' })), []);
  assert.equal(state(root, cfg({ name: 'n', run: 'node --test' })).length, 1, 'node at the root does');
});

test("in CI nothing is reported: installing is the workflow's job there", () => {
  const root = tmp();
  put(root, 'web/package-lock.json', LOCK);
  assert.deepEqual(state(root, cfg(webStep), { CI: 'true' }), []);
});

test('prefix forms: --prefix=web, ./web, quoted, backslash, cwd plus prefix; outside the project is ignored', () => {
  const root = tmp();
  put(root, 'web/package-lock.json', LOCK);
  put(root, 'app/web/package-lock.json', LOCK);
  put(root, 'web dir/package-lock.json', LOCK);
  for (const run of ['npm --prefix=web test', 'npm --prefix ./web test', 'npm --prefix "web" test', 'npm --prefix web\\ test']) {
    assert.deepEqual(state(root, cfg({ name: 's', run })).map((e) => e.dir), ['web'], run);
  }
  assert.deepEqual(state(root, cfg({ name: 's', run: 'npm --prefix web test', cwd: 'app' })).map((e) => e.dir), ['app/web']);
  assert.equal(state(root, cfg({ name: 's', run: 'npm --prefix "web dir" test' }))[0].install, 'npm --prefix "web dir" ci');
  for (const run of ['npm --prefix ../other/web test', 'npm --prefix /abs/web test', 'npm --prefix C:/x/web test']) {
    assert.deepEqual(state(root, cfg({ name: 's', run })), [], run);
  }
  assert.deepEqual(state(root, cfg({ name: 's', run: 'npm test', cwd: '../elsewhere' })), []);
});

test('pnpm -C counts only right after pnpm, not as a later command flag', () => {
  const root = tmp();
  put(root, 'dist/pnpm-lock.yaml', 'lockfileVersion: 9');
  put(root, 'pnpm-lock.yaml', 'lockfileVersion: 9');
  assert.deepEqual(state(root, cfg({ name: 's', run: 'pnpm exec tar -C dist -xf a.tar' })).map((e) => e.dir), ['.']);
  assert.deepEqual(state(root, cfg({ name: 's', run: 'pnpm -C dist test' })).map((e) => e.dir), ['dist']);
});

test('no config steps or a missing folder never throws', () => {
  assert.deepEqual(depsState(join(tmpdir(), 'crew-no-such-' + Date.now()), cfg(webStep), { env: {} }), []);
  assert.deepEqual(depsState(tmp(), {}, { env: {} }), []);
});

test('claimNextActions puts the install line right after cd', () => {
  const deps = [{ dir: 'web', lockfile: 'web/package-lock.json', state: 'missing', install: 'npm --prefix web ci' }];
  const acts = claimNextActions(7, '/w/wt-7', deps);
  assert.equal(acts[0], 'cd /w/wt-7');
  assert.match(acts[1], /^install dependencies: npm --prefix web ci \(1–3 min: run it with a 10-minute tool timeout or in the background\)$/);
  assert.equal(claimNextActions(7, '/w/wt-7').length, claimNextActions(7, '/w/wt-7', []).length);
  assert.ok(!claimNextActions(7, '/w/wt-7').some((a) => a.startsWith('install dependencies')));
});

// ---- crew check against a temp project ----
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });
const crew = (args, cwd) => {
  const r = spawnSync(process.execPath, [CREW, ...args, '--json'], { cwd, encoding: 'utf8', env: { ...process.env, CI: '', CREW_BASE_SHA: '', CREW_AGENT: 'claude/test' } });
  let out;
  try { out = JSON.parse(r.stdout); } catch { out = { raw: r.stdout + r.stderr }; }
  return { code: r.status, out };
};
function project(prep) {
  const dir = tmp();
  g(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, '.gitignore'), '.crew/\nnode_modules/\n');
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify({
    check: [{ name: 'web', run: 'node -e "require(\'fs\').writeFileSync(\'marker.txt\',\'x\')"', cwd: 'web' }],
  }));
  put(dir, 'web/package-lock.json', LOCK);
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'base');
  prep?.(dir);
  return dir;
}

test('crew check: missing dependencies fail with deps_missing and run no step', () => {
  const dir = project();
  const r = crew(['check'], dir);
  assert.equal(r.code, 1);
  assert.equal(r.out.error?.code, 'deps_missing');
  assert.match(r.out.error.retry, /npm --prefix web ci/);
  assert.match(r.out.error.cause_hint, /node_modules/);
  assert.ok(r.out.error.stop_when);
  assert.deepEqual(r.out.next_actions, ['npm --prefix web ci', 'crew check']);
  assert.ok(!existsSync(join(dir, 'web', 'marker.txt')), 'no step ran');
  assert.ok(!existsSync(join(dir, '.crew', 'last-check.json')), 'no result written');
});

test('crew check: stale dependencies still run the steps and add the stale line; green is unaffected', () => {
  const dir = project((d) => {
    put(d, 'web/node_modules/.package-lock.json', '{}');
    at(join(d, 'web/node_modules/.package-lock.json'), 100);
    at(join(d, 'web/package-lock.json'), 10);
  });
  const r = crew(['check'], dir);
  assert.equal(r.code, 0, JSON.stringify(r.out));
  assert.ok(existsSync(join(dir, 'web', 'marker.txt')), 'the step ran');
  const lines = r.out.next_actions.filter((a) => a.startsWith('dependencies may be stale'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /web: node_modules older than web\/package-lock\.json\): npm --prefix web ci/);
  assert.equal(r.out.artifacts.deps_stale[0].dir, 'web');
  assert.equal(r.out.artifacts.green, true);
  assert.equal(r.out.status, 'success');
});

test('crew check with injected depsState: a red run also carries the stale line', () => {
  const dir = project((d) => { put(d, 'crew.config.json', JSON.stringify({ check: [{ name: 'x', run: 'node -e "process.exit(1)"' }] })); });
  const stale = [{ dir: 'web', lockfile: 'web/package-lock.json', state: 'stale', install: 'npm --prefix web ci' }];
  const r = check.run({ cwd: dir }, { depsState: () => stale, checkLease: () => null });
  assert.equal(r.status, 'error');
  assert.ok(r.next_actions.some((a) => a.startsWith('dependencies may be stale')));
  assert.equal(r.artifacts.deps_stale.length, 1);
});
