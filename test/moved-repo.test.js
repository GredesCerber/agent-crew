// #43: a transferred or renamed repo. The clone's origin still names old/name; GitHub redirects git and most gh calls,
// but a label query on the old name comes back empty. crew must address the canonical name, say the remote is stale,
// and refuse to create anything on top of possibly empty lists. Fakes only: no network, no GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { run, ghJson, repoIdentity, forgetRepoIdentity } from '../src/core/exec.js';
import { scopeToCanonical, setUrlFix, staleRemoteNote, noteStaleRemote } from '../src/core/remote.js';
import { ghViaRest } from '../src/core/ghrest.js';
import { remoteName } from '../src/commands/doctor.js';
import discoverCmds from '../src/commands/discover.js';
import { runKickoff } from '../src/commands/kickoff.js';
import digest from '../src/commands/digest.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';

const ROOT = join(import.meta.dirname, '..');
const cmd = (name) => discoverCmds.find((c) => c.name === name);
const LABEL_ARGS = ['issue', 'list', '--state', 'all', '--label', 'crew:research', '--limit', '200', '--json', 'number,title'];
const ITEMS = [{ number: 7, title: 'Research: stack' }, { number: 8, title: 'Research: users' }];
const STALE = { remote: 'old/name', canonical: 'new/name', url: 'https://github.com/old/name.git', stale: true, fix: 'git remote set-url origin https://github.com/new/name.git' };
const FRESH = { remote: 'new/name', canonical: 'new/name', url: 'https://github.com/new/name.git', stale: false, fix: null };

/** A fake git + gh behind run(): origin names old/name, GitHub calls it new/name, label queries on the old name are empty. */
function movedRepo({ url = 'https://github.com/old/name.git', canonical = 'new/name', repoView = null } = {}) {
  const calls = [];
  const spawn = (cmd, args) => {
    calls.push([cmd, ...args]);
    const out = (stdout, status = 0) => ({ status, stdout, stderr: status ? 'failed' : '' });
    if (cmd === 'git' && args.join(' ') === 'remote get-url origin') return url ? out(`${url}\n`) : out('', 2);
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') return repoView ?? out(JSON.stringify({ nameWithOwner: canonical }));
    if (cmd === 'gh' && args[0] === 'issue' && args[1] === 'list') {
      const i = args.findIndex((a) => a === '-R' || a === '--repo');
      return out(JSON.stringify(i >= 0 && args[i + 1] === canonical ? ITEMS : []));
    }
    return out('', 1);
  };
  return { spawn, calls };
}
let n = 0;
const fakeCwd = () => join(tmpdir(), `crew-moved-${process.pid}-${++n}`);

test('repoIdentity: remote old/name, GitHub says new/name -> stale, with the set-url fix in the same URL form', () => {
  forgetRepoIdentity();
  const https = movedRepo();
  const id = repoIdentity(fakeCwd(), { run: (c, a, o) => run(c, a, { ...o, spawn: https.spawn }) });
  assert.deepEqual({ remote: id.remote, canonical: id.canonical, stale: id.stale }, { remote: 'old/name', canonical: 'new/name', stale: true });
  assert.equal(id.fix, 'git remote set-url origin https://github.com/new/name.git');
  const ssh = movedRepo({ url: 'git@github.com:old/name.git' });
  assert.equal(repoIdentity(fakeCwd(), { run: (c, a, o) => run(c, a, { ...o, spawn: ssh.spawn }) }).fix, 'git remote set-url origin git@github.com:new/name.git');
  assert.equal(setUrlFix('https://github.com/old/name', 'new/name'), 'git remote set-url origin https://github.com/new/name');
});

