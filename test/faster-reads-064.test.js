// #64: crew spends its time waiting for gh, one call after another. Two things make the views faster without changing
// what they show: independent reads run at the same time (warm: one helper process runs them all, run() then takes each
// answer once), and merged PRs, which no longer change, are kept between runs (loadMerged). No network: fake runners,
// node itself as the command, temp folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { run, runMany, warm, dropWarm } from '../src/core/exec.js';
import { loadMerged, mergedLightArgs, mergedFullArgs, mergedViewArgs, MERGED_SETTLE_MS, MERGED_REFETCH_MAX } from '../src/core/merged.js';
import { issueListArgs } from '../src/core/issues.js';
import { statusReads, OPEN_PRS_ARGS } from '../src/commands/status.js';
import status from '../src/commands/status.js';
import { digestReads, MERGED_FIELDS } from '../src/commands/digest.js';
import { captainActivityReads, CAPTAIN_FETCH_ARGS } from '../src/commands/captain.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'crew-fast-'));
const answer = (stdout, status = 0) => ({ status, stdout, stderr: '' });

// ---------------------------------------------------------------- runMany

test('runMany: the commands run at the same time, and each answer comes back in its place', () => {
  const dir = tmp();
  // each child leaves a mark and exits only when every mark is there: one after another they would never finish
  const script = `
    const fs = require('fs'); const path = require('path');
    const [dir, me, n] = process.argv.slice(1);
    fs.writeFileSync(path.join(dir, 'mark-' + me), '');
    const until = Date.now() + 20000;
    (function wait() {
      if (fs.readdirSync(dir).filter((f) => f.startsWith('mark-')).length >= Number(n)) { console.log('done ' + me); return; }
      if (Date.now() > until) process.exit(1);
      setTimeout(wait, 20);
    })();`;
  const calls = [0, 1, 2, 3].map((i) => ({ cmd: process.execPath, args: ['-e', script, dir, String(i), '4'], cwd: dir }));
  const results = runMany(calls);
  assert.deepEqual(results.map((r) => [r.status, r.stdout.trim()]), [[0, 'done 0'], [0, 'done 1'], [0, 'done 2'], [0, 'done 3']]);
});

test('runMany: exit codes, both streams and a command that does not exist are reported one by one', () => {
  const dir = tmp();
  const results = runMany([
    { cmd: process.execPath, args: ['-e', 'console.log("out"); console.error("err"); process.exit(3)'], cwd: dir },
    { cmd: 'crew-no-such-command-064', args: [], cwd: dir },
    { cmd: process.execPath, args: ['-e', 'console.log(process.cwd())'], cwd: dir },
  ]);
  assert.deepEqual([results[0].status, results[0].stdout.trim(), results[0].stderr.trim()], [3, 'out', 'err']);
  assert.ok(results[1].error, 'a missing command is an error, not an empty answer');
  assert.equal(results[2].status, 0);
  assert.deepEqual(runMany([]), []);
  // the helper itself failing is "no answers", never a list of empty ones
  assert.equal(runMany([{ cmd: process.execPath, args: ['-e', '0'], cwd: dir }], { node: 'crew-no-such-node-064' }), null);
});

/** The helper itself, with a small limit and timeout. */
const helper = (calls, timeoutMs, limit) => JSON.parse(spawnSync(process.execPath, [fileURLToPath(new URL('../src/core/run-many.js', import.meta.url)), String(timeoutMs), String(limit)], { input: JSON.stringify(calls), encoding: 'utf8', windowsHide: true }).stdout);

