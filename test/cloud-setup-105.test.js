// #105: the cloud setup hook installed a crew other than the pinned one without saying so: when CREW_HARNESS could not
// be read (or was not a plain npm spec) it installed the latest, and a crew already on PATH was never compared with the
// pin. The decision is now the pure cloudPlan / cloudMessage, embedded in the script. No network: fakes only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';

import { CLOUD_SETUP, cloudPlan, cloudMessage } from '../adapters/claude/adapter.js';

const PIN = '@gredescerber/agent-crew@0.20.0';

test('#105: a readable pin is installed when crew is missing or another version', () => {
  assert.deepEqual(cloudPlan({ pin: PIN, installed: '0.21.0' }), { install: PIN, pinned: true, wanted: '0.20.0', spec: PIN, why: '' });
  assert.equal(cloudPlan({ pin: PIN, installed: null }).install, PIN);
  assert.equal(cloudPlan({ pin: PIN, installed: '0.20.0' }).install, null, 'the pinned version is already there');
  // a pin without an exact version keeps an installed crew
  assert.equal(cloudPlan({ pin: '@gredescerber/agent-crew', installed: '0.19.0' }).install, null);
});

test('#105: an unreadable pin installs the latest only when no crew is there, and says why', () => {
  const none = cloudPlan({ pin: null, pinError: 'HTTP 403: Resource not accessible by integration', installed: null });
  assert.equal(none.install, '@gredescerber/agent-crew');
  assert.equal(none.pinned, false);
  assert.match(none.why, /could not read the repo variable CREW_HARNESS \(HTTP 403/);
  const kept = cloudPlan({ pin: null, pinError: 'gh: command not found', installed: '0.21.0' });
  assert.equal(kept.install, null);
  assert.equal(kept.pinned, false);
  assert.match(cloudPlan({ pin: null, installed: null }).why, /CREW_HARNESS \(no value\)/, 'an empty value is said');
  const odd = cloudPlan({ pin: 'git+https://example.com/x.git', installed: null });
  assert.equal(odd.pinned, false);
  assert.match(odd.why, /not a plain npm package spec/);
});

test('#105: the message names the pinned version, a version that is not pinned, or a failed install', () => {
  assert.match(cloudMessage({ plan: cloudPlan({ pin: PIN, installed: null }), version: '0.20.0' }), /^crew 0\.20\.0 \(the version this repo pins\) is installed/);
  const off = cloudMessage({ plan: cloudPlan({ pin: null, pinError: 'HTTP 404', installed: null }), version: '0.21.0' });
  assert.match(off, /^crew 0\.21\.0 is installed in this cloud session, but it is not the version this repo pins: could not read the repo variable CREW_HARNESS \(HTTP 404\)/);
  assert.match(off, /Tell the human/);
  const stuck = cloudMessage({ plan: cloudPlan({ pin: PIN, installed: '0.21.0' }), version: '0.21.0', npmErr: 'npm ERR! network' });
  assert.match(stuck, /crew 0\.21\.0 is installed, but this repo pins 0\.20\.0 .*npm ERR! network/);
  const failed = cloudMessage({ plan: cloudPlan({ pin: PIN, installed: null }), version: null, npmErr: 'npm ERR! 404' });
  assert.match(failed, /could not be installed .*npm install -g @gredescerber\/agent-crew@0\.20\.0 failed: npm ERR! 404/);
  // a pin without an exact version is not called "the version this repo pins"
  assert.match(cloudMessage({ plan: cloudPlan({ pin: '@gredescerber/agent-crew@latest', installed: '0.21.0' }), version: '0.21.0' }), /^crew 0\.21\.0 is installed in this cloud session \(this repo pins @gredescerber\/agent-crew@latest, not an exact version\)/);
  for (const m of [off, stuck, failed]) assert.doesNotMatch(m, /^crew \S+ \(the version this repo pins\)/);
});

test('#105: the script embeds the decision and still parses', () => {
  const lf = (f) => f.toString().replace(/\r\n/g, '\n');
  assert.ok(CLOUD_SETUP.includes(lf(cloudPlan)));
  assert.ok(CLOUD_SETUP.includes(lf(cloudMessage)));
  assert.ok(!CLOUD_SETUP.includes('\r'), 'the same text on every OS');
  const file = join(mkdtempSync(join(tmpdir(), 'crew-cloud105-')), 'setup.mjs');
  writeFileSync(file, CLOUD_SETUP);
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

// End to end with fake gh, npm and crew on PATH (shell scripts: POSIX only).
test('#105: in a cloud session an older crew on PATH is replaced by the pinned one', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-cloud105-bin-'));
  const log = join(dir, 'calls.log');
  const state = join(dir, 'version');
  writeFileSync(state, '0.21.0');
  const tool = (name, body) => { const p = join(dir, name); writeFileSync(p, `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}\n`); chmodSync(p, 0o755); };
  tool('gh', `echo "${PIN}"`);
  tool('crew', `cat "${state}"`);
  tool('npm', `echo 0.20.0 > "${state}"`);
  const file = join(dir, 'setup.mjs');
  writeFileSync(file, CLOUD_SETUP);
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_REMOTE: 'true', PATH: `${dir}${delimiter}${process.env.PATH}` } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^crew 0\.20\.0 \(the version this repo pins\) is installed/);
  assert.ok(existsSync(log));
  assert.match(readFileSync(log, 'utf8'), new RegExp(`npm install -g ${PIN.replace(/[.@/]/g, '\\$&')}`));
});
