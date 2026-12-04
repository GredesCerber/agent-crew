// #74: crew kickoff --apply called every assignee a non-collaborator whenever the membership check failed, whatever the
// reason. Only GitHub's 404 means "not a collaborator"; a refused or failed call means crew does not know. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { prdRevision, approvalComment, PRD_APPROVAL_LABEL } from '../src/core/prd.js';
import { runKickoff } from '../src/commands/kickoff.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';

const AREAS = DEFAULT_CONFIG.areas;
const block = (kind, lines) => ['```crew-' + kind, ...lines, '```', ''].join('\n');
const t = (id, area) => block('task', [`id: ${id}`, `title: Task ${id}`, `area: ${area}`, 'tier: mid', `goal: goal ${id}`, 'acceptance:', `  - Given A When B Then C ${id}`]);
const skel = block('task', ['id: T1', 'title: Skeleton', 'area: infra', 'tier: high', 'risk: high', 'skeleton: true', 'goal: skeleton', 'acceptance:', '  - Given repo When start Then health ok', 'tests: [e2e]']);
const PRD = '<!-- crew:prd status: approved by: cap at: 2026-11-10T08:00:00Z -->\n'
  + block('team', ['cap: api, infra, review', 'bob: web', 'dana: design']) + skel + t('T2', 'api') + t('T3', 'web') + t('T4', 'design');

function project() {
  const root = mkdtempSync(join(tmpdir(), 'crew-074-'));
  writeFileSync(join(root, 'crew.config.json'), '{}');
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'prd.md'), PRD);
  return root;
}

const NOT_FOUND = { code: 1, stdout: '{"message":"Not Found","status":"404"}', stderr: 'gh: Not Found (HTTP 404)' };
const FORBIDDEN = { code: 1, stdout: '', stderr: 'gh: Forbidden (HTTP 403)' };

/** members: login → the answer of gh api repos/{owner}/{repo}/collaborators/<login>; a login not listed is a member. */
function fakeGh(members = {}) {
  const calls = [];
  let n = 1;
  const labels = ['epic', ...Object.keys(AREAS).map((a) => `area:${a}`), 'status:ready', 'status:waiting', 'status:needs-spec', 'tier:mid', 'tier:high', 'risk:med', 'risk:high'];
  const approved = [{ number: 50, comments: [{ body: approvalComment({ rev: prdRevision(PRD), login: 'cap' }), author: { login: 'cap' }, authorAssociation: 'OWNER' }] }];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'api' && args[1] === 'user') return { code: 0, stdout: 'cap\n', stderr: '' };
    if (args[0] === 'api' && /\/collaborators\//.test(args[1])) return members[args[1].split('/').pop()] ?? { code: 0, stdout: '', stderr: '' };
    if (args[0] === 'label') return { code: 0, stdout: JSON.stringify(labels.map((name) => ({ name }))), stderr: '' };
    if (args[0] === 'issue' && args[1] === 'list') return { code: 0, stdout: args.includes(PRD_APPROVAL_LABEL) ? JSON.stringify(approved) : '[]', stderr: '' };
    if (args[0] === 'issue' && args[1] === 'create') return { code: 0, stdout: `https://github.com/a/b/issues/${n++}`, stderr: '' };
    return { code: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` };
  };
  return { gh, calls };
}
const run = (gh) => runKickoff({ apply: true }, { root: project(), areas: AREAS, sleep: async () => {}, gh, captain: 'cap', publish: () => ({ state: 'done' }) });
const created = (calls) => calls.filter((a) => a[0] === 'issue' && a[1] === 'create').length;

test('#74 a membership check that is refused is not "not a collaborator": kickoff creates the tasks and says what it could not check', async () => {
  const f = fakeGh({ cap: FORBIDDEN, bob: FORBIDDEN, dana: FORBIDDEN });
  const r = await run(f.gh);
  assert.notEqual(r.error?.code, 'team_not_collaborator', 'a refused call says nothing about membership');
  assert.equal(r.status, 'warning', JSON.stringify(r));
  assert.equal(created(f.calls), 4, 'the four tasks are created');
  const line = r.next_actions.find((a) => /collaborator/.test(a));
  assert.ok(line, 'the result names the check that could not be made');
  assert.match(line, /cap, bob, dana/, 'it names the logins');
  assert.match(line, /HTTP 403/, 'it names the cause as gh gave it');
  assert.deepEqual(r.artifacts.members_unchecked, ['cap', 'bob', 'dana']);
});

test('#74 GitHub answers 404 for a login: kickoff still refuses, names only that login and creates nothing', async () => {
  const f = fakeGh({ dana: NOT_FOUND });
  const r = await run(f.gh);
  assert.equal(r.error?.code, 'team_not_collaborator');
  assert.deepEqual(r.artifacts.outsiders, ['dana']);
  assert.equal(created(f.calls), 0);
});

test('#74 a real outsider wins over an unchecked login: the refusal names the outsider, not the login crew could not check', async () => {
  const f = fakeGh({ bob: FORBIDDEN, dana: NOT_FOUND });
  const r = await run(f.gh);
  assert.equal(r.error?.code, 'team_not_collaborator');
  assert.deepEqual(r.artifacts.outsiders, ['dana'], 'bob is unknown, not an outsider');
  assert.equal(created(f.calls), 0);
});

test('#74 every login checks out: no warning about membership and no members_unchecked', async () => {
  const f = fakeGh();
  const r = await run(f.gh);
  assert.equal(r.status, 'success', JSON.stringify(r));
  assert.equal(r.artifacts.members_unchecked, undefined);
});
