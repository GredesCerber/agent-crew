// crew metrics [--agent codex] [--since 2d] — summary of the .crew/metrics.jsonl log:
// observed task submissions, check reruns and claim→PR time, top-5 errors (local history only).
import { join } from 'node:path';
import { ok, warn, fail } from '../core/output.js';
import { loadConfig } from '../core/config.js';
import { readEvents, filterEvents, parseSince, aggregate, metricsRoot, humanMs, table, METRICS_FILE } from '../core/metrics.js';

const pct = (x) => (x == null ? null : `${Math.round(x * 100)}%`);

export default {
  name: 'metrics',
  summary: 'Local metrics: observed task submissions, check reruns, claim→PR time, frequent errors',
  args: [
    { name: 'agent', type: 'string', description: 'only this agent: codex or codex/gpt-5 (empty = all)' },
    { name: 'since', type: 'string', description: 'since when: 2026-12-05, ISO time or 30m / 6h / 2d' },
  ],
  run({ agent, since } = {}) {
    const { root } = loadConfig();
    const sinceMs = parseSince(since);
    if (since !== undefined && sinceMs === null) {
      return fail('bad_input', `--since: cannot parse "${since}"`, {
        cause_hint: 'expected a date (2026-12-05), ISO time or 30m / 6h / 2d',
        retry: 'crew metrics --since 1d',
      });
    }
    const file = join(metricsRoot(root), METRICS_FILE);
    const events = filterEvents(readEvents(root), { agent, sinceMs });
    if (!events.length) {
      return warn('No events in the metrics log yet', {
        artifacts: { file },
        next_actions: ['work with crew commands (task claim, check, pr open) — events are recorded automatically', 'crew metrics without filters'],
      });
    }
    const agg = aggregate(events);
    const t = table(
      ['agent', 'claims', 'tasks claimed', 'tasks submitted', 'submissions', 'submitted share', 'reruns/task', 'claim→PR (median)', 'errors'],
      agg.agents.map((a) => [a.agent, a.claims, a.claimed_tasks, a.submitted_tasks, a.submissions, pct(a.submission_rate), a.retries_per_task, humanMs(a.median_claim_to_pr_ms), a.errors]),
    );
    const errs = agg.top_errors.length ? `\nFrequent errors: ${agg.top_errors.map((e) => `${e.code} ×${e.count}`).join(', ')}` : '';
    const unmatched = agg.agents.reduce((n, a) => n + a.unmatched_submissions, 0);
    const unknownChecks = agg.agents.reduce((n, a) => n + a.unknown_check_runs, 0);
    const scope = 'Local, possibly incomplete history by exact agent/session ID; rows are not additive across sessions. Submission is not merge or acceptance. Active/released attempts are observed locally, not current GitHub state.';
    return ok(`Metrics: ${agg.total} events, agents: ${agg.agents.length}\n${t}${errs}\n${scope}\nUnmatched submissions: ${unmatched}; checks without observed claim: ${unknownChecks}`, {
      artifacts: { file, events: agg.total, agents: agg.agents, top_errors: agg.top_errors, scope: 'local_observed_events', complete_history: false },
      next_actions: ['crew flow — GitHub-wide merged PRs and elapsed time; crew status — current task state'],
    });
  },
};
