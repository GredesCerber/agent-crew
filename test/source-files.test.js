// One definition of "source file" for crew check (#13), the discovery drift advisory (#14) and crew-guard's test
// advisories (#16, #17). Before this, three copies disagreed: guard counted C/C++ as source, the other two did not.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isSource } from '../src/core/source.js';
import { uncoveredFiles } from '../src/commands/check.js';
import { lifecycle } from '../src/core/discovery.js';
import { testChangeAdvisory } from '../src/core/guard.js';

test('isSource: code extensions, C/C++ included; docs, data and config are not source', () => {
  for (const p of ['src/a.ts', 'web/App.tsx', 'api/main.py', 'native/fft.c', 'native/fft.h', 'lib/x.cpp', 'cmd/main.go', 'run.sh']) assert.equal(isSource(p), true, p);
  for (const p of ['docs/site/app.js', 'README.md', 'contracts/api.yaml', 'package.json', 'web/styles.css', 'notes.txt']) assert.equal(isSource(p), false, p);
});

test('the three rules agree on a changed C file', () => {
  const steps = [{ name: 'web-test', when_exists: 'web/package.json' }];
  const ran = [{ name: 'web-test', ok: true }];
  assert.deepEqual(uncoveredFiles(['native/fft.c', 'web/a.ts'], steps, ran), ['native/fft.c'], 'crew check names it as uncovered code');
  assert.match(lifecycle({ config: { phase: 'discovery' }, spikes: ['spikes/dsp/fft.c'] }).drift ?? '', /1 source file/, 'the discovery drift advisory counts it');
  assert.equal(testChangeAdvisory([{ filename: 'native/fft.c', status: 'modified', additions: 1, deletions: 0, changes: 1 }]).advisory?.rule, 'no_tests_changed', 'crew-guard counts it');
});
