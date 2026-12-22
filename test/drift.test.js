// Operator warnings (#29): a raw git/gh mutation that goes around the crew workflow is classified by a pure,
// host-neutral function, shown once per session and branch, and delivered to the person at the keyboard by a Claude
// Code hook that never blocks. Real git in temp folders and a fake crew on PATH; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { classifyCommand, simpleCommands, fromPowerShell, effectiveDir, formatDrift, driftKey, alreadyShown, MAX_SEEN } from '../src/core/drift.js';
import drift from '../src/commands/drift.js';
import claude, { CLOUD_SETUP, DRIFT_HOOK } from '../adapters/claude/adapter.js';
import codex from '../adapters/codex/adapter.js';
import antigravity from '../adapters/antigravity/adapter.js';
import adapters, { frontmatter } from '../src/commands/adapters.js';
import { staleGenerated } from '../src/commands/upgrade.js';
import { findCommand, agentCommands } from '../src/core/registry.js';
import { issueFromBranch } from '../src/commands/pr.js';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'crew.js');
const TASK = 'crew/12-login';
const OWN = 'feat/own-idea';

// ---------------------------------------------------------------- classification

// [command, current branch, rule, level, observed]
const POSITIVE = [
  ['git commit -m "feat: login"', TASK, 'raw_commit', 'warning', 'git commit'],
  ['git add -A && git commit -m "wip"', TASK, 'raw_commit', 'warning', 'git commit'],
  ['git -c user.name=x -c user.email=y@example.com commit --amend --no-edit', TASK, 'raw_commit', 'warning', 'git commit'],
  ['/usr/bin/git commit -m x', TASK, 'raw_commit', 'warning', 'git commit'],
  ['"C:/Program Files/Git/cmd/git.exe" commit -m "line one\nline \'two\'"', TASK, 'raw_commit', 'warning', 'git commit'],
  ['if git diff --quiet; then echo clean; else git commit -m x; fi', TASK, 'raw_commit', 'warning', 'git commit'],
  ['git commit -m "fix"', 'main', 'raw_commit', 'warning', 'git commit'],
  ['git commit -am "x"', OWN, 'raw_commit', 'warning', 'git commit'],
  ['GIT_AUTHOR_NAME=bot git commit -m x', 'main', 'raw_commit', 'warning', 'git commit'],
  ['git push', 'main', 'raw_push', 'warning', 'git push'],
  ['git push origin main', TASK, 'raw_push', 'warning', 'git push'],
  ['git push origin HEAD:main', TASK, 'raw_push', 'warning', 'git push'],
  ['git push -u origin crew/12-login:refs/heads/main 2>&1 | tail -3', TASK, 'raw_push', 'warning', 'git push'],
  ['git push --force-with-lease origin +main', OWN, 'raw_push', 'warning', 'git push'],
  ['git push', OWN, 'raw_push', 'notice', 'git push'],
  ['git push origin HEAD', OWN, 'raw_push', 'notice', 'git push'],
  [`git push -u origin ${OWN}`, OWN, 'raw_push', 'notice', 'git push'],
  ['gh pr create --title "x" --body "y"', TASK, 'raw_pr_create', 'warning', 'gh pr create'],
  ['gh pr create --fill', OWN, 'raw_pr_create', 'warning', 'gh pr create'],
  ['gh pr merge 7 --admin --merge', 'main', 'admin_merge', 'warning', 'gh pr merge --admin'],
  ['gh pr merge 7 --merge --delete-branch --admin', TASK, 'admin_merge', 'warning', 'gh pr merge --admin'],
];

test('classification: raw commits, pushes to main or of a non-task branch, gh pr create and gh pr merge --admin', () => {
  for (const [command, branch, rule, level, observed] of POSITIVE) {
    const f = classifyCommand(command, { branch });
    assert.ok(f, `${command} on ${branch}`);
    assert.deepEqual([f.rule, f.level, f.observed, f.branch], [rule, level, observed, branch], `${command} on ${branch}`);
    assert.deepEqual(Object.keys(f).sort(), ['branch', 'consequence', 'level', 'next', 'observed', 'rule']);
    assert.ok(f.consequence.length > 20 && f.next.length > 20, 'says why it matters and what to do next');
  }
  // the text differs with the situation: inside a task the next step is crew commit, outside it is taking a task
  assert.match(classifyCommand('git commit -m x', { branch: TASK }).next, /crew commit/);
  assert.match(classifyCommand('git commit -m x', { branch: 'main' }).next, /crew task claim/);
  assert.match(classifyCommand('gh pr create --fill', { branch: TASK }).next, /crew pr open/);
});

test('one command line, several findings: the most serious one is reported', () => {
  assert.equal(classifyCommand(`git push -u origin ${OWN} && gh pr create --fill`, { branch: OWN }).rule, 'raw_pr_create');
  assert.equal(classifyCommand('git commit -m x && git push origin main', { branch: TASK }).rule, 'raw_commit');
  // the usual way around crew, in one line: the branch is the one the line ends on
  const line = 'git checkout -b fix/quick && git add -A && git commit -m x && git push -u origin fix/quick && gh pr create --fill';
  assert.deepEqual([classifyCommand(line, { branch: 'fix/quick' }).level, classifyCommand(line, { branch: 'fix/quick' }).rule], ['warning', 'raw_commit']);
});

