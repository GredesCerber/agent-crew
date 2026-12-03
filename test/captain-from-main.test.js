// #44: who is captain and who may act as captain (captain, captain_handover) come from main's crew.config.json,
// never from this checkout. A stale clone must not disagree with main, and a local edit must not grant powers.
// git is stubbed for the commands; the resolver is also run against real throwaway repos with a local bare "origin".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import captainCmds, * as captainModule from '../src/commands/captain.js';
const resolveCaptainRule = (...a) => captainModule.resolveCaptainRule(...a);
import discoverCmds from '../src/commands/discover.js';
import ideaCmds from '../src/commands/idea.js';
import digest from '../src/commands/digest.js';
import { runKickoff } from '../src/commands/kickoff.js';
import { actingCaptain } from '../src/core/captain.js';
import { IDEA_LABEL, ideaBody } from '../src/core/ideas.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { allLabels } from '../src/commands/labels.js';
import { approvalComment, prdRevision, PRD_APPROVAL_LABEL } from '../src/core/prd.js';

const ROOT = join(import.meta.dirname, '..');
const FORMAT = readFileSync(join(ROOT, 'skills', 'crew-kickoff', 'task-format.md'), 'utf8');
const NOW = Date.parse('2026-12-03T12:00:00Z');
const HOURS_AGO = (h) => new Date(NOW - h * 3_600_000).toISOString();

// The local file lists bob as a deputy who takes over after 1 h of captain silence; main has no such rule.
const EDITED_LOCAL = { captain: 'alice', captain_handover: { mode: 'deputies', deputies: ['bob'], fallback_hours: 1 }, areas: { research: [] } };
const MAIN = { captain: 'alice', areas: { research: [] } };

/** git stub: a remote named origin (or none), and origin/main's crew.config.json (or an unreadable origin/main). */
function fakeGit(mainConfig, { remote = true, readable = true } = {}) {
  const calls = [];
  const g = (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'remote') return { code: 0, stdout: remote ? 'origin' : '', stderr: '' };
    if (args[0] === 'fetch') return readable ? { code: 0, stdout: '', stderr: '' } : { code: 128, stdout: '', stderr: 'fatal: unable to access the remote' };
    if (args[0] === 'show' && args[1] === 'origin/main:crew.config.json') {
      return readable ? { code: 0, stdout: JSON.stringify(mainConfig), stderr: '' } : { code: 128, stdout: '', stderr: "fatal: invalid object name 'origin/main'" };
    }
    return { code: 1, stdout: '', stderr: `unexpected git ${args.join(' ')}` };
  };
  g.calls = calls;
  return g;
}

/** The acting captain as the real rule computes it, with the captain quiet for 2 h and no handover comments. */
const quietCaptain = (config) => actingCaptain({ config, comments: [], captainActiveAt: HOURS_AGO(2), now: NOW });

const RESEARCH = '```crew-research\nid: users\nquestion: Who are the users?\n```';
const research = (login, config, git, extra = {}) => {
  const calls = [];
  const gh = (args) => (calls.push(args), { code: 0, stdout: `https://github.com/o/r/issues/${10 + calls.length}` });
  const r = discoverCmds.find((c) => c.name === 'discover plan').run({ apply: true }, { config, text: RESEARCH, existing: [], gh, login, git, loadActing: quietCaptain, ...extra });
  return { r, calls };
};

function project(config, prdText) {
  const root = mkdtempSync(join(tmpdir(), 'crew-cap44-'));
  writeFileSync(join(root, 'crew.config.json'), JSON.stringify(config));
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'prd.md'), prdText);
  return root;
}

