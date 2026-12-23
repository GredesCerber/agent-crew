// #154: does Codex trust the project? Reads a fake ~/.codex/config.toml; never the real home, never the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { trustState, parseProjects, codexConfigPath, pathKey } from '../adapters/codex/trust.js';
import adapter from '../adapters/codex/adapter.js';
import { codexTrustNote } from '../src/commands/doctor.js';

const HOME = join('/fake', 'home');
const fake = (files) => (p) => {
  if (p in files) return files[p];
  const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e;
};
const CFG = join(HOME, '.codex', 'config.toml');
const WIN_ROOT = 'C:\\Users\\Me\\Work\\App';

test('trusted: a literal-quoted Windows key matches case-insensitively', () => {
  const toml = `model = "x"\n\n[projects.'c:\\users\\me\\work\\app']\ntrust_level = "trusted"\n`;
  const s = trustState({ root: WIN_ROOT, home: HOME, platform: 'win32', readFile: fake({ [CFG]: toml }) });
  assert.equal(s.state, 'trusted');
  assert.equal(s.config, CFG);
});

test('trusted: a double-quoted POSIX key is case-sensitive and ignores a trailing slash', () => {
  const toml = `[projects."/home/me/App"]\ntrust_level = "trusted"\n`;
  const read = fake({ [CFG]: toml });
  assert.equal(trustState({ root: '/home/me/App/', home: HOME, platform: 'linux', readFile: read }).state, 'trusted');
  assert.equal(trustState({ root: '/home/me/app', home: HOME, platform: 'linux', readFile: read }).state, 'untrusted');
});

test('windows: slashes and a \\\\?\\ prefix do not matter', () => {
  const toml = `[projects.'\\\\?\\C:\\Users\\Me\\Work\\App']\ntrust_level = "trusted"\n`;
  assert.equal(trustState({ root: 'c:/users/me/work/app', home: HOME, platform: 'win32', readFile: fake({ [CFG]: toml }) }).state, 'trusted');
});

test('untrusted: no entry for this project, or another trust_level', () => {
  const other = `[projects.'c:\\other']\ntrust_level = "trusted"\n`;
  const s = trustState({ root: WIN_ROOT, home: HOME, platform: 'win32', readFile: fake({ [CFG]: other }) });
  assert.equal(s.state, 'untrusted');
  assert.match(s.reason, /no entry/);
  const explicit = `[projects.'c:\\users\\me\\work\\app']\ntrust_level = "untrusted"\n`;
  assert.match(trustState({ root: WIN_ROOT, home: HOME, platform: 'win32', readFile: fake({ [CFG]: explicit }) }).reason, /"untrusted"/);
});

test('a trust_level of another table does not count', () => {
  const toml = `[projects.'c:\\users\\me\\work\\app']\nfoo = 1\n\n[projects.'c:\\other']\ntrust_level = "trusted"\n`;
  assert.equal(trustState({ root: WIN_ROOT, home: HOME, platform: 'win32', readFile: fake({ [CFG]: toml }) }).state, 'untrusted');
});

test('missing config: untrusted, with the reason', () => {
  const s = trustState({ root: WIN_ROOT, home: HOME, platform: 'win32', readFile: fake({}) });
  assert.equal(s.state, 'untrusted');
  assert.match(s.reason, /no Codex config/);
});

test('unreadable config: unknown', () => {
  const readFile = () => { const e = new Error('EACCES: denied'); e.code = 'EACCES'; throw e; };
  const s = trustState({ root: WIN_ROOT, home: HOME, platform: 'win32', readFile });
  assert.equal(s.state, 'unknown');
  assert.match(s.reason, /could not read/);
});

test('CODEX_HOME moves the config file', () => {
  const dir = join('/custom', 'codex');
  const file = join(dir, 'config.toml');
  assert.equal(codexConfigPath({ env: { CODEX_HOME: dir }, home: HOME }), file);
  assert.equal(codexConfigPath({ env: {}, home: HOME }), CFG);
  const toml = `[projects.'c:\\users\\me\\work\\app']\ntrust_level = "trusted"\n`;
  // the file under the real default home would say untrusted; CODEX_HOME wins
  const read = fake({ [file]: toml, [CFG]: '' });
  assert.equal(trustState({ root: WIN_ROOT, env: { CODEX_HOME: dir }, home: HOME, platform: 'win32', readFile: read }).state, 'trusted');
  assert.equal(trustState({ root: WIN_ROOT, env: {}, home: HOME, platform: 'win32', readFile: read }).state, 'untrusted');
});

