// #70: since 2 December 2026 GitHub blocks the pull_request_target event in public repositories that have no Actions
// event policy of their own. crew-guard starts from that event, so in a public project its runs end as
// startup_failure before any job, and a PR gets its status only when the scheduled job recomputes it. Nothing said so:
// crew doctor reported "actions: ok". Now crew doctor names it, and crew github setup says what a person has to allow.
// No network: the runs are handed in, gh is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { guardTrigger, doctorReads, GUARD_RUNS_ARGS, PRT_POLICY_URL } from '../src/commands/doctor.js';
import setup from '../src/commands/github.js';

const run = (conclusion, { status = 'completed', priv = false } = {}) => ({ status, conclusion, private: priv });

test('crew doctor: a public repo whose crew-guard runs end as startup_failure is told about GitHub\'s policy', () => {
  const t = guardTrigger([run('startup_failure'), run('startup_failure'), run('startup_failure'), run('success')]);
  assert.equal(t.cause, 'policy');
  assert.match(t.note, /pull_request_target/);
  assert.match(t.note, /public repositor/);
  assert.match(t.note, /latest 3 run\(s\)/, 'the failures in a row, newest first');
  assert.match(t.note, /Actions event policy/);
  assert.ok(t.note.includes(PRT_POLICY_URL));
  assert.match(t.note, /scheduled job/, 'what still sets the status meanwhile');

  // a run that is still going says nothing yet: the newest finished one decides
  assert.equal(guardTrigger([run(null, { status: 'in_progress' }), run('startup_failure')]).cause, 'policy');
});

test('crew doctor: the same failure in a private repo is not blamed on the policy', () => {
  const t = guardTrigger([run('startup_failure', { priv: true })]);
  assert.equal(t.cause, 'startup');
  assert.doesNotMatch(t.note, /public repositor/);
  assert.match(t.note, /startup_failure/);
  assert.match(t.note, /gh run list --workflow crew-guard\.yml/);
});

test('crew doctor: runs that start, no runs and a failed lookup say nothing', () => {
  assert.equal(guardTrigger([run('success'), run('startup_failure')]), null, 'it starts again: the newest finished run decides');
  assert.equal(guardTrigger([run('failure')]), null, 'a red guard is a guard that ran');
  assert.equal(guardTrigger([run(null, { status: 'queued' })]), null);
  assert.equal(guardTrigger([]), null);
  assert.equal(guardTrigger(null), null);
  assert.equal(guardTrigger('gh failed'), null);
});

test('crew doctor asks for the crew-guard runs together with its other reads, in a project only', () => {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const d = doctorReads({ root: '/proj', project: true, platform: 'linux' });
  const read = d.find((c) => c.cmd === 'gh' && same(c.args, GUARD_RUNS_ARGS));
  assert.ok(read, 'the runs are among the reads');
  assert.equal(read.cwd, '/proj');
  assert.equal(GUARD_RUNS_ARGS[0], 'api', 'REST: it also works where GraphQL is blocked');
  assert.match(GUARD_RUNS_ARGS[1], /workflows\/crew-guard\.yml\/runs\?event=pull_request_target/);
  assert.ok(!GUARD_RUNS_ARGS.some((a) => ['-X', '--method', '-f', '-F'].includes(a)), 'a read');
  assert.ok(!doctorReads({ root: '/x', project: false, platform: 'linux' }).some((c) => same(c.args, GUARD_RUNS_ARGS)));
});

test('crew github setup says what a public repo needs for crew-guard to start, in the dry run and after --apply', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'crew-prt-'));
  const about = (r) => r.next_actions.find((a) => /pull_request_target/.test(a));

  // the dry run makes no GitHub calls, so it cannot know whether the repo is public: it says "if"
  const dry = await setup.run({ repo: 'o/proj', cwd }, { run: () => { throw new Error('a dry run calls nothing'); } });
  assert.equal(dry.status, 'success', JSON.stringify(dry));
  assert.match(about(dry), /public/);
  assert.match(about(dry), /Actions event policy/);
  assert.ok(about(dry).includes(PRT_POLICY_URL));
  assert.equal(dry.next_actions.at(0), 'crew github setup --repo o/proj --apply', 'the next command stays first');

  const res = (stdout = '', code = 0, stderr = '') => ({ code, stdout, stderr });
  const writes = [];
  const gh = (cmd, args) => {
    if (cmd !== 'gh') return res('', 1, `unexpected ${cmd}`);
    if (args[0] === 'auth') return res('');
    if (args[0] === 'variable') return res('', 1, 'variable CREW_HARNESS was not found');
    if (args[0] === 'api' && !args.includes('-X')) return /\/protection$/.test(args[1]) ? res('', 1, 'gh: Branch not protected (HTTP 404)') : res('{}');
    if (args[0] === 'api') { writes.push(args[args.indexOf('-X') + 2]); return res('{}'); }
    return res('', 1, `unexpected gh ${args.join(' ')}`);
  };
  const done = await setup.run({ repo: 'o/proj', cwd, apply: true }, { run: gh });
  assert.equal(done.status, 'success', JSON.stringify(done));
  assert.match(about(done), /Actions event policy/);
  assert.ok(!writes.some((p) => /polic/i.test(p)), 'crew does not change the Actions policy itself');
});
