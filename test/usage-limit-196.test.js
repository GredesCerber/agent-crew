import { test } from 'node:test';
import assert from 'node:assert/strict';
import claude from '../adapters/claude/adapter.js';
import codex from '../adapters/codex/adapter.js';

test('Claude accepts epoch seconds but leaves local reset times unknown', () => {
  const limit = (logTail) => claude.usageLimit({ code: 1, logTail });
  assert.deepEqual(limit('{"result":"Claude AI usage limit reached|1700000000"}'), { resetsAt: '2023-11-14T22:13:20.000Z' });
  assert.deepEqual(limit('5-hour limit reached \u2219 resets 3pm'), { resetsAt: null });
  assert.deepEqual(limit('weekly limit reached'), { resetsAt: null });
  assert.equal(limit('weekly limit configuration'), null);
  // the worker asks only after a failed run; the exit code is not trusted to be non-zero on a limit
  assert.deepEqual(claude.usageLimit({ code: 0, logTail: 'Claude AI usage limit reached' }), { resetsAt: null });
});

test('Codex accepts only a dated reset with a time zone', () => {
  const limit = (logTail) => codex.usageLimit({ code: 1, logTail });
  assert.deepEqual(limit("ERROR: You've hit your usage limit. Try again at 3pm."), { resetsAt: null });
  assert.deepEqual(limit(`{"type":"error","message":"You've hit your usage limit. Please try again at 2026-12-19T15:00:00+03:00."}`),
    { resetsAt: '2026-12-19T12:00:00.000Z' });
});

test('ordinary errors and source code are not subscription limits', () => {
  for (const adapter of [claude, codex]) {
    for (const logTail of ['Error: permission denied', 'throw Error("rate limit reached")', 'const msg = "weekly limit reached";', '']) {
      assert.equal(adapter.usageLimit({ code: 1, logTail }), null);
    }
  }
});
