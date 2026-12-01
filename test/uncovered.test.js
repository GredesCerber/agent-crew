// #13: changed code that no check step covers. Advisory in this release (a warning that names the files), blocking in
// a later one. Disposable git fixtures; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { stepScope, uncoveredFiles, checkLine } from '../src/commands/check.js';

const CREW = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'crew.js');
const crew = (args, cwd, env = {}) => {
  const r = spawnSync(process.execPath, [CREW, ...args, '--json'], { cwd, encoding: 'utf8', env: { ...process.env, CI: '', CREW_BASE_SHA: '', CREW_AGENT: 'claude/test', ...env } });
  let out;
  try { out = JSON.parse(r.stdout); } catch { out = { raw: r.stdout + r.stderr }; }
  return { code: r.status, out };
};
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });

test('stepScope: cwd, else the folder of when_exists, else tests_dir, else the whole repo', () => {
  assert.equal(stepScope({ cwd: 'web' }), 'web');
  assert.equal(stepScope({ cwd: './web/' }), 'web');
  assert.equal(stepScope({ when_exists: 'web/package.json' }), 'web', 'the stack steps run npm --prefix web');
  assert.equal(stepScope({ when_exists: 'api/pyproject.toml' }), 'api');
  assert.equal(stepScope({ when_exists: 'package.json' }), '', 'a root file means the whole repo');
  assert.equal(stepScope({ tests_dir: 'tests/acceptance' }), 'tests/acceptance');
  assert.equal(stepScope({ run: 'npm test' }), '', 'a plain root step covers everything (single-step projects unchanged)');
});

test('uncoveredFiles: changed source that no step which ran looks at; docs and data need no step', () => {
  const steps = [
    { name: 'web-test', when_exists: 'web/package.json' },
    { name: 'api-test', when_exists: 'api/package.json' },
    { name: 'acceptance', tests_dir: 'tests/acceptance' },
  ];
  const ran = [{ name: 'web-test', ok: true }, { name: 'api-test', ok: true, skipped: true }, { name: 'acceptance', ok: true }];
  const changed = ['spikes/app/main.tsx', 'web/src/a.ts', 'api/server.ts', 'tests/acceptance/x.test.mjs', 'docs/x.md', 'contracts/api.yaml', 'web/styles.css'];
  assert.deepEqual(uncoveredFiles(changed, steps, ran), ['spikes/app/main.tsx', 'api/server.ts'], 'api-test was skipped, so api/ is not covered either');
  assert.deepEqual(uncoveredFiles(changed, [{ name: 'all', run: 'npm test' }], [{ name: 'all', ok: true }]), [], 'a root step covers everything');
  assert.deepEqual(uncoveredFiles(null, steps, ran), [], 'no base: nothing to compare (#10 decides)');
});

test('crew check: a passing run that leaves changed code unchecked warns and names it (advisory, still submittable)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-uncovered-'));
  g(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, '.gitignore'), '.crew/\n');
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify({ check: [{ name: 'web-test', run: 'node -e "0"', when_exists: 'web/package.json' }] }));
  mkdirSync(join(dir, 'web'));
  writeFileSync(join(dir, 'web', 'package.json'), '{}');
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'base');
  const base = g(dir, 'rev-parse', 'HEAD').stdout.trim();
  mkdirSync(join(dir, 'spikes', 'app'), { recursive: true });
  writeFileSync(join(dir, 'spikes', 'app', 'main.js'), 'export {};\n');
  writeFileSync(join(dir, 'web', 'app.js'), 'export {};\n');
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'code in web and spikes');

  const r = crew(['check'], dir, { CREW_BASE_SHA: base });
  assert.equal(r.code, 0, 'advisory in this release');
  assert.equal(r.out.status, 'warning');
  assert.equal(r.out.artifacts.outcome, 'pass');
  assert.deepEqual(r.out.artifacts.uncovered, ['spikes/app/main.js']);
  assert.match(r.out.summary, /not covered by any step: spikes\/app\/main\.js/);
  assert.ok(r.out.next_actions.some((a) => /human adds a step/.test(a) && /spikes\/app/.test(a)), JSON.stringify(r.out.next_actions));
});

test('the PR body names changed code no step covered', () => {
  const line = checkLine({ outcome: 'pass', results: [{ name: 'web-test', ok: true }], uncovered: ['spikes/app/main.js'] }, 'abcdef1234');
  assert.match(line, /ran web-test/);
  assert.match(line, /not covered by any step: spikes\/app\/main\.js/);
});