test('repoIdentity: cached for the process, case-insensitive, and fails soft (unknown is never "moved")', () => {
  forgetRepoIdentity();
  const f = movedRepo();
  const cwd = fakeCwd();
  const viaFake = { run: (c, a, o) => run(c, a, { ...o, spawn: f.spawn }) };
  repoIdentity(cwd, viaFake);
  const before = f.calls.length;
  assert.equal(repoIdentity(cwd, viaFake).stale, true);
  assert.equal(f.calls.length, before, 'the second lookup is served from the cache');
  const caseOnly = movedRepo({ url: 'https://github.com/Old/Name.git', canonical: 'old/name' });
  assert.equal(repoIdentity(fakeCwd(), { run: (c, a, o) => run(c, a, { ...o, spawn: caseOnly.spawn }) }).stale, false);
  const ghDown = movedRepo({ repoView: { status: 1, stdout: '', stderr: 'HTTP 502' } });
  const down = repoIdentity(fakeCwd(), { run: (c, a, o) => run(c, a, { ...o, spawn: ghDown.spawn }) });
  assert.equal(down.stale, false);
  assert.equal(down.canonical, null);
  const noRemote = movedRepo({ url: null });
  assert.equal(repoIdentity(fakeCwd(), { run: (c, a, o) => run(c, a, { ...o, spawn: noRemote.spawn }) }).stale, false);
  const garbage = movedRepo({ repoView: { status: 0, stdout: 'not json', stderr: '' } });
  assert.equal(repoIdentity(fakeCwd(), { run: (c, a, o) => run(c, a, { ...o, spawn: garbage.spawn }) }).stale, false);
});

test('redirected repo: a label query through gh goes to the canonical name and finds the issues the old name hides', () => {
  forgetRepoIdentity();
  const f = movedRepo();
  const cwd = fakeCwd();
  // the bug: the same query on the old name is empty
  assert.deepEqual(JSON.parse(f.spawn('gh', LABEL_ARGS).stdout), []);
  assert.deepEqual(ghJson(LABEL_ARGS, { cwd, spawn: f.spawn }), ITEMS);
  const query = f.calls.filter((c) => c[0] === 'gh' && c[1] === 'issue').pop();
  assert.deepEqual(query.slice(-2), ['-R', 'new/name']);
  // a repo that did not move: the query is left exactly as it was (no extra flag)
  const same = movedRepo({ url: 'https://github.com/new/name.git' });
  ghJson(LABEL_ARGS, { cwd: fakeCwd(), spawn: same.spawn });
  assert.deepEqual(same.calls.filter((c) => c[0] === 'gh' && c[1] === 'issue').pop().slice(1), LABEL_ARGS);
});

test('scopeToCanonical: only list queries, only when stale, never over an explicit -R', () => {
  assert.deepEqual(scopeToCanonical(LABEL_ARGS, STALE), [...LABEL_ARGS, '-R', 'new/name']);
  assert.deepEqual(scopeToCanonical(['pr', 'list', '--search', 'merged:>=2026-11-01'], STALE), ['pr', 'list', '--search', 'merged:>=2026-11-01', '-R', 'new/name']);
  assert.deepEqual(scopeToCanonical(LABEL_ARGS, FRESH), LABEL_ARGS);
  assert.deepEqual(scopeToCanonical(LABEL_ARGS, null), LABEL_ARGS);
  assert.deepEqual(scopeToCanonical(['issue', 'create', '--title', 't'], STALE), ['issue', 'create', '--title', 't']);
  assert.deepEqual(scopeToCanonical([...LABEL_ARGS, '-R', 'x/y'], STALE), [...LABEL_ARGS, '-R', 'x/y']);
});

test('redirected repo over REST: gh issue list -R new/name reads repos/new/name, not the old path', () => {
  const calls = [];
  const api = (method, path) => {
    calls.push(path);
    if (path.startsWith('repos/new/name/issues?')) return { code: 0, data: ITEMS.map((i) => ({ ...i, labels: [{ name: 'crew:research' }] })), stderr: '' };
    if (path.startsWith('repos/{owner}/{repo}/issues?')) return { code: 0, data: [], stderr: '' };
    return { code: 1, data: null, stderr: `HTTP 404 ${path}` };
  };
  const r = ghViaRest([...LABEL_ARGS, '-R', 'new/name'], { api });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).map((i) => i.number), [7, 8]);
  assert.ok(calls.every((p) => !p.includes('{owner}/{repo}')), calls.join(', '));
});

test('crew doctor: a stale remote name it cannot repair is reported with both names and the exact set-url command', () => {
  forgetRepoIdentity();
  // this fake answers git remote set-url with a failure, so crew cannot repair the remote (#54) and says how to
  const f = movedRepo();
  const found = remoteName(fakeCwd(), { run: (c, a, o) => run(c, a, { ...o, spawn: f.spawn }) });
  assert.ok(found, 'a stale remote is a finding');
  assert.match(found.note, /old\/name/);
  assert.match(found.note, /new\/name/);
  assert.equal(found.fix, 'git remote set-url origin https://github.com/new/name.git');
  const same = movedRepo({ url: 'https://github.com/new/name.git' });
  assert.equal(remoteName(fakeCwd(), { run: (c, a, o) => run(c, a, { ...o, spawn: same.spawn }) }), null);
});

