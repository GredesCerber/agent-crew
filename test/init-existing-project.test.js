// crew init --force in a project that already exists: its .gitignore entries stay, the files crew replaced are named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import init from '../src/commands/init.js';
import { sectionEntries } from '../src/commands/adapters.js';

/** A folder with these files, after crew init --force. run: init again. files: what git add -A would add. */
async function project(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'crew-init-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text, 'latin1');
  }
  const run = async () => { const r = await init.run({ dir, force: true }); assert.equal(r.status, 'success', r.summary); return r; };
  const result = await run();
  const git = spawnSync('git', ['-c', 'core.excludesFile=', 'ls-files', '--others', '--exclude-standard'], { cwd: dir, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  return { result, run, files: new Set(git.stdout.trim().split('\n')), ignore: () => readFileSync(join(dir, '.gitignore'), 'latin1') };
}

test('crew init --force keeps the .gitignore entries a project has and adds its own once', async (t) => {
  const own = '# ours\n/data/\n*.pem\nlocal.settings.json';
  const p = await project(t, { '.gitignore': own, 'data/a.csv': 'x', 'key.pem': 'x', 'local.settings.json': '{}', 'app.js': 'x', '.env': 'A=1', 'web/node_modules/x/i.js': 'x', '.env.example': 'A=' });
  for (const f of ['data/a.csv', 'key.pem', 'local.settings.json', '.env', 'web/node_modules/x/i.js', '.mcp.json']) assert.equal(p.files.has(f), false, `${f} stays ignored`);
  for (const f of ['app.js', '.env.example', 'AGENTS.md']) assert.equal(p.files.has(f), true, `${f} is not ignored`);
  assert.ok(p.ignore().endsWith(`\n\n${own}`), 'the lines of the project are as they were');
  assert.ok(sectionEntries(p.ignore()).includes('.mcp.json'), 'crew task claim finds the local files in their section');
  const once = p.ignore();
  await p.run();
  assert.equal(p.ignore(), once, 'nothing is added twice');
});

test('crew init --force: the !exceptions of a project keep their effect, and .env.example stays ignored where the project says so', async (t) => {
  const p = await project(t, {
    '.gitignore': '.env*\n!.env.test\ndist/*\n!dist/keep.js\n!.claude/skills/ours/\n',
    '.env.test': 'x', '.env.local': 'x', '.env.example': 'x', 'dist/keep.js': 'x', 'dist/out.js': 'x', '.claude/skills/ours/SKILL.md': 'x',
  });
  for (const f of ['.env.test', 'dist/keep.js', '.claude/skills/ours/SKILL.md']) assert.equal(p.files.has(f), true, `${f} is not ignored`);
  for (const f of ['.env.local', '.env.example', 'dist/out.js']) assert.equal(p.files.has(f), false, `${f} is ignored`);
});

test('crew init --force keeps the line endings, the byte order mark and the encoding of .gitignore', async (t) => {
  const mark = '\xEF\xBB\xBF';
  const crlf = await project(t, { '.gitignore': `${mark}*.log\r\n# r\xE9sum\xE9\r\nout/`, 'a.log': 'x', 'out/x': 'x' });
  assert.equal(crlf.files.has('a.log') || crlf.files.has('out/x'), false);
  assert.ok(crlf.ignore().startsWith(`${mark}# crew: local files\r\n`));
  assert.ok(crlf.ignore().endsWith('\r\n\r\n*.log\r\n# r\xE9sum\xE9\r\nout/'));
  assert.equal(/[^\r]\n/.test(crlf.ignore()), false);
  // a section of crew at the end of a file without a final newline: the new entries go into it, each on its line
  const short = await project(t, { '.gitignore': 'out/\r\n# crew: local files\r\n.crew/' });
  assert.deepEqual(sectionEntries(short.ignore()).slice(0, 2), ['.crew/', '.mcp.json']);
  assert.equal(short.ignore().split('# crew: local files').length, 2, 'one section');
  assert.equal(/[^\r]\n/.test(short.ignore()), false);
});

test('crew init --force names the files of the project that now hold its text', async (t) => {
  const p = await project(t, { 'AGENTS.md': 'our rules\n', '.mcp.json': '{"mcpServers":{}}', 'README.md': '# Ours\n', '.gitignore': 'out/\n', 'src/a.js': 'x' });
  assert.deepEqual([...p.result.artifacts.replaced].sort(), ['.mcp.json', 'AGENTS.md']);
  const [look, commit] = [/AGENTS\.md.*Put back what you need/, /git add -A/].map((re) => p.result.next_actions.findIndex((a) => re.test(a)));
  assert.ok(look >= 0 && look < commit, p.result.next_actions.join(' | '));
  const again = await p.run();
  assert.equal(again.artifacts.replaced, undefined, 'the same text again replaces nothing');
});
