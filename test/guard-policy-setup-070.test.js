// #70, step 2: crew github setup --apply lets crew-guard start in a public repository without a manual step. GitHub
// blocks pull_request_target there by default; a repo admin allows it in an Actions event policy. Setup now creates
// that policy itself, for the one file .github/workflows/crew-guard.yml and the events that workflow starts from.
// It is careful: a private repo is left alone, policies a person made are never changed, and a policy that cannot be
// set is a warning with the manual way, not a failed setup. No network: gh is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import setup, { guardPolicyBody, GUARD_POLICY_NAME, GUARD_WORKFLOW, GUARD_EVENTS } from '../src/commands/github.js';
import { PRT_POLICY_URL } from '../src/core/guard.js';

const POLICIES = 'repos/o/proj/actions/policies';
const res = (stdout = '', code = 0, stderr = '') => ({ code, stdout, stderr });
const cwd = () => mkdtempSync(join(tmpdir(), 'crew-policy-'));

/** A gh that answers like a repo with no protection and no pin; priv, policies, list and write shape the rest. */
function stub({ priv = false, policies = [], repo = null, list = null, write = null } = {}) {
  const calls = [];
  const sh = (cmd, args, opts = {}) => {
    if (cmd !== 'gh') return res('', 1, `unexpected ${cmd}`);
    if (args[0] === 'auth') return res('');
    if (args[0] === 'variable') return res('', 1, 'variable CREW_HARNESS was not found');
    if (args[0] !== 'api') return res('', 1, `unexpected gh ${args.join(' ')}`);
    const writes = args.includes('-X');
    const method = writes ? args[args.indexOf('-X') + 1] : 'GET';
    const path = writes ? args[args.indexOf('-X') + 2] : args[1];
    calls.push({ method, path, body: opts.input ? JSON.parse(opts.input) : null });
    if (!writes) {
      if (/\/protection$/.test(path)) return res('', 1, 'gh: Branch not protected (HTTP 404)');
      if (path === 'repos/o/proj') return repo ?? res(JSON.stringify({ private: priv }));
      if (path === POLICIES) return list ?? res(JSON.stringify({ total_count: policies.length, policies }));
      return res('{}');
    }
    if (path.startsWith(POLICIES)) return write ?? res('{"id":7}');
    return res('{}');
  };
  return { sh, calls, policyCalls: () => calls.filter((c) => c.path.startsWith(POLICIES)) };
}
const apply = (s, extra = {}) => setup.run({ repo: 'o/proj', cwd: cwd(), apply: true, ...extra }, { run: s.sh });

