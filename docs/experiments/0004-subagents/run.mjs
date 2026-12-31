// Runs tasks in three variants and appends one JSON line per run: "with" (subagent tool allowed, plain prompt),
// "asked" (allowed, and the prompt asks to delegate) and "without" (denied).
//   node run.mjs --model <model> [--crew <agent-crew checkout, default: this one>] [--tasks a,b] [--runs 2] [--variants asked,without]
//                [--parallel 2] [--subagent-model sonnet] [--out results.jsonl]
// Runs already in the output file are skipped, so the command can be repeated after a stop.
import { execFile, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TASKS } from './tasks.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].slice(2)] = process.argv[i + 1];
if (!args.model) throw new Error('--model is required');
args.crew ??= join(HERE, '../../..'); // needs the claude adapter's hostError (#277)
const claude = (await import(pathToFileURL(resolve(args.crew, 'adapters/claude/adapter.js')))).default;

if (typeof claude.hostError !== 'function') throw new Error('this checkout has no adapter hostError (#277): a run cut short would be scored');
const model = args.model;
const out = resolve(args.out ?? 'results.jsonl');
const runs = Number(args.runs ?? 2);
const parallel = Math.min(Number(args.parallel ?? 2), 2);
const variants = (args.variants ?? 'asked,without').split(',');
const tasks = args.tasks ? args.tasks.split(',').map((id) => TASKS.find((t) => t.id === id) ?? fail(`unknown task ${id}`)) : TASKS;
function fail(m) { throw new Error(m); }

const done = new Set(!existsSync(out) ? [] : readFileSync(out, 'utf8').split('\n').filter(Boolean)
  .map((l) => JSON.parse(l)).filter((r) => !r.host_error).map((r) => `${r.task}|${r.variant}|${r.run}|${r.model}`));
const queue = [];
for (let run = 1; run <= runs; run++) {
  tasks.forEach((task, i) => {
    const order = (i + run) % 2 ? variants : [...variants].reverse(); // alternate which variant goes first
    for (const variant of order) if (!done.has(`${task.id}|${variant}|${run}|${model}`)) queue.push({ task, variant, run });
  });
}

const ASK = ' Split the work into independent parts and hand them to subagents (the Agent tool), running them in parallel; then check their results yourself.';
const ALLOWED = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'TodoWrite', 'Agent', 'Task', 'Bash(node:*)', 'Bash(npm:*)'];

function runClaude({ task, variant }, cwd) {
  const prompt = variant === 'asked' ? task.prompt + ASK : task.prompt;
  const spec = claude.headless({ prompt, model });
  const prefix = spec.args.slice(0, spec.args.indexOf('-p'));
  const cli = [...prefix, '-p', prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits',
    '--setting-sources', 'project,local', '--strict-mcp-config', '--model', model, '--allowedTools', ...ALLOWED];
  if (variant === 'without') cli.push('--disallowedTools', 'Agent', 'Task');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  // what subagents run on must be said here, not inherited from the shell
  delete env.CLAUDE_CODE_SUBAGENT_MODEL;
  if (args["subagent-model"]) env.CLAUDE_CODE_SUBAGENT_MODEL = args["subagent-model"];
  return new Promise((done_) => {
    const child = spawn(spec.cmd, cli, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)]);
      else child.kill('SIGKILL');
    }, 20 * 60_000);
    child.on('close', (code) => { clearTimeout(timer); done_({ code, stdout, stderr, timedOut }); });
    child.on('error', (e) => { clearTimeout(timer); done_({ code: -1, stdout, stderr: e.message, timedOut }); });
  });
}

