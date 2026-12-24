// #256: the scheduled job of crew.yml is billed by the minute in a private repository, so there it runs every 4 hours
// unless the repository variable CREW_SWEEP says "often". No network: the workflow file is read, gh is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { actionsHealth, ACTIONS_RUNS_ARGS } from '../src/commands/tick.js';
import { scheduleCost } from '../src/commands/doctor.js';
import { planUpgrade } from '../src/commands/upgrade.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const WORKFLOW = join(ROOT, 'templates', 'product', '.github', 'workflows', 'crew.yml');
const yml = readFileSync(WORKFLOW, 'utf8').replace(/\r\n/g, '\n');
const crons = [...yml.matchAll(/^ {4}- cron: "([^"]+)"/gm)].map((m) => m[1]);
const sweep = yml.slice(yml.indexOf('\n  sweep:\n'), yml.indexOf('\n  promote:\n'));

/**
 * The job's own `if`, run with GitHub's rules for the few things it uses: == between strings or booleans, && and ||,
 * toJSON (null for a missing value), a missing variable is an empty string.
 */
function runs({ schedule, event = 'schedule', repository = {}, often, harness = '@gredescerber/agent-crew@1.0.0' }) {
  const raw = /\n {4}if: >-\n((?: {6}.*\n)+)/.exec(sweep)?.[1];
  assert.ok(raw, 'the condition of the sweep job');
  const js = raw.replace(/\s+/g, ' ').trim()
    .replace(/github\.event_name/g, 'E.name').replace(/github\.event\.schedule/g, 'E.schedule')
    .replace(/toJSON\(github\.event\.repository\.private\)/g, 'E.priv').replace(/vars\.CREW_SWEEP/g, 'E.often').replace(/vars\.CREW_HARNESS/g, 'E.harness');
  assert.match(js, /^[\sE.\w'"*/=!&|()-]+$/, 'nothing this test does not know');
  return Function('E', `return (${js});`)({ name: event, schedule, priv: JSON.stringify(repository.private ?? null), often: often ?? '', harness });
}
const [FAST, SLOW] = crons;
const fires = (opts) => [FAST, SLOW].filter((schedule) => runs({ schedule, ...opts }));

test('two schedules: every 15 minutes, and every 4 hours away from the busy minutes', () => {
  assert.equal(crons.length, 2);
  assert.equal(FAST, '*/15 * * * *');
  const [minute, hours] = SLOW.split(' ');
  assert.equal(hours, '*/4');
  assert.ok(Number(minute) % 15 !== 0, 'GitHub delays or drops runs at the start of an hour');
  assert.ok(sweep.includes(`'${FAST}'`), 'the condition names the frequent schedule exactly as it is written above');
});

test('each repository runs on exactly one of them', () => {
  assert.deepEqual(fires({ repository: { private: false } }), [FAST], 'public: every 15 minutes, as before');
  assert.deepEqual(fires({ repository: { private: true } }), [SLOW], 'private (internal ones say private too)');
  assert.deepEqual(fires({ repository: { private: true }, often: 'often' }), [FAST], 'private, asked for');
  assert.deepEqual(fires({ repository: { private: true }, often: 'yes' }), [SLOW], 'any other value changes nothing');
  assert.deepEqual(fires({ repository: {} }), [SLOW], 'unknown: the cheap one');
  assert.deepEqual(fires({ event: 'pull_request', repository: { private: false } }), []);
  assert.deepEqual(fires({ repository: { private: false }, harness: '' }), [], '#266: before crew github setup there is nothing to install');
});

test('the job returns expired tasks, and a hung run cannot cost hours', () => {
  assert.match(sweep, /run: crew task sweep --json/);
  assert.match(sweep, /\n {4}timeout-minutes: 15\n/);
});

const health = (runList, jobs, said) => actionsHealth({ j: (args) => (args[1] === 'list' ? runList : args[1] === 'view' ? { jobs } : said ? [{ message: said }] : null) });
// GitHub's own words, from a run of a repository over its limit
const BILLING = 'The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the \'Billing & plans\' section in your settings';
const run = (conclusion, id = 1) => ({ databaseId: id, conclusion, status: 'completed' });
const skipped = Array.from({ length: 16 }, () => run('skipped'));

test('crew still sees whether Actions work behind the skipped runs', () => {
  const asked = Number(ACTIONS_RUNS_ARGS[ACTIONS_RUNS_ARGS.indexOf('--limit') + 1]);
  assert.ok(asked >= 34, 'two rare runs, with the 16 skipped ones before each');
  assert.equal(health([...skipped, run('success')]).state, 'ok');
  assert.equal(health([...skipped, run('failure')], [{ databaseId: 2, conclusion: 'failure', steps: [] }]).state, 'blocked');
  assert.equal(health(skipped).state, 'unknown');
  const noStep = [{ databaseId: 2, conclusion: 'failure', steps: [] }];
  assert.equal(health([run('failure'), ...skipped, run('success', 2), run('success', 3)], noStep, BILLING).state, 'blocked',
    'the newest run never started: older successes do not hide that the allowance is used up');
  for (const said of [undefined, 'The deployment was rejected']) {
    assert.equal(health([run('failure'), run('success', 2)], noStep, said).state, 'ok', 'no step ran for another reason: Actions work');
  }
  assert.equal(health([run('cancelled'), run('success', 2)], [{ databaseId: 2, conclusion: 'cancelled', steps: [] }]).state, 'ok', 'a cancelled run says nothing');
  assert.equal(health([run('failure'), run('success', 2)], [{ databaseId: 2, conclusion: 'failure', steps: [{ name: 'test' }] }]).state, 'ok', 'red tests: Actions work');
});

test('crew upgrade replaces the old workflow of an installed project', () => {
  const files = { 'crew.config.json': '{}', '.github/workflows/crew.yml': OLD };
  const plan = planUpgrade({ exists: (p) => p in files, read: (p) => files[p], list: () => [] });
  const op = plan.ops.find((o) => o.path === '.github/workflows/crew.yml');
  assert.equal(op.kind, 'update');
  assert.match(op.content, /CREW_SWEEP/);
});

const OLD = 'on:\n  schedule:\n    - cron: "*/15 * * * *" # return expired task leases\njobs:\n  sweep:\n    if: github.event_name == \'schedule\'\n';

test('crew doctor: a private repository with the old schedule is told the price and the way out', () => {
  const note = scheduleCost(OLD, true);
  assert.match(note, /2,900 minutes a month/);
  assert.match(note, /crew upgrade --apply/);
  assert.equal(scheduleCost(OLD.replace(/\n/g, '\r\n'), true), note);
  for (const cron of ["cron:  '*/15 * * * *'", 'cron: */15 * * * *']) assert.equal(scheduleCost(OLD.replace('cron: "*/15 * * * *"', cron), true), note, cron);
  assert.equal(scheduleCost(OLD, false), null, 'a public repository pays nothing');
  assert.equal(scheduleCost(OLD, undefined), null, 'unknown: no guess');
  assert.equal(scheduleCost(yml, true), null, 'the new workflow');
  assert.equal(scheduleCost(OLD.replace('*/15', '7 */6').replace(' * * * *"', ' * * *"'), true), null, 'their own rare schedule');
  assert.equal(scheduleCost(null, true), null);
});
