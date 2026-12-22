// #227: small crew-loop papercuts found by small models.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findCommand, parseArgs, validate, inputSchema } from '../src/core/registry.js';
import { claimNextActions } from '../src/commands/task.js';
import { hostList } from '../src/commands/up.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const bin = join(ROOT, 'bin', 'crew.js');
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-227-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const crew = (cwd, args) => {
  const r = spawnSync(process.execPath, [bin, ...args, '--json'], { cwd, encoding: 'utf8', timeout: 20_000, env: { ...process.env, CREW_AGENT: 'codex/test', CREW_GH_REST: '0' } });
  assert.ok(r.stdout, r.stderr);
  return { status: r.status, data: JSON.parse(r.stdout) };
};

/** crew commit, then crew check, then crew pr open: pr open wants a green check of the committed HEAD. */
function inOrder(text, what) {
  const commit = text.search(/crew[ _]commit/);
  const check = text.indexOf('crew check', commit);
  const open = text.indexOf('crew pr open', check);
  assert.ok(commit >= 0 && check > commit && open > check, `${what}: ${text}`);
  assert.doesNotMatch(text, /crew check`?( →|,) `?crew commit/, what);
}

const line = (file, re) => {
  const found = read(...file.split('/')).split('\n').find((l) => re.test(l));
  assert.ok(found, `${file}: ${re}`);
  return found;
};

test('loop order: docs and next_actions say commit, check, pr open', () => {
  inOrder(line('AGENTS.md', /^- A task goes/), 'AGENTS.md');
  inOrder(line('README.md', /shortest path/), 'README.md');
  inOrder(line('README.ru.md', /самый короткий/), 'README.ru.md');
  inOrder(line('skills/crew-workflow/SKILL.md', /- `resume`/), 'crew-workflow resume');
  inOrder(line('skills/crew-discovery/SKILL.md', /^7\. /), 'crew-discovery');
  inOrder(line('docs/AGENT-SETUP.md', /One lap:/), 'AGENT-SETUP');
  inOrder(line('src/core/discovery.js', /through a normal PR/), 'discovery task body');
  inOrder(line('src/commands/task.js', /finish the task:/), 'resume next_actions');
  inOrder(claimNextActions(1, '/w').join('\n'), 'claim next_actions');
  const cycle = read('templates', 'product', 'AGENTS.md').split('## The work cycle')[1].split('**Lease.**')[0];
  inOrder(cycle, 'product AGENTS.md');
});

test('crew commit takes message as an alias of m (CLI and MCP)', () => {
  const commit = findCommand(['commit']);
  assert.equal(validate(commit, { message: 'fix: x' }), null);
  assert.equal(validate(commit, parseArgs(commit, ['--message', 'fix: x'])), null);
  assert.equal(validate(commit, { m: 'fix: x' }), null);
  assert.match(validate(commit, {}), /missing argument: m\b/);
  assert.match(validate(commit, { m: 'a', message: 'b' }), /not both/);
  assert.ok(inputSchema(commit).properties.message);
  assert.deepEqual(inputSchema(commit).required, [], 'an MCP client must not insist on m');
});

test('crew commit commits with the message alias', (t) => {
  const root = temp(t);
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q', '-b', 'crew/1-x');
  git('config', 'user.email', 'ci@example.com');
  git('config', 'user.name', 'ci');
  writeFileSync(join(root, 'crew.config.json'), '{}');
  const r = findCommand(['commit']).run({ message: 'fix: by alias', cwd: root }, { checkLease: () => ({ state: 'ok' }) });
  assert.equal(r.status, 'success', r.summary);
  assert.equal(git('log', '-1', '--format=%s').stdout.trim(), 'fix: by alias');
});

test('crew init ships docs/STATUS.md and --force keeps the one the team wrote', (t) => {
  const cwd = temp(t);
  const status = join(cwd, 'p', 'docs', 'STATUS.md');
  assert.equal(crew(cwd, ['init', 'p']).status, 0);
  assert.match(readFileSync(status, 'utf8'), /^# Status/);
  writeFileSync(status, 'our notes\n');
  assert.equal(crew(cwd, ['init', 'p', '--force']).status, 0);
  assert.equal(readFileSync(status, 'utf8'), 'our notes\n');
});

test('a command group answers --help with its subcommands', (t) => {
  const cwd = temp(t);
  for (const flag of ['--help', '-h']) {
    const { status, data } = crew(cwd, ['task', flag]);
    assert.equal(status, 0);
    assert.equal(data.status, 'success');
    for (const name of ['task next', 'task claim', 'task status']) assert.ok(data.artifacts.subcommands.some((c) => c.name === name), name);
  }
  assert.equal(crew(cwd, ['nonsense', '--help']).data.error.code, 'unknown_command');
  assert.equal(crew(cwd, ['task', 'nonsense', '--help']).data.error.code, 'unknown_command');
});

test('the approval hint does not send the captain to an issue that may not exist yet', (t) => {
  const cwd = temp(t);
  writeFileSync(join(cwd, 'crew.config.json'), '{}');
  assert.equal(crew(cwd, ['init', 'p']).status, 0);
  const { data } = crew(join(cwd, 'p'), ['task', 'lint']);
  assert.match(data.next_actions.join('\n'), /crew board → Discovery → Approve the plan.*creates the "crew:prd-approval" issue/s);
});

test('--hosts takes the space-separated list PowerShell makes of claude,codex', (t) => {
  assert.deepEqual(hostList('claude codex antigravity').hosts, ['claude', 'codex', 'antigravity']);
  assert.deepEqual(hostList('claude codex antigravity').bad, []);
  const cwd = temp(t);
  const { status, data } = crew(cwd, ['init', 'p', '--hosts', 'claude codex']);
  assert.equal(status, 0, data.summary);
  assert.deepEqual(data.artifacts.hosts, ['claude', 'codex']);
  assert.equal(existsSync(join(cwd, 'p', 'crew.config.json')), true);
});