// read-only commands, crew itself, unrelated commands, text that only mentions git: silent on every branch
const NEGATIVE = [
  'git status', 'git status --short && git log --oneline -5', 'git diff HEAD~1', 'git log --grep "git commit"', 'git show HEAD',
  'git fetch origin', 'git add -A', 'git mv a b', 'git branch --show-current', 'git merge origin/main', 'git stash list',
  'git stash push -m "wip"', 'git config alias.ci commit', 'git log --oneline | grep commit', 'git submodule foreach git status',
  'git tag -a v1 -m "git push origin main"', 'docker push registry/app', 'npm run push', 'gh pr merge 7 --auto --merge --delete-branch',
  'git --no-pager log -3', 'git commit --dry-run', 'git commit --help', 'git push --dry-run origin main', 'git push -n',
  'git push --tags', 'git push origin v1.2.3', 'git push origin tag v1.2.3', 'git push origin --delete old-branch',
  'gh pr view 5', 'gh pr list', 'gh pr diff 5', 'gh pr checks 5', 'gh issue view 29 -R acme/shop', 'gh pr create --web',
  'gh pr create --help', 'gh pr merge --help', 'gh api repos/acme/shop/pulls',
  // merging what crew task next hands out (kind: merge) is the documented flow
  'gh pr merge 7 --merge --delete-branch', 'gh pr merge 7 --merge --delete-branch --match-head-commit 0123abc',
  'crew commit -m "fix: git push to main was failing"', 'crew pr open', 'crew task next', 'crew.cmd commit -m "git commit"',
  'node bin/crew.js commit -m "gh pr merge --admin"', 'crew check && crew commit -m "feat: x" && crew pr open',
  'npm test', 'ls -la', 'echo "git commit -m x"', "echo 'git push origin main'", 'grep -rn "gh pr merge --admin" docs/',
  'printf "%s\\n" "git push origin main; gh pr create"', '# git push origin main', 'echo done # then git commit -m x',
  'cat <<EOF\ngit push origin main\ngh pr merge 3 --admin\nEOF',
  "cat > notes.md <<'EOF'\ngit commit -m x\nEOF\nls",
  "crew commit -m \"$(cat <<'EOF'\nfix: don't (ever\ngit push origin main\nsay \"hi\"; gh pr create --fill\nEOF\n)\"",
  '',
];
// the normal workflow on a task branch: crew-guard's own retry says "crew commit, git push"
const TASK_OK = ['git push', 'git push origin HEAD', `git push -u origin ${TASK}`, `git push origin ${TASK}:${TASK}`];

test('read-only commands, crew itself, quoted text and the normal workflow are never reported', () => {
  for (const branch of [TASK, 'main', OWN]) {
    for (const command of NEGATIVE) assert.equal(classifyCommand(command, { branch }), null, `${JSON.stringify(command)} on ${branch}`);
  }
  for (const command of TASK_OK) assert.equal(classifyCommand(command, { branch: TASK }), null, command);
  // not a string, no context: still an answer, never a throw
  for (const bad of [undefined, null, 42, {}]) assert.equal(classifyCommand(bad, { branch: 'main' }), null);
  assert.equal(classifyCommand('git status'), null);
});

test('documented exceptions: the first commit of a project, the branch crew upgrade makes', () => {
  // README: crew init, then "git add -A && git commit -m 'chore: crew init'"
  assert.equal(classifyCommand('git add -A && git commit -m "chore: crew init"', { branch: 'main', firstCommit: true }), null);
  assert.ok(classifyCommand('git commit -m "chore: more"', { branch: 'main', firstCommit: false }));
  // HEAD carries crew commit's Agent trailer: the raw git commit left nothing behind (nothing to commit)
  assert.equal(classifyCommand('git commit -m x || true', { branch: TASK, headHasTrailer: true }), null);
  assert.equal(classifyCommand('git commit -m x || true', { branch: 'main', headHasTrailer: true }), null);
  // crew upgrade's own retry lines: git push -u origin crew/upgrade-<version>, open the PR by hand
  const up = 'crew/upgrade-0.16.0';
  assert.equal(classifyCommand(`git push -u origin ${up}`, { branch: up }), null);
  assert.equal(classifyCommand('gh pr create --base main --title "chore: upgrade"', { branch: up }), null);
  // a task branch here is what crew pr open accepts as one
  for (const b of [TASK, 'hk/3-x', up, 'main', OWN, 'crew/12', 'crew/x-1']) {
    assert.equal(classifyCommand('git push', { branch: b }) === null, Boolean(issueFromBranch(b)) || b === up, b);
  }
});

test('high confidence only: an unknown branch, another directory or another repo is not guessed', () => {
  // no branch known (detached HEAD): only what the command itself names is reported
  assert.equal(classifyCommand('git commit -m x', { branch: null }), null);
  assert.equal(classifyCommand('git push', { branch: null }), null);
  assert.equal(classifyCommand('gh pr create --fill', { branch: null }), null);
  assert.equal(classifyCommand('git push origin main', { branch: null }).rule, 'raw_push');
  assert.equal(classifyCommand('gh pr merge 3 --admin', { branch: null }).rule, 'admin_merge');
  // the branch changed after the action, in the same line: where the commit landed is not known
  assert.equal(classifyCommand('git commit -m x && git checkout main', { branch: 'main' }), null);
  assert.equal(classifyCommand('git push && git switch -', { branch: 'main' }), null);
  // the command ran somewhere else: a plain context describes the hook's directory only
  for (const c of ['cd /srv/other && git commit -m x', 'git -C ../other commit -m x', 'pushd /tmp/x; git push origin main', 'gh pr create --fill -R acme/shop',
    'gh pr merge 3 --admin --repo acme/shop', 'GIT_DIR=/x/.git git commit -m x', 'git --git-dir=/x/.git commit -m x', 'cd "$WORK" && git commit -m x']) {
    assert.equal(classifyCommand(c, { branch: 'main' }), null, c);
  }
  // a caller that can look into directories is asked about the one the command names, and never about an unknown one
  const asked = [];
  const at = (where) => { asked.push(where); return { branch: 'main' }; };
  assert.equal(classifyCommand('cd /srv/other && git commit -m x', at).rule, 'raw_commit');
  assert.equal(classifyCommand('git -C ../other commit -m x', at).rule, 'raw_commit');
  assert.equal(classifyCommand('git commit -m x', at).rule, 'raw_commit');
  assert.deepEqual(asked, ['/srv/other', '../other', undefined]);
  for (const c of ['cd "$WORK" && git commit -m x', 'cd ~/proj && git commit -m x', 'cd - && git commit -m x', 'cd /a && cd b && git commit -m x', 'gh pr create -R acme/shop']) {
    assert.equal(classifyCommand(c, () => { throw new Error(`asked about ${c}`); }), null, c);
  }
  // what crew never sees as a command of its own is not reported (documented limit)
  for (const c of ['bash -c "git commit -m x"', 'x=$(git commit -m y)', 'echo x | xargs git commit -m', 'eval "git push origin main"']) {
    assert.equal(classifyCommand(c, { branch: 'main' }), null, c);
  }
});

