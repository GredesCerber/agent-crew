// Task folders on disk: named after the main project folder (also when claimed from inside another task's folder),
// gathered in one "<project>.worktrees" folder, cleaned up by themselves, and old logs pruned. Real git, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import task, { prepareWorkspace, mainRepoRoot, taskFolder, autoCleanup, planCleanup, AUTO_CLEANUP_HOURS } from '../src/commands/task.js';
import { pruneLogs } from '../src/core/logs.js';

const g = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
function tempRepo() {
  const parent = mkdtempSync(join(tmpdir(), 'crew-wt-'));
  const root = join(parent, 'proj');
  g(parent, 'init', '-q', '-b', 'main', root);
  g(root, 'commit', '-q', '--allow-empty', '-m', 'init');
  return root;
}
// Windows gives the temp folder in short (GREDES~1) and long form: compare real paths
const real = (p) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
const same = (a, b) => real(a).toLowerCase().replace(/\\/g, '/') === real(b).toLowerCase().replace(/\\/g, '/');

test('task folders go into one <project>.worktrees folder, named after the main folder even from inside a task', () => {
  const root = tempRepo();
  const a = prepareWorkspace({ root, id: 13, title: 'evidence' });
  assert.ok(same(a.worktree, join(root, '..', 'proj.worktrees', '13')), a.worktree);
  // the agent stands in task 13's folder and claims task 19: no "proj-wt-13-wt-19"
  assert.ok(same(mainRepoRoot(a.worktree), root));
  const b = prepareWorkspace({ root: a.worktree, id: 19, title: 'classroom' });
  assert.ok(same(b.worktree, taskFolder(root, 19)), b.worktree);
  assert.deepEqual(readdirSync(join(root, '..')).sort(), ['proj', 'proj.worktrees'], 'nothing else next to the project');
  assert.deepEqual(readdirSync(join(root, '..', 'proj.worktrees')).sort(), ['13', '19']);
});

test('a folder an older crew made (<project>-wt-<id>) is still reused for its task', () => {
  const root = tempRepo();
  const old = join(root, '..', 'proj-wt-5');
  g(root, 'worktree', 'add', '-q', '-b', 'crew/5-login', old, 'HEAD');
  writeFileSync(join(old, 'wip.txt'), 'work in progress');
  const again = prepareWorkspace({ root, id: 5, title: 'login' });
  assert.equal(again.reused, true);
  assert.ok(same(again.worktree, old));
  assert.ok(existsSync(join(again.worktree, 'wip.txt')));
});

test('automatic cleanup runs at most every few hours and never stops task next', () => {
  const root = tempRepo();
  let runs = 0;
  const deps = (now) => ({ now, run: () => { runs++; return { artifacts: { removed: ['x'] } }; }, prune: () => ['old.txt'] });
  const t0 = Date.parse('2026-11-25T08:00:00Z');
  assert.deepEqual(autoCleanup(root, deps(t0)), { removed: ['x'], logs_removed: ['old.txt'] });
  assert.equal(autoCleanup(root, deps(t0 + 3600_000)), null, 'an hour later: not yet');
  assert.ok(autoCleanup(root, deps(t0 + AUTO_CLEANUP_HOURS * 3600_000 + 1)));
  assert.equal(runs, 2);
  assert.ok(existsSync(join(root, '.crew', 'last-cleanup')), 'the stamp lives in the main folder');
  assert.equal(autoCleanup(root, { now: t0 + 99 * 3600_000, run: () => { throw new Error('gh down'); }, prune: () => [] }), null, 'an error is swallowed');
});

