// crew tick [--every 15] — run on this machine what the repo's scheduled CI job does, for when GitHub Actions do not
// run (a locked or over-limit account, an outage): return expired leases, recompute crew-guard, merge ready PRs,
// promote waiting tasks, update the digest, and (every few hours) the crew upgrade --auto pass. Every step goes through gh like CI does, with the caller's account.
// With Actions down it also runs the `check` job here (src/core/localci.js) and posts the status; main protection counts
// it after `crew github setup --local_checks --apply`.
import { ok, warn } from '../core/output.js';
import { ghJson } from '../core/exec.js';
import { loadConfig } from '../core/config.js';
import taskCmds, { autoUpgrade } from './task.js';
import guard from './guard.js';
import mergeReady from './merge-ready.js';
import digest from './digest.js';
import { localChecks } from '../core/localci.js';

const byName = (name) => taskCmds.find((c) => c.name === name);

/**
 * The latest workflow runs actionsHealth looks at first. Many: in a private repository 15 of 16 scheduled runs are
 * skipped on purpose (#256), and those say nothing.
 */
export const ACTIONS_RUNS_ARGS = ['run', 'list', '--limit', '40', '--json', 'databaseId,conclusion,status,createdAt'];

/**
 * Are GitHub Actions running in this repo? Looks at the latest workflow runs: jobs that failed without running a
 * single step, with GitHub's own annotation saying why (billing, spending limit). → { state: ok|blocked|unknown, reason }
 */
export function actionsHealth({ j = (args) => ghJson(args, { allowFail: true }) } = {}) {
  const runs = j(ACTIONS_RUNS_ARGS);
  if (!Array.isArray(runs)) return { state: 'unknown', reason: 'gh could not list workflow runs' };
  if (!runs.length) return { state: 'unknown', reason: 'no workflow runs yet' };
  const finished = runs.filter((r) => r.status === 'completed' && !['skipped', 'cancelled'].includes(r.conclusion));
  const last = finished[0];
  if (last?.conclusion === 'success') return { state: 'ok', reason: null };
  if (!last) return { state: 'unknown', reason: 'no finished runs among the latest' };
  // jobs a workflow skips by its own conditions say nothing; the ones that should have run but ran no step do
  const ran = (j(['run', 'view', String(last.databaseId), '--json', 'jobs'])?.jobs ?? []).filter((x) => x.conclusion !== 'skipped');
  const neverStarted = ran.length > 0 && ran.every((x) => (x.steps ?? []).length === 0);
  const note = neverStarted ? j(['api', `repos/{owner}/{repo}/check-runs/${ran[0].databaseId}/annotations`]) : null;
  const said = Array.isArray(note) ? note.map((n) => n.message).find(Boolean) : null;
  // With few runs an older success would hide for hours that Actions have stopped (#256), so the newest run decides alone
  // when GitHub names the account as the cause. A job also fails without a step after a refused deployment or a broken
  // matrix, and that says nothing about Actions.
  const account = /billing|spending limit|payment/i.test(said ?? '');
  if (!account && finished.slice(0, 5).some((r) => r.conclusion === 'success')) return { state: 'ok', reason: null };
  if (!neverStarted) return { state: 'unknown', reason: `the latest runs failed (${last.conclusion}); see crew pr logs` };
  return { state: 'blocked', reason: said ?? 'jobs fail without running a step' };
}

/** One pass of the scheduled job. Each step runs on its own: one failing does not stop the others. */
export async function tickOnce({ steps = defaultSteps() } = {}) {
  const out = [];
  for (const [name, fn] of steps) {
    try {
      const r = await fn();
      out.push({ step: name, status: r?.status ?? 'success', summary: r?.summary ?? '' });
    } catch (e) {
      out.push({ step: name, status: 'error', summary: String(e?.message ?? e).split('\n')[0] });
    }
  }
  return out;
}

export function defaultSteps({ checks = false } = {}) {
  return [
    ['sweep', () => byName('task sweep').run({})],
    ...(checks ? [['checks', () => localChecks()]] : []),
    ['guard', async () => {
      const prs = ghJson(['pr', 'list', '--state', 'open', '--json', 'number'], { allowFail: true }) ?? [];
      for (const p of prs) { try { await guard.run({ pr: p.number, report: true }); } catch { /* next PR */ } }
      return { status: 'success', summary: `crew-guard recomputed for ${prs.length} open PR(s)` };
    }],
    ['merge-ready', () => mergeReady.run({})],
    ['promote', () => byName('task promote').run({})],
    ['digest', () => digest.run({ post: true })],
    ['upgrade', () => upgradeStep()],
  ];
}

/**
 * The unattended upgrade pass (crew upgrade --auto, at most every AUTO_UPGRADE_HOURS) as a tick step. It never fails
 * the step: the summary carries one line when the pass did something or needs a person.
 */
export async function upgradeStep({ auto = () => autoUpgrade() } = {}) {
  let line = null;
  try { line = await auto(); } catch { line = null; }
  return { status: 'success', summary: typeof line === 'string' && line ? line : 'nothing to report (the upgrade pass runs every few hours)' };
}

export default {
  name: 'tick',
  summary: 'Run the scheduled CI job on this machine (leases, crew-guard, merges, promote, digest) when GitHub Actions do not run',
  agent: false,
  args: [
    { name: 'every', type: 'number', description: 'repeat every N minutes until Ctrl+C (CI runs every 15, in a private repo every 4 hours)' },
    { name: 'checks', type: 'boolean', description: 'also run crew check for open PRs here and post the check status (on by itself while Actions are blocked)' },
    { name: 'no_checks', type: 'boolean', description: 'never run PR checks on this machine' },
  ],
  async run({ every, checks, no_checks } = {}, deps = {}) {
    if (!deps.steps) loadConfig();
    const health = (deps.health ?? actionsHealth)();
    const localCi = !no_checks && (checks || health.state === 'blocked');
    const note = health.state === 'blocked'
      ? `GitHub Actions do not run in this repo (${health.reason}): crew tick does their work here, PR checks included${no_checks ? ' (not with --no_checks)' : ''}. Main protection counts these statuses only after a repo admin runs crew github setup --local_checks --apply; run crew github setup --apply again once Actions work`
      : null;
    const pass = async () => {
      const steps = await tickOnce({ steps: deps.steps ?? defaultSteps({ checks: localCi }) });
      const failed = steps.filter((s) => s.status === 'error');
      if (!deps.quiet) process.stderr.write(`[crew tick] ${new Date().toISOString().slice(0, 16)} ${steps.map((s) => `${s.step}: ${s.status}`).join(', ')}\n`);
      return { steps, failed };
    };
    if (!every) {
      const { steps, failed } = await pass();
      const opts = { artifacts: { actions: health, steps }, next_actions: [...(note ? [note] : []), 'crew tick --every 15 — keep doing it while Actions are down'] };
      return failed.length ? warn(`crew tick: ${failed.length} of ${steps.length} step(s) failed`, opts) : ok(`crew tick: ${steps.length} steps done${health.state === 'blocked' ? ' (Actions are blocked here)' : ''}`, opts);
    }
    const ms = Math.max(1, Number(every)) * 60_000;
    let passes = 0;
    let stop = false;
    process.once('SIGINT', () => { stop = true; });
    while (!stop) {
      await pass();
      passes++;
      const until = Date.now() + ms;
      while (!stop && Date.now() < until) await new Promise((r) => setTimeout(r, 1000));
    }
    return ok(`crew tick stopped after ${passes} pass(es)`, { artifacts: { actions: health, passes } });
  },
};