test('simpleCommands: quotes, substitutions, heredoc bodies, comments and redirections are not commands', () => {
  assert.deepEqual(simpleCommands('git status && npm test | tail -5; echo "a; b" \'c && d\''), [['git', 'status'], ['npm', 'test'], ['tail', '-5'], ['echo', 'a; b', 'c && d']]);
  assert.deepEqual(simpleCommands('git push origin main 2>&1 >/dev/null'), [['git', 'push', 'origin', 'main']]);
  assert.deepEqual(simpleCommands('cat <<EOF > out.txt\ngit push origin main\nEOF\nls'), [['cat'], ['ls']]);
  assert.deepEqual(simpleCommands("cat <<-'END'\n\tgit commit\n\tEND\npwd"), [['cat'], ['pwd']]);
  assert.deepEqual(simpleCommands('ls # git push\n# git commit\npwd'), [['ls'], ['pwd']]);
  assert.deepEqual(simpleCommands('a \\\n  b'), [['a', 'b']]);
  for (const line of ['x=$(git rev-parse HEAD) && echo "$(git push origin main)"', 'echo `git commit -m x`', 'echo "unterminated; git push origin main', "echo 'unterminated; git commit"]) {
    assert.ok(simpleCommands(line).every((words) => words[0] !== 'git'), line);
  }
  assert.deepEqual(simpleCommands(''), []);
});

test('effectiveDir: where a command with cd or git -C ran; anything uncertain is unknown', () => {
  const none = () => false;
  assert.equal(effectiveDir('/p', undefined, { platform: 'linux', exists: none }), '/p');
  assert.equal(effectiveDir('/p', null, { platform: 'linux', exists: none }), null);
  assert.equal(effectiveDir('/p', '/q/r', { platform: 'linux', exists: none }), '/q/r');
  // Git Bash spells drives as /c/...
  assert.equal(effectiveDir('C:\\p', '/c/Users/x', { platform: 'win32', exists: none }), 'c:\\Users\\x');
  assert.equal(effectiveDir('C:\\p', 'D:/work', { platform: 'win32', exists: none }), 'D:\\work');
  // a relative folder below: that folder when it exists; else the hook's own folder (the host may report it after the cd)
  assert.equal(effectiveDir('/p', 'web', { platform: 'linux', exists: (d) => d === '/p/web' }), '/p/web');
  assert.equal(effectiveDir('/p/web', 'web', { platform: 'linux', exists: none }), '/p/web');
  for (const where of ['../q', 'a/../../q', '~/x', '-', '']) assert.equal(effectiveDir('/p', where, { platform: 'linux', exists: () => true }), null, where);
});

// ---------------------------------------------------------------- redaction

const SECRETS = ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'sk-ant-api03-SECRETSECRETSECRETSECRET', 'hunter2-password', 'codename-zebra', 'acme/shop'];
const LEAKY = [
  `git commit -m "add key ${SECRETS[1]} for codename-zebra"`,
  `git push https://x-access-token:${SECRETS[0]}@github.com/acme/shop.git main`,
  `GH_TOKEN=${SECRETS[0]} gh pr create --title "codename-zebra" --body "pw hunter2-password"`,
  `git push origin ${SECRETS[0]}:main`,
  `gh pr merge 7 --admin --body "${SECRETS[1]}"`,
  `git push --receive-pack=${SECRETS[2]} origin HEAD`,
];

test('redaction: nothing from the command line is echoed, only the verb', () => {
  for (const command of LEAKY) {
    const f = classifyCommand(command, { branch: OWN });
    assert.ok(f, command);
    const text = JSON.stringify(f) + formatDrift(f);
    for (const s of SECRETS) assert.ok(!text.includes(s), `${s} leaked from: ${command}`);
    assert.ok(['git commit', 'git push', 'gh pr create', 'gh pr merge --admin'].includes(f.observed));
  }
  // a branch name is shown only when it is an ordinary one
  const odd = `feat/${'x'.repeat(120)}`;
  assert.ok(!formatDrift(classifyCommand('git push', { branch: odd })).includes(odd));
  assert.ok(formatDrift(classifyCommand('git push', { branch: OWN })).includes(OWN));
});

test('the message for the person: level, rule, what was seen, why it matters, what to do; it approves nothing', () => {
  const f = classifyCommand('git commit -m x', { branch: TASK });
  const text = formatDrift(f);
  assert.match(text, /^crew WARNING \(raw_commit\)/);
  for (const part of [f.observed, TASK, f.consequence, f.next]) assert.ok(text.includes(part), part);
  assert.match(text, /approves nothing/);
  assert.match(formatDrift(classifyCommand('git push', { branch: OWN })), /^crew NOTICE \(raw_push\)/);
});

// ---------------------------------------------------------------- deduplication