/** kickoff with a fake gh: logged in as `me`, the approvals issue holds `approver`'s marker for the current revision. */
async function kickoff({ me, approver = me, local = EDITED_LOCAL, git, apply = true }) {
  const root = project(local, FORMAT);
  const rev = prdRevision(FORMAT);
  const creates = [];
  const gh = (args) => {
    if (args[0] === 'api' && args[1] === 'user') return { code: 0, stdout: me, stderr: '' };
    if (args[0] === 'issue' && args[1] === 'list' && args.includes(PRD_APPROVAL_LABEL)) {
      return { code: 0, stdout: JSON.stringify([{ number: 50, comments: [{ body: approvalComment({ rev, login: approver }), author: { login: approver }, authorAssociation: 'MEMBER' }] }]), stderr: '' };
    }
    if (args[0] === 'label' && args[1] === 'list') return { code: 0, stdout: JSON.stringify(allLabels(DEFAULT_CONFIG).map((l) => ({ name: l.name }))), stderr: '' };
    if (args[0] === 'issue' && args[1] === 'list') return { code: 0, stdout: '[]', stderr: '' };
    if (args[0] === 'api') return { code: 0, stdout: '', stderr: '' };
    if (args[0] === 'issue' && args[1] === 'create') { creates.push(args); return { code: 0, stdout: `https://github.com/o/r/issues/${creates.length}`, stderr: '' }; }
    return { code: 1, stdout: '', stderr: `unexpected gh ${args.join(' ')}` };
  };
  const r = await runKickoff({ apply }, { root, areas: DEFAULT_CONFIG.areas, gh, git, loadActing: quietCaptain, sleep: async () => {}, branch: 'main', phase: 'build' });
  return { r, creates };
}

const ideaIssue = { number: 5, title: 'Idea: dark mode', labels: [{ name: IDEA_LABEL }], state: 'OPEN', body: ideaBody({ text: 'Dark mode', from: 'claude@pc' }) };
const accept = (login, config, git) => ideaCmds.find((c) => c.name === 'idea accept').run({ n: 5 }, { config, git, loadActing: quietCaptain, login, issue: ideaIssue, gh: () => ({ code: 0, stdout: '' }) });
const cap = (name) => captainCmds.find((c) => c.name === name);

test('(1) only the local file makes bob a deputy with a 1 h fallback: no captain powers, his approval does not count', async () => {
  // control: were the rule on main, bob would act as captain by the automatic fallback
  assert.notEqual(research('bob', EDITED_LOCAL, fakeGit(EDITED_LOCAL)).r.error?.code, 'not_captain', 'control: main\'s own fallback rule does let bob plan');
  // the edit exists only in this checkout
  const git = fakeGit(MAIN);
  const plan = research('bob', EDITED_LOCAL, git);
  assert.equal(plan.r.error?.code, 'not_captain', 'discover plan --apply');
  assert.equal(plan.calls.length, 0, 'no research task was created');
  assert.ok(git.calls.includes('show origin/main:crew.config.json'), 'the rule was read from origin/main');

  const k = await kickoff({ me: 'bob', git: fakeGit(MAIN) });
  assert.equal(k.r.error?.code, 'not_captain', 'kickoff --apply');
  assert.equal(k.creates.length, 0);
  const control = await kickoff({ me: 'bob', git: fakeGit(EDITED_LOCAL) });
  assert.notEqual(control.r.error?.code, 'not_captain', 'control: with the rule on main, bob passes the captain check');

  // the PRD approval check: bob's marker is not counted (dry-run shows the approval state)
  const dry = await kickoff({ me: 'alice', approver: 'bob', git: fakeGit(MAIN), apply: false });
  assert.equal(dry.r.artifacts.approved, false, 'bob\'s approval marker does not count');
  const dryControl = await kickoff({ me: 'alice', approver: 'bob', git: fakeGit(EDITED_LOCAL), apply: false });
  assert.equal(dryControl.r.artifacts.approved, true, 'control: with the rule on main, the acting deputy\'s approval counts');
  const asAlice = await kickoff({ me: 'alice', approver: 'bob', git: fakeGit(MAIN) });
  assert.equal(asAlice.r.error?.code, 'plan_not_approved', 'the captain cannot use bob\'s approval either');

  assert.equal(accept('bob', EDITED_LOCAL, fakeGit(MAIN)).error?.code, 'not_captain', 'idea accept');
});

