// #108: crew check passed a failing step that printed a lot. The supervisor wrote its result and exited at once, so on
// POSIX (asynchronous pipe writes) a large result was cut off; runSupervised could not parse it and took the
// supervisor's own exit code, 0. Now the supervisor exits only after the write, and an unreadable result is a failure.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runSupervised } from '../src/core/proc.js';

const BIG = 400_000;
const loud = `process.stdout.write('x'.repeat(${BIG})); process.exitCode = 3;`;

test('#108: a command that prints 400 KB and fails comes back whole, with its own exit code', () => {
  const r = runSupervised({ cmd: process.execPath, args: ['-e', loud], timeoutMs: 60_000 });
  assert.equal(r.error, null);
  assert.equal(r.code, 3);
  assert.equal(r.stdout.length, BIG);
});

test('#108: the same with a big stderr', () => {
  const r = runSupervised({ cmd: process.execPath, args: ['-e', `process.stderr.write('e'.repeat(${BIG})); process.exitCode = 1;`], timeoutMs: 60_000 });
  assert.equal(r.code, 1);
  assert.equal(r.stderr.length, BIG);
});