test('deduplication: the same rule and verb is shown once per session and branch; a missing or corrupt state file is fine', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-drift-seen-'));
  const file = join(dir, '.crew', 'drift.json');
  const key = (over = {}) => driftKey({ session: 's1', branch: 'main', rule: 'raw_commit', observed: 'git commit', ...over });
  assert.equal(alreadyShown(file, key()), false, 'no file, no folder: first time');
  assert.equal(alreadyShown(file, key()), true);
  assert.equal(alreadyShown(file, key()), true);
  assert.equal(alreadyShown(file, key({ branch: TASK })), false, 'another branch');
  assert.equal(alreadyShown(file, key({ session: 's2' })), false, 'another session');
  assert.equal(alreadyShown(file, key({ rule: 'raw_push', observed: 'git push' })), false, 'another rule');
  assert.equal(alreadyShown(file, key()), true, 'the first one is still remembered');
  for (const corrupt of ['{not json', '[]', 'null', '{"seen": 5}', '']) {
    writeFileSync(file, corrupt);
    assert.equal(alreadyShown(file, key()), false, `corrupt state ${JSON.stringify(corrupt)}: shown again`);
    assert.equal(alreadyShown(file, key()), true, 'and the file is repaired');
  }
  // a state file that cannot be written never throws: the warning is simply shown again
  writeFileSync(join(dir, 'blocker'), '');
  assert.equal(alreadyShown(join(dir, 'blocker', 'drift.json'), key()), false);
  assert.equal(alreadyShown(join(dir, 'blocker', 'drift.json'), key()), false);
  // tiny: old entries go
  for (let i = 0; i < MAX_SEEN + 50; i++) alreadyShown(file, key({ session: `many-${i}` }), 1_000_000 + i);
  const seen = JSON.parse(readFileSync(file, 'utf8')).seen;
  assert.equal(Object.keys(seen).length, MAX_SEEN);
  assert.ok(key({ session: `many-${MAX_SEEN + 49}` }) in seen && !(key({ session: 'many-0' }) in seen));
});

// ---------------------------------------------------------------- the command

const g = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
const slash = (p) => p.replace(/\\/g, '/');
function project({ commits = 2, branch = null } = {}) {
  const root = join(mkdtempSync(join(tmpdir(), 'crew-drift-')), 'proj');
  g(dirname(root), 'init', '-q', '-b', 'main', root);
  writeFileSync(join(root, 'crew.config.json'), JSON.stringify({ hosts: ['claude'] }));
  g(root, 'add', '-A'); // tracked, as in a real project: a task worktree has it too
  for (let i = 0; i < commits; i++) g(root, 'commit', '-q', '--allow-empty', '-m', `c${i}`);
  if (branch) g(root, 'switch', '-q', '-c', branch);
  return root;
}
const ask = (input) => drift.run({}, { stdin: JSON.stringify(input) });

test('crew drift: one command for the hook, registered for humans only, with nothing to dismiss', () => {
  assert.equal(findCommand(['drift']), drift);
  assert.equal(drift.agent, false);
  assert.ok(!agentCommands.includes(drift), 'not an MCP tool');
  assert.deepEqual((drift.args ?? []).map((a) => a.name), ['command'], 'no acknowledge, no session, no waive argument');
});

test('crew drift: a finding comes back in the crew/v1 shape, once per session and branch', () => {
  const root = project();
  const first = ask({ command: 'git push origin main', cwd: root, session: 's1' });
  assert.equal(first.schema, 'crew/v1');
  assert.equal(first.status, 'warning');
  assert.equal(first.error, null);
  assert.deepEqual([first.artifacts.drift.rule, first.artifacts.drift.level, first.artifacts.repeat], ['raw_push', 'warning', false]);
  assert.equal(first.artifacts.message, formatDrift(first.artifacts.drift));
  assert.deepEqual(first.next_actions, [first.artifacts.drift.next]);
  assert.ok(existsSync(join(root, '.crew', 'drift.json')));

  const again = ask({ command: 'git push origin HEAD:main', cwd: root, session: 's1' });
  assert.deepEqual([again.status, again.artifacts.repeat, again.artifacts.message], ['warning', true, null], 'the same finding: nothing to show');
  assert.equal(again.artifacts.drift.rule, 'raw_push', 'still reported to the caller');
  assert.equal(ask({ command: 'git push origin main', cwd: root, session: 's2' }).artifacts.repeat, false, 'a new session sees it');
  assert.equal(ask({ command: 'git commit -m x', cwd: root, session: 's1' }).artifacts.repeat, false, 'another rule');

  g(root, 'switch', '-q', '-c', TASK);
  assert.equal(ask({ command: 'git push', cwd: root, session: 's1' }).artifacts.drift, null, 'the normal workflow');
  const onTask = ask({ command: 'git commit -m x', cwd: root, session: 's1' });
  assert.deepEqual([onTask.artifacts.drift.branch, onTask.artifacts.repeat], [TASK, false], 'the same rule on another branch');
  assert.ok(onTask.summary.includes(TASK));
});

test('crew drift: silent where there is nothing to say', () => {
  const root = project();
  for (const command of ['git status', 'npm test', 'crew commit -m "git push origin main"', 'gh pr view 3']) {
    const r = ask({ command, cwd: root, session: 's1' });
    assert.deepEqual([r.status, r.artifacts.drift, r.artifacts.message], ['success', null, null], command);
  }
  assert.ok(!existsSync(join(root, '.crew')), 'no state is written without a finding');
  // not a crew project: nothing is reported and nothing is written there
  const plain = mkdtempSync(join(tmpdir(), 'crew-drift-plain-'));
  g(plain, 'init', '-q', '-b', 'main');
  const r = ask({ command: 'git push origin main', cwd: plain, session: 's1' });
  assert.deepEqual([r.status, r.artifacts.drift], ['success', null]);
  assert.ok(!existsSync(join(plain, '.crew')));
  assert.equal(ask({ command: 'git push origin main', cwd: join(plain, 'gone'), session: 's1' }).artifacts.drift, null, 'a folder that does not exist');
  // the first commit of a project is setup (README), later ones are not
  const fresh = project({ commits: 1 });
  assert.equal(ask({ command: 'git add -A && git commit -m "chore: crew init"', cwd: fresh, session: 's1' }).artifacts.drift, null);
  g(fresh, 'commit', '-q', '--allow-empty', '-m', 'second');
  assert.equal(ask({ command: 'git commit -m "second"', cwd: fresh, session: 's1' }).artifacts.drift.rule, 'raw_commit');
  // a throwaway repository inside the project folder (a test fixture) is not the project
  const fixture = join(root, 'fixture');
  g(root, 'init', '-q', '-b', 'main', fixture);
  for (const m of ['a', 'b']) g(fixture, 'commit', '-q', '--allow-empty', '-m', m);
  assert.equal(ask({ command: 'cd fixture && git commit -m x', cwd: root, session: 's1' }).artifacts.drift, null);
  assert.equal(ask({ command: 'git commit -m x && git push origin main', cwd: fixture, session: 's1' }).artifacts.drift, null);
  // a git commit that had nothing to commit: HEAD is still the crew commit, with its Agent trailer
  const task = project({ branch: TASK });
  g(task, 'commit', '-q', '--allow-empty', '-m', 'feat: x', '-m', 'Agent: claude@pc\nIssue: #12');
  assert.equal(ask({ command: 'git commit -m x || true', cwd: task, session: 's1' }).artifacts.drift, null);
  g(task, 'commit', '-q', '--allow-empty', '-m', 'raw');
  assert.equal(ask({ command: 'git commit -m raw', cwd: task, session: 's1' }).artifacts.drift.rule, 'raw_commit');
});

