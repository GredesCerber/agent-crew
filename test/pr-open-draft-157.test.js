// #157: crew pr open refused for things that are not wrong with the work (dirty tree, outdated crew, conflicts) and
// the draft path was unusable. Now those are warnings; a draft opens without a receipt and says so; the receipt is
// still required for a ready PR, and draft -> ready goes through crew pr open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { prOpen, receiptProblem, withChecks, unverifiedLine, protectionNote } from '../src/commands/pr.js';
import { LOCAL_VERSION } from '../src/core/version.js';

const SHA = 'a'.repeat(40);
const RECEIPT = { sha: SHA, dirty: false, green: true, partial: false, outcome: 'pass', results: [{ name: 'test', ok: true }] };
const CFG = { check: [{ name: 'test', run: 'x' }], review: { approvals: 1 } };
const BODY = ['Closes #7', '', '**Agent:** `claude/opus@pc`', '<!-- crew:pr version=0.1.0 -->', '', '## What was done', '- x', '', '## Checks', '- [ ] crew check on aaaaaaa: not verified (crew check has not been run yet)', '', '## Review checklist', '- [ ] a'].join('\n');

/** A fake world: a temp root with an optional receipt, scripted git/gh, and a log of every call. */
function world({ receipt = RECEIPT, existing = null, lookup, mergeError, risk = 'med', dirty = false, conflicts = [], pin = null, protectedMain = true, visibility = 'PRIVATE', config = CFG } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'crew-157-'));
  if (receipt) { mkdirSync(join(root, '.crew')); writeFileSync(join(root, '.crew', 'last-check.json'), JSON.stringify(receipt)); }
  const calls = [];
  const git = (args) => {
    calls.push(['git', ...args]);
    if (args[0] === 'status') return { code: 0, stdout: dirty ? ' M a.js' : '' };
    if (args[0] === 'rev-parse') return { code: 0, stdout: SHA };
    return { code: 0, stdout: '' };
  };
  const gh = (args, opts) => {
    calls.push(['gh', ...args, ...(opts?.input ? [`<<${opts.input}`] : [])]);
    if (args[0] === 'pr' && args[1] === 'view') {
      return lookup ?? (existing ? { code: 0, stdout: JSON.stringify(existing) }
        : { code: 1, stdout: '', stderr: 'no pull requests found for branch "crew/7-thing"' });
    }
    if (args[0] === 'pr' && args[1] === 'merge' && mergeError) return { code: 1, stdout: '', stderr: mergeError };
    if (args[0] === 'pr' && args[1] === 'create') return { code: 0, stdout: 'https://github.com/o/r/pull/9' };
    if (args[0] === 'repo' && args[1] === 'view') return { code: 0, stdout: JSON.stringify({ visibility }) };
    return { code: 0, stdout: '', stderr: '' };
  };
  const deps = {
    loadConfig: () => ({ config, root }),
    git, gh,
    currentBranch: () => 'crew/7-thing',
    viewIssue: () => ({ title: 'Thing', labels: [{ name: `risk:${risk}` }] }),
    setStatus: () => {},
    agentId: () => 'claude/opus@pc',
    checkLease: () => ({ state: 'mine' }),
    pinGate: () => ({ requiredVersion: pin, pinNote: null }),
    mainConflicts: () => conflicts,
    mainProtected: () => protectedMain,
  };
  const has = (...p) => calls.find((c) => p.every((x, i) => c[i + 1] === x));
  const edited = () => calls.find((c) => c[1] === 'pr' && c[2] === 'edit' && c.some((x) => String(x).startsWith('<<')));
  const created = () => calls.find((c) => c[1] === 'pr' && c[2] === 'create');
  return { root, deps, calls, has, edited, created, done: () => rmSync(root, { recursive: true, force: true }) };
}
const run = (w, args = {}) => prOpen.run({ cwd: w.root, summary: 'did x', ...args }, w.deps);
const actions = (r) => (r.next_actions ?? []).join('\n');

test('#170: a failed or unreadable branch lookup cannot authorize an unchecked draft push', (t) => {
  for (const lookup of [
    { code: 1, stderr: 'HTTP 503', stdout: '' },
    { code: 1, stderr: 'timeout', stdout: '{"state":"OPEN","isDraft":true}' },
    { code: 0, stdout: 'not JSON' },
    { code: 0, stdout: 'null' },
  ]) {
    const w = world({ receipt: null, lookup });
    t.after(w.done);
    const r = run(w, { draft: true });
    assert.equal(r.error?.code, 'check_required');
    assert.ok(!w.has('push'));
    assert.ok(!w.created());
  }
});

const open = { url: 'u', state: 'OPEN', number: 9, body: BODY, labels: [], isDraft: false };

