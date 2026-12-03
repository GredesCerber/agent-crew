// #54: a moved or renamed repo. When origin still names the old owner/name, crew repairs the remote itself (the same
// URL form, only owner/name changes), checks it, and says so once; it prints the set-url command only when the repair
// is not crew's to make (GH_REPO) or did not work. git runs for real in one test (a temporary local repository);
// everything about GitHub is a fake: no network, no GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { run, checkRemote, repairRemote, repoIdentity, forgetRepoIdentity } from '../src/core/exec.js';
import { canonicalUrl, setUrlFix, withRemoteRepair } from '../src/core/remote.js';
import { remoteName } from '../src/commands/doctor.js';
import discoverCmds from '../src/commands/discover.js';
import { runKickoff } from '../src/commands/kickoff.js';
import digest from '../src/commands/digest.js';
import status from '../src/commands/status.js';
import { allLabels } from '../src/commands/labels.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { prdRevision, approvalComment, PRD_APPROVAL_LABEL } from '../src/core/prd.js';

const ROOT = join(import.meta.dirname, '..');
const cmd = (name) => discoverCmds.find((c) => c.name === name);
const NOW = Date.parse('2026-12-03T12:00:00Z');
const MANUAL = /git remote set-url/;

/**
 * A fake clone: git remembers what set-url wrote (so the read-back sees it), GitHub calls the repo `canonical`.
 * setUrl: 'ok' (git changes the URL), 'fail' (git exits non-zero), 'ignored' (git exits 0 but the URL stays).
 */
function movedClone({ url = 'https://github.com/old/name.git', canonical = 'new/name', pushUrl = null, setUrl = 'ok', repoView = null } = {}) {
  const state = { url, push: pushUrl };
  const calls = [];
  const spawn = (c, args) => {
    calls.push([c, ...args]);
    const out = (stdout, status = 0) => ({ status, stdout, stderr: status ? 'failed' : '' });
    const line = args.join(' ');
    if (c === 'git' && line === 'remote get-url origin') return state.url ? out(`${state.url}\n`) : out('', 2);
    if (c === 'git' && line === 'config --get remote.origin.pushurl') return state.push ? out(`${state.push}\n`) : out('', 1);
    if (c === 'git' && args[0] === 'remote' && args[1] === 'set-url') {
      if (setUrl === 'fail') return out('', 2);
      if (setUrl === 'ignored') return out('');
      if (args[2] === '--push') state.push = args[4];
      else state.url = args[3];
      return out('');
    }
    if (c === 'gh' && args[0] === 'repo' && args[1] === 'view') return repoView ?? out(JSON.stringify({ nameWithOwner: canonical }));
    return out('', 1);
  };
  const runner = (c, a, o) => run(c, a, { ...o, spawn });
  const setUrls = () => calls.filter((x) => x[0] === 'git' && x[2] === 'set-url');
  return { spawn, run: runner, calls, state, setUrls };
}
let n = 0;
const fakeCwd = () => join(tmpdir(), `crew-repair-${process.pid}-${++n}`);
const noManualCommand = (r) => {
  assert.ok(!MANUAL.test(r.summary), r.summary);
  assert.ok(!(r.next_actions ?? []).some((a) => MANUAL.test(a)), JSON.stringify(r.next_actions));
  assert.equal(r.artifacts.stale_remote, undefined);
};
const reportsRepair = (r) => {
  assert.deepEqual({ from: r.artifacts.remote_repaired?.from, to: r.artifacts.remote_repaired?.to }, { from: 'old/name', to: 'new/name' }, JSON.stringify(r));
  assert.equal(r.next_actions.filter((a) => /old\/name/.test(a) && /new\/name/.test(a)).length, 1, JSON.stringify(r.next_actions));
  noManualCommand(r);
};

test('canonicalUrl: the same URL form, only owner/name changes; an unknown form is not guessed', () => {
  assert.equal(canonicalUrl('https://github.com/old/name.git', 'new/name'), 'https://github.com/new/name.git');
  assert.equal(canonicalUrl('https://github.com/old/name', 'new/name'), 'https://github.com/new/name');
  assert.equal(canonicalUrl('git@github.com:old/name.git', 'new/name'), 'git@github.com:new/name.git');
  assert.equal(canonicalUrl('ssh://git@github.com/old/name', 'new/name'), 'ssh://git@github.com/new/name');
  assert.equal(canonicalUrl('http://127.0.0.1:8080/git/old/name', 'new/name'), 'http://127.0.0.1:8080/git/new/name');
  assert.equal(canonicalUrl('not a url', 'new/name'), null);
  assert.equal(canonicalUrl('', 'new/name'), null);
  assert.equal(canonicalUrl(null, 'new/name'), null);
  // the printed fallback is unchanged
  assert.equal(setUrlFix('https://github.com/old/name.git', 'new/name'), 'git remote set-url origin https://github.com/new/name.git');
});

