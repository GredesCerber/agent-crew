// #10: a check that verified nothing must not count as green (R1, R3, R4 of the RFC #9 review).
// Disposable git fixtures and stubs; no network, no GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { outcomeOf, isNonCode, checkLine, changedFiles } from '../src/commands/check.js';
import { spikeFiles } from '../src/commands/discover.js';
import { checkPr } from '../src/core/localci.js';
import { missingScript } from '../src/core/deps.js';

const CREW = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'crew.js');
// CI is cleared: these runs are a developer's machine unless a test sets it.
const crew = (args, cwd, env = {}) => {
  const r = spawnSync(process.execPath, [CREW, ...args, '--json'], { cwd, encoding: 'utf8', env: { ...process.env, CI: '', CREW_BASE_SHA: '', CREW_AGENT: 'claude/test', ...env } });
  let out;
  try { out = JSON.parse(r.stdout); } catch { out = { raw: r.stdout + r.stderr }; }
  return { code: r.status, out };
};
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });
const lastCheck = (dir) => JSON.parse(readFileSync(join(dir, '.crew', 'last-check.json'), 'utf8'));

/** A repo whose only steps are conditional (the web-node stack shape), with one commit; returns { dir, base }. */
function fixture(files = {}, check) {
  const dir = mkdtempSync(join(tmpdir(), 'crew-verify-'));
  g(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, '.gitignore'), '.crew/\n');
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify({
    check: check ?? [
      { name: 'web-test', run: 'node -e "process.exit(1)"', when_exists: 'web/package.json' },
      { name: 'acceptance', run: 'node -e "process.exit(1)"', tests_dir: 'tests/acceptance' },
    ],
  }));
  for (const [p, c] of Object.entries(files)) { mkdirSync(join(dir, dirname(p)), { recursive: true }); writeFileSync(join(dir, p), c); }
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'base');
  return { dir, base: g(dir, 'rev-parse', 'HEAD').stdout.trim() };
}
const commit = (dir, path, text) => {
  mkdirSync(join(dir, dirname(path)), { recursive: true });
  writeFileSync(join(dir, path), text);
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', `change ${path}`);
};

test('R1: no step ran and the base is unknown -> not_verified, an error, non-zero exit, not green', () => {
  const { dir } = fixture({ 'spikes/app/app.test.mjs': 'throw new Error("never run")\n' });
  const r = crew(['check'], dir);
  assert.equal(r.code, 1, 'a check that verified nothing must fail the CI job');
  assert.equal(r.out.status, 'error');
  assert.equal(r.out.error.code, 'not_verified');
  assert.match(r.out.summary, /Nothing was verified/);
  assert.match(r.out.summary, /web-test \(web\/package\.json is missing\)/, 'each skipped step says why');
  assert.match(r.out.error.cause_hint, /base/i, 'says why crew could not tell what changed');
  assert.match(r.out.error.retry, /human/, 'the check list is a protected file: says who adds a step');
  const lc = lastCheck(dir);
  assert.equal(lc.green, false);
  assert.equal(lc.outcome, 'not_verified');
});

test('R1: code changed since the base and no step ran on it -> not_verified naming the changed code', () => {
  const { dir, base } = fixture();
  commit(dir, 'spikes/app/main.js', 'export const x = 1;\n');
  const r = crew(['check'], dir, { CREW_BASE_SHA: base });
  assert.equal(r.code, 1);
  assert.equal(r.out.error.code, 'not_verified');
  assert.match(r.out.error.cause_hint, /spikes\/app\/main\.js/);
});

test('only docs changed since the base -> not_applicable: success, submittable, not reported as verified code', () => {
  const { dir, base } = fixture();
  commit(dir, 'docs/notes.md', '# notes\n');
  const r = crew(['check'], dir, { CREW_BASE_SHA: base });
  assert.equal(r.code, 0);
  assert.equal(r.out.status, 'success');
  assert.equal(r.out.artifacts.outcome, 'not_applicable');
  assert.equal(r.out.artifacts.verified, false);
  assert.match(r.out.summary, /Nothing to verify/);
  assert.equal(lastCheck(dir).green, true);
});

