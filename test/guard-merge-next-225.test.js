// #225: what crew guard says happens next matches the PR: auto-merge only when GitHub has it enabled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import guard from '../src/commands/guard.js';
import { warm, dropWarm } from '../src/core/exec.js';

const answer = (stdout, status = 0) => ({ status, stdout, stderr: '' });
const sha = 'a'.repeat(40);

async function nextActions({ config, autoMergeRequest, risk = 'low' }) {
  const root = mkdtempSync(join(tmpdir(), 'crew-guard-225-'));
  writeFileSync(join(root, 'crew.config.json'), JSON.stringify(config));
  const before = process.cwd();
  process.chdir(root);
  const view = { number: 7, body: 'no task', headRefOid: sha, headRefName: 'fix-x', baseRefOid: 'b'.repeat(40), labels: [{ name: `risk:${risk}` }], createdAt: '2026-12-04T10:00:00Z', comments: [], state: 'OPEN', author: { login: 'dev' } };
  let fields = null;
  const github = (c) => {
    const a = c.args.join(' ');
    if (a.startsWith('pr view 7')) {
      fields = c.args[c.args.indexOf('--json') + 1].split(',');
      // gh answers with the asked fields only
      return answer(JSON.stringify(Object.fromEntries(Object.entries({ ...view, autoMergeRequest }).filter(([k]) => fields.includes(k)))));
    }
    if (a.includes('pulls/7/files')) return answer(JSON.stringify({ filename: 'src/a.js', status: 'modified', additions: 1, deletions: 0, changes: 1, patch: '+x' }));
    if (a.includes('pulls/7/commits')) return answer(JSON.stringify({ sha, message: 'feat: x\n\nAgent: claude@host', parents: [{ sha: 'p' }] }));
    return answer('', 1);
  };
  dropWarm();
  let r;
  try {
    r = await guard.run({ pr: 7 }, { warm: (calls) => warm(calls, { many: (cs) => cs.map(github) }), buildFiles: async () => ({ files: [] }) });
  } finally {
    dropWarm();
    process.chdir(before);
    rmSync(root, { recursive: true, force: true });
  }
  assert.notEqual(r.status, 'error', r.summary);
  return r.next_actions.join('\n');
}

const enabled = { enabledAt: '2026-12-04T10:00:00Z', mergeMethod: 'MERGE' };
const noReview = { review: { approvals: 0 } };
const noReviewAuto = { review: { approvals: 0, auto_merge: true } };

test('auto-merge enabled: it merges the PR', async () => {
  assert.match(await nextActions({ config: noReviewAuto, autoMergeRequest: enabled }), /auto-merge will merge the PR itself/);
});

test('auto-merge not enabled: the PR waits for a merge', async () => {
  const next = await nextActions({ config: noReviewAuto, autoMergeRequest: null });
  assert.doesNotMatch(next, /auto-merge will merge/);
  assert.match(next, /waits for a merge: the human, or the agent `crew task next` hands kind: merge/);
});

test('no review required and review.auto_merge off: the human merges', async () => {
  const next = await nextActions({ config: noReview, autoMergeRequest: null });
  assert.doesNotMatch(next, /auto-merge will merge|kind: merge/);
  assert.match(next, /the human merges/);
});

test('risk:high without auto-merge: the integrator merges; in solo the human does', async () => {
  assert.match(await nextActions({ config: { review: { approvals: 0, approvals_high: 0 } }, autoMergeRequest: null, risk: 'high' }), /integrator merges first/);
  assert.match(await nextActions({ config: { solo: true, review: { approvals: 0, approvals_high: 0 } }, autoMergeRequest: null, risk: 'high' }), /the human merges/);
});
