import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import claude from '../adapters/claude/adapter.js';
import codex from '../adapters/codex/adapter.js';
import { knownWindows, quotaStop } from '../src/core/quota.js';

const timestamp = '2026-12-18T15:08:25.928Z';
const primary = { used_percent: 6, window_minutes: 300, resets_at: 1797623865 };
const secondary = { used_percent: 40, window_minutes: 10080, resets_at: 1798008519 };
const limits = { limit_id: 'codex', primary, secondary, rate_limit_reached_type: null };
const event = (rate_limits = limits) => JSON.stringify({ timestamp, type: 'event_msg', payload: { type: 'token_count', rate_limits } });
const short = { label: '5h', used_percent: 6, resets_at: new Date(primary.resets_at * 1000).toISOString() };
const weekly = { label: 'weekly', used_percent: 40, resets_at: new Date(secondary.resets_at * 1000).toISOString() };

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'crew-quota-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { CODEX_HOME: join(home, 'custom'), CLAUDE_USAGE_SNAPSHOT: join(home, 'snapshot.json') };
  const rollout = (text, name = 'a', mtime = 1, day = '18') => {
    const file = join(env.CODEX_HOME, 'sessions', '2026', '12', day, `rollout-${name}.jsonl`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    utimesSync(file, mtime, mtime);
  };
  return { env, home, rollout };
}

test('Codex reads the last limits event across blocks and skips a partial final line', (t) => {
  const f = fixture(t);
  f.rollout([event({ primary }), event(), 'x'.repeat(65500), '{"rate_limits":'].join('\n'));
  const q = codex.quota(f);
  assert.deepEqual(q.windows, [short, weekly]);
  assert.equal(q.read_at, timestamp);
  assert.ok(q.source);
});

test('Codex finds nested limits and labels by minutes, skipping unknown durations', (t) => {
  const f = fixture(t);
  const rate_limits = { primary: secondary, secondary: { ...primary, window_minutes: 60 } };
  f.rollout(JSON.stringify({ timestamp, other: [{ nested: { rate_limits } }] }));
  assert.deepEqual(codex.quota(f).windows, [weekly]);
  f.rollout(event({ primary: { ...primary, window_minutes: 60 } }));
  assert.equal(codex.quota(f), null);
});

test('Codex visits the newest day first, then files by mtime, skipping files without readings', (t) => {
  const f = fixture(t);
  f.rollout(event({ primary }), 'old', 5, '17');
  f.rollout(event({ primary }), 'z', 1);
  f.rollout(event({ secondary }), 'a', 2);
  f.rollout('{}', 'empty', 3);
  assert.deepEqual(codex.quota(f).windows, [weekly]);
  for (let i = 4; i <= 7; i++) f.rollout('{}', String(i), i);
  assert.equal(codex.quota(f), null, 'only five files are read');
});

test('Codex returns unknown for missing sessions or malformed data', (t) => {
  const f = fixture(t);
  assert.equal(codex.quota(f), null);
  for (const text of ['{"rate_limits":', event({ primary: { ...primary, used_percent: '99' } }), event({ primary: null })]) {
    f.rollout(text);
    assert.equal(codex.quota(f), null);
  }
});

test('Codex clears a five-hour stop at reset without a fresh reading', async (t) => {
  const f = fixture(t);
  f.rollout(event({ ...limits, primary: { ...primary, used_percent: 100 }, rate_limit_reached_type: 'rate_limit_reached' }));
  const adapter = { quota: () => codex.quota(f) };
  assert.deepEqual(await quotaStop(adapter, 5, Date.parse(timestamp)), {
    quota: [{ ...short, used_percent: 100 }, weekly], resets_at: short.resets_at,
  });
  assert.equal(await quotaStop(adapter, 5, Date.parse(short.resets_at)), null);
});

test('Codex raises only the higher usage, preferring five hours on ties even when secondary', (t) => {
  const f = fixture(t);
  f.rollout(event({
    primary: { ...primary, used_percent: 30 }, secondary: { ...secondary, used_percent: 98 },
    rate_limit_reached_type: 'rate_limit_reached',
  }));
  assert.deepEqual(codex.quota(f).windows, [{ ...short, used_percent: 30 }, { ...weekly, used_percent: 100 }]);
  for (const used_percent of [40, 95]) {
    f.rollout(event({
      primary: secondary, secondary: { ...primary, used_percent },
      rate_limit_reached_type: 'workspace_member_credits_depleted',
    }));
    assert.deepEqual(codex.quota(f).windows, [weekly, { ...short, used_percent: 100 }]);
  }
});

test('Codex skips per-model buckets across lines and files and accepts missing or null limit_id', (t) => {
  const f = fixture(t);
  const other = event({ limit_id: 'gpt-other', primary });
  f.rollout(other, 'newer', 2);
  for (const limit_id of ['codex', undefined, null]) {
    f.rollout([event({ ...limits, limit_id }), other].join('\n'));
    assert.deepEqual(codex.quota(f).windows, [short, weekly]);
  }
});

test('Claude reads an optional snapshot and maps 7d to weekly', (t) => {
  const { home, env } = fixture(t);
  const data = JSON.stringify({ checked_at: timestamp, windows: [short, { ...weekly, label: '7d' }] });
  writeFileSync(env.CLAUDE_USAGE_SNAPSHOT, data);
  const q = claude.quota({ home, env });
  assert.equal(q.read_at, timestamp);
  assert.deepEqual(q.windows, [short, weekly]);
  assert.ok(q.source);
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', 'usage-snapshot.json'), data);
  assert.deepEqual(claude.quota({ home, env: {} }), q);
});

test('Claude returns unknown for missing or malformed snapshots', (t) => {
  const f = fixture(t);
  assert.equal(claude.quota(f), null);
  for (const data of ['{', '{}', JSON.stringify({ checked_at: timestamp, windows: [{ ...short, resets_at: 'soon' }] }),
    JSON.stringify({ checked_at: 'bad', windows: [short] })]) {
    writeFileSync(f.env.CLAUDE_USAGE_SNAPSHOT, data);
    assert.equal(claude.quota(f), null);
  }
});

test('usage remains a lower bound until reset or until the reading is over eight days old', () => {
  const now = Date.parse(timestamp);
  const windows = [weekly, { ...short, resets_at: timestamp }, { ...short, resets_at: null },
    { ...short, resets_at: new Date(now - 1).toISOString() }];
  const atAge = (age) => knownWindows({ windows, read_at: new Date(now - age).toISOString() }, now);
  const eightDays = 8 * 86400_000;
  assert.deepEqual(atAge(eightDays), [weekly]);
  assert.deepEqual(atAge(eightDays + 1), []);
});