const cleanup = task.find((c) => c.name === 'task cleanup');
/** A clone of a bare origin with this default branch, and task folders: id -> commit there? push it? */
function clonedRepo(defaultBranch, tasks) {
  const parent = mkdtempSync(join(tmpdir(), 'crew-wt-'));
  const root = join(parent, 'proj');
  g(parent, 'init', '-q', '--bare', '-b', defaultBranch, join(parent, 'origin.git'));
  g(parent, 'init', '-q', '-b', defaultBranch, root);
  writeFileSync(join(root, 'crew.config.json'), '{}');
  writeFileSync(join(root, '.gitignore'), '.crew/\n');
  g(root, 'add', '-A');
  g(root, 'commit', '-q', '-m', 'init');
  g(root, 'remote', 'add', 'origin', join(parent, 'origin.git'));
  assert.equal(g(root, 'push', '-q', 'origin', defaultBranch).status, 0);
  for (const [id, { commit, push }] of Object.entries(tasks)) {
    const { worktree, branch } = prepareWorkspace({ root, id: Number(id), title: 'work' });
    if (commit) g(worktree, 'commit', '-q', '--allow-empty', '-m', `work of ${id}`);
    if (push) assert.equal(g(worktree, 'push', '-q', 'origin', branch).status, 0);
  }
  return root;
}
const run = (root) => cleanup.run({ cwd: root }, { issueState: () => 'CLOSED' }).artifacts;
const hasBranch = (root, id) => g(root, 'rev-parse', '--verify', '--quiet', `refs/heads/crew/${id}-work`).status === 0;

for (const defaultBranch of ['main', 'master']) {
  test(`#283: cleanup keeps commits that are only on this machine, default branch ${defaultBranch}`, () => {
    const root = clonedRepo(defaultBranch, { 1: { commit: true }, 2: { commit: true, push: true }, 3: {}, 4: {} });
    rmSync(taskFolder(root, 4), { recursive: true, force: true }); // deleted by hand: nothing to ask git there
    const r = run(root);
    assert.equal(r.kept.length, 1, JSON.stringify(r));
    assert.match(r.kept[0], /neither in main nor on GitHub/);
    assert.ok(existsSync(taskFolder(root, 1)));
    assert.deepEqual([1, 2, 3, 4].map((id) => hasBranch(root, id)), [true, false, false, false], 'pushed, empty and deleted ones go');
    assert.equal(r.removed.length, 3);
  });
}

test('#283: when git cannot tell, the folder and the branch stay, and the reason says so', () => {
  const root = clonedRepo('main', { 1: { commit: true, push: true } });
  // a folder that lost its link to the repository: git status fails there and prints nothing to stdout
  const link = join(taskFolder(root, 1), '.git');
  rmSync(link); // git for Windows hides it, and Node does not overwrite a hidden file
  writeFileSync(link, 'gitdir: /nowhere\n');
  const r = run(root);
  assert.deepEqual(r.removed, []);
  assert.match(r.kept[0], /git could not tell whether it has uncommitted changes/);
  assert.ok(hasBranch(root, 1));

  const [p] = planCleanup([{ path: '/x', branch: 'crew/5-x', id: 5 }], { issueState: () => 'CLOSED', dirty: () => false, unsaved: () => null });
  assert.equal(p.remove, false);
  assert.match(p.why, /git could not tell whether its commits are in main or on GitHub/);
});

const put = (dir, files) => { for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), text); } };
const whyKept = (root, r, id) => r.kept.find((k) => same(k.split(' — ')[0], taskFolder(root, id)));