test('crew drift: cd and git -C are followed into the folder they name', () => {
  const root = project();
  const elsewhere = mkdtempSync(join(tmpdir(), 'crew-drift-else-'));
  const into = ask({ command: `cd "${slash(root)}" && git push origin main`, cwd: elsewhere, session: 's1' });
  assert.equal(into.artifacts.drift?.rule, 'raw_push', 'the project the command went into');
  assert.equal(ask({ command: `cd "${slash(elsewhere)}" && git push origin main`, cwd: root, session: 's1' }).artifacts.drift, null, 'it left the project');
  assert.equal(ask({ command: `git -C "${slash(root)}" commit -m x`, cwd: elsewhere, session: 's3' }).artifacts.drift?.rule, 'raw_commit');
  // a task worktree has its own branch
  const wt = join(root, '..', 'wt-12');
  g(root, 'worktree', 'add', '-q', '-b', TASK, wt, 'HEAD');
  const inTask = ask({ command: `cd "${slash(wt)}" && git commit -m x`, cwd: root, session: 's4' });
  assert.equal(inTask.artifacts.drift?.branch, TASK);
  assert.ok(existsSync(join(root, '.crew', 'drift.json')) && !existsSync(join(wt, '.crew', 'drift.json')), 'one state file per project, shared by its worktrees');
});

test('crew drift: bad input is an error with a recovery contract; trying it by hand keeps no state', () => {
  for (const stdin of ['', 'not json', '[]', '{"command": 5}', '{"cwd": "/x"}']) {
    const r = drift.run({}, { stdin });
    assert.equal(r.status, 'error', stdin);
    assert.equal(r.error.code, 'bad_input');
    for (const k of ['cause_hint', 'retry', 'stop_when']) assert.ok(r.error[k], `${k} for ${JSON.stringify(stdin)}`);
  }
  const root = project();
  for (let i = 0; i < 2; i++) {
    const r = drift.run({ command: 'git push origin main' }, { cwd: root });
    assert.deepEqual([r.status, r.artifacts.drift.rule, r.artifacts.repeat, typeof r.artifacts.message], ['warning', 'raw_push', false, 'string']);
  }
  assert.ok(!existsSync(join(root, '.crew')), 'crew drift --command cannot mark a warning as shown');
});

