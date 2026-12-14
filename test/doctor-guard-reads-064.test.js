// #64, crew doctor and crew guard: both ask GitHub (and npm, and the hosts' CLIs) one question after another, though
// most of the questions do not depend on each other. They are asked at the same time (warm), and the readers find
// their answers ready. What is checked does not change: the same commands, the same arguments, each answer used once.
// No network: fake runners, answers handed in advance, temp folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { run, warm, dropWarm, identityArgs, repoIdentity } from '../src/core/exec.js';
import { latestVersionReads, npmView } from '../src/core/version.js';
import { actionsHealth, ACTIONS_RUNS_ARGS } from '../src/commands/tick.js';
import { doctorReads, pinAhead, PROTECTION_ARGS, PIN_ARGS } from '../src/commands/doctor.js';
import { differsFromPackage, compareReads } from '../src/commands/upgrade.js';
import guard, { guardReads, guardIssueReads, prFiles, prCommits } from '../src/commands/guard.js';

const tmp = () => realpathSync.native(mkdtempSync(join(tmpdir(), 'crew-fast2-')));
const answer = (stdout, status = 0) => ({ status, stdout, stderr: '' });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const has = (calls, cmd, args) => calls.some((c) => c.cmd === cmd && same(c.args, args));
const readsOnly = (calls) => calls.every((c) => !c.args.some((a) => ['-X', '--method', '-f', '-F', '--input'].includes(a)));

// ---------------------------------------------------------------- crew doctor

test('the npm lookup is named only while the kept answer is old, in the form npmView asks it', () => {
  const cache = join(tmp(), 'latest.json');
  const now = Date.parse('2026-12-04T12:00:00Z');
  const recorder = () => {
    const asked = [];
    return { asked, sh: (cmd, args) => { asked.push({ cmd, args }); return { code: 1, stdout: '', stderr: '' }; } };
  };
  const win = recorder();
  npmView({ platform: 'win32', sh: win.sh });
  // on Windows npm is npm.cmd: only the form that can start is asked in advance
  assert.deepEqual(latestVersionReads({ now, cache, platform: 'win32' }), [win.asked[1]]);
  const unix = recorder();
  npmView({ platform: 'linux', sh: unix.sh });
  assert.deepEqual(latestVersionReads({ now, cache, platform: 'linux' }), [unix.asked[0]]);

  writeFileSync(cache, JSON.stringify({ at: now - 60_000, latest: '9.9.9' }));
  assert.deepEqual(latestVersionReads({ now, cache, platform: 'linux' }), [], 'a fresh kept answer: npm is not asked at all');
  writeFileSync(cache, JSON.stringify({ at: now - 2 * 3_600_000, latest: '9.9.9' }));
  assert.equal(latestVersionReads({ now, cache, platform: 'linux' }).length, 1);
  writeFileSync(cache, 'not json');
  assert.equal(latestVersionReads({ now, cache, platform: 'linux' }).length, 1);
});

