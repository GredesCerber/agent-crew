// #202 (ADR 0002, step 1): crew help shows the task loop, crew help advanced the rest. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { commands } from '../src/core/registry.js';
import { ADVANCED, MAIN, helpText } from '../src/core/help.js';

const BIN = fileURLToPath(new URL('../bin/crew.js', import.meta.url));
const crew = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
const names = (groups) => Object.values(groups).flatMap((g) => Object.keys(g));

test('every command is in exactly one of the two lists', () => {
  const listed = [...names(MAIN), ...names(ADVANCED)];
  assert.equal(new Set(listed).size, listed.length, 'a name twice');
  const top = new Set([...commands.map((c) => c.name.split(' ')[0]), 'mcp']);
  assert.deepEqual([...top].filter((n) => !listed.includes(n)), [], 'put the new command into a group in src/core/help.js');
  assert.deepEqual(listed.filter((n) => !top.has(n)), [], 'no longer a command');
  assert.equal(names(MAIN).length, 12, 'the short list stays short (ADR 0002)');
});

test('the text names every command once, in its list', () => {
  const [main, advanced] = [helpText(commands), helpText(commands, { advanced: true })];
  for (const c of commands) {
    const [name, ...rest] = c.name.split(' ');
    const here = names(MAIN).includes(name);
    const [text, other] = here ? [main, advanced] : [advanced, main];
    const row = new RegExp(`^  crew ${name} `, 'm');
    assert.match(text, row, c.name);
    assert.doesNotMatch(other, row, c.name);
    if (rest.length) assert.match(text, new RegExp(`^ +(?:[a-z -]+, )*${rest.join(' ')}(?:,|$)`, 'm'), c.name);
  }
  for (const line of [...main.split('\n'), ...advanced.split('\n')]) assert.ok(line.length <= 100, `fits a terminal: ${line}`);
});

test('crew, crew help and --help show the short list; crew help advanced the other; direct help still works', () => {
  const short = crew('help');
  assert.equal(short.status, 0, short.stderr);
  assert.match(short.stdout, /^Work$/m);
  assert.match(short.stdout, /crew help advanced/);
  for (const args of [[], ['--help'], ['-h']]) assert.equal(crew(...args).stdout, short.stdout, args.join(' '));
  assert.match(crew('help', 'advanced').stdout, /^Automation$/m);
  const direct = JSON.parse(crew('merge-ready', '--help', '--json').stdout);
  assert.equal(direct.artifacts.command, 'merge-ready');
});

test('both READMEs show the help as it is', () => {
  for (const f of ['../README.md', '../README.ru.md']) {
    const text = readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const from = helpText(commands).split('\n\nA task goes:')[0].split('\n\n').slice(1).join('\n\n');
    assert.ok(text.includes(from), `${f}: run crew help and paste its groups`);
  }
});
