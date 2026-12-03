// #45: a repo admin (not only the captain) can change the captain and the handover rule, always as a branch for a PR a
// human merges, never on main; and every not_captain error says who is captain, who acts now and why, when the
// captain was last active, and what to run next. Admin status is stubbed; real git runs only in throwaway repos with a
// local bare "origin". No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import captainCmds from '../src/commands/captain.js';
import discoverCmds from '../src/commands/discover.js';
import ideaCmds from '../src/commands/idea.js';
import { runKickoff } from '../src/commands/kickoff.js';
import { notCaptainFail, isRepoAdmin } from '../src/core/captain.js';
import { IDEA_LABEL, ideaBody } from '../src/core/ideas.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { agentCommands, findCommand } from '../src/core/registry.js';

const ROOT = join(import.meta.dirname, '..');
const FORMAT = readFileSync(join(ROOT, 'skills', 'crew-kickoff', 'task-format.md'), 'utf8');
const NOW = Date.parse('2026-12-03T12:00:00Z');
const HOURS_AGO = (h) => new Date(NOW - h * 3_600_000).toISOString();
const UNTIL = '2026-12-03T18:00:00.000Z';
const ACT = { login: 'ami', why: 'handoff', until: UNTIL };
const CFG = { captain: 'Cap', captain_handover: { mode: 'deputies', deputies: ['ami'] }, areas: { research: [] } };
const cap = (name) => captainCmds.find((c) => c.name === name);
const textOf = (r) => [r.summary, r.error?.cause_hint, r.error?.retry, ...(r.next_actions ?? [])].join('\n');

/** The four facts of #45 in a not_captain error, and its stop_when unchanged. */
function assertFourFacts(r, { stop_when, last = /@Cap last active 30 h ago/, acting = /Acting now: @ami, handed over by the captain until 2026-12-03T18:00:00\.000Z/ } = {}) {
  assert.equal(r.status, 'error', JSON.stringify(r));
  assert.equal(r.error.code, 'not_captain');
  const t = textOf(r);
  assert.match(t, /Captain: @Cap\b/, 'the configured captain');
  assert.match(t, acting, 'who acts now and why');
  assert.match(t, last, 'the captain\'s last activity');
  assert.ok(r.next_actions.some((a) => /^crew captain: /.test(a)), 'crew captain, to see the rule');
  assert.ok(r.next_actions.some((a) => /crew captain set @login --apply/.test(a)), 'the admin route');
  if (stop_when !== undefined) assert.equal(r.error.stop_when, stop_when);
}

// ---- the shared helper ----

test('notCaptainFail: the configured captain, who acts and why, last activity, and the next commands', () => {
  const r = notCaptainFail({ config: CFG, login: 'bob', acting: ACT, activeAt: HOURS_AGO(30), now: NOW, what: 'plan', reason: 'one plan.', retry: 'crew task next', stop_when: 'immediately' });
  assertFourFacts(r, { stop_when: 'immediately' });
  assert.match(r.summary, /@bob/);
  assert.match(r.error.cause_hint, /^one plan\./);
  assert.ok(r.next_actions.includes('crew task next'));
  assert.equal(r.artifacts.captain, 'Cap');
  assert.equal(r.artifacts.last_active, HOURS_AGO(30));
  // the other reasons someone acts, and unknown activity
  const fb = notCaptainFail({ config: { ...CFG, captain_handover: { mode: 'deputies', deputies: ['ami'], fallback_hours: 3 } }, login: 'bob', acting: { login: 'ami', why: 'fallback' }, activeAt: null, now: NOW, what: 'plan' });
  assert.match(textOf(fb), /Acting now: @ami, automatic fallback: the captain has been quiet for over 3 h/);
  assert.match(textOf(fb), /@Cap: no activity found/);
  const off = notCaptainFail({ config: { captain: 'Cap' }, login: 'bob', acting: { login: 'Cap', why: 'captain' }, activeAt: HOURS_AGO(0.5), now: NOW, what: 'plan' });
  assert.match(textOf(off), /Acting now: @Cap, the captain \(handover is off\)/);
  assert.match(textOf(off), /@Cap last active less than 1 h ago/);
  // a repo admin is told the route is theirs; anyone else is told who can take it
  assert.ok(notCaptainFail({ config: CFG, login: 'root', acting: ACT, activeAt: null, admin: true, what: 'plan' }).next_actions.some((a) => /^you are a repo admin: crew captain set @login --apply/.test(a)));
  assert.ok(off.next_actions.some((a) => /^a repo admin can change the captain: crew captain set @login --apply/.test(a)));
});