test('parseProjects: comments, CRLF and other tables', () => {
  const toml = '# c\r\n[projects.\'/a\'] # x\r\ntrust_level = "trusted" # y\r\n[mcp_servers.crew]\r\ntrust_level = "trusted"\r\n';
  assert.deepEqual([...parseProjects(toml)], [['/a', 'trusted']]);
});

const stateFor = (text) => trustState({ root: '/app', home: HOME, env: {}, readFile: fake({ [CFG]: text }) }).state;
const sample = '[projects."/app"]\ntrust_level = "trusted"';

test('#170: sample project tables and trust assignments inside multiline TOML are ignored', () => {
  for (const q of ['"""', "'''"]) {
    const text = `notes = ${q}\n${sample}\n${q} # closed`;
    assert.deepEqual([...parseProjects(text)], []);
    assert.equal(stateFor(text), 'untrusted');
    assert.equal(stateFor(`[projects."/app"]\nnotes = ${q}\ntrust_level = "trusted"\n${q}`), 'untrusted');
    assert.equal(stateFor(`${text}\n${sample}`), 'trusted');
    assert.equal(stateFor(`notes = ${q}same line${q}\n${sample}`), 'trusted');
  }
});

test('#170: escaped quotes, other strings and comments do not change multiline boundaries', () => {
  assert.equal(stateFor(`notes = """\n\\"""\n${sample}\n"""`), 'untrusted');
  assert.equal(stateFor(`# """\nnotes = '"""' # '''\nmore = "'''"\n${sample}`), 'trusted');
  assert.equal(stateFor(`notes = """\nlast quote""""\n${sample}`), 'trusted');
});

test('#170: an ambiguous or unterminated string makes project trust unknown', () => {
  for (const q of ['"""', "'''", '"']) {
    assert.equal(stateFor(`${sample}\nnotes = ${q}unfinished`), 'unknown');
    assert.equal(stateFor(`notes = ${q}unfinished\n${sample}`), 'unknown');
  }
});

test('pathKey and the adapter exports', () => {
  assert.equal(pathKey('C:\\A\\B\\', 'win32'), 'c:/a/b');
  assert.equal(typeof adapter.trustState, 'function');
});

test('the untrusted note names the one step', () => {
  const note = codexTrustNote({ reason: 'the project has no entry' });
  assert.match(note, /accept the trust prompt/);
  assert.doesNotMatch(note, /codex --trust/, '#224: there is no such flag');
});

test('#172 trust recorded on the main repository root covers a task worktree', async () => {
  const { projectRoots } = await import('../adapters/codex/trust.js');
  const wt = 'C:\\Users\\me\\app.worktrees\\12';
  const git = (args) => (args[1] === '--show-toplevel' ? 'C:/Users/me/app.worktrees/12' : 'C:/Users/me/app/.git');
  const roots = projectRoots(wt, git);
  assert.deepEqual(roots, [wt, 'C:/Users/me/app.worktrees/12', 'C:/Users/me/app']);
  const cfg = join(HOME, '.codex', 'config.toml');
  const toml = "[projects.'c:\\users\\me\\app']\ntrust_level = \"trusted\"\n";
  const s = trustState({ root: wt, roots, home: HOME, platform: 'win32', readFile: (p) => { if (p === cfg) return toml; throw Object.assign(new Error('x'), { code: 'ENOENT' }); } });
  assert.equal(s.state, 'trusted');
});

test('#172 an explicit entry on the folder itself beats a trusted repository root', () => {
  const cfg = join(HOME, '.codex', 'config.toml');
  const toml = "[projects.'/home/me/app']\ntrust_level = \"trusted\"\n[projects.'/home/me/app.worktrees/3']\ntrust_level = \"untrusted\"\n";
  const read = (p) => { if (p === cfg) return toml; throw Object.assign(new Error('x'), { code: 'ENOENT' }); };
  const s = trustState({ root: '/home/me/app.worktrees/3', roots: ['/home/me/app.worktrees/3', '/home/me/app'], home: HOME, platform: 'linux', readFile: read });
  assert.equal(s.state, 'untrusted');
  assert.equal(trustState({ root: '/home/me/other', roots: ['/home/me/other'], home: HOME, platform: 'linux', readFile: read }).state, 'untrusted');
});

test('#172 outside git the only candidate is the folder itself', async () => {
  const { projectRoots } = await import('../adapters/codex/trust.js');
  assert.deepEqual(projectRoots('/tmp/x', () => null), ['/tmp/x']);
});
