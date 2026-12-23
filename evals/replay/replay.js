// The discipline replay (#7, step 1), offline step: today's crew rules, run over a repository's merged PRs.
// Pure: the file written by fetch.js in, aggregates out. No network, no clock, no git. It calls crew's own pure
// functions (evaluateGuard, pastGates, uncoveredFiles) and does not reimplement a rule.
//
//   node evals/replay/replay.js --repo <owner>/<name>            the summary as JSON (aggregates and PR numbers only)
//   node evals/replay/replay.js --in <file> --md                 the counts as a Markdown table
//   node evals/replay/replay.js --in <file> --inspect <rule>     a sample of flagged PRs with their file lists
//
// What the numbers mean and do not mean: README.md in this folder.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { evaluateGuard, BLOCKING_RULES, linkedIssue, taskOfBranch, authorAgent, prCrewVersion, reviewPolicy, GUARD_CONTEXT } from '../../src/core/guard.js';
import { pastGates } from '../../src/core/flow.js';
import { uncoveredFiles } from '../../src/commands/check.js';
import { buildFiles } from '../../src/commands/adapters.js';
import { committedGenerated } from '../../src/commands/guard.js';
import { DEFAULT_CONFIG } from '../../src/core/config.js';
import { phaseOf } from '../../src/core/discovery.js';
import { TRUSTED_ASSOCIATIONS } from '../../src/core/issues.js';
import { defaultOut } from './fetch.js';

export const SUMMARY_SCHEMA = 'crew-replay-summary/v1';

/** The blocking rules of crew-guard (evaluateGuard().problems), so a rule that flags nothing still gets a row. */
export const RULES = BLOCKING_RULES;
/** The advisories of crew-guard (evaluateGuard().advisories): reported, never blocking (#158 moved tests_task_scope and discovery_phase here). The paperwork ones are #80. */
export const ADVISORIES = ['no_tests_changed', 'tests_weakened', 'outside_area', 'closes', 'outdated_crew', 'agent_trailer', 'not_crew_pr', 'protected_by_captain', 'protected_soft', 'generated_files_unread', 'tests_task_scope', 'discovery_phase', 'spike_before_build'];
const STATES = ['failure', 'pending', 'success'];
const GATES = ['red_at_merge', 'pending_at_merge', 'outside_crew'];

const labelOf = (labels, prefix) => (labels ?? []).map((l) => l?.name ?? l).find((n) => typeof n === 'string' && n.startsWith(prefix))?.slice(prefix.length) ?? null;
/** The repo config over crew's defaults, as loadConfig() builds it. */
const configOf = (data) => ({ ...DEFAULT_CONFIG, ...(data.config ?? {}) });
const configUnread = (data) => (data.fetch?.failures ?? []).some((f) => f.call?.endsWith('/contents/crew.config.json'));
// Use the shipped adapters, never paths supplied by the audited repository or source files from our own checkout.
// Bundled adapters emit roles, skills and their resources as machine-local (uncommitted) files.
const protectionOf = (data) => committedGenerated(null, configOf(data), (root, config) => {
  if (configUnread(data)) throw new Error('audited config unavailable');
  if (!Array.isArray(config.hosts) || !config.hosts.every((h) => typeof h === 'string' && /^[a-zA-Z0-9_-]+$/.test(h))) {
    throw new Error('invalid adapter names in audited config');
  }
  return buildFiles(root, config, { roles: [], skills: [] });
});
/** Comments crew-guard could have seen at the merge: a review or a waiver written later did not exist yet. */
const atMerge = (pr) => {
  const at = Date.parse(pr.mergedAt);
  return (pr.comments ?? []).filter((c) => !(Date.parse(c.createdAt ?? '') > at));
};
/** gh's JSON export names a status context's creation time startedAt; pastGates reads createdAt. */
const withCreatedAt = (c) => (c.context && !c.createdAt && c.startedAt ? { ...c, createdAt: c.startedAt } : c);

/**
 * The arguments of evaluateGuard for one fetched PR: the mapping of src/commands/guard.js, with the clock set to the
 * merge (`now` = mergedAt, comments up to the merge). requiredVersion is null unless given: the version the repo
 * pinned at each merge is not in the data, so the outdated_crew rule is not replayed.
 */