test('isRepoAdmin: only a successful lookup that says admin counts; a failed lookup is never admin', () => {
  assert.equal(isRepoAdmin(() => ({ code: 0, stdout: 'admin\n' }), 'root'), true);
  assert.equal(isRepoAdmin(() => ({ code: 0, stdout: 'write' }), 'bob'), false);
  assert.equal(isRepoAdmin(() => ({ code: 1, stdout: '', stderr: 'HTTP 404' }), 'bob'), false);
  assert.equal(isRepoAdmin(() => { throw new Error('gh missing'); }, 'bob'), false);
  assert.equal(isRepoAdmin(() => ({ code: 0, stdout: 'admin' }), null), false, 'nobody logged in');
  assert.equal(isRepoAdmin(() => ({ code: 0, stdout: 'admin' }), '../x'), false, 'not a login: never looked up');
});

// ---- crew captain set / policy: who may ----

const set = (opts, deps) => cap('captain set').run(opts, { config: CFG, now: NOW, ...deps });

test('crew captain set: a repo admin who is not the captain gets a branch-and-PR plan (dry run by default)', () => {
  const r = set({ to: '@zed' }, { login: 'root', isAdmin: (l) => l === 'root' });
  assert.equal(r.status, 'success', JSON.stringify(r));
  assert.equal(r.artifacts.branch, 'crew/captain-zed');
  assert.equal(r.artifacts.base, 'main');
  assert.equal(r.artifacts.applied, false);
  assert.match(r.summary, /dry run/);
  const t = textOf(r);
  assert.match(t, /crew captain set @zed --apply/);
  assert.match(t, /crew-guard fails .*by design/);
  assert.match(t, /admin rights/);
  assert.deepEqual(r.artifacts.config, { captain: 'zed' }, 'only the captain changes');
  // the captain may do it too; the new captain is not their own deputy, and the old one may be kept as a deputy
  const own = set({ to: 'ami', keep_old: true }, { login: 'cap', isAdmin: () => false });
  assert.equal(own.status, 'success');
  assert.equal(own.artifacts.config.captain, 'ami');
  assert.deepEqual(own.artifacts.config.captain_handover.deputies, ['Cap']);
  // the only deputy becoming captain would leave mode deputies with nobody: said, with the way out
  const empty = set({ to: 'ami' }, { login: 'cap', isAdmin: () => false });
  assert.equal(empty.error?.code, 'bad_input');
  assert.match(empty.error.retry, /--keep_old/);
});

test('crew captain set: a plain member, the acting captain and a failed admin lookup are refused', () => {
  const member = set({ to: 'ami' }, { login: 'bob', isAdmin: () => false, acting: ACT, activeAt: HOURS_AGO(30) });
  assertFourFacts(member);
  const acting = set({ to: 'bob' }, { login: 'ami', isAdmin: () => false, acting: ACT, activeAt: HOURS_AGO(30) });
  assert.equal(acting.error.code, 'not_captain', 'the acting captain cannot change the captain');
  // the lookup through gh: failed, thrown, or not admin -> not admin
  for (const gh of [() => ({ code: 1, stdout: '', stderr: 'HTTP 403' }), () => { throw new Error('offline'); }, () => ({ code: 0, stdout: 'maintain' })]) {
    assert.equal(set({ to: 'ami' }, { login: 'bob', gh, acting: ACT, activeAt: null }).error.code, 'not_captain');
  }
  assert.equal(set({ to: 'zed' }, { login: 'bob', gh: () => ({ code: 0, stdout: 'admin' }) }).status, 'success', 'the same lookup saying admin');
  assert.equal(set({ to: 'zed' }, { login: null, isAdmin: () => true }).error.code, 'not_captain', 'not logged in');
});

test('crew captain set: an invalid login, the same captain, or no login is rejected', () => {
  for (const to of ['', '@', 'bad_login', '-ami', 'a b', 'x'.repeat(40), '../main']) {
    const r = set({ to }, { login: 'root', isAdmin: () => true });
    assert.equal(r.error?.code, 'bad_input', `${JSON.stringify(to)}: ${JSON.stringify(r)}`);
  }
  assert.equal(set({ to: '@cap' }, { login: 'root', isAdmin: () => true }).error.code, 'bad_input', 'already the captain');
});

test('crew captain set is a human command (not offered to agents); policy takes --apply', () => {
  assert.equal(findCommand(['captain', 'set', '@ami']).name, 'captain set');
  assert.ok(!agentCommands.some((c) => c.name === 'captain set'));
  assert.ok(cap('captain policy').args.some((a) => a.name === 'apply'));
});