test('crew drift through the CLI: JSON on stdin, no secrets in the answer or the state, no agent identity, no metrics event', () => {
  const root = project({ branch: OWN });
  const env = { ...process.env, CREW_AGENT: 'claude' };
  delete env.CREW_AGENT_ID;
  const cli = (input) => spawnSync(process.execPath, [BIN, 'drift', '--json'], { cwd: root, env, input: JSON.stringify(input), encoding: 'utf8' });
  for (const command of LEAKY) {
    const r = cli({ command, cwd: root, session: 'cli-1' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const out = JSON.parse(r.stdout);
    assert.equal(out.status, 'warning', command);
    for (const s of SECRETS) assert.ok(!r.stdout.includes(s), `${s} leaked from: ${command}`);
  }
  const state = readFileSync(join(root, '.crew', 'drift.json'), 'utf8');
  for (const s of SECRETS) assert.ok(!state.includes(s));
  assert.ok(!existsSync(join(root, '.crew', 'metrics.jsonl')), 'a hook that runs on every git command must not fill the metrics log');
  const quiet = cli({ command: 'git status', cwd: root, session: 'cli-1' });
  assert.deepEqual([quiet.status, JSON.parse(quiet.stdout).status], [0, 'success']);
  const bad = spawnSync(process.execPath, [BIN, 'drift', '--json'], { cwd: root, env, input: 'not json', encoding: 'utf8' });
  assert.deepEqual([bad.status, JSON.parse(bad.stdout).error.code], [1, 'bad_input']);
});

// ---------------------------------------------------------------- delivery: the Claude Code hook

const generated = (platform = 'linux') => Object.fromEntries(claude.generate({ config: {}, roles: [], skills: [], frontmatter, platform }).map((f) => [f.path, f]));

test('Claude adapter: the SessionStart hook and the cloud setup script are still generated, unchanged', () => {
  for (const platform of ['linux', 'win32', 'darwin']) {
    const files = generated(platform);
    const hooks = JSON.parse(files['.claude/settings.json'].content).hooks;
    assert.deepEqual(hooks.SessionStart, [{ hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.claude/crew-cloud-setup.mjs"' }] }]);
    assert.deepEqual([files['.claude/crew-cloud-setup.mjs'].commit, files['.claude/crew-cloud-setup.mjs'].content], [true, CLOUD_SETUP]);
  }
  // the script as #105 left it (it checks the pinned version); any change to it is deliberate and updates this hash
  assert.equal(createHash('sha256').update(CLOUD_SETUP).digest('hex'), 'dd94439fdb60f73c8be99329a600ab67e47f247514d37b3a68d6b34dd1882b55');
});

test('Claude adapter: an advisory PostToolUse hook on Bash and PowerShell next to it, with a short timeout and a committed script', () => {
  for (const platform of ['linux', 'win32', 'darwin']) {
    const files = generated(platform);
    const settings = JSON.parse(files['.claude/settings.json'].content);
    assert.deepEqual(Object.keys(settings.hooks).sort(), ['PostToolUse', 'SessionStart'], 'nothing runs before a tool: nothing can deny it');
    assert.equal(settings.hooks.PostToolUse.length, 1);
    const [entry] = settings.hooks.PostToolUse;
    // both shell tools: on Windows without Git Bash Claude Code registers only PowerShell, and a Bash-only matcher never fires
    assert.equal(entry.matcher, 'Bash|PowerShell');
    assert.equal(entry.hooks.length, 1);
    const [hook] = entry.hooks;
    assert.equal(hook.type, 'command');
    // one spelling for sh, Git Bash and PowerShell (Claude Code docs: quote the placeholder, braces for PowerShell)
    assert.equal(hook.command, 'node "${CLAUDE_PROJECT_DIR}/.claude/crew-drift-hook.mjs"');
    assert.ok(Number.isInteger(hook.timeout) && hook.timeout >= 5 && hook.timeout <= 30, 'seconds: short, the hook must never hold a session');
    assert.deepEqual([files['.claude/crew-drift-hook.mjs'].commit, files['.claude/crew-drift-hook.mjs'].content], [true, DRIFT_HOOK]);
    // the settings that were there stay
    assert.equal(settings.env.CREW_AGENT, 'claude');
    assert.ok(settings.permissions.allow.includes('mcp__crew'));
  }
  // advisory by construction: the script has no way to deny, block or stop anything
  for (const word of ['permissionDecision', 'decision', 'continue', 'stopReason', 'updatedToolOutput', 'exit(2)', 'exitCode']) {
    assert.ok(!DRIFT_HOOK.includes(word), `the hook script must not use ${word}`);
  }
  // every command the classifier reports passes the script's cheap "mentions git or gh" filter
  assert.ok(DRIFT_HOOK.includes('/\\b(git|gh)\\b/'));
  for (const [command] of POSITIVE) assert.match(command, /\b(git|gh)\b/);
});

const SYSTEM_PATH = process.platform === 'win32' ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')] : [];
/** The generated script in a temp folder, with PATH holding only a fake crew (or no crew at all). */
function hookBox(fake) {
  const dir = mkdtempSync(join(tmpdir(), 'crew-drift-hook-'));
  const script = join(dir, 'crew-drift-hook.mjs');
  writeFileSync(script, DRIFT_HOOK);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  if (fake) {
    const js = join(bin, 'fake.mjs');
    writeFileSync(js, fake);
    writeFileSync(join(bin, 'crew'), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
    chmodSync(join(bin, 'crew'), 0o755);
    writeFileSync(join(bin, 'crew.cmd'), `@"${process.execPath}" "${js}" %*\r\n`);
  }
  const env = { ...process.env, PATH: [bin, ...SYSTEM_PATH].join(delimiter) };
  for (const k of Object.keys(env)) if (k !== 'PATH' && k.toUpperCase() === 'PATH') delete env[k];
  const calls = () => (existsSync(join(bin, 'calls.jsonl')) ? readFileSync(join(bin, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { run: (input) => spawnSync(process.execPath, [script], { input, env, encoding: 'utf8', timeout: 60_000 }), calls };
}
const RECORD = `import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
let stdin = '';
try { stdin = readFileSync(0, 'utf8'); } catch { /* no stdin */ }
appendFileSync(join(dirname(fileURLToPath(import.meta.url)), 'calls.jsonl'), JSON.stringify({ args: process.argv.slice(2), stdin }) + '\\n');
`;
const fakeCrew = (artifacts) => `${RECORD}console.log(JSON.stringify({ schema: 'crew/v1', status: 'warning', summary: 's', next_actions: [], artifacts: ${JSON.stringify(artifacts)}, error: null }, null, 2));\n`;
const hookInput = (command, over = {}) => JSON.stringify({
  session_id: 'sess-1', transcript_path: '/home/u/.claude/projects/p/t.jsonl', cwd: '/home/u/proj', permission_mode: 'default',
  hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command, description: 'd' },
  tool_response: { stdout: 'secret output', stderr: '', interrupted: false, isImage: false }, tool_use_id: 'toolu_1', duration_ms: 12, ...over,
});
const silent = (r, why) => assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], why);

test('hook script: a finding from crew becomes the message Claude Code shows to the person', () => {
  const message = 'crew WARNING (raw_push): the agent ran git push to main.\nWhy it matters: …\nNext: …';
  const box = hookBox(fakeCrew({ drift: { rule: 'raw_push' }, repeat: false, message }));
  const r = box.run(hookInput('git push origin main'));
  assert.deepEqual([r.status, r.stderr], [0, '']);
  const out = JSON.parse(r.stdout);
  assert.equal(out.systemMessage, message, 'systemMessage is the field shown to the user');
  assert.deepEqual(Object.keys(out).sort(), ['hookSpecificOutput', 'systemMessage']);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.ok(out.hookSpecificOutput.additionalContext.includes(message), 'the agent reads the same text');
  // crew gets a host-neutral question on stdin and constant arguments: nothing from the command reaches a command line
  const calls = box.calls();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['drift', '--json']);
  assert.deepEqual(JSON.parse(calls[0].stdin), { command: 'git push origin main', cwd: '/home/u/proj', session: 'sess-1' });
});

test('hook script: nothing to show means no output, and crew is not started for commands without git or gh', () => {
  const repeat = hookBox(fakeCrew({ drift: { rule: 'raw_push' }, repeat: true, message: null }));
  silent(repeat.run(hookInput('git push origin main')), 'a repeat');
  assert.equal(repeat.calls().length, 1);

  const box = hookBox(fakeCrew({ message: 'must not be shown' }));
  silent(box.run(hookInput('npm test')), 'no git or gh in the command');
  silent(box.run(hookInput('ls -la && echo digit')), 'git only inside another word');
  silent(box.run(hookInput('git push origin main', { tool_name: 'Read' })), 'not a shell tool');
  silent(box.run(hookInput('git push origin main', { tool_input: {} })), 'no command');
  silent(box.run(hookInput('git push origin main', { tool_input: { command: ['git', 'push'] } })), 'a command that is not a string');
  assert.equal(box.calls().length, 0);
});

test('hook script: delivery failures are silent and exit 0 (crew missing, crashing, talking nonsense, hanging; bad stdin)', () => {
  silent(hookBox(null).run(hookInput('git push origin main')), 'crew is not installed');
  silent(hookBox(`${RECORD}throw new Error('boom');\n`).run(hookInput('git push origin main')), 'crew throws');
  silent(hookBox(`${RECORD}console.log('npm WARN something'); process.exit(3);\n`).run(hookInput('git push origin main')), 'crew prints text and fails');
  silent(hookBox(`${RECORD}console.log('{"artifacts": {"message": 42}}');\n`).run(hookInput('git push origin main')), 'a message that is not text');
  silent(hookBox(`${RECORD}console.log('[1, 2]');\n`).run(hookInput('git push origin main')), 'JSON of another shape');
  const box = hookBox(fakeCrew({ message: 'must not be shown' }));
  for (const stdin of ['', 'not json', 'null', '[]', '{"tool_name": "Bash"}']) silent(box.run(stdin), `stdin ${JSON.stringify(stdin)}`);
  assert.equal(box.calls().length, 0);

  // a crew that never answers: the script gives up on its own, well inside the hook timeout
  const started = Date.now();
  silent(hookBox(`${RECORD}setTimeout(() => {}, 20_000);\n`).run(hookInput('git push origin main')), 'crew hangs');
  const timeout = JSON.parse(generated()['.claude/settings.json'].content).hooks.PostToolUse[0].hooks[0].timeout;
  assert.ok(Date.now() - started < timeout * 1000, `gave up after ${Date.now() - started} ms; the hook timeout is ${timeout} s`);
});

test('hook script and the real crew together: the person sees the warning once', () => {
  const root = project();
  const dir = mkdtempSync(join(tmpdir(), 'crew-drift-e2e-'));
  const script = join(dir, 'crew-drift-hook.mjs');
  // #89: this test is about the hook and the real crew showing the warning once, not about the hook's time limits
  // (the "crew hangs" test covers those). Under a loaded machine the real crew can need more than the hook's 5 s.
  const roomy = DRIFT_HOOK.replace('setTimeout(() => process.exit(0), 8000)', 'setTimeout(() => process.exit(0), 45000)').replace('timeout: 5000,', 'timeout: 40000,');
  assert.ok(roomy.includes('process.exit(0), 45000)') && roomy.includes('timeout: 40000,'), 'the hook limits this test widens are still there');
  writeFileSync(script, roomy);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'crew'), `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`);
  chmodSync(join(bin, 'crew'), 0o755);
  writeFileSync(join(bin, 'crew.cmd'), `@"${process.execPath}" "${BIN}" %*\r\n`);
  const env = { ...process.env, PATH: [bin, dirname(process.execPath), ...SYSTEM_PATH, process.env.PATH ?? ''].join(delimiter), CREW_AGENT: 'claude' };
  for (const k of Object.keys(env)) if (k !== 'PATH' && k.toUpperCase() === 'PATH') delete env[k];
  delete env.CREW_AGENT_ID;
  const run = (command, session = 'e2e-1') => spawnSync(process.execPath, [script], { input: hookInput(command, { cwd: root, session_id: session }), env, encoding: 'utf8', timeout: 60_000 });

  const first = run('git add -A && git commit -m "quick fix"');
  assert.deepEqual([first.status, first.stderr], [0, '']);
  const shown = JSON.parse(first.stdout).systemMessage;
  assert.match(shown, /^crew WARNING \(raw_commit\)/);
  assert.ok(shown.includes('git commit') && shown.includes('main') && !shown.includes('quick fix'));
  silent(run('git commit -m "another"'), 'the same finding again');
  silent(run('git status'), 'read-only');
  assert.match(JSON.parse(run('git commit -m "another"', 'e2e-2').stdout).systemMessage, /raw_commit/, 'a new session');
});

// ---------------------------------------------------------------- other hosts, adapters build

const fixed = (platform) => ({
  root: '/srv/proj',
  config: { mcp: { docs: { enabled: true, command: 'npx', args: ['-y', 'docs-mcp'], env_from: ['DOCS_KEY'] } } },
  roles: [{ name: 'builder', content: '---\ndescription: builds\ntier: mid\n---\nbody\n' }],
  skills: [{ name: 'crew-workflow', content: '---\nname: crew-workflow\n---\nloop\n' }],
  frontmatter,
  platform,
});
const digest = (files) => createHash('sha256').update(JSON.stringify(files.map((f) => [f.path, f.commit, String(f.content)]))).digest('hex');

test('Codex and Antigravity get no hook in this pilot: what they generate is byte-identical to 0.16.0', () => {
  // digests of the output at 58def1e (before #29) for the fixed input above; a deliberate adapter change updates them
  // (antigravity: #155 reworded the terminal-identity rule, #224 added headless-settings.json; codex: #223 forwards CREW_WORKTREES)
  const BEFORE = {
    codex: { linux: '8d4f009e182c117b85ba91357e26c5eb6805403dee8a51188bfc51f75ae634da', win32: '1c8f2bc6078b3f741d618828273a7e4e8f9dbaffb7300fab34e38323fdd29e86' },
    antigravity: { linux: 'f9e0ea27f424eed78af3d0390e6c57fdb324d23ded421e02b168c025c273ab8d', win32: '343e5fc8c57dd1f6330732844e48cd91763513b019038687422e2dfdfb8c9c4f' },
  };
  for (const [name, adapter] of [['codex', codex], ['antigravity', antigravity]]) {
    for (const platform of ['linux', 'win32']) {
      const files = adapter.generate(fixed(platform));
      assert.equal(digest(files), BEFORE[name][platform], `${name} on ${platform}`);
      for (const f of files) {
        assert.ok(!/drift|hook/i.test(f.path), f.path);
        assert.ok(!/crew drift|crew-drift-hook|PostToolUse/.test(String(f.content)), f.path);
      }
    }
  }
});

test('adapters build writes the hook script as a committed file, and --check keeps watching it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-drift-build-'));
  writeFileSync(join(root, 'crew.config.json'), JSON.stringify({ hosts: ['claude', 'codex', 'antigravity'] }));
  const first = await adapters.run({ cwd: root });
  assert.equal(first.status, 'success', JSON.stringify(first));
  for (const p of ['.claude/settings.json', '.claude/crew-cloud-setup.mjs', '.claude/crew-drift-hook.mjs']) {
    assert.ok(first.artifacts.written.includes(p), p);
    assert.ok(!first.artifacts.local_only.includes(p), `${p} is committed: a fresh clone and a cloud session have it`);
  }
  assert.equal(readFileSync(join(root, '.claude', 'crew-drift-hook.mjs'), 'utf8'), DRIFT_HOOK);
  assert.equal((await adapters.run({ cwd: root, check: true })).status, 'success');
  assert.deepEqual((await adapters.run({ cwd: root })).artifacts.written, [], 'a second build changes nothing');

  // the file on disk is a script node can run: with nothing on stdin it says nothing
  const r = spawnSync(process.execPath, [join(root, '.claude', 'crew-drift-hook.mjs')], { input: '', encoding: 'utf8', timeout: 60_000 });
  silent(r, 'the generated script runs');

  // an edited or missing hook script is stale: --check fails, crew upgrade lists it, a build restores it
  writeFileSync(join(root, '.claude', 'crew-drift-hook.mjs'), '// edited by hand\n');
  const stale = await adapters.run({ cwd: root, check: true });
  assert.equal(stale.error?.code, 'adapters_stale');
  assert.match(stale.summary, /crew-drift-hook\.mjs/);
  rmSync(join(root, '.claude', 'crew-drift-hook.mjs'));
  assert.deepEqual(await staleGenerated(root), ['.claude/crew-drift-hook.mjs']);
  assert.deepEqual((await adapters.run({ cwd: root })).artifacts.written, ['.claude/crew-drift-hook.mjs']);
  assert.equal((await adapters.run({ cwd: root, check: true })).status, 'success');
});

