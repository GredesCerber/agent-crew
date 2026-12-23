// #178: the source repository has hand-written host wiring, independent of product adapters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import adapters from '../src/commands/adapters.js';
import { baseAgentId } from '../src/core/config.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const hookFile = join(root, '.claude', 'crew-cloud-setup.mjs');
const read = (path) => readFileSync(join(root, path), 'utf8');
const settingsPath = '.claude/settings.json';
const mcpPath = '.mcp.json';

test('#178: source checkout installs its startup hook without preapproving shell or MCP calls', () => {
  const settings = JSON.parse(read(settingsPath));
  // the whole file: no permissions, no mode, no approved MCP servers and no second hook can slip in
  const command = 'node "$' + '{CLAUDE_PROJECT_DIR}/.claude/crew-cloud-setup.mjs"';
  assert.deepEqual(settings, { hooks: { SessionStart: [{ matcher: 'startup|resume', hooks: [{ type: 'command', command, timeout: 120 }] }] } });
});

test('#178: CLI and MCP config preserve local vendor/model identity and detect a cloud session', () => {
  const settings = JSON.parse(read(settingsPath));
  const mcp = JSON.parse(read(mcpPath)).mcpServers.crew;
  for (const env of [settings.env ?? {}, { ...settings.env, ...mcp.env }]) {
    assert.match(baseAgentId({ CLAUDECODE: '1', CREW_AGENT: 'claude/fixture-model', ...env }), /^claude\/fixture-model@/);
    assert.match(baseAgentId({ CLAUDECODE: '1', ...env }), /^claude@/);
    assert.equal(baseAgentId({ CLAUDE_CODE_REMOTE: 'true', CLAUDE_CODE_REMOTE_SESSION_ID: 'abcd1234', ...env }), 'claude@cloud-abcd1234');
  }
});

test('#178: the configured MCP launches from the checkout without a linked crew', () => {
  const { command, args, env } = JSON.parse(read(mcpPath)).mcpServers.crew;
  assert.equal(command, 'node');
  const project = '$' + '{CLAUDE_PROJECT_DIR:-.}';
  assert.deepEqual(args, [project + '/bin/crew.js', 'mcp']);

  const run = spawnSync(process.execPath, args.map((arg) => arg.replace(project, root)), {
    cwd: root, env: { ...process.env, ...env },
    input: [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ].map((msg) => JSON.stringify(msg)).join('\n') + '\n',
    encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(run.status, 0, run.stderr || String(run.error));
  const messages = run.stdout.trim().split(/\r?\n/).map(JSON.parse);
  assert.equal(messages.find((msg) => msg.id === 1).result.serverInfo.name, 'crew');
  const tools = messages.find((msg) => msg.id === 2).result.tools.map((tool) => tool.name);
  for (const name of ['crew_task_claim', 'crew_check', 'crew_commit', 'crew_pr_open']) {
    assert.ok(tools.includes(name), name);
  }
});

test('#178: a local SessionStart loads no code of the checkout', () => {
  const hook = read('.claude/crew-cloud-setup.mjs');
  assert.doesNotMatch(hook, /^import .*\.\.\//m, 'an import at the top would run src/ in every local session');
});

test('#178: a local SessionStart runs no npm command', () => {
  const run = spawnSync(process.execPath, [hookFile], {
    cwd: tmpdir(), env: { ...process.env, PATH: '', CLAUDE_CODE_REMOTE: 'false' },
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(run.status, 0, run.stderr || String(run.error));
  assert.equal(run.stdout, '');
  assert.equal(run.stderr, '');
});

test('#178: a cloud SessionStart links this checkout only; failures never imply success',
  { skip: process.platform === 'win32' && 'Claude Code web uses a Linux shell fixture' }, (t) => {
    const fixture = mkdtempSync(join(tmpdir(), 'crew-source-cloud-'));
    t.after(() => rmSync(fixture, { recursive: true, force: true }));
    const npm = join(fixture, 'npm');
    writeFileSync(npm, '#!/bin/sh\nprintf "%s\\n" "$PWD" "$@" > "$NPM_FIXTURE_LOG"\nexit "$NPM_FIXTURE_EXIT"\n', { mode: 0o755 });
    const log = join(fixture, 'calls');
    const start = (code) => spawnSync(process.execPath, [hookFile], {
      cwd: fixture,
      env: { ...process.env, PATH: fixture, CLAUDE_CODE_REMOTE: 'true', NPM_FIXTURE_LOG: log, NPM_FIXTURE_EXIT: code },
      encoding: 'utf8', timeout: 10_000,
    });

    const ok = start('0');
    assert.equal(ok.status, 0, ok.stderr || String(ok.error));
    assert.match(ok.stdout, /crew linked from this checkout/i);
    const [cwd, ...args] = readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(cwd, root.replace(/\/$/, ''));
    assert.deepEqual(args, ['link', '--offline', '--ignore-scripts', '--no-audit']);

    const failed = start('1');
    assert.equal(failed.status, 0, 'the source MCP remains available even if the shell link fails');
    assert.doesNotMatch(failed.stdout, /crew linked from this checkout/i);
    assert.match(failed.stdout, /could not link/i);
    assert.match(failed.stdout, /node bin\/crew\.js doctor --json/);
  });

test('#178: npm link and an npm install leave nothing for git status', () => {
  // npm link makes the bin file executable, and the cloud runs npm install by itself: both showed up in git status
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.match(git('ls-files', '-s', 'bin/crew.js').stdout, /^100755 /);
  assert.equal(git('check-ignore', 'package-lock.json').status, 0);
});

test('#178: adapters build cannot overwrite this source repository wiring', async () => {
  const before = [settingsPath, mcpPath, 'AGENTS.md', '.claude/crew-cloud-setup.mjs'].map((path) => [path, read(path)]);
  const result = await adapters.run({ cwd: root });
  assert.equal(result.status, 'error');
  assert.equal(result.error.code, 'harness_repo');
  for (const [path, text] of before) {
    assert.doesNotMatch(text, /Generated by crew adapters build/);
    assert.equal(read(path), text, path);
  }
});