for (const existing of [null, { ...open, isDraft: true }]) {
  const path = existing ? 'draft to ready' : 'new PR';
  test(`#221: ${path} with no required review waits for the human by default`, (t) => {
    const w = world({ existing, config: { ...CFG, solo: true, review: { approvals: 0 } } });
    t.after(w.done);
    const r = run(w);
    assert.equal(r.status, 'success', actions(r));
    assert.ok(!w.has('pr', 'merge'));
    assert.equal(r.artifacts.auto_merge, false);
    assert.ok(r.summary.includes(`no review required — auto-merge not enabled; the human merges (after their yes: crew pr merge 9 --expected-head ${SHA})`));
    assert.doesNotMatch(r.summary + actions(r), /new review|crew pr review|--disable-auto/);
  });

  test(`#221: ${path} reports the actual auto-merge gate and how to disable it`, (t) => {
    for (const [review, gate] of [
      [{ approvals: 0, auto_merge: true }, 'green checks'],
      [{ approvals: 1 }, 'green checks and 1 review'],
      [{ approvals: 2 }, 'green checks and 2 reviews'],
    ]) {
      const w = world({ existing, risk: 'low', config: { ...CFG, review } });
      t.after(w.done);
      const r = run(w);
      assert.equal(r.status, 'success', actions(r));
      assert.ok(w.has('pr', 'merge').includes('--auto'));
      assert.equal(r.artifacts.auto_merge, true);
      assert.ok(r.summary.includes(`(auto-merge after ${gate})`), r.summary);
      assert.ok(r.next_actions.includes('gh pr merge 9 --disable-auto'));
      if (!review.approvals) assert.doesNotMatch(r.summary + actions(r), /review/);
    }
  });
}

test('#170: a hold warns when an existing PR still has auto-merge on', (t) => {
  for (const hold of [{ pin: '99.0.0' }, { conflicts: ['a.js'] }]) {
    const w = world({ ...hold, existing: { ...open, autoMergeRequest: { enabledAt: 'yesterday' } } });
    t.after(w.done);
    const r = run(w);
    assert.match(w.has('pr', 'view').at(-1), /autoMergeRequest/);
    assert.equal(r.status, 'warning');
    assert.match(actions(r), /auto-merge stays on/);
    assert.doesNotMatch(actions(r), /auto-merge stays off/);
    assert.ok(!w.has('pr', 'merge'));
  }
});

test('#170: promotion respects high risk on either the issue or the PR', (t) => {
  for (const [risk, labels] of [['low', ['risk:high']], ['high', ['risk:low']], ['med', ['risk:low', 'risk:high']]]) {
    const w = world({ risk, existing: { ...open, isDraft: true, labels: labels.map(name => ({ name })) } });
    t.after(w.done);
    const r = run(w);
    assert.ok(w.has('pr', 'ready', '9'));
    assert.match(r.summary, /risk:high/);
    assert.ok(!w.has('pr', 'merge'));
  }
});

test('#170: a failed auto-merge request during promotion is a warning', (t) => {
  const w = world({ existing: { ...open, isDraft: true }, mergeError: 'merge denied' });
  t.after(w.done);
  const r = run(w);
  assert.ok(w.has('pr', 'merge', 'u', '--auto'));
  assert.match(r.summary, /merge denied/);
  assert.equal(r.status, 'warning');
});

test('#157: a dirty tree is a warning, not a refusal', () => {
  const w = world({ dirty: true });
  const r = run(w);
  assert.ok(!r.error, r.summary);
  assert.equal(r.status, 'warning');
  assert.match(actions(r), /uncommitted changes/);
  assert.ok(w.created());
  w.done();
});

test('#157: an outdated crew is a warning and auto-merge stays off', () => {
  const w = world({ pin: '99.0.0' });
  const r = run(w);
  assert.ok(!r.error, r.summary);
  assert.equal(r.status, 'warning');
  assert.match(actions(r), /uses agent-crew 99\.0\.0/);
  assert.equal(r.artifacts.auto_merge, false);
  assert.ok(!w.has('pr', 'merge'));
  w.done();
});

test('#157: conflicts with main are a warning naming the files, and auto-merge stays off', () => {
  const w = world({ conflicts: ['a.txt', 'b.txt'] });
  const r = run(w);
  assert.ok(!r.error, r.summary);
  assert.equal(r.status, 'warning');
  assert.match(actions(r), /conflicts with main in 2 file\(s\): a\.txt, b\.txt/);
  assert.equal(r.artifacts.auto_merge, false);
  assert.ok(!w.has('pr', 'merge'));
  w.done();
});

test('#157: a clean, protected, verified new PR still enables auto-merge', () => {
  const w = world();
  const r = run(w);
  assert.equal(r.status, 'success', actions(r));
  assert.equal(r.artifacts.auto_merge, true);
  assert.ok(w.has('pr', 'merge'));
  w.done();
});

