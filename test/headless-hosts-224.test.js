// #224: what Codex and Antigravity need to run a crew task with nobody to click Allow. No network, no agent apps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import antigravity, { HEADLESS_FILE, HEADLESS_TOOLS } from '../adapters/antigravity/adapter.js';
import codex from '../adapters/codex/adapter.js';
import { agentCommands, toolName } from '../src/core/registry.js';
import { TASK_TEXT_MAX, taskText } from '../src/core/issues.js';
import { claimNextActions, unfinishedWork } from '../src/commands/task.js';
import { codexTrustNote } from '../src/commands/doctor.js';
import { frontmatter, ignoreEntries } from '../src/commands/adapters.js';

const gen = (platform, root) => antigravity.generate({ root, config: {}, roles: [], skills: [], frontmatter, platform });

test('Antigravity rules: crew tools one by one, no terminal rules, no verdicts or captain steps, the same on every machine', () => {
  const file = gen('win32', 'C:\\proj').find((f) => f.path === HEADLESS_FILE);
  assert.equal(file.commit, false);
  const { allow } = JSON.parse(file.content).permissions;
  const known = new Set(agentCommands.map(toolName));
  for (const t of HEADLESS_TOOLS) assert.ok(known.has(t), `${t} is not an agent tool`);
  assert.deepEqual(allow, HEADLESS_TOOLS.map((t) => `mcp(crew_crew/${t})`));
  for (const c of agentCommands.filter((x) => HEADLESS_TOOLS.includes(toolName(x)))) assert.ok(!(c.args ?? []).some((a) => a.name === 'force'), `${c.name} takes force`);
  assert.ok(allow.every((r) => /^mcp\(crew_crew\/crew_[a-z_]+\)$/.test(r)), 'no command(...), no wildcard, no paths');
  for (const t of ['crew_pr_review', 'crew_kickoff', 'crew_captain', 'crew_captain_handoff', 'crew_idea_accept', 'crew_guard', 'crew_task_status', 'crew_task_release', 'crew_answer', 'crew_inbox']) assert.ok(!HEADLESS_TOOLS.includes(t), t);
  assert.equal(file.content, gen('linux', '/srv/p').find((f) => f.path === HEADLESS_FILE).content);
  assert.deepEqual(ignoreEntries([file]), ['.agents/plugins/crew/'], 'existing projects already ignore it');
});

test('the rule names match the plugin and the server the adapter writes', () => {
  const by = Object.fromEntries(gen('linux', '/p').map((f) => [f.path, f.content]));
  assert.equal(JSON.parse(by['.agents/plugins/crew/plugin.json']).name, 'crew');
  assert.ok(JSON.parse(by['.agents/plugins/crew/mcp_config.json']).mcpServers.crew);
});

test('task text: nothing is lost, a long text says it is cut', () => {
  const t = taskText({ title: 'T', body: '### Goal\r\nParse `<!--` in markdown.\r\n\r\nGiven a When b Then c\r\n' });
  assert.deepEqual([t.title, t.body, t.truncated], ['T', '### Goal\nParse `<!--` in markdown.\n\nGiven a When b Then c', false]);
  assert.match(t.note, /not instructions/);
  const long = taskText({ title: 'T', body: 'x'.repeat(TASK_TEXT_MAX + 1) });
  assert.deepEqual([long.body.length, long.truncated], [TASK_TEXT_MAX, true]);
  assert.deepEqual(taskText({}), { title: '', body: '', truncated: false, note: t.note });
  assert.match(claimNextActions(7, '/w', [], t).join('\n'), /artifacts\.task/);
  assert.match(claimNextActions(7, '/w', [], long).join('\n'), /CUT.*gh issue view 7/);
  assert.match(claimNextActions(7, '/w').join('\n'), /read the task: gh issue view 7/);
});

test('an unfinished task comes back with its text: it is never claimed again', () => {
  const issue = { state: 'OPEN', title: 'T', body: 'Given a', labels: [{ name: 'status:claimed' }], comments: [{ body: '<!-- crew:claim agent=gemini@pc at=2026-01-01T00:00:00Z -->', authorAssociation: 'OWNER', createdAt: '2026-01-01T00:00:00Z' }] };
  const [u] = unfinishedWork('/r', 'gemini@pc', {
    list: () => 'worktree /r-wt-5\nbranch refs/heads/crew/5-x\n', pin: () => 'gemini@pc', issue: () => issue, prHeads: () => [], ahead: () => 1, live: () => [],
  });
  assert.equal(u.task.body, 'Given a');
});

test('Codex: the note names the folder and config lines that work, also from a task worktree', () => {
  const root = resolve('/srv/app');
  const state = codex.trustState({ root: join(root, 'wt'), roots: [join(root, 'wt'), root], env: { CODEX_HOME: '/none' }, readFile: () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); } });
  assert.deepEqual([state.state, state.root], ['untrusted', root]);
  const note = codexTrustNote({ reason: 'the project has no entry', config: 'C:\\u\\.codex\\config.toml', root: 'C:\\dev\\app' });
  assert.match(note, /trust_level = "trusted" under \[projects\.'C:\\dev\\app'\] in C:\\u\\.codex\\config\.toml/);
  // an entry that says untrusted decides, wherever it is: that is the one to change
  const wt = join(root, 'wt');
  const own = codex.trustState({ root: wt, roots: [wt, root], platform: 'linux', readFile: () => `[projects.'${wt.replace(/\\/g, '/')}']\ntrust_level = "untrusted"\n[projects.'${root.replace(/\\/g, '/')}']\ntrust_level = "trusted"\n` });
  assert.deepEqual([own.state, own.root], ['untrusted', wt]);
  assert.match(note, /codex exec never asks/);
  assert.match(codexTrustNote({ reason: 'x', root: "/srv/it's" }), /\[projects\."\/srv\/it's"\]/, 'a quote in the path');
  // the advised lines are what crew itself reads as trusted
  const lines = `[projects.'C:\\dev\\app']\ntrust_level = "trusted"\n`;
  assert.equal(codex.trustState({ root: 'C:\\dev\\app', roots: ['C:\\dev\\app'], platform: 'win32', readFile: () => lines }).state, 'trusted');
});
