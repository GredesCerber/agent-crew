// #131: argument parsing must not turn a mistake into a different value (CLI and MCP).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { findCommand, parseArgs, validate, coerceArgs } from '../src/core/registry.js';
import { callTool } from '../src/mcp/server.js';

const claim = findCommand(['task', 'claim']); // id: number (positional), no_worktree: boolean
const commit = findCommand(['commit']); // m: string
const worker = findCommand(['worker']); // max_tasks: number, dry_run: boolean

test('--key=value keeps everything after the first =', () => {
  assert.equal(parseArgs(commit, ['--m=a=b=c']).m, 'a=b=c');
  assert.equal(parseArgs(commit, ['-m=x=y']).m, 'x=y');
});

test('a known non-boolean argument without a value is an error, not true or 1', () => {
  for (const words of [['--max-tasks'], ['--max-tasks', '--dry-run'], ['--max-tasks=']]) {
    const opts = parseArgs(worker, words);
    assert.notEqual(opts.max_tasks, 1, words.join(' '));
    assert.match(validate(worker, opts), /max_tasks/, words.join(' '));
  }
  const m = parseArgs(commit, ['-m']);
  assert.notEqual(m.m, true);
  assert.match(validate(commit, m), /m needs a value/);
});

test('a value is still read from the next word or after =', () => {
  assert.deepEqual(parseArgs(worker, ['--max-tasks', '2', '--dry-run']), { max_tasks: 2, dry_run: true });
  assert.equal(validate(worker, parseArgs(worker, ['--host', 'codex', '--max-tasks=3'])), null);
  assert.equal(parseArgs(commit, ['-m', 'fix: x']).m, 'fix: x');
});

test('boolean values: true/false/1/0/yes/no in any case; anything else is bad input', () => {
  for (const [v, want] of [['false', false], ['FALSE', false], ['0', false], ['no', false], ['true', true], ['1', true], ['Yes', true]]) {
    assert.equal(parseArgs(claim, ['42', `--no-worktree=${v}`]).no_worktree, want, v);
  }
  assert.match(validate(claim, parseArgs(claim, ['42', '--no-worktree=maybe'])), /no_worktree must be true or false/);
  assert.deepEqual(parseArgs(claim, ['42', '--no-worktree']), { id: 42, no_worktree: true });
});

test('a value that starts with a single - is still a value; an empty positional has no --flag hint', () => {
  assert.equal(parseArgs(worker, ['--max-tasks', '-5']).max_tasks, -5);
  assert.equal(parseArgs(commit, ['-m', '-x']).m, '-x');
  assert.match(validate(worker, parseArgs(worker, ['--host', 'codex', '--dry-run='])), /dry_run must be true or false/);
  assert.equal(validate(claim, parseArgs(claim, [''])), 'id needs a value');
});

test('unknown flags keep the old behaviour', () => {
  assert.equal(parseArgs(claim, ['42', '--whatever']).whatever, true);
  assert.equal(parseArgs(claim, ['42', '--whatever', 'x']).whatever, 'x');
});

test('MCP arguments are coerced by the spec', () => {
  assert.deepEqual(coerceArgs(claim, { id: '42', no_worktree: 'false' }), { id: 42, no_worktree: false });
  assert.deepEqual(coerceArgs(claim, { id: 42, no_worktree: 'TRUE' }), { id: 42, no_worktree: true });
  assert.equal(coerceArgs(commit, { m: 5 }).m, '5');
  assert.equal(coerceArgs(claim, { id: 1, no_worktree: 0 }).no_worktree, false);
  assert.equal('m' in coerceArgs(commit, { m: null }), false);
  // values it cannot read stay as they are, so validate reports them
  assert.equal(coerceArgs(claim, { id: 'abc' }).id, 'abc');
  assert.equal(coerceArgs(claim, { id: '' }).id, '');
});

test('validate checks the types, so a wrong MCP value is bad input', () => {
  assert.match(validate(claim, { id: 42, no_worktree: 'false' }), /no_worktree must be true or false/);
  assert.match(validate(claim, { id: '42' }), /id must be a number/);
  assert.match(validate(commit, { m: true }), /m must be a string/);
  assert.equal(validate(claim, { id: 42, no_worktree: false }), null);
});

test('callTool rejects unreadable values before the command runs', async () => {
  const r = await callTool('crew_task_claim', { id: 'abc' });
  assert.equal(r.status, 'error');
  assert.equal(r.error.code, 'bad_input');
  assert.match(r.summary, /id must be a number/);
  const b = await callTool('crew_task_claim', { id: 1, no_worktree: 'maybe' });
  assert.equal(b.error.code, 'bad_input');
  assert.match(b.summary, /no_worktree must be true or false/);
});