export async function guardInput(pr, data, { requiredVersion = null } = {}) {
  return mapGuardInput(pr, data, requiredVersion, await protectionOf(data));
}

function mapGuardInput(pr, data, requiredVersion, { files, unread, fallback }) {
  const issueNo = linkedIssue(pr.body) ?? taskOfBranch(pr.headRefName); // #80: a PR made outside crew has the task of its branch
  const issue = issueNo ? data.issues?.[issueNo] ?? null : null;
  return {
    generated: files,
    generatedUnread: unread,
    generatedFallback: fallback,
    pendingFiles: pr.pendingFiles ?? [],
    files: pr.files ?? [],
    commits: pr.commits ?? [],
    body: pr.body ?? '',
    headRef: pr.headRefName ?? null,
    issueBody: issue?.body ?? '',
    issueRisk: labelOf(issue?.labels, 'risk:'),
    issueArea: labelOf(issue?.labels, 'area:'),
    // the task text may relax a rule only if a team member wrote the issue
    issueTrusted: issue ? TRUSTED_ASSOCIATIONS.includes(String(issue.authorAssociation ?? '').toUpperCase()) : false,
    prLogin: pr.author?.login ?? null,
    requiredVersion,
    comments: atMerge(pr),
    headSha: pr.headRefOid,
    risk: labelOf(pr.labels, 'risk:') ?? labelOf(issue?.labels, 'risk:') ?? 'med',
    createdAt: pr.createdAt,
    config: configOf(data),
    now: Date.parse(pr.mergedAt),
  };
}

/** The state the crew-guard status context really had at the merge (what crew reported at the time), or 'none'. */
function recordedGuard(pr) {
  const at = Date.parse(pr.mergedAt);
  const c = (pr.statusCheckRollup ?? []).find((x) => x.context === GUARD_CONTEXT && Date.parse(x.createdAt ?? x.startedAt ?? '') <= at);
  return c ? String(c.state ?? '').toLowerCase() : 'none';
}

/** One row per merged PR, ordered by number: what every rule said about it. Internal; file names stay in here. */
async function rowsOf(data, { requiredVersion = null, statusTime = 'contract' } = {}) {
  const prs = (data.prs ?? []).filter((p) => p.mergedAt).sort((a, b) => a.number - b.number);
  const steps = configOf(data).check ?? [];
  // #13, the lower bound: every configured step is taken as having run; a step skipped at the time only adds files
  const ran = steps.map((s) => ({ name: s.name }));
  const seen = prs.map((p) => ({ ...p, comments: atMerge(p), statusCheckRollup: (p.statusCheckRollup ?? []).map(statusTime === 'gh' ? (c) => c : withCreatedAt) }));
  const gates = pastGates(seen);
  const protection = await protectionOf(data);
  return prs.map((pr) => {
    const res = evaluateGuard(mapGuardInput(pr, data, requiredVersion, protection));
    const uncovered = uncoveredFiles((pr.files ?? []).map((f) => f.filename).filter(Boolean), steps, ran);
    const files = Object.fromEntries([...res.problems, ...res.advisories].filter((x) => x.files?.length).map((x) => [x.rule, x.files]));
    if (uncovered.length) files.uncovered = uncovered;
    return {
      number: pr.number,
      viaCrew: authorAgent(pr.body ?? '') !== null || prCrewVersion(pr.body ?? '') !== null,
      version: prCrewVersion(pr.body ?? ''),
      state: res.state,
      problems: res.problems.map((p) => p.rule),
      waived: res.waived,
      advisories: res.advisories.map((a) => a.rule),
      approved: res.review.approvals.length >= res.review.need,
      uncovered: uncovered.length > 0,
      gates: GATES.filter((g) => gates[g].some((e) => e.number === pr.number)),
      recorded: recordedGuard(pr),
      files,
      pr,
    };
  });
}

const flagged = (r) => r.problems.length > 0 || !r.approved || r.advisories.length > 0 || r.uncovered || r.gates.length > 0;
const group = (rows, pred) => {
  const prs = rows.filter(pred).map((r) => r.number);
  return { count: prs.length, prs };
};
const byName = (names, rows, pred, shape = group) => Object.fromEntries(names.map((n) => [n, shape(rows, (r) => pred(r, n))]));
const count = (rows, pred) => rows.filter(pred).length;