test('(2) a stale local captain_handover does not change who is acting', async () => {
  const stale = { captain: 'alice', captain_handover: { mode: 'off' }, areas: { research: [] } };
  const main = { captain: 'alice', captain_handover: { mode: 'deputies', deputies: ['bob'], fallback_hours: 1 }, areas: { research: [] } };
  const s = cap('captain').run({}, { config: stale, git: fakeGit(main), loadActing: quietCaptain });
  assert.equal(s.artifacts.acting.login, 'bob', 'main says bob acts by fallback; the stale clone agrees');
  assert.equal(s.artifacts.acting.why, 'fallback');
  assert.equal(s.artifacts.source, 'main');
  // bob, acting on main, is not refused from a stale clone; alice keeps her powers
  assert.notEqual(research('bob', stale, fakeGit(main)).r.error?.code, 'not_captain');
  assert.notEqual(research('alice', stale, fakeGit(main)).r.error?.code, 'not_captain');
  const k = await kickoff({ me: 'bob', local: stale, git: fakeGit(main) });
  assert.notEqual(k.r.error?.code, 'not_captain');
  assert.notEqual(k.r.status, 'error', JSON.stringify(k.r.error));
  assert.ok(k.creates.length > 0, 'the acting deputy created the tasks');
});

test('(3) crew captain says which fields of the local rule differ from main', () => {
  const s = cap('captain').run({}, { config: EDITED_LOCAL, git: fakeGit(MAIN), loadActing: quietCaptain });
  assert.equal(s.artifacts.acting.login, 'alice', 'main has no handover: the captain acts');
  assert.deepEqual(s.artifacts.differs, ['captain_handover']);
  assert.equal(s.status, 'warning');
  assert.ok(s.next_actions.some((a) => /captain_handover/.test(a) && /main/.test(a)), JSON.stringify(s.next_actions));
  const other = cap('captain').run({}, { config: { ...MAIN, captain: 'mallory' }, git: fakeGit(MAIN), loadActing: quietCaptain });
  assert.equal(other.artifacts.captain, 'alice', 'the captain is main\'s');
  assert.deepEqual(other.artifacts.differs, ['captain']);
  const same = cap('captain').run({}, { config: MAIN, git: fakeGit(MAIN), loadActing: quietCaptain });
  assert.deepEqual(same.artifacts.differs, []);
  assert.equal(same.status, 'success');
});

test('(4) no origin remote, and solo mode: the local rule is the rule', async () => {
  // no remote: a fresh crew init before the repo is published
  const none = fakeGit(null, { remote: false });
  const rule = resolveCaptainRule('.', EDITED_LOCAL, { git: none });
  assert.equal(rule.source, 'local');
  assert.equal(rule.verified, true);
  assert.ok(!none.calls.some((c) => c.startsWith('fetch')), 'nothing to fetch');
  assert.notEqual(research('alice', EDITED_LOCAL, fakeGit(null, { remote: false })).r.error?.code, 'not_captain');
  assert.equal(research('alice', EDITED_LOCAL, fakeGit(null, { remote: false })).r.status, 'success');
  const s = cap('captain').run({}, { config: EDITED_LOCAL, git: fakeGit(null, { remote: false }), loadActing: quietCaptain });
  assert.equal(s.status, 'success');
  assert.equal(s.artifacts.source, 'local');
  // solo: one person, one agent; main is not readable yet (nothing pushed)
  const solo = { captain: 'alice', solo: true, areas: { research: [] } };
  const unreadable = fakeGit(null, { readable: false });
  assert.equal(resolveCaptainRule('.', solo, { git: unreadable }).verified, true);
  assert.equal(research('alice', solo, fakeGit(null, { readable: false })).r.status, 'success');
  assert.equal(cap('captain policy').run({ mode: 'off' }, { config: solo, login: 'alice', git: fakeGit(null, { readable: false }) }).status, 'success');
});