test('#258 run-many: never more than the limit at once, and the answers stay in order', () => {
  const dir = tmp();
  // each child counts the marks of those running with it
  const script = `
    const fs = require('fs'); const path = require('path');
    const [dir, me] = process.argv.slice(1);
    const mark = path.join(dir, 'mark-' + me);
    fs.writeFileSync(mark, '');
    const seen = fs.readdirSync(dir).length;
    setTimeout(() => { fs.rmSync(mark); console.log(me + ' ' + seen); }, 60);`;
  const calls = Array.from({ length: 6 }, (_, i) => ({ cmd: process.execPath, args: ['-e', script, dir, String(i)], cwd: dir }));
  const got = helper(calls, 0, 2).map((r) => r.stdout.trim().split(' ').map(Number));
  assert.deepEqual(got.map(([me]) => me), [0, 1, 2, 3, 4, 5]);
  assert.ok(got.every(([, seen]) => seen <= 2), JSON.stringify(got));
});

test('#258 run-many: a command that hangs is stopped with an error, also when a child of it keeps the pipes open', () => {
  const dir = tmp();
  // the grandchild inherits the output and outlives its parent
  const parent = `require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 12000)'], { stdio: 'inherit', windowsHide: true }); setInterval(() => {}, 1000);`;
  const t = Date.now();
  const [hung, gone] = helper([{ cmd: process.execPath, args: ['-e', parent], cwd: dir }, { cmd: 'crew-no-such-command-258', args: [], cwd: dir }], 1500, 2);
  assert.match(hung.error, /did not answer in 1.5 s/);
  assert.ok(gone.error);
  assert.ok(Date.now() - t < 10_000, `${Date.now() - t} ms`);
});

// ---------------------------------------------------------------- warm

test('warm: run() takes an answer fetched in advance exactly once; anything else runs as before', () => {
  dropWarm();
  const cwd = tmp();
  const spawned = [];
  const spawn = (cmd, args) => { spawned.push([cmd, ...args]); return answer('live'); };
  const asked = [];
  const many = (calls) => { asked.push(...calls); return calls.map((c) => answer(`warm ${c.args.join(' ')}`)); };

  const calls = [{ cmd: 'node', args: ['a'], cwd }, { cmd: 'node', args: ['b'], cwd }, { cmd: 'node', args: ['a'], cwd }];
  assert.equal(warm(calls, { many }), 2, 'the same call twice is asked once');
  assert.deepEqual(asked.map((c) => c.args[0]), ['a', 'b']);

  assert.equal(run('node', ['a'], { cwd, spawn }).stdout, 'warm a');
  assert.equal(run('node', ['a'], { cwd, spawn }).stdout, 'live', 'an answer is used once: a second read is a fresh one');
  assert.equal(run('node', ['b'], { cwd, input: 'x', spawn }).stdout, 'live', 'a call with input is never answered in advance');
  assert.equal(run('node', ['b'], { cwd: tmp(), spawn }).stdout, 'live', 'another folder is another call');
  assert.equal(run('node', ['b'], { cwd, spawn }).stdout, 'warm b');
  assert.equal(run('node', ['c'], { cwd, spawn }).stdout, 'live');
  assert.equal(spawned.length, 4);
});

test('warm: a failed helper, a command that could not start and dropWarm leave nothing behind', () => {
  dropWarm();
  const cwd = tmp();
  const spawn = () => answer('live');
  assert.equal(warm([{ cmd: 'node', args: ['a'], cwd }], { many: () => null }), 0);
  assert.equal(run('node', ['a'], { cwd, spawn }).stdout, 'live');

  assert.equal(warm([{ cmd: 'node', args: ['a'], cwd }, { cmd: 'node', args: ['b'], cwd }], { many: () => [{ error: 'ENOENT' }, answer('warm b', 1)] }), 1);
  assert.equal(run('node', ['a'], { cwd, spawn }).stdout, 'live', 'the live run reports the missing tool the usual way');
  const failed = run('node', ['b'], { cwd, spawn, allowFail: true });
  assert.deepEqual([failed.code, failed.stdout], [1, 'warm b'], 'a non-zero exit is an answer like any other');

  warm([{ cmd: 'node', args: ['a'], cwd }], { many: (c) => c.map(() => answer('warm a')) });
  dropWarm();
  assert.equal(run('node', ['a'], { cwd, spawn }).stdout, 'live');

  // an answer nobody took in time is not handed to a later command of a long-lived process (the MCP server)
  warm([{ cmd: 'node', args: ['a'], cwd }], { many: (c) => c.map(() => answer('warm a')), now: Date.now() - 10 * 60_000 });
  assert.equal(run('node', ['a'], { cwd, spawn }).stdout, 'live');
  assert.equal(warm([], { many: () => { throw new Error('not called for nothing'); } }), 0);
});