test('checkRemote: a stale origin is repaired once, read back, and the identity is fresh', () => {
  forgetRepoIdentity();
  const f = movedClone();
  const cwd = fakeCwd();
  const r = checkRemote(cwd, { run: f.run, env: {} });
  assert.deepEqual(f.setUrls(), [['git', 'remote', 'set-url', 'origin', 'https://github.com/new/name.git']]);
  assert.equal(r.repaired.from, 'old/name');
  assert.equal(r.repaired.to, 'new/name');
  assert.equal(r.repaired.url, 'https://github.com/new/name.git');
  assert.equal(r.identity.stale, false);
  assert.equal(r.identity.remote, 'new/name');
  assert.equal(f.state.url, 'https://github.com/new/name.git');
  // the read-back happened after set-url
  const i = f.calls.findIndex((x) => x[2] === 'set-url');
  assert.ok(f.calls.slice(i + 1).some((x) => x.join(' ') === 'git remote get-url origin'), 'origin is read back after set-url');
  // once per process: no second set-url, the same report; the cached identity is the fresh one
  const before = f.calls.length;
  assert.deepEqual(checkRemote(cwd, { run: f.run, env: {} }), r);
  assert.equal(f.calls.length, before);
  assert.equal(repoIdentity(cwd, { run: f.run, env: {} }).stale, false);
});

test('checkRemote: ssh and no-.git forms keep their form', () => {
  forgetRepoIdentity();
  const ssh = movedClone({ url: 'git@github.com:old/name.git' });
  assert.equal(checkRemote(fakeCwd(), { run: ssh.run, env: {} }).repaired.url, 'git@github.com:new/name.git');
  assert.equal(ssh.state.url, 'git@github.com:new/name.git');
  const bare = movedClone({ url: 'https://github.com/old/name' });
  checkRemote(fakeCwd(), { run: bare.run, env: {} });
  assert.equal(bare.state.url, 'https://github.com/new/name');
});

test('checkRemote: a push URL naming the old repo is repaired the same way; one naming another repo is left alone', () => {
  forgetRepoIdentity();
  const f = movedClone({ pushUrl: 'git@github.com:old/name.git' });
  const r = checkRemote(fakeCwd(), { run: f.run, env: {} });
  assert.ok(r.repaired);
  assert.deepEqual(f.setUrls().at(-1), ['git', 'remote', 'set-url', '--push', 'origin', 'git@github.com:new/name.git']);
  assert.equal(f.state.push, 'git@github.com:new/name.git');
  assert.equal(r.repaired.push_url, 'git@github.com:new/name.git');
  const other = movedClone({ pushUrl: 'git@github.com:me/fork.git' });
  checkRemote(fakeCwd(), { run: other.run, env: {} });
  assert.equal(other.state.push, 'git@github.com:me/fork.git');
  assert.ok(!other.setUrls().some((x) => x.includes('--push')));
});

test('checkRemote: no repair when it is not crew\'s to make or does not work; the old note and fix stay', () => {
  forgetRepoIdentity();
  // GH_REPO names the old repo: an environment variable, not the clone
  const env = movedClone({ url: 'https://github.com/old/name.git' });
  const viaEnv = checkRemote(fakeCwd(), { run: env.run, env: { GH_REPO: 'old/name' } });
  assert.equal(viaEnv.repaired, null);
  assert.equal(viaEnv.identity.stale, true);
  assert.match(viaEnv.identity.fix, /^set GH_REPO=new\/name/);
  assert.equal(env.setUrls().length, 0);
  // set-url fails
  const failing = movedClone({ setUrl: 'fail' });
  const failed = checkRemote(fakeCwd(), { run: failing.run, env: {} });
  assert.equal(failed.repaired, null);
  assert.equal(failed.identity.stale, true);
  assert.equal(failed.identity.fix, 'git remote set-url origin https://github.com/new/name.git');
  // set-url "works" but the read-back still shows the old name
  const ignored = movedClone({ setUrl: 'ignored' });
  const still = checkRemote(fakeCwd(), { run: ignored.run, env: {} });
  assert.equal(still.repaired, null);
  assert.equal(still.identity.stale, true);
  // the URL form is not recognized: nothing is run
  const weird = movedClone();
  const id = { remote: 'old/name', canonical: 'new/name', url: 'not a url', stale: true, fix: 'git remote set-url origin https://github.com/new/name.git' };
  const res = repairRemote(fakeCwd(), id, { run: weird.run });
  assert.equal(res.repaired, false);
  assert.equal(weird.setUrls().length, 0);
});