test('#287: a folder with git-ignored files of its own stays and they are named; what a tool makes again does not keep it', () => {
  const root = clonedRepo('main', { 1: {}, 2: {}, 3: {} });
  // per clone, so the ignore list itself is no change of the tree; the first section is the one crew writes
  put(root, { '.git/info/exclude': '# crew: local files\n.mcp.json\n.claude/skills/\n\n.env\n*.db\nnode_modules/\ndist/\n*.log\n.claude/settings.local.json\n', '.env': 'A=1\n', '.mcp.json': '{"main":1}' });
  const usual = { '.env': 'A=1\n', '.mcp.json': '{}', '.claude/skills/x/SKILL.md': 'x', '.claude/settings.local.json': '{}', 'node_modules/a/index.js': '', 'web/node_modules/b/data.db': '', 'web/dist/app.js': '', 'dev.log': '', '.crew/agent': 'x' };
  put(taskFolder(root, 1), usual);
  put(taskFolder(root, 2), { ...usual, '.env': 'A=2\n', 'данные/app.db': 'rows' });
  put(taskFolder(root, 3), Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`${i}.db`, 'rows'])));
  const r = run(root);
  assert.deepEqual([1, 2, 3].map((id) => existsSync(taskFolder(root, id))), [false, true, true], JSON.stringify(r));
  const why = (id) => whyKept(root, r, id);
  assert.match(why(2), /git-ignored files that would be lost with it: \.env, данные\/app\.db;/);
  assert.match(why(3), /4\.db \(\+2 more\)/);
  assert.equal(readFileSync(join(taskFolder(root, 2), '.env'), 'utf8'), 'A=2\n');
  assert.ok(hasBranch(root, 2) && !hasBranch(root, 1));
  // saved and deleted there: the next cleanup removes the folder
  rmSync(join(taskFolder(root, 2), '.env'));
  rmSync(join(taskFolder(root, 2), 'данные'), { recursive: true });
  assert.equal(run(root).removed.length, 1);

  const [p] = planCleanup([{ path: '/x', branch: 'crew/5-x', id: 5 }], { issueState: () => 'CLOSED', dirty: () => false, unsaved: () => false, ignored: () => null });
  assert.equal(p.remove, false, 'git could not tell');
});

test('#287: with status.showUntrackedFiles=no the folders of closed tasks still go, except one with new files', () => {
  const root = clonedRepo('main', { 1: {}, 2: {} });
  g(root, 'config', 'status.showUntrackedFiles', 'no');
  put(taskFolder(root, 2), { 'notes.txt': 'never added' });
  const r = run(root);
  assert.deepEqual([1, 2].map((id) => existsSync(taskFolder(root, id))), [false, true], JSON.stringify(r));
  assert.match(whyKept(root, r, 2), /has uncommitted changes/);
});

test('#287: an agent folder ignored as a whole: the configs crew copied there do not keep the task folder, other files do', () => {
  const root = clonedRepo('main', { 1: {}, 2: {} });
  put(root, { '.git/info/exclude': '# crew: local files\n.codex/config.toml\n.agents/skills/\n\n.codex/\n.agents/\n' });
  const usual = { '.codex/config.toml': 'x', '.agents/skills/a/SKILL.md': 'x' };
  put(taskFolder(root, 1), usual);
  put(taskFolder(root, 2), { ...usual, '.agents/notes/plan.md': 'mine' });
  const r = run(root);
  assert.deepEqual([1, 2].map((id) => existsSync(taskFolder(root, id))), [false, true], JSON.stringify(r));
  assert.match(whyKept(root, r, 2), /lost with it: \.agents\/notes\/plan\.md;/);
});

test('#287: a .env file or a database inside build output keeps the folder', () => {
  const kept = { 1: ['bin/', 'bin/Debug/app.db'], 2: ['build/', 'build/.env.local'], 3: ['target/', 'api/target/data/x.sqlite3'], 4: ['*.db', 'out/x.db'], 5: ['vendor/', 'vendor/a/x.db-wal'] };
  const gone = { 6: ['vendor/', 'vendor/a/.env.example'], 7: ['build/', 'build/node_modules/a/x.db'], 8: ['dist/', 'dist/app.js'], 9: ['node_modules/', 'node_modules/a/.env'] };
  const all = { ...kept, ...gone };
  const root = clonedRepo('main', Object.fromEntries(Object.keys(all).map((id) => [id, {}])));
  put(root, { '.git/info/exclude': [...new Set(Object.values(all).map(([rule]) => rule))].join('\n') });
  for (const [id, [, file]] of Object.entries(all)) put(taskFolder(root, id), { [file]: 'x' });
  const r = run(root);
  for (const [id, [, file]] of Object.entries(kept)) assert.ok(whyKept(root, r, id)?.includes(`lost with it: ${file};`), `${file}: ${JSON.stringify(r.kept)}`);
  for (const [id, [, file]] of Object.entries(gone)) assert.equal(existsSync(taskFolder(root, id)), false, file);
});