test('#285: file names outside ASCII are read as they are: a document is a document, code is named', () => {
  const { dir, base } = fixture();
  commit(dir, 'docs/заметки.md', '# заметки\n');
  writeFileSync(join(dir, 'docs', 'план работ.md'), 'not committed yet\n');
  assert.deepEqual(changedFiles(dir, base).sort(), ['docs/заметки.md', 'docs/план работ.md']);
  assert.deepEqual(spikeFiles(fixture({ 'spikes/проба.js': '' }).dir), ['spikes/проба.js']);
  const docs = crew(['check'], dir, { CREW_BASE_SHA: base });
  assert.equal(docs.code, 0, JSON.stringify(docs.out));
  assert.equal(docs.out.artifacts.outcome, 'not_applicable');
  commit(dir, 'src/проба.js', 'export {};\n');
  const code = crew(['check'], dir, { CREW_BASE_SHA: base });
  assert.equal(code.out.error.code, 'not_verified');
  assert.match(code.out.error.cause_hint, /src\/проба\.js/);
});

test('nothing changed since the base (a push to main) -> not_applicable', () => {
  const { dir, base } = fixture();
  const r = crew(['check'], dir, { CREW_BASE_SHA: base });
  assert.equal(r.code, 0);
  assert.equal(r.out.artifacts.outcome, 'not_applicable');
});

test('a step ran and passed -> pass, verified', () => {
  const { dir, base } = fixture({ 'web/package.json': '{}' }, [{ name: 'web-test', run: 'node -e "0"', when_exists: 'web/package.json' }]);
  commit(dir, 'web/app.js', 'export {};\n');
  const r = crew(['check'], dir, { CREW_BASE_SHA: base });
  assert.equal(r.code, 0);
  assert.equal(r.out.status, 'success');
  assert.equal(r.out.artifacts.outcome, 'pass');
  assert.equal(r.out.artifacts.verified, true);
});

test('#287: npm run <script> --if-present without such a script -> skipped with the reason, not passed', () => {
  const steps = [
    { name: 'web-lint', run: 'node -e "0"', when_exists: 'web/package.json' },
    { name: 'web-test', run: 'npm --prefix web run test --if-present', when_exists: 'web/package.json' },
  ];
  const { dir, base } = fixture({ 'web/package.json': '{"scripts":{"build":"x"}}' }, steps);
  commit(dir, 'web/app.js', 'export {};\n');
  const r = crew(['check'], dir, { CREW_BASE_SHA: base });
  assert.equal(r.out.artifacts.outcome, 'pass');
  assert.match(r.out.summary, /\(web-lint; skipped: web-test \(web\/package\.json has no "test" script\)\)/);
  const only = fixture({ 'web/package.json': '{}' }, [steps[1]]);
  commit(only.dir, 'web/app.js', 'export {};\n');
  const { error } = crew(['check'], only.dir, { CREW_BASE_SHA: only.base }).out;
  assert.equal(error.code, 'not_verified', 'nothing else ran');
  assert.match(error.retry, /add the script to package\.json/);

  // with the script the step runs, and its result counts
  commit(dir, 'web/package.json', '{"scripts":{"test":"node -e \\"process.exit(3)\\""}}');
  assert.deepEqual(crew(['check'], dir, { CREW_BASE_SHA: base }).out.artifacts.failed, ['web-test']);
  // only the plain command is read; anything else is left to npm
  for (const run of ['npm run test --workspaces --if-present', 'npm run test --if-present && node x.js', 'npm run test', 'npm --prefix nowhere run test --if-present']) {
    assert.equal(missingScript({ run }, dir), null, run);
  }
  assert.equal(missingScript({ run: 'npm run test --if-present', cwd: 'web' }, only.dir), 'web/package.json has no "test" script');
  for (const stack of ['web-node', 'web-fastapi']) {
    const { check } = JSON.parse(readFileSync(join(dirname(CREW), '..', 'templates', 'stacks', `${stack}.json`), 'utf8'));
    for (const s of check.filter((x) => /--if-present/.test(x.run))) assert.match(missingScript(s, only.dir) ?? '', s.run.includes('--prefix web') ? /has no/ : /^$/, `${stack}: ${s.name}`);
  }
});