// ---------------------------------------------------------------- merged PRs kept between runs

const FIELDS = 'number,mergedAt,body';
const NOW = Date.parse('2026-12-03T12:00:00Z');
const at = (hoursAgo) => new Date(NOW - hoursAgo * 3_600_000).toISOString();
const pr = (number, hoursAgo, body = `body ${number}`) => ({ number, mergedAt: at(hoursAgo), body });
const light = (prs) => prs.map(({ number, mergedAt }) => ({ number, mergedAt }));

/** A fake GitHub: the merged PRs it holds, every call logged; fail: a predicate over the args. */
function github(prs, { fail = () => false } = {}) {
  const log = [];
  const state = { prs };
  const json = (args) => {
    log.push(args.join(' '));
    if (fail(args)) return null;
    if (args[1] === 'list') return args.at(-1) === FIELDS ? state.prs.map((p) => ({ ...p })) : light(state.prs);
    if (args[1] === 'view') return { ...state.prs.find((p) => String(p.number) === args[2]) };
    throw new Error(`unexpected ${args.join(' ')}`);
  };
  const warmed = [];
  return { json, log, state, warmed, warmUp: (calls) => { warmed.push(calls.map((c) => c.args.join(' '))); return calls.length; } };
}
const load = (gh, root, over = {}) => loadMerged({ root, fields: FIELDS, now: NOW, json: gh.json, warmUp: gh.warmUp, file: join(root, 'merged.json'), repo: 'o/r', rest: false, ...over });
const FULL = mergedFullArgs(FIELDS).join(' ');
const LIGHT = mergedLightArgs().join(' ');
const VIEW = (n) => mergedViewArgs(n, FIELDS).join(' ');

test('loadMerged: the first run fetches everything once, the next one only asks what is merged', () => {
  const root = tmp();
  const gh = github([pr(3, 30), pr(2, 50), pr(1, 80)]);
  assert.deepEqual(load(gh, root), gh.state.prs);
  assert.deepEqual(gh.log, [FULL]);
  assert.ok(existsSync(join(root, 'merged.json')));

  // a day later: nothing new, every PR was fetched long after its merge
  gh.log.length = 0;
  assert.deepEqual(load(gh, root, { now: NOW + 24 * 3_600_000 }), gh.state.prs);
  assert.deepEqual(gh.log, [LIGHT], 'one small list, no details');
});

test('loadMerged: a new PR and one fetched soon after its merge are fetched again, the rest come from the file', () => {
  const root = tmp();
  const settleHours = MERGED_SETTLE_MS / 3_600_000;
  const young = pr(2, settleHours / 2); // merged shortly before the first run: its checks may still finish
  const gh = github([young, pr(1, 80)]);
  load(gh, root);

  gh.log.length = 0;
  const later = NOW + 5 * 3_600_000;
  gh.state.prs = [{ number: 3, mergedAt: new Date(later - 60_000).toISOString(), body: 'new' }, { ...young, body: 'checks finished' }, pr(1, 80, 'edited after the merge')];
  const got = load(gh, root, { now: later, alongside: [{ cmd: 'gh', args: ['api', 'x'], cwd: root }] });
  assert.deepEqual(gh.log, [LIGHT, VIEW(3), VIEW(2)], 'details only for the new one and the unsettled one');
  assert.deepEqual(gh.warmed, [[VIEW(3), VIEW(2), 'api x']], 'fetched at the same time, together with what the caller reads next');
  assert.deepEqual(got.map((p) => [p.number, p.body]), [[3, 'new'], [2, 'checks finished'], [1, 'body 1']], 'the order of the list; a settled PR is not asked again');

  // now #2 is settled too, #3 is not yet
  gh.log.length = 0;
  load(gh, root, { now: later + 60_000 });
  assert.deepEqual(gh.log, [LIGHT, VIEW(3)]);
});

