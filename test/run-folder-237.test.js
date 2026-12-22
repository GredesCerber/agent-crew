// #237: a test run leaves nothing in the system temp folder. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MARK, RUN_PREFIX, sweep } from './setup-env.js';
import { latestVersionReads } from '../src/core/version.js';

const SETUP = pathToFileURL(fileURLToPath(new URL('./setup-env.js', import.meta.url))).href;

test('this file has a temp folder of its own, and crew does not ask npm there', () => {
  assert.match(basename(tmpdir()), new RegExp(`^${RUN_PREFIX}${process.pid}-`));
  assert.deepEqual(latestVersionReads(), []);
  assert.deepEqual(latestVersionReads({ now: Date.now() + 5 * 60 * 60_000 }), [], 'nor in a long run');
});

test('a test file and the processes it starts share one folder, and it is gone afterwards', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'base-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const file = join(base, 'leaky.test.js');
  writeFileSync(file, `
    import { test } from 'node:test'; import assert from 'node:assert/strict';
    import { mkdtempSync, writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
    import { execFileSync } from 'node:child_process';
    test('leaves a folder behind', () => {
      const d = mkdtempSync(join(tmpdir(), 'crew-leak-')); writeFileSync(join(d, 'x'), 'x');
      const child = execFileSync(process.execPath, ['-e', "console.log(require('os').tmpdir())"], { encoding: 'utf8' }).trim();
      assert.equal(child, tmpdir());
      writeFileSync(${JSON.stringify(join(base, 'seen'))}, tmpdir());
    });`);
  const env = { ...process.env, TEMP: base, TMP: base, TMPDIR: base };
  for (const k of Object.keys(env)) if (k.startsWith('NODE_TEST')) delete env[k];
  const r = spawnSync(process.execPath, ['--import', SETUP, '--test', file], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(existsSync(join(base, 'seen')), 'the test ran');
  assert.deepEqual(readdirSync(base).filter((n) => n !== 'leaky.test.js' && n !== 'seen'), []);
});

test('the sweep removes only our folders of ended processes', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'sweep-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const make = (name, mark = true) => { mkdirSync(join(base, name)); writeFileSync(join(base, name, mark ? MARK : 'x'), ''); };
  make('ctest-111-AbCd12');
  make('ctest-222-AbCd12'); // alive
  make('ctest-111-report', false);
  make('ctest-111-Ab12Cd', false); // our kind of name, not our mark
  make('someone-else');
  writeFileSync(join(base, 'ctest-111-file12'), 'a report');
  const old = new Date(Date.now() - 48 * 60 * 60_000);
  utimesSync(join(base, 'ctest-222-AbCd12'), old, old);
  const target = join(base, 'target'); mkdirSync(target); writeFileSync(join(target, MARK), '');
  symlinkSync(target, join(base, 'ctest-111-LiNk12'), 'junction');
  sweep(base, { isAlive: (pid) => pid === 222 });
  assert.deepEqual(readdirSync(base).sort(), ['ctest-111-Ab12Cd', 'ctest-111-LiNk12', 'ctest-111-file12', 'ctest-111-report', 'ctest-222-AbCd12', 'someone-else', 'target'].sort());
  assert.ok(existsSync(join(target, MARK)));
});