test('crew doctor names its independent reads with the arguments its readers use', () => {
  // the readers, asked what they ask
  let runs;
  actionsHealth({ j: (args) => { runs ??= args; return []; } });
  assert.deepEqual(runs, ACTIONS_RUNS_ARGS);
  const identity = [];
  const dir = tmp();
  repoIdentity(dir, { env: {}, run: (cmd, args) => { identity.push([cmd, ...args]); return { code: 0, stdout: cmd === 'git' ? 'https://github.com/o/proj.git' : '{"nameWithOwner":"o/proj"}', stderr: '' }; } });
  assert.deepEqual(identity[1], ['gh', ...identityArgs('o/proj')]);

  const npm = [{ cmd: 'npm', args: ['view', 'x', 'version'] }];
  const d = doctorReads({ root: '/proj', project: true, cli: ['claude', 'codex'], npm, remote: 'o/proj', platform: 'linux' });
  for (const args of [ACTIONS_RUNS_ARGS, PROTECTION_ARGS, PIN_ARGS, identityArgs('o/proj')]) assert.ok(has(d, 'gh', args), args.join(' '));
  assert.ok(has(d, 'claude', ['--version']) && has(d, 'codex', ['--version']) && has(d, 'npm', npm[0].args));
  assert.equal(d.length, 8);
  // the runs are listed from the folder crew was started in, as actionsHealth does; the rest from the project root
  assert.equal(d.find((c) => same(c.args, ACTIONS_RUNS_ARGS)).cwd, undefined);
  for (const args of [PROTECTION_ARGS, PIN_ARGS, identityArgs('o/proj')]) assert.equal(d.find((c) => same(c.args, args)).cwd, '/proj');
  assert.ok(readsOnly(d), 'reads only');
  assert.ok(!d.some((c) => c.cmd === 'git'), 'nothing is fetched before crew knows the comparison is needed');

  // Windows: a CLI that is a .cmd shim answers only through cmd /c, as the probe retries it
  const w = doctorReads({ root: 'C:\\proj', project: true, cli: ['codex'], platform: 'win32' });
  assert.ok(has(w, 'codex', ['--version']) && has(w, 'cmd', ['/c', 'codex', '--version']));

  // no project here: only the hosts and npm; origin unreadable: its GitHub name is not asked
  assert.deepEqual(doctorReads({ root: '/x', project: false, cli: [], npm, platform: 'linux' }), npm);
  assert.ok(!doctorReads({ root: '/proj', project: true, remote: null, platform: 'linux' }).some((c) => c.args[0] === 'repo'));
});

test('crew doctor: the comparison behind pin_ahead starts with its two reads at the same time, with the real gh only', async () => {
  dropWarm();
  const root = tmp();
  const pinned = (v) => `@gredescerber/agent-crew@${v}`;
  let warmed = [];
  const warmUp = (calls) => { warmed.push(calls); return 0; };

  // a runner of the caller's own (tests, crew github setup): nothing is fetched in advance
  const fake = () => ({ code: 0, stdout: pinned('1.2.3'), stderr: '' });
  assert.match(await pinAhead(root, { gh: fake, local: '1.2.3', differs: async () => true, warmUp }), /pins agent-crew 1\.2\.3/);
  assert.equal(warmed.length, 0);

  // the real gh, with its answer about the pin handed in advance: no process is started
  const hand = (stdout) => assert.equal(warm([{ cmd: 'gh', args: PIN_ARGS, cwd: root }], { many: (c) => c.map(() => answer(stdout)) }), 1);
  hand(pinned('1.2.3'));
  assert.equal(await pinAhead(root, { local: '1.2.3', differs: async () => false, warmUp }), null);
  assert.deepEqual(warmed, [compareReads(root)]);

  // a pin that is not the installed crew: no comparison, so nothing to fetch
  warmed = [];
  hand(pinned('1.0.0'));
  assert.equal(await pinAhead(root, { local: '1.2.3', differs: async () => { throw new Error('not compared'); }, warmUp }), null);
  assert.equal(warmed.length, 0);
  dropWarm();
});

test('compareReads names exactly what the comparison asks first', async () => {
  dropWarm();
  const root = tmp(); // not a repository: the comparison stops at the temporary worktree, after both reads
  const reads = compareReads(root);
  assert.equal(reads.length, 2);
  const fetch = reads.find((c) => c.cmd === 'git');
  const branch = reads.find((c) => c.cmd === 'gh');
  assert.ok(reads.every((c) => c.cwd === root) && readsOnly(reads));
  assert.equal(warm([fetch], { many: (c) => c.map(() => answer('')) }), 1);

  const asked = [];
  const gh = (args, opts) => { asked.push({ args, cwd: opts?.cwd }); return { code: 0, stdout: 'main', stderr: '' }; };
  assert.equal(await differsFromPackage({ root, gh, tmp: tmp() }), null);
  assert.deepEqual(asked, [{ args: branch.args, cwd: root }]);
  // the fetch handed in advance was the one the comparison took: the next fetch is a live one
  let live = 0;
  run('git', fetch.args, { cwd: root, allowFail: true, spawn: () => { live++; return answer(''); } });
  assert.equal(live, 1);
  dropWarm();
});