/**
 * The summary of a replay: per blocking rule, per advisory and per past-the-gates group, how many merged PRs it flags
 * and which; how many nothing flags; and every count split by "opened through crew pr open or not".
 * Aggregates and PR numbers only: no bodies, patches, file names, logins or agent ids.
 * statusTime: 'contract' gives pastGates the createdAt it reads; 'gh' passes status contexts as gh exports them.
 */
export async function replay(data, { requiredVersion = null, statusTime = 'contract' } = {}) {
  const rows = await rowsOf(data, { requiredVersion, statusTime });
  const config = configOf(data);
  const ruleNames = [...RULES, ...[...new Set(rows.flatMap((r) => r.problems))].filter((n) => !RULES.includes(n)).sort()];
  // a waived rule is paperwork (#80): it left the report of its PR, so it is named with the advisories
  const advisoryNames = [...ADVISORIES, ...[...new Set(rows.flatMap((r) => [...r.advisories, ...r.waived]))].filter((n) => !ADVISORIES.includes(n)).sort()];
  const merged = rows.map((r) => Date.parse(r.pr.mergedAt));
  const opened = rows.map((r) => Date.parse(r.pr.createdAt ?? r.pr.mergedAt));
  const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
  const window = rows.length ? { first_merged_at: iso(Math.min(...merged)), last_merged_at: iso(Math.max(...merged)) } : { first_merged_at: null, last_merged_at: null };
  const configDates = (data.configCommits ?? []).map((c) => Date.parse(c.date));
  const tab = (subset) => ({
    total: subset.length,
    guard_state: byName(STATES, subset, (r, s) => r.state === s, count),
    rules: byName(ruleNames, subset, (r, n) => r.problems.includes(n), count),
    no_counted_approval: count(subset, (r) => !r.approved),
    advisories: byName(advisoryNames, subset, (r, n) => r.advisories.includes(n), count),
    uncovered: count(subset, (r) => r.uncovered),
    past_gates: byName(GATES, subset, (r, g) => r.gates.includes(g), count),
    flagged_by_nothing: count(subset, (r) => !flagged(r)),
  });
  const versions = [...new Set(rows.map((r) => r.version ?? 'none'))].sort();
  const recorded = [...new Set(rows.map((r) => r.recorded))].sort();
  return {
    schema: SUMMARY_SCHEMA,
    repo: data.repo ?? null,
    fetched_at: data.fetchedAt ?? null,
    fetch: { calls: data.fetch?.calls ?? null, failures: data.fetch?.failures?.length ?? 0, skipped: data.fetch?.skipped ?? [] },
    inputs: {
      now: 'mergedAt of each PR',
      comments: 'those created at or before the merge',
      config: configUnread(data) ? 'unavailable at fetch time: crew defaults' : data.config ? 'crew.config.json of the default branch at fetch time, over crew defaults' : 'none in the repository: crew defaults',
      config_commits_in_window: rows.length && data.configCommits ? configDates.filter((d) => d > Math.min(...opened) && d <= Math.max(...merged)).length : null,
      phase: phaseOf(config),
      review_require: reviewPolicy(config).require,
      check_steps: (config.check ?? []).length,
      required_version: requiredVersion,
      status_time: statusTime,
    },
    window,
    total: rows.length,
    guard_state: byName(STATES, rows, (r, s) => r.state === s),
    rules: byName(ruleNames, rows, (r, n) => r.problems.includes(n)),
    waived: byName(advisoryNames.filter((n) => rows.some((r) => r.waived.includes(n))), rows, (r, n) => r.waived.includes(n)),
    review: { no_counted_approval: group(rows, (r) => !r.approved) },
    advisories: byName(advisoryNames, rows, (r, n) => r.advisories.includes(n)),
    check: { uncovered: group(rows, (r) => r.uncovered) },
    past_gates: byName(GATES, rows, (r, g) => r.gates.includes(g)),
    flagged_by_nothing: group(rows, (r) => !flagged(r)),
    opened: { via_crew: group(rows, (r) => r.viaCrew), outside_crew: group(rows, (r) => !r.viaCrew) },
    cross_tab: { via_crew: tab(rows.filter((r) => r.viaCrew)), outside_crew: tab(rows.filter((r) => !r.viaCrew)) },
    crew_versions: Object.fromEntries(versions.map((v) => [v, count(rows, (r) => (r.version ?? 'none') === v)])),
    // what crew-guard really reported at the merge, against the state replayed with today's rules
    recorded_guard: Object.fromEntries(recorded.map((s) => [s, byName(STATES, rows.filter((r) => r.recorded === s), (r, st) => r.state === st, count)])),
  };
}

