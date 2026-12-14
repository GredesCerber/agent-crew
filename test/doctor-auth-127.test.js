import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghAuth, missingAdvice } from '../src/commands/doctor.js';
import { fail, CrewError, DEFAULT_STOP_WHEN } from '../src/core/output.js';

// A fake gh: auth status and api user answer as given; every call is recorded.
const fakeGh = ({ status = 0, user = { code: 0, stdout: 'x\n' } } = {}) => {
  const calls = [];
  const runner = (cmd, args) => {
    calls.push(args.slice(0, 2).join(' '));
    if (args[0] === 'auth') return { code: status, stdout: '', stderr: status ? 'The token in GH_TOKEN is invalid.' : '' };
    if (args[0] === 'api' && args[1] === 'user') return { stderr: '', ...user };
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  return { runner, calls };
};

test('#127: gh auth status ok -> signed in, and gh api is not asked', () => {
  const { runner, calls } = fakeGh();
  assert.deepEqual(ghAuth({ runner }), { ok: true });
  assert.deepEqual(calls, ['auth status']);
});

test('#127: gh auth status fails but gh api user returns a login -> signed in, named, with a note', () => {
  const { runner, calls } = fakeGh({ status: 1 });
  const r = ghAuth({ runner });
  assert.equal(r.ok, true);
  assert.equal(r.login, 'x');
  assert.match(r.note, /gh auth status fails, but GitHub answers gh api as x/);
  assert.deepEqual(calls, ['auth status', 'api user']);
});

test('#127: both fail -> not signed in', () => {
  const { runner } = fakeGh({ status: 1, user: { code: 1, stdout: '', stderr: 'HTTP 401' } });
  assert.deepEqual(ghAuth({ runner }), { ok: false });
  const empty = fakeGh({ status: 1, user: { code: 0, stdout: '  \n' } });
  assert.deepEqual(ghAuth({ runner: empty.runner }), { ok: false });
});

test('#127: in a cloud session the advice is not gh auth login; locally it is', () => {
  const cloud = missingAdvice(['gh_auth'], { env: { CLAUDE_CODE_REMOTE: 'true' } });
  assert.doesNotMatch(cloud.retry, /gh auth login/);
  assert.match(cloud.retry, /GitHub connection/);
  assert.ok(cloud.stop_when);
  const local = missingAdvice(['gh_auth'], { env: {} });
  assert.equal(local.retry, 'gh auth login');
  assert.ok(local.stop_when);
  const tool = missingAdvice(['git'], { env: {} });
  assert.match(tool.retry, /install it/);
  assert.match(tool.stop_when, /git/);
});

test('#127: every error carries a non-empty stop_when, named or the default', () => {
  assert.equal(fail('x', 'y').error.stop_when, DEFAULT_STOP_WHEN);
  assert.equal(fail('x', 'y', { stop_when: '  ' }).error.stop_when, DEFAULT_STOP_WHEN);
  assert.equal(fail('x', 'y', { stop_when: null }).error.stop_when, DEFAULT_STOP_WHEN);
  assert.equal(fail('x', 'y', { stop_when: 'own' }).error.stop_when, 'own');
  assert.equal(new CrewError('x', 'y').toResult().error.stop_when, DEFAULT_STOP_WHEN);
});

test('#127: env_missing and check_required name their own stop_when', () => {
  const src = (p) => readFileSync(join(import.meta.dirname, '..', 'src', 'commands', p), 'utf8');
  assert.match(src('doctor.js'), /fail\('env_missing'[^;]*missingAdvice\(missing\)/);
  const pr = src('pr.js');
  const at = pr.indexOf("fail('check_required'");
  assert.ok(at > 0);
  assert.match(pr.slice(at, pr.indexOf('});', at)), /stop_when: '[^']+'/);
});
