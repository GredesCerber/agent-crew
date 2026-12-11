// #67: since 0.16.0 every read of the open PRs was refused by GitHub ("This query requests up to 520,100 possible
// nodes which exceeds the maximum limit of 500,000"), and crew read the refusal as "no open PRs": no reviews or merges
// were handed out, nothing was merged by the scheduled job. GitHub counts the nodes a query could return from the page
// sizes gh asks for, not from the data, so the count depends only on the fields and the limit. No network here: the
// numbers below were measured against a real repository and are pinned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { OPEN_PR_FIELDS, OPEN_PRS_LIMIT, openPrsArgs } from '../src/core/queue.js';

// Measured with gh 2.103.3 (GitHub names the count in its refusal): --limit 50 → 520,100 possible nodes,
// --limit 49 → 509,698. So one PR with these fields costs 10,402 nodes: `commits` alone is 100 commits, each with up
// to 100 authors.
const MEASURED_FIELDS = 'number,title,body,headRefOid,createdAt,isDraft,author,labels,comments,statusCheckRollup,mergeable,isCrossRepository,autoMergeRequest,commits,headRefName'; // headRefName (#96) is one string: the node count is unchanged
const NODES_PER_PR = 10_402;
const GITHUB_MAX_NODES = 500_000;

test('the read of the open PRs stays under GitHub\'s node limit, with room to spare', () => {
  assert.equal(OPEN_PR_FIELDS, MEASURED_FIELDS, 'the fields changed: measure the node count again (gh pr list --limit 100 with these fields names it in the refusal), then update NODES_PER_PR here');
  const nodes = OPEN_PRS_LIMIT * NODES_PER_PR;
  assert.ok(nodes <= GITHUB_MAX_NODES * 0.9, `${OPEN_PRS_LIMIT} PRs could return ${nodes} nodes: GitHub refuses more than ${GITHUB_MAX_NODES}`);
  assert.ok(OPEN_PRS_LIMIT >= 30, 'a team\'s open PRs still fit in one read');
  assert.deepEqual(openPrsArgs(), ['pr', 'list', '--state', 'open', '--limit', String(OPEN_PRS_LIMIT), '--json', MEASURED_FIELDS]);
});

test('every reader of the open PRs asks the one shared list', () => {
  for (const name of ['board', 'digest', 'merge-ready', 'status', 'task']) {
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'commands', `${name}.js`), 'utf8');
    // #69: readOpenPrs() is the same list (it asks openPrsArgs()) with whether it could be read
    assert.ok(src.includes('openPrsArgs(') || src.includes('readOpenPrs('), `${name} reads the open PRs with openPrsArgs() or readOpenPrs()`);
    assert.ok(!src.includes('autoMergeRequest,commits'), `${name} keeps a copy of its own of the fields`);
    assert.ok(!/'--state', 'open', '--limit', '50'/.test(src), `${name} keeps a limit of its own`);
  }
});