test('(5) a remote but no readable origin/main: captain-only commands refuse, read-only views say unverified', async () => {
  const git = () => fakeGit(null, { readable: false });
  const refused = (r, what) => {
    assert.equal(r.error?.code, 'captain_rule_unverified', `${what}: ${JSON.stringify(r.error ?? r.summary)}`);
    assert.match(r.error.cause_hint, /origin\/main/);
    assert.match(r.error.retry, /git fetch origin/);
    assert.ok(r.error.stop_when);
  };
  // even the captain named in the local file is refused: the local file is not the rule
  refused(research('alice', MAIN, git()).r, 'discover plan --apply');
  refused((await kickoff({ me: 'alice', local: MAIN, git: git() })).r, 'kickoff --apply');
  refused(accept('alice', MAIN, git()), 'idea accept');
  refused(ideaCmds.find((c) => c.name === 'idea reject').run({ n: 5, reason: 'no' }, { config: MAIN, git: git(), loadActing: quietCaptain, login: 'alice', issue: ideaIssue, gh: () => ({ code: 0, stdout: '' }) }), 'idea reject');
  const handover = { ...MAIN, captain_handover: { mode: 'deputies', deputies: ['bob'] } };
  refused(cap('captain handoff').run({ to: '@bob' }, { config: handover, login: 'alice', git: git(), issue: null, gh: () => ({ code: 0, stdout: '' }) }), 'captain handoff');
  refused(cap('captain back').run({}, { config: handover, login: 'alice', git: git(), issue: { number: 1 }, gh: () => ({ code: 0, stdout: '' }) }), 'captain back');
  refused(cap('captain policy').run({ mode: 'off' }, { config: handover, login: 'alice', git: git() }), 'captain policy');
  // read-only: the local value, marked as unverified
  const s = cap('captain').run({}, { config: EDITED_LOCAL, git: git(), loadActing: quietCaptain });
  assert.equal(s.status, 'warning');
  assert.equal(s.artifacts.source, 'local');
  assert.equal(s.artifacts.verified, false);
  assert.match(s.summary, /unverified/);
  const d = digest.run({}, { config: MAIN, git: git(), data: { issues: [], prs: [], questions: [], team: null, acting: null }, now: NOW });
  assert.match(d.artifacts.markdown, /\*\*Captain:\*\* @​alice.*unverified/);
});

// The resolver against real git: a throwaway repo, and a local bare "origin" for main.
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });
function repo({ origin = true, mainConfig = MAIN } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'crew-cap44git-'));
  const dir = join(base, 'work');
  g(base, 'init', '-q', '-b', 'main', dir);
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify(mainConfig));
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'base');
  if (origin) {
    const remote = join(base, 'origin.git');
    g(base, 'init', '-q', '--bare', '-b', 'main', remote);
    g(dir, 'remote', 'add', 'origin', remote);
    g(dir, 'push', '-q', 'origin', 'main');
  }
  return { base, dir };
}

test('resolveCaptainRule with real git: main wins over a local edit; no remote is local; a broken remote is unverified', () => {
  const { dir, base } = repo();
  writeFileSync(join(dir, 'crew.config.json'), JSON.stringify(EDITED_LOCAL));
  const fromMain = resolveCaptainRule(dir, EDITED_LOCAL);
  assert.equal(fromMain.source, 'main');
  assert.equal(fromMain.verified, true);
  assert.equal(fromMain.captain, 'alice');
  assert.equal(fromMain.captain_handover, undefined, 'main has no handover rule');
  assert.deepEqual(fromMain.differs, ['captain_handover']);

  const local = repo({ origin: false });
  const noRemote = resolveCaptainRule(local.dir, EDITED_LOCAL);
  assert.equal(noRemote.source, 'local');
  assert.equal(noRemote.verified, true);
  assert.deepEqual(noRemote.captain_handover, EDITED_LOCAL.captain_handover);

  // a remote that cannot be read and no origin/main ref
  const broken = repo({ origin: false });
  g(broken.dir, 'remote', 'add', 'origin', join(base, 'missing.git'));
  const unverified = resolveCaptainRule(broken.dir, EDITED_LOCAL);
  assert.equal(unverified.source, 'local');
  assert.equal(unverified.verified, false);
});