test('checkRemote: unknown is never "moved": when GitHub cannot tell, nothing changes', () => {
  forgetRepoIdentity();
  const down = movedClone({ repoView: { status: 1, stdout: '', stderr: 'HTTP 502' } });
  const r = checkRemote(fakeCwd(), { run: down.run, env: {} });
  assert.equal(r.repaired, null);
  assert.equal(r.identity.stale, false);
  assert.equal(down.setUrls().length, 0);
  const same = movedClone({ url: 'https://github.com/new/name.git' });
  assert.equal(checkRemote(fakeCwd(), { run: same.run, env: {} }).repaired, null);
  assert.equal(same.setUrls().length, 0);
});

test('checkRemote against a real temporary git repository: origin and its push URL now name the canonical repo', () => {
  forgetRepoIdentity();
  const dir = mkdtempSync(join(tmpdir(), 'crew-repair-git-'));
  const g = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', shell: false, windowsHide: true });
  assert.equal(g('init', '-q').status, 0);
  assert.equal(g('remote', 'add', 'origin', 'https://github.com/old/name.git').status, 0);
  assert.equal(g('config', 'remote.origin.pushurl', 'git@github.com:old/name').status, 0);
  assert.equal(g('remote', 'add', 'upstream', 'https://github.com/old/name.git').status, 0);
  // real git; GitHub is a fake that says the repo is new/name now
  const spawn = (c, args, opts) => (c === 'gh'
    ? (args[0] === 'repo' && args[1] === 'view' ? { status: 0, stdout: JSON.stringify({ nameWithOwner: 'new/name' }), stderr: '' } : { status: 1, stdout: '', stderr: 'no network in tests' })
    : spawnSync(c, args, opts));
  const r = checkRemote(dir, { run: (c, a, o) => run(c, a, { ...o, spawn }), env: {} });
  assert.deepEqual({ from: r.repaired?.from, to: r.repaired?.to }, { from: 'old/name', to: 'new/name' }, JSON.stringify(r));
  assert.equal(g('remote', 'get-url', 'origin').stdout.trim(), 'https://github.com/new/name.git');
  assert.equal(g('config', '--get', 'remote.origin.pushurl').stdout.trim(), 'git@github.com:new/name');
  assert.equal(g('remote', 'get-url', 'upstream').stdout.trim(), 'https://github.com/old/name.git', 'only origin is touched');
  assert.equal(r.identity.stale, false);
});

test('withRemoteRepair: one line and an artifact; nothing when there was no repair', () => {
  const plain = { schema: 'crew/v1', status: 'success', summary: 'Open tasks: 0', next_actions: ['crew task next'], artifacts: {}, error: null };
  assert.deepEqual(withRemoteRepair(plain, null), plain);
  const r = withRemoteRepair(plain, { from: 'old/name', to: 'new/name', url: 'https://github.com/new/name.git' });
  assert.equal(r.status, 'success');
  assert.equal(r.next_actions.length, 2);
  assert.equal(r.next_actions.at(-1), 'crew task next');
  reportsRepair(r);
});

test('crew doctor: a stale remote is repaired and reported, without the manual command', () => {
  forgetRepoIdentity();
  const f = movedClone();
  const found = remoteName(fakeCwd(), { run: f.run, env: {} });
  assert.ok(found);
  assert.deepEqual({ from: found.repaired?.from, to: found.repaired?.to }, { from: 'old/name', to: 'new/name' });
  assert.equal(found.fix, null);
  assert.ok(!MANUAL.test(found.note), found.note);
  assert.match(found.note, /old\/name/);
  assert.match(found.note, /new\/name/);
  // the repair fails: today's finding with the command
  const failing = movedClone({ setUrl: 'fail' });
  const stuck = remoteName(fakeCwd(), { run: failing.run, env: {} });
  assert.equal(stuck.fix, 'git remote set-url origin https://github.com/new/name.git');
  assert.equal(stuck.repaired ?? null, null);
});

test('crew status and crew digest: repaired once and reported', () => {
  forgetRepoIdentity();
  const f = movedClone();
  const s = status.run({}, { config: { lease_minutes: 45 }, issues: [], prs: [], merged: [], now: NOW, run: f.run });
  reportsRepair(s);
  assert.equal(f.setUrls().length, 1);
  forgetRepoIdentity();
  const g = movedClone();
  const d = digest.run({}, { config: {}, data: { issues: [], prs: [], questions: [], team: null }, now: NOW, root: fakeCwd(), run: g.run });
  reportsRepair(d);
  assert.equal(g.setUrls().length, 1);
});

