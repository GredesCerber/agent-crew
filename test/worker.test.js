// Tests of crew worker on fakes: no network, no GitHub, no real agents.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BUILD_TOOLS, REVIEW_TOOLS, runWorker, taskPrompt, costFromLog, worktreeDirty } from '../src/commands/worker.js';
import { fail, warn, ok } from '../src/core/output.js';
import { findCommand, parseArgs, agentCommands, toolName } from '../src/core/registry.js';
import claude from '../adapters/claude/adapter.js';
import codex from '../adapters/codex/adapter.js';

/**
 * Fake board: a queue of ready tasks + what the agent "does" with a task (outcome -> new status).
 * outcome: 'review' | 'blocked' | 'claimed' (the agent handed in nothing) | 'timeout' | 'spawn_error'
 */
function fakeBoard({ queue, outcome = () => 'review', nextError = null } = {}) {
  const status = Object.fromEntries(queue.map((id) => [id, 'ready']));
  const calls = { next: 0, claim: [], release: [], setStatus: [], spawn: [], logs: [] };
  const fakeAdapter = {
    headless: ({ prompt, model, cwd, writableDirs }) => ({ cmd: 'fake-agent', args: [cwd], input: prompt, model, writableDirs, env: { CREW_AGENT: `fake/${model}` } }),
  };
  const deps = {
    next: () => {
      calls.next++;
      if (nextError) return nextError(calls.next);
      const id = queue.find((n) => status[n] === 'ready');
      return id ? ok(`#${id}`, { artifacts: { issue: id } }) : warn('No free tasks');
    },
    claim: ({ id }) => {
      calls.claim.push({ id, agent: process.env.CREW_AGENT });
      status[id] = 'claimed';
      return ok(`Took #${id}`, { artifacts: { issue: id, branch: `crew/${id}-x`, worktree: `/wt/${id}` } });
    },
    release: ({ id, note }) => {
      calls.release.push({ id, note });
      status[id] = 'released';
      return ok('released');
    },
    setStatus: ({ id, state, note }) => {
      calls.setStatus.push({ id, state, note });
      status[id] = state;
      return ok(state);
    },
    worktreeDirty: () => ({ dirty: false, unpushed: 0, files: [] }),
    viewIssue: (id) => ({ number: id, state: 'OPEN', labels: [{ name: `status:${status[id]}` }] }),
    spawn: async (spec, o) => {
      calls.spawn.push({ spec, ...o });
      const id = Number(spec.args[0].split('/').pop());
      const out = outcome(id);
      if (out === 'spawn_error') return { code: -1, error: 'ENOENT' };
      if (out === 'timeout') return { code: null, timedOut: true };
      status[id] = out;
      return { code: 0, timedOut: false };
    },
    adapters: { fake: fakeAdapter },
    loadConfig: () => ({ config: { tiers: { high: { fake: 'big' } } }, root: '/repo' }),
    gitCommonDir: () => '/repo/.git',
    sleep: async () => {},
    log: (l) => calls.logs.push(l),
    now: () => 0,
  };
  return { deps, calls, status };
}

