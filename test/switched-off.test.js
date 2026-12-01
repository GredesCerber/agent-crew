// #12: a PR must not switch a check step off by deleting the file the step keys on (R2 of the RFC #9 review).
// Disposable git fixtures; no network, no GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CREW = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'crew.js');
const crew = (args, cwd, env = {}) => {
  const r = spawnSync(process.execPath, [CREW, ...args, '--json'], { cwd, encoding: 'utf8', env: { ...process.env, CI: '', CREW_BASE_SHA: '', CREW_AGENT: 'claude/test', ...env } });
  let out;
  try { out = JSON.parse(r.stdout); } catch { out = { raw: r.stdout + r.stderr }; }
  return { code: r.status, out };
};
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });

// Two conditional steps: web-test is red, api-test is green. Deleting web/package.json used to leave only api-test: green.
const STEPS = [
  { name: 'web-test', run: 'node -e "process.exit(1)"', when_exists: 'web/package.json' },
  { name: 'api-test', run: 'node -e "0"', when_exists: 'api/package.json' },
];

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'crew-switch-'));
  g(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, '.gitignore'), '.crew/\n');
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify({ check: STEPS }));
  for (const [p, c] of Object.entries(files)) { mkdirSync(join(dir, dirname(p)), { recursive: true }); writeFileSync(join(dir, p), c); }
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'base');
  return { dir, base: g(dir, 'rev-parse', 'HEAD').stdout.trim() };
}

test('R2: deleting the file a step keys on, while it exists on the base, fails the check and names the file and the step', () => {
  const { dir, base } = repo({ 'web/package.json': '{}', 'api/package.json': '{}' });
  rmSync(join(dir, 'web', 'package.json'));
  g(dir, 'commit', '-qam', 'remove web/package.json');
  const r = crew(['check'], dir, { CREW_BASE_SHA: base });
  assert.equal(r.code, 1, 'a switched-off step is a failure, not a skip');
  assert.equal(r.out.error.code, 'ci_red');
  assert.match(r.out.summary, /web-test/);
  assert.match(r.out.error.cause_hint, /web\/package\.json/);
  assert.match(r.out.error.cause_hint, /stop running/);
});

test('adding the file a step keys on activates the step (the first scaffold PR keeps working)', () => {
  const { dir, base } = repo({ 'api/package.json': '{}' });
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify({ check: [{ ...STEPS[0], run: 'node -e "0"' }, STEPS[1]] }));
  mkdirSync(join(dir, 'web'));
  writeFileSync(join(dir, 'web', 'package.json'), '{}');
  g(dir, 'add', '-A');
  g(dir, 'commit', '-qm', 'scaffold web');
  const r = crew(['check'], dir, { CREW_BASE_SHA: base });
  assert.equal(r.code, 0);
  assert.equal(r.out.artifacts.outcome, 'pass');
  assert.match(r.out.summary, /web-test/, 'the newly activated step ran');
});

test('no base to compare with: the step is skipped as before, and the result says removals were not checked', () => {
  const { dir } = repo({ 'web/package.json': '{}', 'api/package.json': '{}' });
  rmSync(join(dir, 'web', 'package.json'));
  g(dir, 'commit', '-qam', 'remove web/package.json');
  const r = crew(['check'], dir);
  assert.equal(r.code, 0, 'api-test ran and passed; without a base the removal cannot be seen');
  assert.equal(r.out.artifacts.outcome, 'pass');
  assert.ok(r.out.next_actions.some((a) => /no base commit/.test(a)), JSON.stringify(r.out.next_actions));
});