test('loadMerged: many changes are one full list; a PR that left the list leaves the file', () => {
  const root = tmp();
  const gh = github([pr(1, 80)]);
  load(gh, root);
  gh.log.length = 0;
  gh.state.prs = Array.from({ length: MERGED_REFETCH_MAX + 1 }, (_, i) => pr(100 + i, 30));
  assert.equal(load(gh, root).length, MERGED_REFETCH_MAX + 1);
  assert.deepEqual(gh.log, [LIGHT, FULL]);
  assert.ok(!readFileSync(join(root, 'merged.json'), 'utf8').includes('"number":1,'), 'PR 1 is no longer kept');
  assert.deepEqual(gh.warmed, [], 'nothing to fetch one by one');
});

test('loadMerged: a file that cannot be trusted starts over', () => {
  for (const spoil of [
    (f) => writeFileSync(f, 'not json'),
    (f) => writeFileSync(f, '[]'),
    (f) => writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), fields: 'number' })),
    (f) => writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), repo: 'other/repo' })),
    (f) => writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), prs: [{ nonsense: true }] })),
  ]) {
    const root = tmp();
    const gh = github([pr(2, 30), pr(1, 80)]);
    load(gh, root);
    spoil(join(root, 'merged.json'));
    gh.log.length = 0;
    assert.deepEqual(load(gh, root), gh.state.prs);
    assert.deepEqual(gh.log, [FULL]);
    gh.log.length = 0;
    load(gh, root);
    assert.deepEqual(gh.log, [LIGHT], 'and the file is good again');
  }
});

test('loadMerged: a failed lookup is null, never an empty or an old list, and the file stays', () => {
  const root = tmp();
  const ok = github([pr(2, 30), pr(1, 80)]);
  load(ok, root);
  const before = readFileSync(join(root, 'merged.json'), 'utf8');

  const down = github(ok.state.prs, { fail: () => true });
  assert.equal(load(down, root), null, 'the small list failed');
  assert.equal(load(down, tmp()), null, 'the first full list failed');
  assert.equal(readFileSync(join(root, 'merged.json'), 'utf8'), before);

  // one PR's details fail: the full list is asked instead; if that fails too, null
  const flaky = github([pr(3, 0.1), ...ok.state.prs], { fail: (a) => a[1] === 'view' });
  assert.equal(load(flaky, root).length, 3);
  assert.deepEqual(flaky.log, [LIGHT, VIEW(3), FULL]);
  const worse = github([pr(4, 0.1), pr(3, 0.1), ...ok.state.prs], { fail: (a) => a[1] === 'view' || a.at(-1) === FIELDS });
  assert.equal(load(worse, root), null);
});

test('#258 loadMerged: over REST a PR is read once too, apart from what gh answered', () => {
  const root = tmp();
  const gh = github([pr(2, 30), pr(1, 80)]);
  load(gh, root);
  gh.log.length = 0;
  assert.deepEqual(load(gh, root, { rest: true }), gh.state.prs);
  assert.deepEqual(gh.log, [FULL], 'the file of the other way is not used');
  gh.log.length = 0;
  assert.deepEqual(load(gh, root, { rest: true }), gh.state.prs);
  assert.deepEqual(gh.log, [LIGHT], 'nothing new: only the small list');
});