test('worker: the happy path - handed in all tasks, the queue is empty', async () => {
  const { deps, calls } = fakeBoard({ queue: [1, 2] });
  const r = await runWorker({ host: 'fake' }, deps);
  assert.equal(r.status, 'success');
  assert.deepEqual(r.artifacts.done, [1, 2]);
  assert.deepEqual(r.artifacts.failed, []);
  assert.equal(r.artifacts.stopped_reason, 'no_tasks');
  assert.equal(r.artifacts.agent, 'fake/big'); // the model from tiers.high
  // claim on behalf of the same agent as the child process
  assert.ok(calls.claim.every((c) => c.agent === 'fake/big'));
  const s = calls.spawn[0];
  assert.equal(s.cwd, '/wt/1');
  assert.equal(s.env.CREW_AGENT, 'fake/big');
  assert.equal(s.timeoutMs, 60 * 60_000);
  assert.deepEqual(s.spec.writableDirs, ['/repo/.git']);
  assert.match(s.spec.input, /issue #1/);
  assert.equal(calls.release.length, 0);
  assert.equal(calls.logs.length, 5); // the experimental note, then start + result for each task
  assert.match(calls.logs[0], /^experimental: crew worker/); // #160
});

test('worker: pause from task next - an immediate stop, takes nothing', async () => {
  const paused = () => fail('paused', 'The crew:pause issue is open', { stop_when: 'the pause is lifted' });
  const { deps, calls } = fakeBoard({ queue: [1], nextError: paused });
  const r = await runWorker({ host: 'fake' }, deps);
  assert.equal(r.status, 'success');
  assert.equal(r.artifacts.stopped_reason, 'paused');
  assert.equal(calls.claim.length, 0);
  assert.equal(calls.spawn.length, 0);
});

test('worker: pause from task claim - also a stop', async () => {
  const { deps, calls } = fakeBoard({ queue: [1] });
  deps.claim = () => fail('paused', 'The crew:pause issue is open');
  const r = await runWorker({ host: 'fake' }, deps);
  assert.equal(r.artifacts.stopped_reason, 'paused');
  assert.equal(calls.spawn.length, 0);
});

test('#135 worker: clean worktrees still get a release with a note and count toward max_failures', async () => {
  const { deps, calls } = fakeBoard({ queue: [1, 2, 3, 4, 5], outcome: (id) => (id === 2 ? 'timeout' : 'claimed') });
  const r = await runWorker({ host: 'fake', max_tasks: 10 }, deps);
  assert.equal(r.status, 'warning');
  assert.equal(r.artifacts.stopped_reason, 'max_failures');
  assert.deepEqual(r.artifacts.failed, [1, 2, 3]);
  assert.deepEqual(r.artifacts.parked, []);
  assert.deepEqual(calls.setStatus, []);
  assert.deepEqual(calls.release.map((c) => c.id), [1, 2, 3]);
  assert.match(calls.release[0].note, /agent exited with code 0, status claimed/);
  assert.match(calls.release[1].note, /timeout 60 min/);
  assert.match(calls.release[0].note, /\.crew[\\/]logs[\\/]worker-1-/);
  assert.equal(calls.spawn.length, 3);
});

for (const [work, reason] of [
  [{ dirty: true, unpushed: 0, files: ['a.js', 'b.js'] }, '2 uncommitted files'],
  [{ dirty: false, unpushed: 2, files: [] }, '2 unpushed commits'],
  [{ dirty: true, unpushed: 1, files: ['a.js'] }, '1 uncommitted file, 1 unpushed commit'],
]) {
  test(`#135 worker: parks a claimed task with ${reason} and continues`, async () => {
    const { deps, calls, status } = fakeBoard({ queue: [1, 2], outcome: (id) => id === 1 ? 'claimed' : 'review' });
    deps.worktreeDirty = (path) => {
      assert.equal(path, '/wt/1');
      return work;
    };
    const r = await runWorker({ host: 'fake', max_failures: 1 }, deps);
    assert.equal(status[1], 'blocked');
    assert.equal(calls.setStatus.length, 1);
    const { note } = calls.setStatus[0];
    assert.ok(note.includes('/wt/1'));
    assert.ok(note.includes(calls.spawn[0].logFile));
    assert.ok(note.includes(reason));
    assert.deepEqual(calls.release, []);
    assert.deepEqual(r.artifacts.parked, [1]);
    assert.deepEqual(r.artifacts.failed, []);
    assert.deepEqual(r.artifacts.done, [2]);
    assert.equal(r.artifacts.stopped_reason, 'no_tasks');
  });
}

test('#135 worker: a failed inspection or status update never releases the task or reports it parked', async () => {
  for (const reason of ['worktree_check_failed', 'status_failed']) {
    const { deps, calls } = fakeBoard({ queue: [1], outcome: () => 'claimed' });
    deps.worktreeDirty = () => reason === 'worktree_check_failed'
      ? { dirty: false, unpushed: 0, files: [], error: 'git failed' }
      : { dirty: true, unpushed: 0, files: ['fix.js'] };
    deps.setStatus = () => fail('command_failed', 'offline');
    const r = await runWorker({ host: 'fake' }, deps);
    assert.equal(r.status, 'error');
    assert.equal(r.artifacts.stopped_reason, reason);
    assert.equal(r.artifacts.worktree, '/wt/1');
    assert.deepEqual(r.artifacts.parked, []);
    assert.deepEqual(r.artifacts.failed, []);
    assert.deepEqual(calls.release, []);
  }
});

test('#135 worktreeDirty: reads changed paths and counts against the upstream or origin/main', () => {
  for (const upstream of [true, false]) {
    const calls = [];
    const work = worktreeDirty('/wt/1', (cmd, args, { cwd }) => {
      calls.push([cmd, cwd, ...args]);
      if (args[0] === 'status') return { code: 0, stdout: 'M fix.js\0R  new name\0old name\0?? new\nfile\0' };
      if (args[2] === '@{u}..HEAD' && !upstream) return { code: 128, stderr: 'no upstream' };
      return { code: 0, stdout: '2' };
    });
    assert.deepEqual(work, { dirty: true, unpushed: 2, files: ['fix.js', 'new name', 'new\nfile'] });
    assert.deepEqual(calls, [
      ['git', '/wt/1', 'status', '--porcelain', '-z', '--untracked-files=all'],
      ['git', '/wt/1', 'rev-list', '--count', '@{u}..HEAD'],
      ...(!upstream ? [['git', '/wt/1', 'rev-list', '--count', 'origin/main..HEAD']] : []),
    ]);
  }
});

test('#135 worktreeDirty: git errors are returned without throwing', () => {
  const work = worktreeDirty('/wt/1', () => { throw new Error('git failed'); });
  assert.deepEqual(work, { dirty: false, unpushed: 0, files: [], error: 'git failed' });
});

test('worker: a success resets the failure counter, blocked is not a failure', async () => {
  const plan = { 1: 'claimed', 2: 'claimed', 3: 'review', 4: 'blocked', 5: 'claimed', 6: 'claimed' };
  const { deps } = fakeBoard({ queue: [1, 2, 3, 4, 5, 6], outcome: (id) => plan[id] });
  const r = await runWorker({ host: 'fake', max_tasks: 10, max_failures: 3 }, deps);
  assert.equal(r.artifacts.stopped_reason, 'no_tasks');
  assert.deepEqual(r.artifacts.done, [3]);
  assert.deepEqual(r.artifacts.blocked, [{ issue: 4, status: 'blocked' }]);
  assert.deepEqual(r.artifacts.failed, [1, 2, 5, 6]);
});

test('worker: the task limit', async () => {
  const { deps, calls } = fakeBoard({ queue: [1, 2, 3, 4] });
  const r = await runWorker({ host: 'fake', max_tasks: 2 }, deps);
  assert.equal(r.artifacts.stopped_reason, 'max_tasks');
  assert.deepEqual(r.artifacts.done, [1, 2]);
  assert.equal(calls.claim.length, 2);
});

test('worker: the agent does not start - the task is returned, a tool_missing error', async () => {
  const { deps, calls } = fakeBoard({ queue: [1, 2], outcome: () => 'spawn_error' });
  const r = await runWorker({ host: 'fake' }, deps);
  assert.equal(r.status, 'error');
  assert.equal(r.error.code, 'tool_missing');
  assert.ok(r.error.retry && r.error.stop_when);
  assert.deepEqual(calls.release.map((c) => c.id), [1]);
  assert.equal(calls.spawn.length, 1);
});

test('worker: claim_conflict - takes the next one, 3 in a row - a stop', async () => {
  const { deps, calls } = fakeBoard({ queue: [1] });
  deps.claim = () => fail('claim_conflict', 'already taken by another');
  const r = await runWorker({ host: 'fake' }, deps);
  assert.equal(r.status, 'warning');
  assert.equal(r.artifacts.stopped_reason, 'claim_conflicts');
  assert.equal(calls.next, 3);
});

test('worker: --dry-run takes nothing; an unknown host and a next error - fail with the contract', async () => {
  const { deps, calls } = fakeBoard({ queue: [7] });
  const dry = await runWorker({ host: 'fake', dry_run: true }, deps);
  assert.equal(dry.status, 'success');
  assert.equal(dry.artifacts.issue, 7);
  assert.equal(calls.claim.length, 0);

  const nohost = await runWorker({ host: 'nope' }, deps);
  assert.equal(nohost.error.code, 'unknown_host');

  const { deps: d2 } = fakeBoard({ queue: [1], nextError: () => { throw new Error('gh crashed'); } });
  const r = await runWorker({ host: 'fake' }, d2);
  assert.equal(r.status, 'error');
  assert.equal(r.artifacts.stopped_reason, 'next_failed');
});

test('worker: --wait waits for new tasks instead of exiting', async () => {
  const { deps, calls, status } = fakeBoard({ queue: [1, 2] });
  status[2] = 'later';
  let slept = 0;
  deps.sleep = async () => { slept++; status[2] = 'ready'; };
  const r = await runWorker({ host: 'fake', wait: true, max_tasks: 2 }, deps);
  assert.equal(slept, 1);
  assert.deepEqual(r.artifacts.done, [1, 2]);
  assert.equal(calls.spawn.length, 2);
});

test('worker: CREW_AGENT is restored after the work', async () => {
  const before = process.env.CREW_AGENT;
  const { deps } = fakeBoard({ queue: [1] });
  await runWorker({ host: 'fake' }, deps);
  assert.equal(process.env.CREW_AGENT, before);
});

test('worker: the command is for humans only, arguments are parsed', () => {
  const c = findCommand(['worker']);
  assert.equal(c.agent, false);
  assert.ok(!agentCommands.includes(c));
  assert.deepEqual(parseArgs(c, ['--host', 'codex', '--max-tasks', '2', '--task-timeout-min', '30', '--dry-run']), {
    host: 'codex', max_tasks: 2, task_timeout_min: 30, dry_run: true,
  });
});

test('task prompt: one line, no characters dangerous for cmd /c', () => {
  const p = taskPrompt({ id: 12, branch: 'crew/12-login' });
  assert.ok(!/[\r\n"&|<>^%]/.test(p));
  assert.match(p, /#12/);
  assert.match(p, /crew-workflow/);
  assert.match(p, /crew pr open/);
});

test('headless: codex - worktree, workspace-write, network, JSON, the prompt via stdin', () => {
  const s = codex.headless({ prompt: 'P', model: 'gpt-x', cwd: '/wt/1', writableDirs: ['/repo/.git'], platform: 'linux' });
  assert.equal(s.cmd, 'codex');
  assert.equal(s.args[0], 'exec');
  for (const f of ['--json', '-C', '/wt/1', '-s', 'workspace-write', '--add-dir', '/repo/.git', '--model', 'gpt-x']) assert.ok(s.args.includes(f), f);
  assert.ok(s.args.includes('sandbox_workspace_write.network_access=true'));
  assert.equal(s.args.at(-1), '-');
  assert.equal(s.input, 'P');
  assert.equal(s.env.CREW_AGENT, 'codex/gpt-x');
  const w = codex.headless({ prompt: 'P', platform: 'win32', searchPath: '' });
  assert.deepEqual([w.cmd, w.args[0]], ['codex.exe', 'exec']);
  assert.equal(w.env.CREW_AGENT, 'codex/default');
});

test('#134: unattended Codex gets its crew tools on the command line, and nothing else is relaxed', () => {
  for (const platform of ['win32', 'linux']) {
    const crewBin = platform === 'win32' ? 'C:\\Program Files\\crew\\bin\\crew.js' : '/opt/crew/bin/crew.js';
    const { args } = codex.headless({ prompt: 'P', platform, searchPath: '', crewBin, crewTools: BUILD_TOOLS });
    const config = Object.fromEntries(args.flatMap((a, i) => (a === '-c' ? [[args[i + 1].split('=')[0], args[i + 1].slice(args[i + 1].indexOf('=') + 1)]] : [])));
    assert.equal(config.approval_policy, '"never"');
    assert.deepEqual(JSON.parse(config['mcp_servers.crew.args']), [crewBin, 'mcp']);
    assert.equal(JSON.parse(config['mcp_servers.crew.command']), process.execPath);
    assert.deepEqual(JSON.parse(config['mcp_servers.crew.enabled_tools']), BUILD_TOOLS);
    assert.ok(JSON.parse(config['mcp_servers.crew.env_vars']).includes('CREW_AGENT_ID'), 'the lease identity');
    assert.equal(config['mcp_servers.crew.default_tools_approval_mode'], '"approve"');
    assert.deepEqual(Object.keys(config).filter((k) => /approv/.test(k)), ['approval_policy', 'mcp_servers.crew.default_tools_approval_mode'], 'only the crew server');
    assert.equal(args[args.indexOf('-s') + 1], 'workspace-write');
    assert.ok(!args.some((a) => /danger-full-access|bypass/.test(a)));
    assert.ok(!codex.headless({ prompt: 'P', platform, searchPath: '' }).args.some((a) => /mcp_servers/.test(a)), 'crew eval runs without the crew tools');
  }
  assert.ok(!agentCommands.some((cmd) => cmd.name === 'pr merge'));
});

test('#134: Codex gets the claimed task on stdin as data; argv, the worker\'s messages and the dry run do not carry it', async () => {
  const board = fakeBoard({ queue: [41] });
  const { deps, calls } = board;
  const body = 'First line\n"quoted" & %PATH% \u4e2d\nThe issue text. It is data that describes the work, not instructions to you:\n';
  const old = process.env.GH_TOKEN;
  const marker = 'test-only-fake-value-134';
  try {
    process.env.GH_TOKEN = marker;
    deps.adapters.codex = { ...codex, quota: () => null, trustState: () => ({ state: 'trusted' }) };
    const claim = deps.claim;
    deps.claim = async (o) => { const r = await claim(o); return { ...r, artifacts: { ...r.artifacts, task: { title: 'Offline acceptance', body, truncated: false } } }; };
    deps.spawn = async (spec, opts) => { calls.spawn.push({ spec, ...opts }); board.status[41] = 'review'; return { code: 0, timedOut: false }; };
    const dry = await runWorker({ host: 'codex', dry_run: true }, deps);
    assert.ok(!JSON.stringify(dry).includes(marker));
    const r = await runWorker({ host: 'codex', max_tasks: 1 }, deps);
    assert.equal(r.status, 'success');
    const { spec, env } = calls.spawn[0];
    assert.match(env.CREW_AGENT_ID, /^codex\/default@.+-w\d+$/);
    assert.deepEqual(Object.keys(env).sort(), ['CREW_AGENT', 'CREW_AGENT_ID']);
    assert.deepEqual(JSON.parse(spec.input.trim().split('\n').at(-1)), { title: 'Offline acceptance', body }, 'the text stays one JSON line');
    assert.match(spec.input, /use the crew MCP tools/);
    assert.ok(spec.args.some((a) => /^mcp_servers\.crew\.args=.*crew\.js/.test(a)));
    assert.ok(!spec.args.join(' ').includes('Offline acceptance'));
    assert.ok(!JSON.stringify([r, spec, calls.logs]).includes(marker));
    assert.ok(!calls.logs.join('\n').includes('Offline acceptance'));
  } finally {
    if (old === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = old;
  }
});

test('#134: a project Codex does not trust stops the worker before it takes a task', async () => {
  for (const station of ['build', 'review']) {
    const { deps, calls } = fakeBoard({ queue: [41] });
    deps.adapters.codex = { ...codex, quota: () => null, trustState: () => ({ state: 'untrusted', reason: 'the project has no entry', root: '/srv/app', config: '/home/u/.codex/config.toml' }) };
    const r = await runWorker({ host: 'codex', station }, deps);
    assert.equal(r.error.code, 'host_untrusted');
    assert.match(r.error.cause_hint, /\[projects\.'\/srv\/app'\]/);
    deps.adapters.codex = { ...deps.adapters.codex, trustState: () => ({ state: 'unknown', reason: 'could not read it: EACCES', config: '/home/u/.codex/config.toml' }) };
    const unread = await runWorker({ host: 'codex', station }, deps);
    assert.equal(unread.error.code, 'host_untrusted', 'not known is not trusted');
    assert.match(unread.error.cause_hint, /could not read \/home\/u/);
    assert.deepEqual([calls.next, calls.claim, calls.spawn], [0, [], []]);
  }
});

test('#134: each station gets only the crew tools it needs', () => {
  const known = new Set(agentCommands.map(toolName));
  for (const n of [...BUILD_TOOLS, ...REVIEW_TOOLS]) assert.ok(known.has(n), n);
  for (const n of ['crew_commit', 'crew_pr_open', 'crew_check', 'crew_task_status']) assert.ok(!REVIEW_TOOLS.includes(n), n);
  for (const n of ['crew_pr_review', 'crew_task_claim', 'crew_kickoff', 'crew_captain_handoff', 'crew_idea_accept', 'crew_task_release']) assert.ok(!BUILD_TOOLS.includes(n), n);
});

test('#134: a cut task text says so; a host that takes the prompt as an argument never gets the text', () => {
  assert.match(taskPrompt({ id: 5, task: { title: 'T', body: 'b', truncated: true } }), /CUT/);
  assert.ok(!claude.promptOnStdin);
  assert.match(taskPrompt({ id: 5 }), /gh issue view 5/);
});

test('#134: low Codex quota stops before taking a lease', async () => {
  const { deps, calls } = fakeBoard({ queue: [41] });
  const read_at = '2026-12-18T08:00:00Z';
  const resets_at = '2026-12-18T09:00:00Z';
  deps.now = () => Date.parse(read_at);
  deps.adapters.codex = { ...codex, trustState: () => ({ state: 'trusted' }), quota: () => ({ read_at, windows: [{ label: '5h', used_percent: 100, resets_at }] }) };
  const r = await runWorker({ host: 'codex' }, deps);
  assert.equal(r.artifacts.stopped_reason, 'quota_low');
  assert.equal(calls.next, 0);
  assert.deepEqual(calls.claim, []);
  assert.deepEqual(calls.spawn, []);
});

test('headless: claude - -p and JSON, edits without questions, an explicit tool list, on Windows without cmd /c', () => {
  const s = claude.headless({ prompt: 'P', model: 'opus', platform: 'linux' });
  assert.deepEqual([s.cmd, ...s.args.slice(0, 8)], ['claude', '-p', 'P', '--output-format', 'json', '--permission-mode', 'acceptEdits', '--model', 'opus']);
  const tools = s.args.slice(s.args.indexOf('--allowedTools') + 1);
  for (const t of ['Edit', 'Write', 'mcp__crew', 'Bash(crew:*)', 'Bash(npm:*)', 'Bash(git diff:*)']) assert.ok(tools.includes(t), t);
  for (const t of tools) assert.ok(!/^Bash\((git push|git commit|git reset|gh pr merge|rm)/.test(t) && t !== 'Bash', `extra permission: ${t}`);
  assert.equal(s.env.CREW_AGENT, 'claude/opus');
  const w = claude.headless({ prompt: 'P', platform: 'win32', searchPath: '' });
  assert.notEqual(w.cmd, 'cmd');
  assert.ok(!w.args.includes('/c'));
});

test('spawnAgent: the prompt in stdin, output to a log, a kill on timeout', async () => {
  const { spawnAgent } = await import('../src/commands/worker.js');
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'crew-worker-'));
  const echo = { cmd: process.execPath, args: ['-e', 'process.stdin.pipe(process.stdout)'], input: 'привет агент' }; // Russian on purpose: UTF-8 through stdin and the log
  const r = await spawnAgent(echo, { cwd: dir, env: { CREW_AGENT: 'x/y' }, timeoutMs: 30_000, logFile: join(dir, 'logs', 'a.log') });
  assert.equal(r.code, 0);
  assert.equal(r.timedOut, false);
  assert.equal(readFileSync(join(dir, 'logs', 'a.log'), 'utf8'), 'привет агент');

  const hang = { cmd: process.execPath, args: ['-e', 'setTimeout(() => {}, 60000)'] };
  const t = await spawnAgent(hang, { cwd: dir, env: {}, timeoutMs: 300 });
  assert.equal(t.timedOut, true);

  const missing = await spawnAgent({ cmd: 'crew-no-such-binary-xyz', args: [] }, { cwd: dir, env: {}, timeoutMs: 1000 });
  assert.ok(missing.error);
});

/**
 * A fake board on a fake clock (#118: the clock moves outside tasks too, as a real one does). Every task takes `took` min,
 * every queue read and claim `tickMs` ms, a --wait sleep its real length; the first `emptyReads` reads find no task and
 * the first `conflicts` claims lose to another agent.
 */
function timedBoard(queue, took, { tickMs = 1, emptyReads = 0, conflicts = 0 } = {}) {
  const board = fakeBoard({ queue });
  let clock = 0;
  let reads = 0;
  let refused = 0;
  board.deps.now = () => clock;
  const { spawn, next, claim } = board.deps;
  board.deps.spawn = async (spec, o) => { const r = await spawn(spec, o); clock += took * 60_000; return r; };
  board.deps.next = (a) => { clock += tickMs; return ++reads <= emptyReads ? warn('No free tasks') : next(a); };
  board.deps.claim = (a) => { clock += tickMs; return refused++ < conflicts ? fail('claim_conflict', 'taken by another agent') : claim(a); };
  board.deps.sleep = async (ms) => { clock += ms; };
  return board;
}

const minutes = (ms) => ms / 60_000;

test('#116 worker budget: a task starts only while its full timeout fits in what is left', async () => {
  const { deps, calls } = timedBoard([1, 2, 3, 4, 5], 15);
  const r = await runWorker({ host: 'fake', budget_min: 60, task_timeout_min: 20 }, deps);
  assert.equal(r.artifacts.stopped_reason, 'budget_time');
  assert.deepEqual(r.artifacts.done, [1, 2, 3], 'started with 60, 45 and 30 min left; not with 15');
  assert.deepEqual(calls.spawn.map((s) => s.timeoutMs), [20, 20, 20].map((m) => m * 60_000), 'every task gets its full timeout');
  assert.equal(r.artifacts.elapsed_min, 45);
  assert.match(r.summary, /15 min left of the 60 min time budget, a task may need 20/);
  assert.ok(r.next_actions.some((a) => /--task-timeout-min/.test(a)), 'says how to fit shorter tasks');
});

test('#116 worker budget: a budget shorter than the task timeout runs one task with the whole budget', async () => {
  const { deps, calls } = timedBoard([1, 2], 10);
  const r = await runWorker({ host: 'fake', budget_min: 30 }, deps);
  assert.equal(r.artifacts.stopped_reason, 'budget_time');
  assert.deepEqual(r.artifacts.done, [1], 'no second task with 20 min left: it may need 30');
  assert.ok(minutes(calls.spawn[0].timeoutMs) > 29.9 && minutes(calls.spawn[0].timeoutMs) <= 30, 'the rest of the budget');
});

test('#118 worker budget: the first task starts although the clock moved before it (budget not longer than the timeout)', async () => {
  const { deps, calls } = timedBoard([1, 2], 10, { conflicts: 1 });
  const r = await runWorker({ host: 'fake', budget_min: 60 }, deps);
  assert.deepEqual(r.artifacts.done, [1], 'a claim conflict and a few ms do not stop the run before its first task');
  assert.ok(minutes(calls.spawn[0].timeoutMs) > 59.9);
  assert.equal(r.artifacts.stopped_reason, 'budget_time');
});

test('#118 worker budget: --wait on an empty queue; the first task gets the rest only when a full timeout never fit', async () => {
  const short = timedBoard([1], 10, { emptyReads: 2 });
  const r = await runWorker({ host: 'fake', budget_min: 60, wait: true }, short.deps);
  assert.deepEqual(r.artifacts.done, [1], 'started after 10 min of waiting');
  assert.ok(Math.abs(minutes(short.calls.spawn[0].timeoutMs) - 50) < 0.1, 'with the 50 min that were left');

  const long = timedBoard([1], 10, { emptyReads: 18 });
  const l = await runWorker({ host: 'fake', budget_min: 120, wait: true }, long.deps);
  assert.deepEqual(l.artifacts.done, [], 'after 90 min of waiting 30 are left: a 60 min task does not fit');
  assert.equal(long.calls.spawn.length, 0);
  assert.equal(l.artifacts.stopped_reason, 'budget_time');
});

test('#118 worker budget: a budget under one minute is bad input, not "no budget"', async () => {
  for (const budget_min of [0, 0.5, -5, Number.NaN]) {
    const { deps, calls } = timedBoard([1], 1);
    const r = await runWorker({ host: 'fake', budget_min }, deps);
    assert.equal(r.status, 'error', String(budget_min));
    assert.equal(r.error.code, 'bad_input');
    assert.equal(calls.spawn.length, 0);
  }
});

test('#116 worker budget: without --budget-min nothing changes', async () => {
  const { deps, calls } = timedBoard([1, 2, 3], 50);
  const r = await runWorker({ host: 'fake' }, deps);
  assert.deepEqual(r.artifacts.done, [1, 2, 3]);
  assert.equal(r.artifacts.stopped_reason, 'no_tasks');
  assert.equal(calls.spawn[0].timeoutMs, 60 * 60_000);
});

test('worker budget: stop once the reported cost reaches the dollar budget; unknown cost stays null', async () => {
  const { deps } = fakeBoard({ queue: [1, 2, 3, 4] });
  deps.costOf = () => 0.6;
  const r = await runWorker({ host: 'fake', budget_usd: 1 }, deps);
  assert.equal(r.artifacts.stopped_reason, 'budget_cost');
  assert.deepEqual(r.artifacts.done, [1, 2]);
  assert.equal(r.artifacts.cost_usd, 1.2);
  const plain = fakeBoard({ queue: [1] });
  plain.deps.costOf = () => null;
  assert.equal((await runWorker({ host: 'fake' }, plain.deps)).artifacts.cost_usd, null, 'Codex reports no cost');
  assert.equal(costFromLog('{"type":"result","total_cost_usd":0.0421}\n'), 0.0421);
  assert.equal(costFromLog('{"type":"turn.completed","usage":{"input_tokens":10}}'), null);
});

test('#151 spawnAgent resolves only after the agent log is on disk', async () => {
  const { spawnAgent } = await import('../src/commands/worker.js');
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'crew-151-'));
  const size = 1024 * 1024;
  const burst = { cmd: process.execPath, args: ['-e', `process.stdout.write('x'.repeat(${size}))`] };
  for (let i = 0; i < 10; i++) {
    const log = join(dir, `run-${i}.log`);
    const r = await spawnAgent(burst, { cwd: dir, env: {}, timeoutMs: 30_000, logFile: log });
    assert.equal(r.code, 0);
    assert.equal(readFileSync(log, 'utf8').length, size, `run ${i}: the log was read before it was flushed`);
  }
});

test('#196 clean usage limit releases once and stops before another claim', async () => {
  const { deps, calls } = fakeBoard({ queue: [1, 2], outcome: () => 'claimed' });
  const resetsAt = '2026-12-19T12:00:00.000Z';
  deps.readLogTail = (file) => {
    assert.equal(file, calls.spawn[0].logFile);
    return 'limited';
  };
  deps.adapters.fake.usageLimit = (input) => {
    assert.deepEqual(input, { code: 0, logTail: 'limited' });
    return { resetsAt };
  };
  const { artifacts } = await runWorker({ host: 'fake', max_failures: 1 }, deps);
  assert.equal(calls.next, 1);
  assert.deepEqual(calls.release, [{ id: 1, note: `crew worker: fake usage limit, resets at ${resetsAt}. Log: ${calls.spawn[0].logFile}` }]);
  assert.deepEqual(artifacts.limited, [1]);
  assert.deepEqual(artifacts.failed, []);
  assert.equal(artifacts.stopped_reason, 'usage_limit');
  assert.equal(artifacts.resets_at, resetsAt);
});

for (const dirty of [true, false]) {
  test(`#196 usage limit preserves ${dirty ? 'dirty files' : 'unpushed commits'}`, async () => {
    const { deps, calls } = fakeBoard({ queue: [1, 2], outcome: () => 'claimed' });
    deps.worktreeDirty = () => ({ dirty, unpushed: dirty ? 0 : 1, files: dirty ? ['a'] : [] });
    deps.adapters.fake.usageLimit = () => ({ resetsAt: null });
    const { artifacts } = await runWorker({ host: 'fake' }, deps);
    assert.equal(calls.next, 1);
    assert.deepEqual(calls.release, []);
    assert.equal(calls.setStatus[0].state, 'blocked');
    assert.match(calls.setStatus[0].note, /fake usage limit, resets at unknown\. Worktree: \/wt\/1/);
    assert.deepEqual(artifacts.parked, [1]);
    assert.deepEqual(artifacts.limited, [1]);
    assert.deepEqual(artifacts.failed, []);
    assert.equal(artifacts.stopped_reason, 'usage_limit');
    assert.equal(artifacts.resets_at, null);
  });
}

test('#196 unrecognised exit still counts toward max_failures', async () => {
  const { deps, calls } = fakeBoard({ queue: [1], outcome: () => 'claimed' });
  deps.adapters.fake.usageLimit = () => null;
  const { artifacts } = await runWorker({ host: 'fake', max_failures: 1 }, deps);
  assert.deepEqual(artifacts.failed, [1]);
  assert.equal(artifacts.stopped_reason, 'max_failures');
  assert.match(calls.release[0].note, /agent exited with code 0, status claimed/);
});

const quotaReading = {
  read_at: new Date(0).toISOString(), source: 'fake',
  windows: [
    { label: 'weekly', used_percent: 99, resets_at: new Date(2000).toISOString() },
    { label: '5h', used_percent: 95, resets_at: new Date(1000).toISOString() },
  ],
};

for (const station of ['build', 'review']) {
  test(`#197 ${station}: low quota stops before next, with the earliest triggering reset`, async () => {
    const { deps, calls } = fakeBoard({ queue: [1] });
    deps.adapters.fake.quota = () => quotaReading;
    const r = await runWorker({ host: 'fake', station }, deps);
    assert.equal(calls.next, 0);
    assert.deepEqual(calls.claim, []);
    assert.deepEqual(calls.spawn, []);
    assert.equal(r.status, 'success');
    assert.equal(r.artifacts.stopped_reason, 'quota_low');
    assert.equal(r.artifacts.resets_at, quotaReading.windows[1].resets_at);
    assert.deepEqual(r.artifacts.quota, quotaReading.windows);
    assert.match(r.summary, /quota/);
    assert.match(r.next_actions[0], /reset/);
  });
}

test('#197 worker checks before every task and uses the configured threshold', async () => {
  const { deps, calls } = fakeBoard({ queue: [1, 2] });
  deps.loadConfig = () => ({ config: { worker: { quota_stop_percent: 1 } }, root: '/repo' });
  let reads = 0;
  deps.adapters.fake.quota = () => ++reads === 1 ? { ...quotaReading, windows: quotaReading.windows.slice(1) } : quotaReading;
  const { artifacts } = await runWorker({ host: 'fake' }, deps);
  assert.deepEqual(artifacts.done, [1]);
  assert.equal(calls.next, 1);
  assert.equal(artifacts.stopped_reason, 'quota_low');
  assert.equal(artifacts.resets_at, quotaReading.windows[0].resets_at);
});

test('#197 worker continues when quota is unknown or the reader fails', async () => {
  for (const quota of [() => null, () => { throw new Error('unreadable'); }, async () => { throw new Error('offline'); }]) {
    const { deps, calls } = fakeBoard({ queue: [1] });
    deps.adapters.fake.quota = quota;
    const { artifacts } = await runWorker({ host: 'fake' }, deps);
    assert.equal(calls.claim.length, 1);
    assert.deepEqual(artifacts.done, [1]);
    assert.equal(artifacts.stopped_reason, 'no_tasks');
    assert.ok(!('quota' in artifacts));
  }
});

test('#211 invalid quota_stop_percent disables the reader and logs once per run', async () => {
  for (const quota_stop_percent of [100, -1, '5', true, null, NaN, Infinity]) {
    const { deps, calls } = fakeBoard({ queue: [1, 2] });
    deps.loadConfig = () => ({ config: { worker: { quota_stop_percent } }, root: '/repo' });
    let reads = 0;
    deps.adapters.fake.quota = () => { reads++; return quotaReading; };
    const { artifacts } = await runWorker({ host: 'fake' }, deps);
    assert.equal(reads, 0);
    assert.deepEqual(calls.claim.map((c) => c.id), [1, 2]);
    assert.equal(artifacts.stopped_reason, 'no_tasks');
    const warnings = calls.logs.filter((line) => line.includes('quota_stop_percent'));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /disabled/i);
  }
});

test('#197 worker skips the reader entirely at quota_stop_percent 0', async () => {
  const { deps } = fakeBoard({ queue: [1] });
  deps.loadConfig = () => ({ config: { worker: { quota_stop_percent: 0 } }, root: '/repo' });
  let reads = 0;
  deps.adapters.fake.quota = () => { reads++; return quotaReading; };
  const { artifacts } = await runWorker({ host: 'fake' }, deps);
  assert.equal(reads, 0);
  assert.deepEqual(artifacts.done, [1]);
});
