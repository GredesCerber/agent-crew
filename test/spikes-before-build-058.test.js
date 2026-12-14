// #58: leaving discovery (crew kickoff --apply) must not strand PRs that were opened during discovery and change
// spikes/. kickoff records build_since next to phase: "build"; crew-guard lets a PR created before it finish its
// spikes/ changes (advisory spike_before_build); a rename out of spikes/ stays spike_in_build for every PR. crew upgrade
// adds build_since to an existing build-phase project from the default branch's history. No network: gh is a stub, git
// runs only on temporary local repositories.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { phaseProblems } from '../src/core/discovery.js';
import { evaluateGuard } from '../src/core/guard.js';
import { runKickoff } from '../src/commands/kickoff.js';
import * as upgradeModule from '../src/commands/upgrade.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { allLabels } from '../src/commands/labels.js';
import { prdRevision, approvalComment, PRD_APPROVAL_LABEL } from '../src/core/prd.js';
import { LOCAL_VERSION } from '../src/core/version.js';

const { default: upgrade, planUpgrade } = upgradeModule;
// read through the module so that a missing export fails its own test, not the whole file
const buildSinceFromHistory = (dir) => upgradeModule.buildSinceFromHistory(dir);

const ROOT = join(import.meta.dirname, '..');
const SINCE = '2026-12-01T12:00:00.000Z';
const BEFORE = '2026-11-28T09:00:00Z';
const AFTER = '2026-12-02T09:00:00Z';

const mod = (filename) => ({ filename, status: 'modified' });
const add = (filename) => ({ filename, status: 'added' });
const del = (filename) => ({ filename, status: 'removed' });
const mv = (from, to) => ({ filename: to, previous_filename: from, status: 'renamed' });

const rulesOf = (files, config, createdAt) => phaseProblems(files, config, { createdAt }).map((p) => p.rule);
const guard = (files, config, createdAt) => evaluateGuard({
  body: 'Closes #1\n**Agent:** `claude@pc`', headSha: 'abcdef1234567', files, commits: [{ sha: 'abcdef1234567', agent: 'claude@pc' }], config, createdAt,
});
const build = (extra = {}) => ({ phase: 'build', build_since: SINCE, ...extra });

// [name, files, config, createdAt, blocking spike_in_build files, files in the spike_before_build advisory]
const CASES = [
  ['before build_since: a file added inside spikes/', [add('spikes/a/try.js')], build(), BEFORE, [], ['spikes/a/try.js']],
  ['before build_since: a file changed inside spikes/', [mod('spikes/a/try.js')], build(), BEFORE, [], ['spikes/a/try.js']],
  ['before build_since: a file removed inside spikes/', [del('spikes/a/try.js')], build(), BEFORE, [], []],
  ['before build_since: a rename inside spikes/', [mv('spikes/a/x.js', 'spikes/b/x.js')], build(), BEFORE, [], ['spikes/b/x.js']],
  ['before build_since: a rename out of spikes/', [mv('spikes/a/client.js', 'src/client.js')], build(), BEFORE, ['src/client.js'], []],
  ['before build_since: a rename into spikes/', [mv('src/client.js', 'spikes/a/client.js')], build(), BEFORE, ['spikes/a/client.js'], []],
  ['before build_since: mixed, only the rename out blocks', [mod('spikes/a/try.js'), mv('spikes/a/c.js', 'web/c.js')], build(), BEFORE, ['web/c.js'], ['spikes/a/try.js']],
  ['after build_since: a file added inside spikes/', [add('spikes/a/try.js')], build(), AFTER, ['spikes/a/try.js'], []],
  ['after build_since: a file changed inside spikes/', [mod('spikes/a/try.js')], build(), AFTER, ['spikes/a/try.js'], []],
  ['after build_since: a file removed inside spikes/', [del('spikes/a/try.js')], build(), AFTER, [], []],
  ['after build_since: a rename out of spikes/', [mv('spikes/a/client.js', 'src/client.js')], build(), AFTER, ['src/client.js'], []],
  ['after build_since: a rename into spikes/', [mv('src/client.js', 'spikes/a/client.js')], build(), AFTER, ['spikes/a/client.js'], []],
  ['created exactly at build_since: judged as after', [mod('spikes/a/try.js')], build(), SINCE, ['spikes/a/try.js'], []],
  ['no build_since: as today', [mod('spikes/a/try.js')], { phase: 'build' }, BEFORE, ['spikes/a/try.js'], []],
  ['an unparsable build_since: treated as absent', [mod('spikes/a/try.js')], build({ build_since: 'yesterday' }), BEFORE, ['spikes/a/try.js'], []],
  ['a number for build_since: treated as absent', [mod('spikes/a/try.js')], build({ build_since: 1 }), BEFORE, ['spikes/a/try.js'], []],
  ['no createdAt: as today', [mod('spikes/a/try.js')], build(), undefined, ['spikes/a/try.js'], []],
  ['an unparsable createdAt: as today', [mod('spikes/a/try.js')], build(), 'not a date', ['spikes/a/try.js'], []],
  ['no phase (old project = build) with build_since: the rule applies', [mod('spikes/a/try.js')], { build_since: SINCE }, BEFORE, [], ['spikes/a/try.js']],
];