test('crew discover status and plan: repaired and reported; plan --apply goes on after the repair', () => {
  forgetRepoIdentity();
  const f = movedClone();
  const st = cmd('discover status').run({}, { config: { phase: 'discovery' }, root: fakeCwd(), spikes: [], run: f.run, status: { ready: false, missing: ['research tasks not created yet'], done: { research: 0, of: 1, decisions: 0 } } });
  reportsRepair(st);
  const config = { captain: 'cap', areas: { research: [] } };
  const text = '```crew-research\nid: stack\nquestion: Which stack?\nowner: ami\n```';
  forgetRepoIdentity();
  const dryClone = movedClone();
  const dry = cmd('discover plan').run({}, { config, root: fakeCwd(), text, existing: [], run: dryClone.run });
  reportsRepair(dry);
  forgetRepoIdentity();
  const applyClone = movedClone();
  const calls = [];
  const gh = (args) => (calls.push(args), { code: 0, stdout: 'https://github.com/new/name/issues/99' });
  const applied = cmd('discover plan').run({ apply: true }, { config, root: fakeCwd(), text, existing: [], gh, login: 'cap', run: applyClone.run });
  assert.equal(applied.status, 'success', JSON.stringify(applied));
  assert.equal(calls.filter((a) => a[1] === 'create').length, 1, 'the research task was created');
  reportsRepair(applied);
  // the repair fails: --apply still refuses with stale_remote and the command in retry
  forgetRepoIdentity();
  const failing = movedClone({ setUrl: 'fail' });
  const refused = cmd('discover plan').run({ apply: true }, { config, root: fakeCwd(), text, existing: [], gh, login: 'cap', run: failing.run });
  assert.equal(refused.error?.code, 'stale_remote');
  assert.equal(refused.error.retry, 'git remote set-url origin https://github.com/new/name.git');
});

const APPROVED = '<!-- crew:prd status: approved by: alice at: 2026-11-08T10:00:00Z -->\n';
function prdProject(text) {
  const root = mkdtempSync(join(tmpdir(), 'crew-repair-'));
  writeFileSync(join(root, 'crew.config.json'), '{}');
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'prd.md'), text);
  return root;
}
/** gh for kickoff: labels exist, alice approved this revision, no issues yet, creates numbered from 10. */
function kickoffGh(text) {
  const calls = [];
  let number = 10;
  const approval = { body: approvalComment({ rev: prdRevision(text), login: 'alice' }), author: { login: 'alice' }, authorAssociation: 'OWNER', createdAt: '2026-11-08T10:00:00Z' };
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'api' && args[1] === 'user') return { code: 0, stdout: 'alice', stderr: '' };
    if (args[0] === 'api' && /\/collaborators\/[\w-]+$/.test(args[1])) return { code: 0, stdout: '', stderr: '' };
    if (args[0] === 'label' && args[1] === 'list') return { code: 0, stdout: JSON.stringify(allLabels(DEFAULT_CONFIG).map((l) => ({ name: l.name }))), stderr: '' };
    if (args[0] === 'issue' && args[1] === 'list') return { code: 0, stdout: JSON.stringify(args.includes(PRD_APPROVAL_LABEL) ? [{ number: 50, comments: [approval] }] : []), stderr: '' };
    if (args[0] === 'issue' && args[1] === 'create') return { code: 0, stdout: `https://github.com/new/name/issues/${number++}`, stderr: '' };
    return { code: 1, stdout: '', stderr: `unexpected gh ${args.join(' ')}` };
  };
  return { gh, creates: () => calls.filter((a) => a[1] === 'create') };
}

test('crew kickoff: the dry run reports the repair; --apply goes on after it and refuses when it fails', async () => {
  const text = APPROVED + readFileSync(join(ROOT, 'skills', 'crew-kickoff', 'task-format.md'), 'utf8');
  const base = (root, gh) => ({ root, areas: DEFAULT_CONFIG.areas, gh, captain: 'alice', acting: null, isAdmin: () => true, branch: 'main', phase: 'build', sleep: async () => {} });
  forgetRepoIdentity();
  const dryRoot = prdProject(text);
  const dryClone = movedClone();
  const dry = await runKickoff({}, { ...base(dryRoot, kickoffGh(text).gh), run: dryClone.run });
  reportsRepair(dry);
  forgetRepoIdentity();
  const root = prdProject(text);
  const k = kickoffGh(text);
  const applyClone = movedClone();
  const applied = await runKickoff({ apply: true }, { ...base(root, k.gh), run: applyClone.run });
  assert.equal(applied.status, 'success', JSON.stringify(applied));
  assert.ok(k.creates().length > 0, 'the plan tasks were created');
  reportsRepair(applied);
  forgetRepoIdentity();
  const failRoot = prdProject(text);
  const kf = kickoffGh(text);
  const failing = movedClone({ setUrl: 'fail' });
  const refused = await runKickoff({ apply: true }, { ...base(failRoot, kf.gh), run: failing.run });
  assert.equal(refused.error?.code, 'stale_remote');
  assert.equal(refused.error.retry, 'git remote set-url origin https://github.com/new/name.git');
  assert.equal(kf.creates().length, 0, 'nothing was created');
});