test('crew captain policy: a repo admin who is not the captain gets the plan; a member does not', () => {
  const r = cap('captain policy').run({ mode: 'team' }, { config: CFG, login: 'root', isAdmin: (l) => l === 'root' });
  assert.equal(r.status, 'success', JSON.stringify(r));
  assert.equal(r.artifacts.captain_handover.mode, 'team');
  assert.equal(r.artifacts.branch, 'crew/captain-policy-team');
  assert.equal(r.artifacts.applied, false);
  assert.match(textOf(r), /crew-guard fails .*by design/);
  const member = cap('captain policy').run({ mode: 'team' }, { config: CFG, login: 'bob', isAdmin: () => false, acting: ACT, activeAt: HOURS_AGO(30), now: NOW });
  assertFourFacts(member, { stop_when: 'immediately: tell the human' });
  const acting = cap('captain policy').run({ mode: 'team' }, { config: CFG, login: 'ami', isAdmin: () => false, acting: ACT });
  assert.equal(acting.error.code, 'not_captain', 'the acting captain cannot change the rule');
  assert.equal(cap('captain policy').run({ mode: 'team' }, { config: CFG, login: 'bob', gh: () => ({ code: 1, stdout: '' }) }).error.code, 'not_captain', 'failed lookup');
});

// ---- --apply: a branch from origin/main, never main ----

const g = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const out = (cwd, ...a) => g(cwd, ...a).stdout.trim();

/** A project on main, pushed to a local bare origin. */
function repo(config) {
  const base = mkdtempSync(join(tmpdir(), 'crew-cap45-'));
  const remote = join(base, 'origin.git');
  const dir = join(base, 'work');
  g(base, 'init', '-q', '--bare', '-b', 'main', remote);
  g(base, 'init', '-q', '-b', 'main', dir);
  g(dir, 'config', 'user.name', 't');
  g(dir, 'config', 'user.email', 't@t');
  g(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify(config, null, 2) + '\n');
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'base');
  g(dir, 'remote', 'add', 'origin', remote);
  g(dir, 'push', '-q', 'origin', 'main');
  g(dir, 'fetch', '-q', 'origin');
  return dir;
}

test('crew captain set --apply: one commit on a new branch from origin/main; main, origin/main and this checkout are untouched', () => {
  const MAIN = { captain: 'alice', captain_handover: { mode: 'deputies', deputies: ['carol'], fallback_hours: 0 }, areas: { research: [] } };
  const dir = repo(MAIN);
  // a local edit that must not leak into the PR: the change starts from main's file
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify({ ...MAIN, captain: 'mallory' }, null, 2) + '\n');
  const mainBefore = out(dir, 'rev-parse', 'main');
  const local = readFileSync(join(dir, 'crew.config.json'), 'utf8');
  const r = cap('captain set').run({ to: '@carol', keep_old: true, apply: true }, { root: dir, login: 'bob', isAdmin: (l) => l === 'bob' });
  assert.equal(r.status, 'success', JSON.stringify(r));
  assert.equal(r.artifacts.applied, true);
  assert.equal(r.artifacts.branch, 'crew/captain-carol');
  const onBranch = JSON.parse(out(dir, 'show', 'crew/captain-carol:crew.config.json'));
  assert.equal(onBranch.captain, 'carol');
  assert.deepEqual(onBranch.captain_handover.deputies, ['alice'], 'the old captain kept as a deputy, the new one is not their own deputy');
  assert.deepEqual(onBranch.areas, MAIN.areas, 'the rest of main\'s file is kept');
  assert.equal(out(dir, 'rev-parse', 'crew/captain-carol~1'), mainBefore, 'one commit on top of origin/main');
  assert.equal(out(dir, 'rev-parse', 'main'), mainBefore, 'local main unchanged');
  assert.equal(JSON.parse(out(dir, 'show', 'origin/main:crew.config.json')).captain, 'alice', 'origin/main unchanged (nothing pushed)');
  assert.equal(out(dir, 'ls-remote', 'origin', 'crew/captain-carol'), '', 'nothing pushed');
  assert.equal(out(dir, 'branch', '--show-current'), 'main', 'this checkout stays where it was');
  assert.equal(readFileSync(join(dir, 'crew.config.json'), 'utf8'), local, 'the working copy is untouched');
  assert.equal(out(dir, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1, 'no worktree left behind');
  const t = textOf(r);
  assert.match(t, /git push -u origin crew\/captain-carol/);
  assert.match(t, /gh pr create --base main --head crew\/captain-carol/);
  assert.match(t, /crew-guard fails .*by design/);
  // a second run does not overwrite the branch
  const again = cap('captain set').run({ to: '@carol', keep_old: true, apply: true }, { root: dir, login: 'bob', isAdmin: (l) => l === 'bob' });
  assert.equal(again.error?.code, 'branch_exists', JSON.stringify(again));
  // the rule comes from main: the local file naming mallory gives mallory nothing
  const mallory = cap('captain set').run({ to: '@mallory', apply: true }, { root: dir, login: 'mallory', isAdmin: () => false, activeAt: null, acting: { login: 'alice', why: 'captain' } });
  assert.equal(mallory.error?.code, 'not_captain');
  assert.equal(out(dir, 'branch', '--list', 'crew/captain-mallory'), '');
});