test('#258 loadMerged: a PR whose checks could not be read is shown, not kept', () => {
  const root = tmp();
  const gh = github([pr(2, 30), { ...pr(1, 80), checksUnread: true }]);
  assert.deepEqual(load(gh, root, { rest: true }), gh.state.prs);
  gh.log.length = 0;
  gh.state.prs = [pr(2, 30), pr(1, 80)];
  assert.deepEqual(load(gh, root, { rest: true }), gh.state.prs);
  assert.deepEqual(gh.log, [LIGHT, VIEW(1)], 'asked again');
  gh.log.length = 0;
  load(gh, root, { rest: true });
  assert.deepEqual(gh.log, [LIGHT], 'and kept once it is whole');
});

// ---------------------------------------------------------------- what the views read at the same time

const has = (calls, cmd, args) => calls.some((c) => c.cmd === cmd && JSON.stringify(c.args) === JSON.stringify(args));

test('crew status and crew digest name their independent reads with the same arguments the readers use', () => {
  const s = statusReads('/proj');
  for (const args of [issueListArgs(), OPEN_PRS_ARGS, mergedLightArgs(), ...captainActivityReads().map((c) => c.args)]) assert.ok(has(s, 'gh', args), args.join(' '));
  assert.ok(has(s, 'git', CAPTAIN_FETCH_ARGS));
  // crew status lists issues from the folder it was started in; everything else from the project root
  assert.equal(s.find((c) => JSON.stringify(c.args) === JSON.stringify(issueListArgs())).cwd, undefined);
  assert.ok(s.filter((c) => JSON.stringify(c.args) !== JSON.stringify(issueListArgs())).every((c) => c.cwd === '/proj'));

  const d = digestReads('/proj');
  for (const args of [issueListArgs({ limit: 500 }), mergedLightArgs()]) assert.ok(has(d, 'gh', args), args.join(' '));
  assert.ok(d.length >= 5);
  assert.ok(d.every((c) => c.cmd === 'gh' && !c.args.includes('-X') && !c.args.includes('--method')), 'reads only');
  assert.ok(MERGED_FIELDS.includes('statusCheckRollup'));
});

test('#258 crew status: merged PRs that could not be read are unknown, not 0', () => {
  const deps = { config: { lease_minutes: 30 }, issues: [], prs: [], now: NOW, repo: null };
  const r = status.run({}, { ...deps, readMerged: () => null });
  assert.ok(!('past_gates' in r.artifacts));
  assert.match(r.next_actions[0], /merged PRs could not be read/);
  assert.equal(r.status, 'warning');
  const fine = status.run({}, { ...deps, readMerged: () => [] });
  assert.deepEqual(fine.artifacts.past_gates, { red_at_merge: 0, pending_at_merge: 0, outside_crew: 0 });
  assert.ok(!fine.next_actions.some((a) => /could not be read/.test(a)));

  // one PR's checks came back, the other's did not: that one is unknown, not a merge past the gates
  const via = { mergedAt: at(5), body: '**Agent:** a/b', comments: [] };
  const checks = [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: at(6) }];
  const part = status.run({}, { ...deps, readMerged: () => [{ ...via, number: 1, statusCheckRollup: checks }, { ...via, number: 2, statusCheckRollup: [], checksUnread: true }] });
  assert.deepEqual(part.artifacts.past_gates, { red_at_merge: 0, pending_at_merge: 0, outside_crew: 0 });
  assert.match(part.next_actions[0], /checks of 1 merged PR/);
});

test('crew status with its data handed in reads nothing in advance', () => {
  let warmed = 0;
  const none = () => ({ code: 1, stdout: '', stderr: '' }); // no git, no gh: the remote check has nothing to say
  const r = status.run({}, { config: { lease_minutes: 30 }, issues: [], prs: [], merged: [], warm: () => { warmed++; return 0; }, now: NOW, run: none });
  assert.equal(r.schema, 'crew/v1');
  assert.equal(warmed, 0);
});