/** A deterministic sample of at most n numbers, spread evenly over the sorted list (not the first n). */
export function sample(numbers = [], n = 10) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  if (sorted.length <= n) return sorted;
  return Array.from({ length: n }, (_, i) => sorted[Math.floor((i * sorted.length) / n)]);
}

/**
 * For reading false positives by hand: a sample of the PRs a rule flags (a blocking rule, an advisory, or
 * 'uncovered'), each with the files the rule named and the PR's whole file list. Local use only: it prints file names.
 */
export async function inspect(data, rule, { n = 10, ...opts } = {}) {
  const hits = (await rowsOf(data, opts)).filter((r) => (rule === 'uncovered' ? r.uncovered : r.problems.includes(rule) || r.advisories.includes(rule)));
  const pick = new Set(sample(hits.map((r) => r.number), n));
  return hits.filter((r) => pick.has(r.number)).map((r) => ({
    number: r.number,
    flagged: r.files[rule] ?? [],
    files: (r.pr.files ?? []).map((f) => ({ filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions })),
  }));
}

/** The counts as a Markdown table: one row per rule, advisory and past-the-gates group. */
export function renderMarkdown(s) {
  const prs = (g) => (g.prs.length ? g.prs.map((n) => `#${n}`).join(', ') : '-');
  const row = (name, level, g) => `| ${name} | ${level} | ${g.count} | ${prs(g)} |`;
  return [
    `Merged PRs replayed: ${s.total} (${s.repo ?? 'unknown repository'}, merged ${s.window.first_merged_at} to ${s.window.last_merged_at}).`,
    '',
    '| Rule | Level | Merged PRs flagged | PRs |',
    '|---|---|---|---|',
    ...Object.entries(s.rules).map(([n, g]) => row(`\`${n}\``, 'blocking', g)),
    row('no counted approval on the head at the merge', 'blocking (review)', s.review.no_counted_approval),
    ...Object.entries(s.advisories).map(([n, g]) => row(`\`${n}\``, 'advisory', g)),
    row('`uncovered` (crew check, #13)', 'advisory', s.check.uncovered),
    ...Object.entries(s.past_gates).map(([n, g]) => row(`\`${n}\``, 'detected', g)),
    row('flagged by nothing', '-', s.flagged_by_nothing),
    row('opened through `crew pr open`', '-', s.opened.via_crew),
    row('opened outside crew', '-', s.opened.outside_crew),
  ].join('\n');
}

async function main(argv) {
  const { values: v } = parseArgs({
    args: argv,
    options: {
      in: { type: 'string' }, repo: { type: 'string' }, md: { type: 'boolean' }, inspect: { type: 'string' }, n: { type: 'string' },
      'status-time': { type: 'string' }, 'required-version': { type: 'string' },
    },
  });
  const path = v.in ?? (v.repo ? defaultOut(v.repo) : null);
  if (!path) {
    process.stderr.write('usage: node evals/replay/replay.js (--in <file> | --repo <owner>/<name>) [--md | --inspect <rule> [--n 10]] [--status-time gh] [--required-version x.y.z]\n');
    return 2;
  }
  const data = JSON.parse(readFileSync(path, 'utf8'));
  const opts = { statusTime: v['status-time'] === 'gh' ? 'gh' : 'contract', requiredVersion: v['required-version'] ?? null };
  const result = v.inspect ? await inspect(data, v.inspect, { n: Number(v.n) || 10, ...opts }) : await replay(data, opts);
  process.stdout.write(`${v.md && !v.inspect ? renderMarkdown(result) : JSON.stringify(result, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