test('discover plan --apply refuses on a stale remote name; the dry run and discover status say so', () => {
  const config = { captain: 'cap', areas: { research: [] } };
  const calls = [];
  const gh = (args, opts) => (calls.push(args), { code: 0, stdout: 'https://github.com/new/name/issues/99' });
  const text = '```crew-research\nid: stack\nquestion: Which stack?\nowner: ami\n```';
  const r = cmd('discover plan').run({ apply: true }, { config, text, existing: [], gh, login: 'cap', repo: STALE });
  assert.equal(r.status, 'error');
  assert.equal(r.error.code, 'stale_remote');
  assert.equal(r.error.retry, STALE.fix);
  assert.ok(r.error.cause_hint && r.error.stop_when);
  assert.equal(calls.length, 0, 'nothing was created');
  const dry = cmd('discover plan').run({}, { config, text, existing: [], repo: STALE });
  assert.equal(dry.status, 'warning');
  assert.ok(dry.next_actions.some((a) => a.includes(STALE.fix)));
  const fresh = cmd('discover plan').run({ apply: true }, { config, text, existing: [], gh, login: 'cap', repo: FRESH });
  assert.equal(fresh.status, 'success', JSON.stringify(fresh));
  const status = cmd('discover status').run({}, { config: { phase: 'discovery' }, spikes: [], repo: STALE, status: { ready: false, missing: ['research tasks not created yet'], done: { research: 0, of: 1, decisions: 0 } } });
  assert.match(status.summary, /old\/name/);
  assert.equal(status.artifacts.stale_remote.canonical, 'new/name');
  assert.ok(status.next_actions[0].includes(STALE.fix));
});

function prdProject() {
  const root = mkdtempSync(join(tmpdir(), 'crew-moved-'));
  writeFileSync(join(root, 'crew.config.json'), '{}');
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'prd.md'), readFileSync(join(ROOT, 'skills', 'crew-kickoff', 'task-format.md'), 'utf8'));
  return root;
}

test('kickoff --apply refuses on a stale remote name; the dry run says the approval lookup may be incomplete', async () => {
  const calls = [];
  const gh = (args) => (calls.push(args), args[1] === 'list' ? { code: 0, stdout: '[]', stderr: '' } : { code: 1, stdout: '', stderr: 'unexpected' });
  const base = { root: prdProject(), areas: DEFAULT_CONFIG.areas, gh, captain: 'alice', acting: null, isAdmin: () => true, branch: 'main', phase: 'build', sleep: async () => {} };
  const r = await runKickoff({ apply: true }, { ...base, repo: STALE });
  assert.equal(r.status, 'error');
  assert.equal(r.error.code, 'stale_remote');
  assert.equal(r.error.retry, STALE.fix);
  assert.ok(!calls.some((a) => a[1] === 'create'), 'nothing was created');
  const dry = await runKickoff({}, { ...base, repo: STALE });
  assert.equal(dry.status, 'warning');
  assert.equal(dry.artifacts.stale_remote.remote, 'old/name');
  assert.ok(dry.next_actions[0].includes(STALE.fix));
  const fresh = await runKickoff({}, { ...base, repo: FRESH });
  assert.equal(fresh.artifacts.stale_remote, undefined);
});

test('digest and the shared note: a stale remote is said, not hidden behind possibly empty lists', () => {
  const data = { issues: [], prs: [], questions: [], team: null };
  const d = digest.run({}, { config: {}, data, now: Date.parse('2026-12-03T12:00:00Z'), repo: STALE });
  assert.equal(d.status, 'warning');
  assert.match(d.summary, /new\/name/);
  assert.equal(digest.run({}, { config: {}, data, now: Date.parse('2026-12-03T12:00:00Z'), repo: FRESH }).status, 'success');
  assert.match(staleRemoteNote(STALE), /old\/name.*new\/name/);
  assert.equal(staleRemoteNote(FRESH), null);
  const plain = { schema: 'crew/v1', status: 'success', summary: 'Open tasks: 0', next_actions: ['crew task next'], artifacts: {}, error: null };
  assert.deepEqual(noteStaleRemote(plain, FRESH), plain);
  const noted = noteStaleRemote(plain, STALE);
  assert.equal(noted.status, 'warning');
  assert.equal(noted.next_actions.length, 2);
});
