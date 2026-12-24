// #266: a team that adds crew to a repository it already has must not stall before its first task. No network, no GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import init from '../src/commands/init.js';
import githubSetup from '../src/commands/github.js';
import taskCmds from '../src/commands/task.js';
import { run, git, authAdvice } from '../src/core/exec.js';

const ROOT = join(import.meta.dirname, '..');
const workflow = (name) => readFileSync(join(ROOT, 'templates', 'product', '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n');
const tmp = () => mkdtempSync(join(tmpdir(), 'crew-266-'));

/** The shell text of the step whose name starts with `name`, in `job` when the file has several. */
function script(yml, name, job) {
  const from = job ? yml.indexOf(`\n  ${job}:\n`) : 0;
  const at = yml.indexOf(`- name: ${name}`, from);
  assert.ok(at > 0, name);
  const body = /\n( +)run: \|\n((?:\1  .*\n|\n)+)/.exec(yml.slice(at));
  return body[2].split('\n').map((l) => l.slice(body[1].length + 2)).join('\n');
}
/** Run it as GitHub does (bash -e), with an npm that only says what it was asked. */
function bash(text, { files = [], env = {} } = {}) {
  const cwd = tmp();
  for (const f of files) { mkdirSync(dirname(join(cwd, f)), { recursive: true }); writeFileSync(join(cwd, f), '{}'); }
  const r = spawnSync('bash', ['-e', '-c', `npm() { if [ "$1 $2" = "pkg get" ]; then [ -f workspaces ]; else echo "npm $*"; fi; }\n${text}`], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  return { code: r.status, out: r.stdout.trim().split('\n').filter(Boolean) };
}
// On Windows "bash" may be the WSL starter; Linux and macOS run these in CI.
const posix = { skip: process.platform === 'win32' && process.env.CREW_TEST_BASH !== '1' };

test('CI installs the dependencies of a project in the root, and web/ and api/ as before', posix, () => {
  const text = script(workflow('crew.yml'), 'Product dependencies');
  const npm = (...files) => bash(text, { files }).out.map((l) => l.replace(' --no-audit --no-fund', ''));
  assert.deepEqual(npm('package.json', 'package-lock.json'), ['npm --prefix . ci']);
  assert.deepEqual(npm('package.json'), ['npm --prefix . install --no-package-lock'], 'a new lockfile would count as a changed file');
  assert.deepEqual(npm('web/package.json', 'web/package-lock.json', 'api/package.json'), ['npm --prefix web ci', 'npm --prefix api install']);
  assert.deepEqual(npm('README.md'), [], 'a Python or Go project');
  assert.deepEqual(npm('package.json', 'package-lock.json', 'web/package.json', 'workspaces'), ['npm --prefix . ci', 'web is a workspace of the root: installed with it']);
  for (const lock of ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']) {
    const got = npm('package.json', 'package-lock.json', lock, 'web/package-lock.json');
    assert.match(got[0], /^::notice::.*crew\.config\.json/, lock);
    assert.deepEqual(got.slice(1), ['npm --prefix web ci'], lock);
    assert.deepEqual(npm('package.json', lock, 'web/package.json', 'workspaces').slice(1), ['npm --prefix web install'], `${lock}: nothing came with the root, so web/ is installed on its own`);
  }
});

test('before crew github setup the check job runs the newest crew and says so; crew-guard stops with the reason', posix, () => {
  const check = script(workflow('crew.yml'), 'Install agent-crew', 'check');
  assert.deepEqual(bash(check, { env: { CREW_HARNESS: '@gredescerber/agent-crew@0.28.1' } }).out, ['npm install -g @gredescerber/agent-crew@0.28.1']);
  const first = bash(check, { env: { CREW_HARNESS: '' } });
  assert.equal(first.code, 0);
  assert.match(first.out[0], /^::warning::.*crew github setup --apply/);
  assert.equal(first.out[1], 'npm install -g @gredescerber/agent-crew');

  const guard = script(workflow('crew-guard.yml'), 'Install agent-crew');
  assert.deepEqual(bash(guard, { env: { CREW_HARNESS: 'x@1' } }).out, ['npm install -g x@1']);
  const none = bash(guard, { env: { CREW_HARNESS: '' } });
  assert.equal(none.code, 1);
  assert.match(none.out.join('\n'), /^::error::.*crew github setup --apply$/);
});

test('only the job that cannot write may run without the pinned version', () => {
  const yml = workflow('crew.yml');
  const jobs = yml.slice(yml.indexOf('\njobs:\n'));
  const at = (name) => jobs.indexOf(`\n  ${name}:\n`);
  const check = jobs.slice(at('check'), at('sweep'));
  assert.ok(!/: write/.test(check));
  assert.equal(jobs.split('CREW_HARNESS:-').length - 1, 1);
  assert.ok(check.includes('CREW_HARNESS:-'));
  for (const job of [jobs.slice(at('sweep'), at('promote')), jobs.slice(at('promote'))]) assert.match(job.slice(0, job.indexOf('steps:')), /vars\.CREW_HARNESS != ''/);
});

test('crew init names the repository of an existing project in its README', async () => {
  const repoWith = (origin, readme) => {
    const dir = tmp();
    git(['init', '-q', '-b', 'main'], { cwd: dir });
    if (origin) git(['remote', 'add', 'origin', origin], { cwd: dir });
    if (readme) writeFileSync(join(dir, 'README.md'), readme);
    return dir;
  };
  const made = async (dir) => {
    const r = await init.run({ dir, force: true, solo: true });
    assert.equal(r.status, 'success', r.summary);
    return { text: readFileSync(join(dir, 'README.md'), 'utf8'), next: r.next_actions.join('\n') };
  };
  for (const origin of ['https://github.com/acme/shop.git', 'git@github.com:acme/shop.git']) {
    const { text, next } = await made(repoWith(origin, '# Shop\n\nOur template uses {{repo}} too.\n'));
    assert.match(text, /Join the development of acme\/shop/, origin);
    assert.match(text, /Our template uses \{\{repo\}\} too/, 'their own text stays as it is');
    assert.doesNotMatch(next, /README\.md: put/, 'nothing left to fill in');
  }
  assert.match((await made(repoWith('https://github.com/acme/shop.git'))).text, /^# acme\/shop/);
  for (const origin of [null, join(tmp(), 'bare.git')]) {
    const { text, next } = await made(repoWith(origin));
    assert.match(text, /^# \{\{repo\}\}/, 'crew up fills it in later');
    assert.match(next, /README\.md: put <owner>\/<name>/);
  }
});

test('marking a task ready names what is missing: the label, the text, or both', () => {
  const retry = (labels, body) => {
    const r = taskCmds.find((c) => c.name === 'task status').run({ id: 7, state: 'ready' }, { viewIssue: () => ({ number: 7, labels: labels.map((name) => ({ name })), body, comments: [] }) });
    assert.equal(r.error.code, 'not_ready_spec', r.summary);
    return r.error.retry;
  };
  const good = '- [ ] Given a cart When it is paid Then an order exists';
  assert.match(retry([], good), /^add the area label: gh issue edit 7 --add-label area:<[^;]*>, then crew task status 7 ready$/);
  assert.match(retry(['area:web'], ''), /^complete the issue body/);
  assert.match(retry([], ''), /add the area label.*; complete the issue body.*, then crew task status 7 ready$/);
});

test('crew github setup --apply says to sign in when that is why it does not know the repository', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'crew.config.json'), '{}');
  const setup = (signedIn) => githubSetup.run({ apply: true, cwd: dir }, { run: (cmd, args) => ({ code: args[0] === 'auth' && signedIn ? 0 : 4, stdout: '', stderr: '' }) });
  assert.equal((await setup(false)).error.code, 'gh_auth');
  assert.equal((await setup(true)).error.code, 'repo_unknown');
});

test('gh that is not signed in says to sign in, whatever the command', () => {
  const caught = (cmd, code) => { try { run(cmd, ['issue', 'list'], { spawn: () => ({ status: code, stdout: '', stderr: 'To get started with GitHub CLI, please run:  gh auth login' }) }); } catch (e) { return e.toResult(); } return assert.fail('did not throw'); };
  assert.equal(caught('gh', 4).error.code, 'gh_auth');
  assert.equal(caught('gh', 1).error.code, 'command_failed');
  assert.equal(caught('git', 4).error.code, 'command_failed');
  assert.equal(authAdvice({}).retry, 'gh auth login');
  assert.match(authAdvice({ GITHUB_ACTIONS: 'true' }).retry, /GH_TOKEN/);
  assert.match(authAdvice({ CLAUDE_CODE_REMOTE: 'true' }).retry, /GitHub connection/);
});