test('a required tool is missing on this machine -> deferred to CI (warning, submittable); in CI the same step fails', () => {
  const step = [{ name: 'docker-test', run: 'node -e "0"', requires: ['crew-no-such-tool-xyz'] }];
  const { dir, base } = fixture({}, step);
  commit(dir, 'src/app.js', 'export {};\n');
  const local = crew(['check'], dir, { CREW_BASE_SHA: base });
  assert.equal(local.code, 0);
  assert.equal(local.out.status, 'warning');
  assert.equal(local.out.artifacts.outcome, 'deferred');
  assert.equal(local.out.artifacts.verified, false);
  assert.equal(lastCheck(dir).green, true, 'a member without the tool can still hand in; CI runs the step');
  const ci = crew(['check'], dir, { CREW_BASE_SHA: base, CI: 'true' });
  assert.equal(ci.code, 1);
});

test('#287: a commit made while the steps run is not the one the receipt names', () => {
  const makes = "const { execFileSync } = require('node:child_process'); const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a]); g('add', '-A'); g('commit', '-q', '--allow-empty', '-m', 'meanwhile');";
  const { dir, base } = fixture({ 'step.cjs': makes }, [{ name: 'test', run: 'node step.cjs' }]);
  const clean = crew(['check'], dir);
  assert.equal(clean.out.status, 'success', JSON.stringify(clean.out));
  assert.notEqual(g(dir, 'rev-parse', 'HEAD').stdout.trim(), base, 'the step committed');
  assert.deepEqual([clean.out.artifacts.sha, lastCheck(dir).sha, lastCheck(dir).dirty], [base, base, false]);
  // the same with work that was not committed when the check started: the clean tree at the end does not describe it
  writeFileSync(join(dir, 'app.js'), 'export {};\n');
  crew(['check'], dir);
  assert.equal(g(dir, 'status', '--porcelain').stdout, '');
  assert.equal(lastCheck(dir).dirty, true);
});

test('R3: crew pr open refuses a check that verified nothing, also from a last-check.json written by an older crew', () => {
  const { dir } = fixture();
  g(dir, 'checkout', '-q', '-b', 'crew/1-demo');
  crew(['check'], dir);
  const refused = crew(['pr', 'open'], dir);
  assert.equal(refused.out.error?.code, 'check_required', 'refused before any GitHub call');
  assert.match(refused.out.error.cause_hint, /verified nothing/);

  // an older crew wrote green:true for an all-skipped run and no outcome
  const sha = g(dir, 'rev-parse', 'HEAD').stdout.trim();
  writeFileSync(join(dir, '.crew', 'last-check.json'), JSON.stringify({
    sha, dirty: false, green: true, partial: false, at: new Date().toISOString(),
    results: [{ name: 'web-test', ok: true, skipped: true }, { name: 'acceptance', ok: true, skipped: true, no_tests: true }],
  }));
  const legacy = crew(['pr', 'open'], dir);
  assert.equal(legacy.out.error?.code, 'check_required');
  assert.match(legacy.out.error.cause_hint, /verified nothing/);
});