test('#157: a new draft opens without a receipt and its body says it is not verified', () => {
  const w = world({ receipt: null });
  const r = run(w, { draft: true });
  assert.ok(!r.error, r.summary);
  const c = w.created();
  assert.ok(c.includes('--draft'));
  assert.match(c[c.indexOf('--body') + 1], /## Checks\n- \[ \] crew check on aaaaaaa: not verified \(crew check has not been run yet\)/);
  assert.equal(r.artifacts.verified, false);
  assert.ok(!w.has('pr', 'merge'));
  w.done();
});

test('#157: without --draft and without a receipt the refusal stays', () => {
  const w = world({ receipt: null });
  const r = run(w);
  assert.equal(r.error?.code, 'check_required');
  assert.ok(!w.created());
  w.done();
});

test('#157: a receipt for another commit is refused, and says so', () => {
  const w = world({ receipt: { ...RECEIPT, sha: 'b'.repeat(40) } });
  const r = run(w);
  assert.equal(r.error?.code, 'check_required');
  assert.match(r.error.cause_hint, /was for commit bbbbbbb, this is aaaaaaa/);
  w.done();
});

test('#157: a receipt taken with a dirty tree is refused with the real cause', () => {
  const w = world({ receipt: { ...RECEIPT, dirty: true } });
  const r = run(w);
  assert.equal(r.error?.code, 'check_required');
  assert.match(r.error.cause_hint, /uncommitted changes in the tree/);
  w.done();
});

test('#157: --draft on an existing READY PR still needs the receipt', () => {
  const w = world({ receipt: null, existing: { url: 'u', state: 'OPEN', number: 9, body: BODY, labels: [], isDraft: false } });
  const r = run(w, { draft: true });
  assert.equal(r.error?.code, 'check_required');
  assert.ok(!w.has('push', '-u', 'origin', 'crew/7-thing'));
  w.done();
});

test('#157: an existing draft is pushed without a receipt; its Checks section says not verified', () => {
  const w = world({ receipt: null, existing: { url: 'u', state: 'OPEN', number: 9, body: BODY.replace('not verified (crew check has not been run yet)', 'old'), labels: [{ name: 'risk:med' }, { name: 'agent:claude' }], isDraft: true } });
  const r = run(w, { draft: true });
  assert.ok(!r.error, r.summary);
  assert.ok(w.has('push', '-u', 'origin', 'crew/7-thing'));
  assert.match(w.edited().at(-1), /## Checks\n- \[ \] crew check on aaaaaaa: not verified/);
  assert.ok(!w.has('pr', 'ready'));
  assert.equal(r.artifacts.draft, true);
  w.done();
});

test('#157: draft -> ready through crew pr open needs a receipt', () => {
  const w = world({ receipt: null, existing: { url: 'u', state: 'OPEN', number: 9, body: BODY, labels: [], isDraft: true } });
  const r = run(w);
  assert.equal(r.error?.code, 'check_required');
  assert.ok(!w.has('pr', 'ready'));
  w.done();
});

test('#157: draft -> ready with a green receipt refreshes "## Checks" and marks the PR ready', () => {
  const w = world({ existing: { url: 'u', state: 'OPEN', number: 9, body: BODY, labels: [{ name: 'risk:med' }, { name: 'agent:claude' }], isDraft: true } });
  const r = run(w);
  assert.ok(!r.error, r.summary);
  const body = w.edited().at(-1);
  assert.match(body, /## Checks\n- \[x\] crew check passed on aaaaaaa: ran test\n\n## Review checklist/);
  assert.ok(!body.includes('not verified'));
  assert.ok(w.has('pr', 'ready', '9'));
  assert.equal(r.artifacts.ready, true);
  assert.match(r.summary, /marked ready/);
  w.done();
});

test('#157: the unprotected-main note names the real cause', () => {
  const priv = world({ protectedMain: false, visibility: 'PRIVATE' });
  assert.match(run(priv).summary, /main is not protected \(private repo: main protection needs a paid GitHub plan or a public repo\)/);
  priv.done();
  const pub = world({ protectedMain: false, visibility: 'PUBLIC' });
  const r = run(pub);
  assert.match(r.summary, /protection that waits for check and crew-guard is not set up on main/);
  assert.ok(!/private/.test(r.summary));
  assert.match(actions(r), /crew github setup --apply/);
  assert.equal(r.status, 'warning');
  pub.done();
});

test('#157: helpers', () => {
  assert.equal(receiptProblem({ lc: RECEIPT, sha: SHA, full: true, outcome: 'pass' }), null);
  assert.match(receiptProblem({ lc: null, sha: SHA }), /not been run/);
  assert.equal(unverifiedLine(SHA, 'why'), '- [ ] crew check on aaaaaaa: not verified (why)');
  assert.equal(withChecks('a\n\n## Checks\nold\n\n## B\nx\n', '- new'), 'a\n\n## Checks\n- new\n\n## B\nx\n');
  assert.equal(withChecks('a\n', '- new'), 'a\n\n## Checks\n- new\n');
  assert.match(protectionNote(null).why, /could not be read/);
  assert.ok(LOCAL_VERSION);
});
