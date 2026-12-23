// #10 follow-up: the agent being checked must not choose the base it is compared with. A self-chosen base (HEAD) makes
// the diff empty, the outcome not_applicable and the check green. Local git fixtures with a bare "origin"; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CREW = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'crew.js');
const crew = (args, cwd, env = {}) => {
  const r = spawnSync(process.execPath, [CREW, ...args, '--json'], { cwd, encoding: 'utf8', env: { ...process.env, CI: '', CREW_BASE_SHA: '', CREW_AGENT: 'claude/test', GH_TOKEN: '', ...env } });
  let out;
  try { out = JSON.parse(r.stdout); } catch { out = { raw: r.stdout + r.stderr }; }
  return { code: r.status, out };
};
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });

/** A project pushed to a local bare "origin", on a task branch with one commit touching `path`. */
function taskBranch(path) {
  const root = mkdtempSync(join(tmpdir(), 'crew-basebypass-'));
  const remote = join(root, 'origin.git');
  const dir = join(root, 'work');
  g(root, 'init', '-q', '--bare', '-b', 'main', remote);
  g(root, 'init', '-q', '-b', 'main', dir);
  writeFileSync(join(dir, '.gitignore'), '.crew/\n');
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify({ check: [{ name: 'web-test', run: 'node -e "process.exit(1)"', when_exists: 'web/package.json' }] }));
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'base');
  g(dir, 'remote', 'add', 'origin', remote);
  g(dir, 'push', '-q', 'origin', 'main');
  g(dir, 'fetch', '-q', 'origin');
  g(dir, 'checkout', '-q', '-b', 'crew/1-demo');
  mkdirSync(join(dir, dirname(path)), { recursive: true });
  writeFileSync(join(dir, path), 'x\n');
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', `change ${path}`);
  return dir;
}

test('--base on the command line is refused: the agent cannot pick its own base', () => {
  const dir = taskBranch('src/app.js');
  const bypass = crew(['check', '--base', 'HEAD'], dir);
  assert.equal(bypass.code, 1);
  assert.equal(bypass.out.error?.code, 'bad_input');
  assert.match(bypass.out.summary, /Unknown flag "--base"/);
  assert.equal(existsSync(join(dir, '.crew', 'last-check.json')), false, 'the refused flag must not create a receipt');

  const base = g(dir, 'rev-parse', '--verify', 'origin/main');
  assert.equal(base.status, 0, base.stderr);
  const r = crew(['check'], dir);
  assert.equal(r.out.error?.code, 'not_verified', 'compared with origin/main, code changed and nothing ran');
  const pr = crew(['pr', 'open'], dir);
  assert.equal(pr.out.error?.code, 'check_required');
});

test('a not_applicable result from a self-chosen CREW_BASE_SHA is re-checked by crew pr open against origin/main', () => {
  const dir = taskBranch('src/app.js');
  const r = crew(['check'], dir, { CREW_BASE_SHA: 'HEAD' });
  assert.equal(r.out.artifacts?.outcome, 'not_applicable', 'the env var still works for CI, so the run itself passes');
  const pr = crew(['pr', 'open'], dir);
  assert.equal(pr.out.error?.code, 'check_required', 'pr open does not trust the base the check was given');
  assert.match(pr.out.error.cause_hint, /src\/app\.js/);
});

test('a real docs-only change still passes the pr open gate', () => {
  const dir = taskBranch('docs/notes.md');
  const r = crew(['check'], dir);
  assert.equal(r.out.artifacts?.outcome, 'not_applicable');
  const pr = crew(['pr', 'open'], dir);
  assert.notEqual(pr.out.error?.code, 'check_required', JSON.stringify(pr.out.error));
});
