// #179: command help describes the actual argument spec without running the command.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const bin = fileURLToPath(new URL('../bin/crew.js', import.meta.url));
const fixture = (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'crew-help-179-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return cwd;
};

function crew(cwd, args, { withoutGh = false } = {}) {
  const env = { ...process.env, CREW_AGENT: 'codex/test', CREW_GH_REST: '0', CREW_METRICS: 'on' };
  if (withoutGh) {
    for (const key of Object.keys(env).filter((k) => k.toLowerCase() === 'path')) delete env[key];
    env.PATH = cwd; // a broken implementation cannot reach live GitHub
  }
  const result = spawnSync(process.execPath, [bin, ...args, '--json'], { cwd, env, encoding: 'utf8', timeout: 20_000 });
  assert.ifError(result.error);
  assert.ok(result.stdout, result.stderr);
  return { status: result.status, data: JSON.parse(result.stdout) };
}

test('per-command help succeeds with a missing required argument and lists the spec', (t) => {
  const cwd = fixture(t);
  for (const flag of ['--help', '-h']) {
    const { status, data } = crew(cwd, ['init', flag]);
    assert.equal(status, 0);
    assert.equal(data.schema, 'crew/v1');
    assert.equal(data.status, 'success');
    assert.match(data.summary, /Create a product repo/);
    assert.match(data.artifacts.usage, /crew init <dir>/);
    assert.ok(data.artifacts.args.some((a) => a.name === 'dir' && a.required && a.positional));
    assert.ok(data.artifacts.args.some((a) => a.name === 'solo' && a.type === 'boolean'));
  }
});

test('help neither runs a configured check nor writes a receipt or metrics', (t) => {
  const cwd = fixture(t);
  writeFileSync(join(cwd, 'crew.config.json'), JSON.stringify({ check: [{ name: 'probe', run: 'echo ran > ran.txt' }] }));
  const { status, data } = crew(cwd, ['check', '--help']);
  assert.equal(existsSync(join(cwd, 'ran.txt')), false);
  assert.equal(existsSync(join(cwd, '.crew')), false);
  assert.equal(status, 0);
  assert.match(data.summary, /Run the checks/);
  assert.ok(data.artifacts.args.some((a) => a.name === 'cwd'), 'help includes shared flags');
});

test('mcp help describes the server without starting it', (t) => {
  const cwd = fixture(t);
  const { status, data } = crew(cwd, ['mcp', '--help']);
  assert.equal(status, 0);
  assert.equal(data.status, 'success');
  assert.match(data.summary, /Start the MCP server/);
});

test('unknown flag prevents init from creating a folder and lists known flags', (t) => {
  const cwd = fixture(t);
  const { status, data } = crew(cwd, ['init', 'not-created', '--dry-run']);
  assert.equal(existsSync(join(cwd, 'not-created')), false);
  assert.equal(status, 1);
  assert.equal(data.error.code, 'bad_input');
  assert.match(data.summary, /--dry-run/);
  assert.match(data.summary, /--stack/);
  assert.equal(data.error.retry, 'crew init --help');
});

test('unknown flag gets a close suggestion based on the command, including a short flag', (t) => {
  const cwd = fixture(t);
  const typo = crew(cwd, ['task', 'claim', '42', '--no-woktree=true'], { withoutGh: true });
  assert.equal(typo.data.error.code, 'bad_input');
  assert.match(typo.data.summary, /--no-woktree\b/);
  assert.match(typo.data.summary, /Did you mean "--no-worktree"\?/);
  assert.equal(typo.data.error.retry, 'crew task claim --help');
  const short = crew(cwd, ['init', 'not-created', '-x']);
  assert.equal(short.data.error.code, 'bad_input');
  assert.match(short.data.summary, /"-x"/);
  assert.equal(existsSync(join(cwd, 'not-created')), false);
  const helpTypo = crew(cwd, ['check', '--hlep']);
  assert.match(helpTypo.data.summary, /Did you mean "--help"\?/);
});

test('literal help is rejected as idea or question text without calling gh', (t) => {
  const cwd = fixture(t);
  for (const args of [
    ['idea', 'help'],
    ['idea', '--text=help'],
    ['ask', 'help'],
    ['ask', '@fixture', '--text', 'help'],
  ]) {
    const { status, data } = crew(cwd, args, { withoutGh: true });
    assert.equal(status, 1, args.join(' '));
    assert.equal(data.error.code, 'bad_input', args.join(' '));
    assert.match(data.summary, new RegExp('crew ' + args[0] + ' --help'));
    assert.equal(data.error.retry, 'crew ' + args[0] + ' --help');
  }
});

test('explicitly supplied flag-like text is not mistaken for help; known command flags still work', (t) => {
  const cwd = fixture(t);
  const literal = crew(cwd, ['idea', '--text=--help'], { withoutGh: true });
  assert.equal(literal.data.error.code, 'gh_failed', 'with no gh installed the actual command fails locally');
  const valid = crew(cwd, ['init', 'created', '--solo=true', '--hosts=claude']);
  assert.equal(valid.status, 0);
  assert.equal(existsSync(join(cwd, 'created', 'crew.config.json')), true);
});