test('R3: the PR body states what ran and what was skipped, never "green" for nothing', () => {
  const sha = 'abcdef1234567';
  const results = [
    { name: 'web-test', ok: true, exit: 0 },
    { name: 'api-test', ok: true, skipped: true, reason: 'api/package.json is missing' },
  ];
  assert.match(checkLine({ outcome: 'pass', results }, sha), /^- \[x\] crew check passed on abcdef1: ran web-test; skipped: api-test \(api\/package\.json is missing\)$/);
  assert.match(checkLine({ outcome: 'not_applicable', results: [] }, sha), /nothing to verify/);
  assert.match(checkLine({ outcome: 'deferred', results: [{ name: 'docker-test', ok: true, skipped: true, reason: 'needs docker' }] }, sha), /^- \[ \] .*not run on the author's machine.*docker-test.*CI/);
  assert.doesNotMatch(checkLine({ outcome: 'not_applicable', results: [] }, sha), /green/);
});

test('outcomeOf and isNonCode: the decision table', () => {
  const ran = { name: 'a', ok: true, exit: 0 };
  const skip = { name: 'b', ok: true, skipped: true };
  const tool = { name: 'c', ok: true, skipped: true, missing_tools: ['docker'] };
  assert.equal(outcomeOf([{ name: 'a', ok: false }], { changed: [] }), 'fail');
  assert.equal(outcomeOf([ran, skip], { changed: ['src/x.js'] }), 'pass');
  assert.equal(outcomeOf([skip], { changed: ['docs/a.md', 'README.md'] }), 'not_applicable');
  assert.equal(outcomeOf([skip], { changed: [] }), 'not_applicable');
  assert.equal(outcomeOf([skip], { changed: ['src/x.js'] }), 'not_verified');
  assert.equal(outcomeOf([skip], { changed: null }), 'not_verified', 'an unknown base proves nothing');
  assert.equal(outcomeOf([tool], { changed: ['src/x.js'], ci: false }), 'deferred');
  assert.equal(outcomeOf([tool], { changed: ['src/x.js'], ci: true }), 'not_verified');
  for (const p of ['docs/x/y.png', 'README.md', 'notes.txt', 'LICENSE', 'CHANGELOG.md']) assert.equal(isNonCode(p), true, p);
  for (const p of ['src/a.js', 'spikes/app/main.tsx', 'package.json', 'crew.config.json', 'Dockerfile']) assert.equal(isNonCode(p), false, p);
});

test('R4: crew tick fails closed: deferred is a failure on the checking machine, a missing base config is an error, the base is passed on', () => {
  const pr = { number: 7, headRefOid: 'h7', baseRefOid: 'b0' };
  const tmp = () => mkdtempSync(join(tmpdir(), 'crew-verify-lci-'));
  const gitWithBase = (args) => (args[0] === 'show' ? { code: 0, stdout: '{"check":[]}' } : { code: 0, stdout: '' });
  let seenBase;
  const deferred = checkPr(pr, '/repo', {
    git: gitWithBase, tmp, exists: () => false, post: () => {},
    check: (opts, d) => { seenBase = d?.base; return { status: 'warning', summary: 'Not run on this machine', artifacts: { outcome: 'deferred' } }; },
  });
  assert.equal(deferred.state, 'failure', 'the machine doing CI work cannot defer to CI');
  assert.equal(seenBase, 'b0', 'crew check compares the PR with its base commit');

  const noBase = checkPr(pr, '/repo', {
    git: (args) => (args[0] === 'show' ? { code: 128, stdout: '' } : { code: 0, stdout: '' }), tmp, exists: () => false, post: () => {},
    check: () => assert.fail('a PR is never checked against its own crew.config.json'),
  });
  assert.equal(noBase.state, 'error');
  assert.match(noBase.description, /base/);

  const docs = checkPr(pr, '/repo', { git: gitWithBase, tmp, exists: () => false, post: () => {}, check: () => ({ status: 'success', summary: 'Nothing to verify', artifacts: { outcome: 'not_applicable' } }) });
  assert.equal(docs.state, 'success');
});