// ---------------------------------------------------------------- crew guard

test('crew guard names its reads with the arguments its readers use', () => {
  const first = guardReads(7, '/proj');
  let asked;
  const fetch = (args) => { asked = args; return { stdout: '' }; };
  prFiles(7, '/proj', fetch);
  assert.ok(has(first, 'gh', asked), 'the PR files');
  prCommits(7, '/proj', fetch);
  assert.ok(has(first, 'gh', asked), 'the PR commits');
  assert.ok(first.some((c) => same(c.args.slice(0, 3), ['pr', 'view', '7'])), 'the PR itself');
  assert.equal(first.length, 3);

  const second = guardIssueReads(12, '/proj');
  assert.ok(second.some((c) => same(c.args.slice(0, 3), ['issue', 'view', '12'])));
  assert.ok(second.some((c) => c.args[0] === 'api' && c.args[1] === 'repos/{owner}/{repo}/issues/12'));
  assert.equal(second.length, 2);
  for (const c of [...first, ...second]) assert.deepEqual([c.cmd, c.cwd], ['gh', '/proj']);
  assert.ok(readsOnly([...first, ...second]), 'reads only: the status is still written by its own call');
});

test('crew guard decides from the answers fetched together, and asks GitHub nothing a second time', async () => {
  dropWarm();
  const sha = 'a'.repeat(40);
  const view = { number: 7, body: 'Closes #12\n\ncrew: 0.0.0', headRefOid: sha, baseRefOid: 'b'.repeat(40), labels: [{ name: 'risk:low' }], createdAt: '2026-12-04T10:00:00Z', comments: [], state: 'OPEN', author: { login: 'dev' } };
  const github = (c) => {
    const a = c.args.join(' ');
    if (a.startsWith('pr view 7')) return answer(JSON.stringify(view));
    if (a.includes('pulls/7/files')) return answer(JSON.stringify({ filename: 'src/a.js', status: 'modified', additions: 1, deletions: 0, changes: 1, patch: '+x' }));
    if (a.includes('pulls/7/commits')) return answer(JSON.stringify({ sha, message: 'feat: x\n\nAgent: claude@host', parents: [{ sha: 'p' }] }));
    if (a.startsWith('issue view 12')) return answer(JSON.stringify({ body: 'task text', labels: [{ name: 'risk:low' }, { name: 'area:core' }] }));
    if (a.includes('issues/12')) return answer('MEMBER');
    return answer('', 1);
  };
  const batches = [];
  const warmUp = (calls) => { batches.push(calls.map((c) => c.args.slice(0, 2).join(' '))); return warm(calls, { many: (cs) => cs.map(github) }); };

  const r = await guard.run({ pr: 7 }, { warm: warmUp, buildFiles: async () => ({ files: [] }) });
  assert.equal(r.schema, 'crew/v1');
  assert.equal(r.artifacts.pr, 7);
  assert.equal(r.artifacts.sha, sha);
  assert.equal(r.artifacts.issue, 12);
  assert.equal(r.artifacts.reported, false);
  assert.equal(batches.length, 2, 'the PR with its files and commits, then the task the PR names');
  assert.equal(batches[0].length, 3);
  assert.equal(batches[1].length, 2);

  // a PR that names no task: one batch
  dropWarm();
  batches.length = 0;
  view.body = 'no task';
  await guard.run({ pr: 7 }, { warm: warmUp, buildFiles: async () => ({ files: [] }) });
  assert.equal(batches.length, 1);
  dropWarm();
});