for (const [name, files, config, createdAt, blocked, allowed] of CASES) {
  test(`#58 phase rule, ${name}`, () => {
    const problems = phaseProblems(files, config, { createdAt });
    assert.deepEqual(problems.filter((p) => p.rule === 'spike_in_build').flatMap((p) => p.files), blocked, 'spike_in_build files');
    const g = guard(files, config, createdAt);
    const spike = g.problems.find((p) => p.rule === 'spike_in_build');
    assert.deepEqual(spike?.files ?? [], blocked, 'crew-guard blocks the same files');
    const adv = g.advisories.find((a) => a.rule === 'spike_before_build');
    assert.deepEqual(adv?.files ?? [], allowed, 'spike_before_build lists the files finished under the discovery rules');
    if (adv) {
      assert.match(adv.message, /opened while the project was in discovery/);
      assert.match(adv.message, /nothing new goes into spikes\//);
      assert.ok(!g.problems.some((p) => p.rule === 'spike_in_build' && p.files.some((f) => allowed.includes(f))));
    }
    if (!blocked.length && allowed.length) assert.match(g.description, /spike_before_build/, 'the status description names the advisory');
  });
}

test('#58 phase rule: the discovery phase is unchanged, build_since or not', () => {
  for (const createdAt of [BEFORE, AFTER, undefined]) {
    const cfg = { phase: 'discovery', build_since: SINCE };
    assert.deepEqual(rulesOf([mod('spikes/a/try.js'), mod('docs/a.md')], cfg, createdAt), []);
    assert.deepEqual(rulesOf([mod('src/app.js')], cfg, createdAt), ['discovery_phase']);
    assert.deepEqual(guard([mod('src/app.js')], cfg, createdAt).problems, [], 'only an advisory in crew-guard');
    assert.deepEqual(rulesOf([mv('src/app.js', 'spikes/app.js')], cfg, createdAt), ['discovery_phase']);
    assert.ok(!guard([mod('spikes/a/try.js')], cfg, createdAt).advisories.some((a) => a.rule === 'spike_before_build'));
  }
});

test('#58 phase rule: pure, the same answer whatever the clock says', () => {
  const files = [mod('spikes/a/try.js')];
  const a = evaluateGuard({ files, body: 'Closes #1', headSha: 'e'.repeat(40), config: build(), createdAt: BEFORE, now: Date.parse('2020-01-01T00:00:00Z') });
  const b = evaluateGuard({ files, body: 'Closes #1', headSha: 'e'.repeat(40), config: build(), createdAt: BEFORE, now: Date.parse('2030-01-01T00:00:00Z') });
  assert.deepEqual(a.advisories.map((x) => x.rule), b.advisories.map((x) => x.rule));
  assert.deepEqual(a.problems.map((x) => x.rule), b.problems.map((x) => x.rule));
});

// ---------- kickoff ----------

const FORMAT = readFileSync(join(ROOT, 'skills', 'crew-kickoff', 'task-format.md'), 'utf8');

function kickoffProject(config) {
  const root = mkdtempSync(join(tmpdir(), 'crew-058-'));
  writeFileSync(join(root, 'crew.config.json'), JSON.stringify(config, null, 2) + '\n');
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'prd.md'), `<!-- crew:prd status: approved by: alice at: 2026-11-08T10:00:00Z -->\n${FORMAT}`);
  return root;
}