// ---------------------------------------------------------------- the PowerShell tool (#29)

// one argument in PowerShell; read as POSIX, the apostrophe ends the quote and the next line looks like a command
const PS_HERE = "Write-Output @'\nit's a note\ngit push origin main\n'@";

test('fromPowerShell: here-string bodies and backtick escapes are not commands; plain commands are unchanged', () => {
  for (const [command] of POSITIVE) assert.equal(fromPowerShell(command), command, command);
  assert.ok(simpleCommands(PS_HERE).some((w) => w[0] === 'git'), 'why the translation exists');
  assert.deepEqual(simpleCommands(fromPowerShell(PS_HERE)).map((w) => w[0]), ['Write-Output']);
  assert.deepEqual(simpleCommands(fromPowerShell('git commit -m @"\nsay "hi"\ngit push origin main\n"@; git status')).map((w) => w.slice(0, 2)), [['git', 'commit'], ['git', 'status']]);
  assert.deepEqual(simpleCommands(fromPowerShell("git commit -m @'\n'@")).map((w) => w.slice(0, 2)), [['git', 'commit']], 'an empty here-string');
  // a backtick at the end of a line continues the line; before another character it escapes that character
  assert.deepEqual(simpleCommands(fromPowerShell('git push `\n  origin main')), [['git', 'push', 'origin', 'main']]);
  assert.deepEqual(simpleCommands(fromPowerShell('git push `\r\n  origin main')), [['git', 'push', 'origin', 'main']]);
  assert.deepEqual(simpleCommands(fromPowerShell('git commit -m "say `"hi`"; git push origin main"')).map((w) => w.slice(0, 2)), [['git', 'commit']]);
  // the call operator
  assert.ok(simpleCommands(fromPowerShell('& git push origin main')).some((w) => w.join(' ') === 'git push origin main'));
  assert.equal(fromPowerShell(undefined), '');
});