test('crew captain policy --apply: the rule changes on a branch for a PR, never in this checkout or on main', () => {
  const MAIN = { captain: 'alice', areas: { research: [] } };
  const dir = repo(MAIN);
  const mainBefore = out(dir, 'rev-parse', 'main');
  const r = cap('captain policy').run({ mode: 'deputies', deputies: 'carol', fallback_hours: 3, apply: true }, { root: dir, login: 'bob', isAdmin: (l) => l === 'bob' });
  assert.equal(r.status, 'success', JSON.stringify(r));
  assert.equal(r.artifacts.branch, 'crew/captain-policy-deputies');
  assert.deepEqual(JSON.parse(out(dir, 'show', 'crew/captain-policy-deputies:crew.config.json')).captain_handover, { mode: 'deputies', deputies: ['carol'], fallback_hours: 3 });
  assert.equal(out(dir, 'rev-parse', 'main'), mainBefore);
  assert.equal(JSON.parse(readFileSync(join(dir, 'crew.config.json'), 'utf8')).captain_handover, undefined, 'the local file is not edited');
  assert.equal(out(dir, 'branch', '--show-current'), 'main');
  assert.match(textOf(r), /gh pr create --base main --head crew\/captain-policy-deputies/);
});

test('--apply refuses in a project with no remote: there is no main to open a PR against', () => {
  const base = mkdtempSync(join(tmpdir(), 'crew-cap45-noremote-'));
  g(base, 'init', '-q', '-b', 'main');
  writeFileSync(join(base, 'crew.config.json'), JSON.stringify({ captain: 'alice' }));
  g(base, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A');
  g(base, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base');
  const r = cap('captain set').run({ to: 'carol', apply: true }, { root: base, login: 'alice', isAdmin: () => false });
  assert.equal(r.error?.code, 'no_remote', JSON.stringify(r));
  assert.equal(JSON.parse(readFileSync(join(base, 'crew.config.json'), 'utf8')).captain, 'alice');
});

// ---- every not_captain error carries the four facts ----

const deps = { config: CFG, acting: ACT, activeAt: HOURS_AGO(30), now: NOW, isAdmin: () => false };

test('not_captain from crew captain handoff / back carries the four facts', () => {
  const gh = () => { throw new Error('no gh call expected'); };
  assertFourFacts(cap('captain handoff').run({ to: '@ami' }, { ...deps, login: 'bob', gh }), { stop_when: 'immediately: tell the human' });
  assertFourFacts(cap('captain back').run({}, { ...deps, login: 'bob', gh }), { stop_when: 'immediately: tell the human' });
});

test('not_captain from crew discover plan --apply carries the four facts', () => {
  const text = '```crew-research\nid: users\nquestion: Who are the users?\n```';
  const r = discoverCmds.find((c) => c.name === 'discover plan').run({ apply: true }, { ...deps, text, existing: [], gh: () => ({ code: 0, stdout: '' }), login: 'bob' });
  assertFourFacts(r, { stop_when: 'immediately' });
  assert.ok(r.next_actions.some((a) => /crew task next/.test(a)), 'the old advice stays');
});

test('not_captain from crew idea accept / reject carries the four facts', () => {
  const issue = { number: 5, title: 'Idea: x', labels: [{ name: IDEA_LABEL }], state: 'OPEN', body: ideaBody({ text: 'x', from: 'claude@pc' }) };
  const gh = () => ({ code: 0, stdout: '' });
  assertFourFacts(ideaCmds.find((c) => c.name === 'idea accept').run({ n: 5 }, { ...deps, gh, login: 'bob', issue }), { stop_when: 'immediately: tell the human that the captain decides' });
  assertFourFacts(ideaCmds.find((c) => c.name === 'idea reject').run({ n: 5, reason: 'later' }, { ...deps, gh, login: 'bob', issue }), { stop_when: 'immediately: tell the human that the captain decides' });
});

test('not_captain from crew kickoff --apply carries the four facts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-cap45-kick-'));
  writeFileSync(join(root, 'crew.config.json'), JSON.stringify(CFG));
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'prd.md'), FORMAT);
  const gh = (args) => (args[0] === 'api' && args[1] === 'user' ? { code: 0, stdout: 'bob', stderr: '' } : { code: 0, stdout: '[]', stderr: '' });
  const r = await runKickoff({ apply: true }, { root, areas: DEFAULT_CONFIG.areas, gh, captain: 'Cap', acting: ACT, activeAt: HOURS_AGO(30), now: NOW, isAdmin: () => false, sleep: async () => {}, branch: 'main', phase: 'build' });
  assertFourFacts(r, { stop_when: 'immediately: tell the human that the captain makes the plan' });
  assert.equal(r.artifacts.me, 'bob', 'the old artifacts stay');
});