/** gh stub for kickoff: an approved plan, no issues; open PRs (with their files) answer gh pr list unless prs is null. */
function kickoffGh(root, { prs = [] } = {}) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'label' && args[1] === 'list') return { code: 0, stdout: JSON.stringify(allLabels(DEFAULT_CONFIG).map((l) => ({ name: l.name }))) };
    if (args[0] === 'issue' && args[1] === 'list' && args.includes(PRD_APPROVAL_LABEL)) {
      const rev = prdRevision(readFileSync(join(root, 'docs', 'prd.md'), 'utf8'));
      return { code: 0, stdout: JSON.stringify([{ number: 50, comments: [{ body: approvalComment({ rev, login: 'alice' }), author: { login: 'alice' }, authorAssociation: 'OWNER' }] }]) };
    }
    if (args[0] === 'issue' && args[1] === 'list') return { code: 0, stdout: '[]' };
    if (args[0] === 'pr' && args[1] === 'list') return prs === null ? { code: 1, stdout: '', stderr: 'HTTP 502' } : { code: 0, stdout: JSON.stringify(prs) };
    if (args[0] === 'api') return { code: 0, stdout: '' };
    if (args[0] === 'issue' && args[1] === 'create') return { code: 0, stdout: `https://github.com/o/r/issues/${calls.filter((a) => a[1] === 'create').length}` };
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  return { gh, calls };
}

const NOW = Date.parse('2026-12-03T10:00:00Z');
const kickoffDeps = (root, gh, extra = {}) => ({
  root, areas: DEFAULT_CONFIG.areas, gh, isAdmin: () => true, sleep: async () => {}, captain: null, now: NOW,
  publish: () => ({ state: 'done' }), discovery: { ready: true, missing: [] }, ...extra,
});
const readConfig = (root) => JSON.parse(readFileSync(join(root, 'crew.config.json'), 'utf8'));

test('#58 kickoff --apply leaving discovery writes build_since together with phase build', async () => {
  const root = kickoffProject({ phase: 'discovery', captain: null });
  const { gh } = kickoffGh(root);
  const r = await runKickoff({ apply: true }, kickoffDeps(root, gh, { phase: 'discovery' }));
  assert.notEqual(r.status, 'error', JSON.stringify(r));
  const cfg = readConfig(root);
  assert.equal(cfg.phase, 'build');
  assert.equal(cfg.build_since, new Date(NOW).toISOString());
});

test('#58 a second kickoff in build never adds or changes build_since', async () => {
  const root = kickoffProject({ phase: 'build', build_since: SINCE });
  const r = await runKickoff({ apply: true }, kickoffDeps(root, kickoffGh(root).gh, { phase: 'build' }));
  assert.notEqual(r.status, 'error', JSON.stringify(r));
  assert.deepEqual(readConfig(root), { phase: 'build', build_since: SINCE });
  const none = kickoffProject({ phase: 'build' });
  const r2 = await runKickoff({ apply: true }, kickoffDeps(none, kickoffGh(none).gh, { phase: 'build' }));
  assert.notEqual(r2.status, 'error', JSON.stringify(r2));
  assert.deepEqual(readConfig(none), { phase: 'build' }, 'a project already in build gets no build_since from kickoff');
});