test('#287: the automatic cleanup says which folders of closed tasks stay, and crew task next passes it on', () => {
  const root = tempRepo();
  const stays = '/p.worktrees/2 — has git-ignored files that would be lost with it: .env';
  const kept = [stays, '/p.worktrees/3 — task #3 is still open', '/p.worktrees/4 — this is the current folder'];
  assert.deepEqual(autoCleanup(root, { now: 1e12, run: () => ({ artifacts: { removed: [], kept } }), prune: () => [] }).kept, [stays]);
  const next = task.find((c) => c.name === 'task next');
  const picked = (seen) => next.once.call({ pick: (_o, _d, s) => { Object.assign(s, seen); return { status: 'success', next_actions: ['x'], artifacts: {} }; } });
  assert.deepEqual(picked({}).next_actions, ['x']);
  assert.match(picked({ kept: [stays, stays] }).next_actions[1], /stays: \/p\.worktrees\/2 — has git-ignored files.*\(\+1 more/);
});

test('old logs are pruned: the newest are kept, older ones only while recent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-logs-'));
  const now = Date.parse('2026-11-25T08:00:00Z');
  for (let i = 0; i < 6; i++) {
    const f = join(dir, `check-${i}.txt`);
    writeFileSync(f, 'log');
    const t = new Date(now - i * 10 * 86_400_000); // 0, 10, 20, ... days old
    utimesSync(f, t, t);
  }
  writeFileSync(join(dir, 'notes.md'), 'not a log');
  assert.deepEqual(pruneLogs(dir, { keep: 2, days: 14, now }).sort(), ['check-2.txt', 'check-3.txt', 'check-4.txt', 'check-5.txt']);
  assert.deepEqual(readdirSync(dir).sort(), ['check-0.txt', 'check-1.txt', 'notes.md']);
  assert.deepEqual(pruneLogs(join(dir, 'missing')), []);
  mkdirSync(join(dir, 'sub'));
  assert.deepEqual(pruneLogs(dir, { keep: 0, days: 0, now: now + 1 }).sort(), ['check-0.txt', 'check-1.txt']);
});

test('worktreesRoot: next to the project by default; CREW_WORKTREES or worktrees.dir move it to <dir>/<project>', async () => {
  const { worktreesRoot, taskFolder } = await import('../src/commands/task.js');
  const { join, resolve } = await import('node:path');
  const main = resolve('/work/Проекты/app');
  assert.equal(worktreesRoot(main, { env: {} }), join(resolve('/work/Проекты'), 'app.worktrees'));
  assert.equal(taskFolder(main, 7, { env: { CREW_WORKTREES: resolve('/crew') } }), join(resolve('/crew'), 'app', '7'));
  assert.equal(taskFolder(main, 7, { env: {}, config: { worktrees: { dir: resolve('/short') } } }), join(resolve('/short'), 'app', '7'));
  // the machine wins over the project
  assert.equal(worktreesRoot(main, { env: { CREW_WORKTREES: resolve('/crew') }, config: { worktrees: { dir: resolve('/short') } } }), join(resolve('/crew'), 'app'));
});

test('worktreeAddError: "Filename too long" says how to get a short path, never --no_worktree as the way out', async () => {
  const { worktreeAddError } = await import('../src/commands/task.js');
  const e = worktreeAddError('C:\\long\\path\\7', { code: 128, stderr: 'error: unable to create file web/node_modules/x: Filename too long' });
  assert.equal(e.code, 'worktree_failed');
  assert.match(e.recovery.cause_hint, /too long for Windows/);
  assert.match(e.recovery.retry, /CREW_WORKTREES/);
  assert.match(e.recovery.retry, /Do not fall back to --no_worktree/);
  const other = worktreeAddError('/x/7', { code: 128, stderr: 'fatal: invalid reference: main' });
  assert.match(other.recovery.cause_hint, /invalid reference/);
});
