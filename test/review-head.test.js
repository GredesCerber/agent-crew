// #4: the verdict must bind to the head the reviewer actually inspected. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prReview } from '../src/commands/pr.js';
import { reviewState, reviewPolicy } from '../src/core/guard.js';
import { prQueue } from '../src/core/queue.js';
import { reviewPrompt } from '../src/commands/worker.js';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const author = 'claude/opus@pc';
const reviewer = 'codex/gpt@box';
const config = { hosts: ['claude', 'codex'] };
const view = { number: 9, state: 'OPEN', headRefOid: OLD, body: 'Closes #5\n\n**Agent:** `claude/opus@pc`', commits: [], comments: [], createdAt: '2026-12-01T00:00:00Z' };
function fixture(head = OLD) {
  const writes = [];
  const deps = {
    loadConfig: () => ({ config, root: '.' }),
    agentId: () => reviewer,
    ghJson: () => ({ ...view, headRefOid: head }),
    gh: args => { writes.push(args); return { code: 0 }; },
  };
  return { deps, writes };
}
const review = (deps, expected_head) => prReview.run({ pr: 9, verdict: 'approve', note: 'review evidence', ...(expected_head === undefined ? {} : { expected_head }) }, deps);
test('stale or malformed reviewed head refuses before any comment', () => {
  for (const sha of [OLD, OLD.slice(0, 7), 'not-a-sha']) {
    const { deps, writes } = fixture(NEW);
    const r = review(deps, sha);
    assert.equal(r.status, 'error');
    assert.equal(r.error.code, sha === OLD ? 'stale_head' : 'bad_input');
    assert.equal(writes.length, 0);
  }
});
test('matching full SHA writes only the reviewed SHA even if head advances during posting', () => {
  const { deps, writes } = fixture();
  const gh = deps.gh;
  deps.gh = args => { deps.ghJson = () => ({ ...view, headRefOid: NEW }); return gh(args); };
  const r = review(deps, OLD.toUpperCase());
  assert.equal(r.status, 'success');
  assert.equal(r.artifacts.sha, OLD);
  assert.equal(r.artifacts.head_pinned, true);
  assert.equal(writes.length, 1);
  const body = writes[0].at(-1);
  assert.match(body, new RegExp('sha=' + OLD));
  assert.doesNotMatch(body, new RegExp('sha=' + NEW));
  const comments = [{ body, authorAssociation: 'MEMBER', author: { login: 'reviewer' } }];
  assert.deepEqual(reviewState(comments, { headSha: NEW, author, policy: reviewPolicy(config) }).approvals, []);
});
test('legacy invocation remains compatible but exposes missing reviewed-head evidence', () => {
  const { deps, writes } = fixture();
  const r = review(deps);
  assert.equal(r.status, 'warning');
  assert.equal(r.artifacts.head_pinned, false);
  assert.match(r.summary, /expected-head/);
  assert.equal(writes.length, 1);
});
test('queue and worker carry the full reviewed head', () => {
  const [item] = prQueue([{ ...view, title: 't', labels: [], mergeable: 'MERGEABLE', statusCheckRollup: [] }], { me: reviewer, config });
  assert.equal(item.kind, 'review');
  assert.equal(item.sha, OLD);
  const prompt = reviewPrompt({ pr: 9, sha: OLD });
  assert.match(prompt, new RegExp('--expected-head ' + OLD));
});