const OPEN_PRS = [
  { number: 3, files: [{ path: 'spikes/auth/try.js' }, { path: 'docs/research/auth.md' }] },
  { number: 4, files: [{ path: 'docs/research/x.md' }] },
  { number: 9, files: [{ path: 'spikes/db/q.sql' }] },
];
const spikeLine = (r) => [...(r.artifacts?.warnings ?? []), ...(r.next_actions ?? [])].find((w) => /spikes\//.test(w) && /#3/.test(w));

test('#58 kickoff in discovery names the open PRs that change spikes/ (dry run and --apply)', async () => {
  const root = kickoffProject({ phase: 'discovery' });
  const dry = await runKickoff({}, kickoffDeps(root, kickoffGh(root, { prs: OPEN_PRS }).gh, { phase: 'discovery' }));
  const line = spikeLine(dry);
  assert.ok(line, JSON.stringify(dry));
  assert.match(line, /#3, #9/);
  assert.doesNotMatch(line, /#4/);
  assert.match(line, /stay mergeable after the plan/);
  assert.match(line, /nothing new goes into spikes\//);

  const applied = await runKickoff({ apply: true }, kickoffDeps(root, kickoffGh(root, { prs: OPEN_PRS }).gh, { phase: 'discovery' }));
  assert.notEqual(applied.status, 'error', JSON.stringify(applied));
  assert.match(spikeLine(applied) ?? '', /#3, #9/);
});

test('#58 kickoff says nothing about spikes/ PRs when gh cannot list them, when none changes spikes/, or in build', async () => {
  const root = kickoffProject({ phase: 'discovery' });
  const failing = await runKickoff({}, kickoffDeps(root, kickoffGh(root, { prs: null }).gh, { phase: 'discovery' }));
  assert.notEqual(failing.status, 'error');
  assert.ok(![...(failing.artifacts.warnings ?? [])].some((w) => /stay mergeable/.test(w)));
  const none = await runKickoff({}, kickoffDeps(root, kickoffGh(root, { prs: [OPEN_PRS[1]] }).gh, { phase: 'discovery' }));
  assert.ok(![...(none.artifacts.warnings ?? [])].some((w) => /stay mergeable/.test(w)));
  const b = kickoffGh(root, { prs: OPEN_PRS });
  const inBuild = await runKickoff({}, kickoffDeps(root, b.gh, { phase: 'build' }));
  assert.ok(![...(inBuild.artifacts.warnings ?? [])].some((w) => /stay mergeable/.test(w)));
  assert.ok(!b.calls.some((a) => a[0] === 'pr' && a[1] === 'list'), 'in build kickoff does not list PRs');
});

// ---------- upgrade ----------

test('#58 planUpgrade adds build_since only to a build-phase project without one, from the fact passed in', () => {
  const repo = (cfg) => ({ exists: (p) => p === 'crew.config.json', read: () => JSON.stringify(cfg), list: () => [] });
  const cfgOf = (plan) => JSON.parse(plan.ops.find((o) => o.path === 'crew.config.json')?.content ?? 'null');
  const defaults = { hosts: [] };
  const added = planUpgrade(repo({ hosts: [], phase: 'build' }), { files: [], defaults, buildSince: SINCE });
  assert.deepEqual(added.config_added, ['build_since']);
  assert.equal(cfgOf(added).build_since, SINCE);
  assert.equal(cfgOf(added).phase, 'build');
  assert.equal(cfgOf(planUpgrade(repo({ hosts: [], phase: 'build', build_since: '2026-01-01T00:00:00Z' }), { files: [], defaults, buildSince: SINCE })), null, 'never overwritten');
  assert.equal(cfgOf(planUpgrade(repo({ hosts: [], phase: 'discovery' }), { files: [], defaults, buildSince: SINCE })), null, 'never in discovery');
  assert.equal(cfgOf(planUpgrade(repo({ hosts: [], phase: 'build' }), { files: [], defaults, buildSince: null })), null, 'history could not tell: nothing');
  assert.equal(cfgOf(planUpgrade(repo({ hosts: [], phase: 'build' }), { files: [], defaults, buildSince: 'garbage' })), null, 'an unparsable fact: nothing');
});

const gitEnv = (date) => ({ ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
const g = (cwd, args, date = '2026-11-20T10:00:00Z') => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: gitEnv(date) });
const out = (cwd, ...args) => (g(cwd, args).stdout ?? '').trim();

/** A crew project cloned from a local bare origin; configs: [[config, ISO date]] committed in order to main. */
function upgradeFixture(configs) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'crew-058-upg-')));
  const bare = join(dir, 'origin.git');
  g(dir, ['init', '-q', '--bare', '-b', 'main', bare]);
  const root = join(dir, 'proj');
  g(dir, ['clone', '-q', bare, root]);
  g(root, ['config', 'user.name', 't']);
  g(root, ['config', 'user.email', 't@example.com']);
  g(root, ['checkout', '-q', '-b', 'main']);
  writeFileSync(join(root, 'AGENTS.md'), 'old rules\n');
  configs.forEach(([cfg, date], i) => {
    // JSON spacing differs on purpose: the history is read by parsing, not by matching text
    writeFileSync(join(root, 'crew.config.json'), (i % 2 ? JSON.stringify(cfg) : JSON.stringify(cfg, null, 2)) + '\n');
    g(root, ['add', '-A'], date);
    g(root, ['commit', '-q', '-m', `config ${i}`], date);
  });
  g(root, ['push', '-q', 'origin', 'main']);
  const tmp = join(dir, 'tmp');
  mkdirSync(tmp);
  return { dir, root, tmp };
}

function upgradeGh() {
  const prs = [];
  const res = (stdout = '', code = 0, stderr = '') => ({ code, stdout, stderr });
  const fn = (args) => {
    if (args[0] === 'variable' && args[1] === 'get') return res('@gredescerber/agent-crew@0.1.0');
    if (args[0] === 'repo' && args[1] === 'view') return args.join(' ').includes('defaultBranchRef') ? res('main') : res('o/proj');
    if (args[0] === 'pr' && args[1] === 'list') return res(JSON.stringify(prs));
    if (args[0] === 'pr' && args[1] === 'create') {
      const pr = { number: 100 + prs.length, state: 'OPEN', url: `https://github.com/o/proj/pull/${100 + prs.length}`, headRefName: args[args.indexOf('--head') + 1] };
      prs.push(pr);
      return res(pr.url);
    }
    return res('', 1, `unexpected gh ${args.join(' ')}`);
  };
  return { fn, prs };
}

const BRANCH = `crew/upgrade-${LOCAL_VERSION}`;
const LEFT = '2026-11-25T08:30:00Z';

test('#58 buildSinceFromHistory: the first commit that moved crew.config.json from discovery to build', () => {
  const fx = upgradeFixture([
    [{ hosts: [], phase: 'discovery' }, '2026-11-20T10:00:00Z'],
    [{ hosts: [], phase: 'discovery', captain: 'cap' }, '2026-11-22T10:00:00Z'],
    [{ hosts: [], phase: 'build', captain: 'cap' }, LEFT],
    [{ hosts: [], phase: 'build', captain: 'cap', lease_minutes: 90 }, '2026-11-30T10:00:00Z'],
  ]);
  assert.equal(Date.parse(buildSinceFromHistory(fx.root)), Date.parse(LEFT));
  const never = upgradeFixture([[{ hosts: [], phase: 'build' }, '2026-11-20T10:00:00Z']]);
  assert.equal(buildSinceFromHistory(never.root), null, 'build from the first commit: history does not show the project leaving discovery');
  const still = upgradeFixture([[{ hosts: [], phase: 'discovery' }, '2026-11-20T10:00:00Z']]);
  assert.equal(buildSinceFromHistory(still.root), null);
  assert.equal(buildSinceFromHistory(join(fx.dir, 'tmp')), null, 'not a repository: nothing');
});

test('#58 crew upgrade --apply adds build_since to a build-phase project from the default branch history', async () => {
  const fx = upgradeFixture([
    [{ hosts: [], phase: 'discovery' }, '2026-11-20T10:00:00Z'],
    [{ hosts: [], phase: 'build' }, LEFT],
  ]);
  const dry = await upgrade.run({ cwd: fx.root }, { gh: upgradeGh().fn, tmp: fx.tmp });
  assert.ok(dry.artifacts.config_added.includes('build_since'), JSON.stringify(dry));
  const gh = upgradeGh();
  const r = await upgrade.run({ apply: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp });
  assert.equal(r.status, 'success', JSON.stringify(r));
  g(fx.root, ['fetch', '-q', 'origin']);
  const cfg = JSON.parse(out(fx.root, 'show', `origin/${BRANCH}:crew.config.json`));
  assert.equal(cfg.phase, 'build');
  assert.equal(Date.parse(cfg.build_since), Date.parse(LEFT));
});

test('#58 crew upgrade never adds build_since in discovery, never overwrites one, and adds nothing when history cannot tell', async () => {
  const cases = [
    [[[{ hosts: [], phase: 'discovery' }, '2026-11-20T10:00:00Z']], undefined],
    [[[{ hosts: [], phase: 'discovery' }, '2026-11-20T10:00:00Z'], [{ hosts: [], phase: 'build', build_since: SINCE }, LEFT]], SINCE],
    [[[{ hosts: [], phase: 'build' }, '2026-11-20T10:00:00Z']], undefined],
  ];
  for (const [configs, want] of cases) {
    const fx = upgradeFixture(configs);
    const gh = upgradeGh();
    const r = await upgrade.run({ apply: true, cwd: fx.root }, { gh: gh.fn, tmp: fx.tmp });
    assert.equal(r.status, 'success', JSON.stringify(r));
    g(fx.root, ['fetch', '-q', 'origin']);
    const cfg = JSON.parse(out(fx.root, 'show', `origin/${BRANCH}:crew.config.json`));
    assert.equal(cfg.build_since, want, JSON.stringify(configs));
  }
});