test('the policy names one file and exactly the events crew-guard.yml starts from', () => {
  assert.deepEqual(guardPolicyBody(), {
    name: GUARD_POLICY_NAME,
    enforcement: 'active',
    conditions: { workflow_path: { include: ['.github/workflows/crew-guard.yml'], exclude: [] } },
    rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target', 'issue_comment', 'workflow_dispatch'] } }],
  });
  assert.equal(GUARD_WORKFLOW, '.github/workflows/crew-guard.yml');
  // the list is an allowlist for that file: an event the workflow starts from and the policy lacks would be blocked
  const yml = readFileSync(join(import.meta.dirname, '..', 'templates', 'product', GUARD_WORKFLOW), 'utf8').replace(/\r\n/g, '\n');
  const on = /^on:\n((?:[ #].*\n|\n)+)/m.exec(yml)[1];
  const events = [...on.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(events.sort(), [...GUARD_EVENTS].sort(), 'GUARD_EVENTS and the triggers of the template workflow moved apart');
});

test('dry run: the policy step is in the plan, and nothing is asked of GitHub', async () => {
  const dry = await setup.run({ repo: 'o/proj', cwd: cwd() }, { run: () => { throw new Error('a dry run calls nothing'); } });
  assert.equal(dry.status, 'success', JSON.stringify(dry));
  const step = dry.artifacts.plan.at(-1);
  assert.equal(step.id, 'actions-policy:crew-guard');
  assert.equal(step.method, 'POST');
  assert.equal(step.path, POLICIES);
  assert.deepEqual(step.body, guardPolicyBody());
  assert.match(step.summary, /public/, 'it says which repositories it is for');
  assert.ok(dry.artifacts.plan.some((s) => s.id === 'branch-protection:main'), 'the protection step is still planned');
  assert.equal(dry.next_actions.at(0), 'crew github setup --repo o/proj --apply');

  const off = await setup.run({ repo: 'o/proj', cwd: cwd(), no_guard_policy: true }, { run: () => { throw new Error('a dry run calls nothing'); } });
  assert.ok(!off.artifacts.plan.some((s) => s.id === 'actions-policy:crew-guard'));
  assert.ok(off.next_actions.some((a) => /--no_guard_policy/.test(a) && a.includes(PRT_POLICY_URL)), JSON.stringify(off.next_actions));
});

test('--apply on a public repo with no Actions policies creates the policy, after everything else', async () => {
  const s = stub();
  const r = await apply(s);
  assert.equal(r.status, 'success', JSON.stringify(r));
  assert.deepEqual(s.policyCalls(), [{ method: 'GET', path: POLICIES, body: null }, { method: 'POST', path: POLICIES, body: guardPolicyBody() }]);
  assert.equal(s.calls.at(-1).method, 'POST', 'the policy comes last: a refusal there leaves the rest applied');
  assert.deepEqual(r.artifacts.policy, { state: 'created' });
  assert.match(r.summary, /crew-guard may start from pull_request_target/);
  assert.ok(s.calls.some((c) => c.method === 'PUT' && /\/protection$/.test(c.path)), 'protection is applied as before');
});

test('--apply again updates crew\'s own policy and makes no second one', async () => {
  const s = stub({ policies: [{ id: 7, name: GUARD_POLICY_NAME, source_type: 'Repository', enforcement: 'active' }] });
  const r = await apply(s);
  assert.equal(r.status, 'success', JSON.stringify(r));
  assert.deepEqual(s.policyCalls().map((c) => [c.method, c.path]), [['GET', POLICIES], ['PUT', `${POLICIES}/7`]]);
  assert.deepEqual(s.policyCalls().at(-1).body, guardPolicyBody());
  assert.deepEqual(r.artifacts.policy, { state: 'updated' });
});

test('policies a person or an organization made are never changed: setup says so and leaves them', async () => {
  const s = stub({ policies: [{ id: 3, name: 'Allow PR target', source_type: 'Repository', enforcement: 'active' }, { id: 9, name: 'Org events', source_type: 'Organization', enforcement: 'active' }] });
  const r = await apply(s);
  assert.equal(r.status, 'warning', JSON.stringify(r));
  assert.deepEqual(s.policyCalls().map((c) => c.method), ['GET'], 'read, not written');
  assert.equal(r.artifacts.policy.state, 'kept');
  const line = r.next_actions.find((a) => /Actions polic/.test(a));
  assert.match(line, /Allow PR target/);
  assert.match(line, /Org events/);
  assert.match(line, /crew doctor/);
  assert.ok(line.includes(PRT_POLICY_URL));
});

test('a private repo is left alone: GitHub does not block the event there', async () => {
  const s = stub({ priv: true });
  const r = await apply(s);
  assert.equal(r.status, 'success', JSON.stringify(r));
  assert.deepEqual(s.policyCalls(), []);
  assert.deepEqual(r.artifacts.policy, { state: 'private' });
  assert.ok(!r.next_actions.some((a) => /polic/i.test(a)));
});

test('a policy that cannot be read or set is a warning with the manual way, not a failed setup', async () => {
  const unreadable = stub({ list: res('', 1, 'gh: Not Found (HTTP 404)') });
  const a = await apply(unreadable);
  assert.equal(a.status, 'warning', JSON.stringify(a));
  assert.deepEqual(unreadable.policyCalls().map((c) => c.method), ['GET'], 'nothing is written over a list that was not read');
  assert.equal(a.artifacts.policy.state, 'unreadable');
  assert.ok(a.next_actions.some((x) => x.includes('HTTP 404') && x.includes(PRT_POLICY_URL)), JSON.stringify(a.next_actions));

  const refused = stub({ write: res('', 1, 'gh: Validation Failed (HTTP 422)') });
  const b = await apply(refused);
  assert.equal(b.status, 'warning', JSON.stringify(b));
  assert.equal(b.artifacts.policy.state, 'failed');
  assert.ok(b.next_actions.some((x) => x.includes('HTTP 422') && x.includes(PRT_POLICY_URL)), JSON.stringify(b.next_actions));
  assert.ok(b.artifacts.results.every((x) => x.ok), 'protection, labels and the variable are applied all the same');

  const unknown = stub({ repo: res('', 1, 'gh: Server Error (HTTP 502)') });
  const c = await apply(unknown);
  assert.equal(c.status, 'warning', JSON.stringify(c));
  assert.deepEqual(unknown.policyCalls(), [], 'not known to be public: nothing is asked or set');
  assert.equal(c.artifacts.policy.state, 'unknown');
});

test('--no_guard_policy: setup does not read or set Actions policies and says the admin does it', async () => {
  const s = stub();
  const r = await apply(s, { no_guard_policy: true });
  assert.equal(r.status, 'warning', JSON.stringify(r));
  assert.deepEqual(s.policyCalls(), []);
  assert.ok(!s.calls.some((c) => c.method === 'GET' && c.path === 'repos/o/proj'), 'the repo is not asked whether it is public');
  assert.ok(r.next_actions.some((a) => /--no_guard_policy/.test(a) && a.includes(PRT_POLICY_URL)));
});