test('crew drift: a command the PowerShell tool ran is read as PowerShell', () => {
  const root = project();
  const asPs = (command) => ask({ command, cwd: root, session: 's1', shell: 'powershell' }).artifacts.drift;
  assert.equal(asPs(PS_HERE), null, 'the body of a here-string is text');
  assert.equal(asPs('git push `\n  origin main').rule, 'raw_push');
  assert.equal(asPs('git commit -m "x"; git status').rule, 'raw_commit');
  assert.equal(asPs('git status; Get-ChildItem'), null);
  // any other shell value, or none, is the POSIX reading as before
  assert.equal(ask({ command: 'git push origin main', cwd: root, session: 's2', shell: 'bash' }).artifacts.drift.rule, 'raw_push');
  assert.equal(ask({ command: 'git push origin main', cwd: root, session: 's3', shell: 42 }).artifacts.drift.rule, 'raw_push');
});

test('hook script: a PowerShell tool call is asked about as PowerShell; other tools stay silent', () => {
  const message = 'crew WARNING (raw_push): the agent ran git push to main.';
  const box = hookBox(fakeCrew({ drift: { rule: 'raw_push' }, repeat: false, message }));
  const r = box.run(hookInput('git push origin main', { tool_name: 'PowerShell' }));
  assert.deepEqual([r.status, r.stderr], [0, '']);
  assert.equal(JSON.parse(r.stdout).systemMessage, message);
  assert.deepEqual(JSON.parse(box.calls()[0].stdin), { command: 'git push origin main', cwd: '/home/u/proj', session: 'sess-1', shell: 'powershell' });
  silent(box.run(hookInput('Get-ChildItem', { tool_name: 'PowerShell' })), 'no git or gh in the command');
  silent(box.run(hookInput('git push origin main', { tool_name: 'powershell' })), 'tool names are exact');
  assert.equal(box.calls().length, 1);
});