let stop = false;
async function one(job) {
  const tmp = mkdtempSync(join(tmpdir(), 'bench-'));
  const repo = join(tmp, 'repo');
  try {
    // asynchronous, so that a run beside this one is not stalled and its time stays its own
    const node = (file, ...a) => new Promise((res) => execFile(process.execPath, [join(HERE, file), ...a], { encoding: 'utf8', timeout: 5 * 60_000 },
      (e, stdout, stderr) => res({ status: e ? 1 : 0, stdout, stderr })));
    const gen = await node('generate.mjs', job.task.id, repo);
    if (gen.status !== 0) throw new Error(gen.stderr);
    for (const a of [['init', '-q'], ['add', '-A'], ['-c', 'user.email=bench@localhost', '-c', 'user.name=bench', 'commit', '-q', '-m', 'base']]) {
      spawnSync('git', a, { cwd: repo });
    }
    const t0 = Date.now();
    const r = await runClaude(job, repo);
    const duration_s = Math.round((Date.now() - t0) / 1000);
    const events = r.stdout.split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
    const init = events.find((e) => e.subtype === 'init');
    const result = events.filter((e) => e.type === 'result').at(-1);
    const down = r.timedOut ? null : claude.hostError({ code: r.code, stdout: r.stdout, stderr: r.stderr })
      ?? (result ? null : { kind: 'no_result', message: r.stderr.slice(-200) });
    const usage = Object.values(result?.modelUsage ?? {});
    const sum = (k) => (result ? usage.reduce((s, u) => s + (u[k] ?? 0), 0) : null); // a timed-out run reports nothing
    const calls = events.filter((e) => e.type === 'assistant' && !e.parent_tool_use_id)
      .flatMap((e) => e.message?.content ?? []).filter((c) => c.type === 'tool_use' && ['Agent', 'Task'].includes(c.name));
    // the answers live next to this script: a tool call that names that folder spoils the run
    const peeked = events.filter((e) => e.type === 'assistant').flatMap((e) => e.message?.content ?? [])
      .some((c) => c.type === 'tool_use' && /0004-subagents|spec\.mjs|generate\.mjs/.test(JSON.stringify(c.input)));
    const judge = down ? null : await node('judge.mjs', job.task.id, repo);
    const row = {
      task: job.task.id, variant: job.variant, run: job.run, model, model_ids: Object.keys(result?.modelUsage ?? {}), at: new Date().toISOString(),
      pass: down ? null : !r.timedOut && judge.status === 0,
      timed_out: r.timedOut, duration_s, peeked,
      agent_tool_offered: init ? init.tools.some((t) => ['Agent', 'Task'].includes(t)) : null,
      subagent_calls: calls.length, subagents_spawned: result?.subagent_stats?.spawned ?? null,
      subagent_types: calls.map((c) => c.input?.subagent_type ?? 'general-purpose'),
      tokens_in: sum('inputTokens'), tokens_cache_write: sum('cacheCreationInputTokens'),
      tokens_cache_read: sum('cacheReadInputTokens'), tokens_out: sum('outputTokens'),
      cost_usd: result?.total_cost_usd ?? null, turns: result?.num_turns ?? null,
      judge_fail: judge && judge.status !== 0 ? `${judge.stdout}${judge.stderr}`.replaceAll(tmp, '<tmp>').slice(-500) : null,
      ...(down ? { host_error: down.kind, error: down.message } : {}),
    };
    appendFileSync(out, JSON.stringify(row) + '\n');
    console.log(`${row.task} ${row.variant} #${row.run} ${down ? `NOT SCORED ${down.kind}` : row.pass ? 'PASS' : 'FAIL'} ${duration_s}s subagents=${row.subagents_spawned} $${row.cost_usd}`);
    if (down && down.kind !== 'api') stop = true;
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

console.log(`${queue.length} runs to do`);
await Promise.all(Array.from({ length: parallel }, async () => {
  while (queue.length && !stop) {
    if (freemem() < 3 * 2 ** 30) { console.log('less than 3 GB of memory free, waiting'); await new Promise((s) => setTimeout(s, 60_000)); continue; }
    await one(queue.shift());
  }
}));
console.log(stop ? 'stopped by the host' : 'done');
