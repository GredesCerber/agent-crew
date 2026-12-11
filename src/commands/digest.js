// crew digest [--post] — team status without an LLM: what waits for a human, stale leases, PRs, open questions,
// idle members. --post keeps it in one pinned issue (label crew:digest); the sweep job runs it every 15 minutes,
// so nobody has to keep an agent session polling the repo.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ok, fail } from '../core/output.js';
import { gh, ghJson, remoteCheck, warm, dropWarm } from '../core/exec.js';
import { loadMerged, mergedLightArgs } from '../core/merged.js';
import { openPrsArgs, readOpenPrs, prsUnreadLine } from '../core/queue.js';
import { reportRemote } from '../core/remote.js';
import { loadConfig } from '../core/config.js';
import { listIssues, issueListArgs, loadDependencies, WAITING_ARGS } from '../core/issues.js';
import { DEFAULT_PRD, parsePrd } from '../core/prd.js';
import { QUESTION_LABEL } from '../core/questions.js';
import { digestModel, renderDigest, DIGEST_LABEL, DIGEST_TITLE } from '../core/digest.js';
import { loadIdeas, IDEAS_ARGS } from './idea.js';
import { loadActingCaptain, loadCaptainActivity, captainRuleFor, withCaptainRule, captainActivityReads, CAPTAIN_ISSUE_ARGS } from './captain.js';
import { handoverPolicy } from '../core/captain.js';
import { captainLifecycle } from './discover.js';
import { phaseOf } from '../core/discovery.js';
import { pastGates } from '../core/flow.js';

// author, createdAt: a PR the captain opened counts as their activity (#46)
export const MERGED_FIELDS = 'number,mergedAt,mergedBy,author,createdAt,body,headRefOid,statusCheckRollup,comments,title';
/** How far back the digest looks for merges past the gates (#11). */
export const GATES_DAYS = 7;

const QUESTIONS_ARGS = ['issue', 'list', '--state', 'open', '--label', QUESTION_LABEL, '--limit', '100', '--json', 'number,title,body,labels,assignees,createdAt'];
export const CLAIMED_ARGS = ['issue', 'list', '--state', 'open', '--label', 'status:claimed', '--limit', '100', '--json', 'number,comments'];
const OPEN_PRS_ARGS = openPrsArgs();
const COLLABORATORS_ARGS = ['api', 'repos/{owner}/{repo}/collaborators', '--paginate', '--jq', '.[].login'];

export const openQuestions = (root) => ghJson(QUESTIONS_ARGS, { cwd: root, allowFail: true }) ?? [];

/** The crew-team block of docs/prd.md in this checkout, or null. */
export function teamOf(root) {
  const p = join(root, DEFAULT_PRD);
  return existsSync(p) ? parsePrd(readFileSync(p, 'utf8')).team : null;
}

/** Owner markers of claimed tasks ({ number: comments }), so "stale" means what the sweep means. */
export const claimCommentsOf = (root) => Object.fromEntries((ghJson(CLAIMED_ARGS, { cwd: root, allowFail: true }) ?? []).map((i) => [i.number, i.comments ?? []]));

/**
 * What crew digest reads from GitHub without needing an earlier answer, as [{ cmd, args, cwd }] (#64): the same
 * arguments the readers below use, so each finds its answer ready. captain: the login, when the project has one.
 */
export const digestReads = (root, captain) => [
  { cmd: 'gh', args: issueListArgs({ limit: 500 }) },
  ...[OPEN_PRS_ARGS, mergedLightArgs(), QUESTIONS_ARGS, IDEAS_ARGS, COLLABORATORS_ARGS, CLAIMED_ARGS, WAITING_ARGS].map((args) => ({ cmd: 'gh', args, cwd: root })),
  ...(captain ? captainActivityReads(root, captain) : []),
];

/** Live data through gh (tests pass deps.data instead). */
export function githubData(root) {
  // #69: a failed read of the open PRs travels with the data, so the digest says it instead of showing none
  const read = readOpenPrs({ cwd: root });
  return {
    issues: listIssues({ limit: 500 }),
    prs: read.prs,
    ...(read.error ? { prs_error: read.error } : {}),
    // #11: the newest merges (no --search: GitHub search can be unavailable for a repo), filtered to the last week later
    // #64: kept between runs; a failed lookup is an empty list here, as before
    merged: loadMerged({ root, fields: MERGED_FIELDS }) ?? [],
    questions: openQuestions(root),
    ideas: loadIdeas(root),
    collaborators: (gh(COLLABORATORS_ARGS, { cwd: root, allowFail: true }).stdout || '').split('\n').filter(Boolean),
    team: teamOf(root),
    // owner markers of claimed tasks, so "stale" means what the sweep means
    claimComments: claimCommentsOf(root),
    // #34: waiting tasks and how their dependencies ended (with stateReason), so "cancelled" means what promote means
    ...loadDependencies(ghJson, { cwd: root, allowFail: true }),
  };
}

/**
 * githubData plus the captain: the last activity (#46, using the open and merged PRs fetched above) and who acts as
 * captain, from the same activity, so the automatic fallback and the "last active" line agree.
 */
function liveData(root, config) {
  // #64: the independent reads are fetched at the same time; answers nobody took are dropped at the end
  const handover = config.captain && handoverPolicy(config).mode !== 'off' ? [{ cmd: 'gh', args: CAPTAIN_ISSUE_ARGS, cwd: root }] : [];
  warm([...digestReads(root, config.captain), ...handover]);
  try {
    const data = githubData(root);
    const captainActiveAt = config.captain ? loadCaptainActivity(root, config.captain, { prs: [...data.prs, ...data.merged] }) : undefined;
    return { ...data, captainActiveAt, acting: loadActingCaptain(root, config, { activeAt: captainActiveAt }) };
  } finally {
    dropWarm();
  }
}

/** Create the pinned digest issue once, then edit its body. -> { issue, created } | { error } */
export function postDigest(body, { root = '.', gh: ghf = gh, ghJson: ghj = ghJson } = {}) {
  const found = ghj(['issue', 'list', '--state', 'open', '--label', DIGEST_LABEL, '--limit', '1', '--json', 'number'], { cwd: root, allowFail: true }) ?? [];
  if (found[0]?.number) {
    const r = ghf(['issue', 'edit', String(found[0].number), '--body-file', '-'], { cwd: root, allowFail: true, input: body });
    return r.code === 0 ? { issue: found[0].number, created: false } : { error: (r.stderr || r.stdout || '').split('\n')[0] || 'issue edit failed' };
  }
  const r = ghf(['issue', 'create', '--title', DIGEST_TITLE, '--label', DIGEST_LABEL, '--body-file', '-'], { cwd: root, allowFail: true, input: body });
  const number = Number(/\/issues\/(\d+)/.exec(r.stdout ?? '')?.[1]);
  if (r.code !== 0 || !number) return { error: (r.stderr || r.stdout || '').split('\n')[0] || 'issue create failed' };
  ghf(['issue', 'pin', String(number)], { cwd: root, allowFail: true });
  return { issue: number, created: true };
}

export default {
  name: 'digest',
  summary: 'Team status without an LLM: needs-a-human, stale leases, PRs, open questions, idle members; --post updates the pinned issue',
  args: [{ name: 'post', type: 'boolean', description: 'create or update the pinned "crew digest" issue (the sweep job does this)' }],
  run({ post = false } = {}, deps = {}) {
    const loaded = deps.config ? { config: deps.config, root: '.' } : loadConfig();
    const { root } = loaded;
    // the captain line shows main's rule; the local one only marked as unverified (#44)
    const config = withCaptainRule(loaded.config, captainRuleFor(root, loaded.config, deps));
    const data = deps.data ?? liveData(root, config);
    const now = deps.now ?? Date.now();
    // #14: in discovery the phase line carries the blocker and the next command (tests pass data, so no lookup then)
    const lc = deps.lifecycle !== undefined ? deps.lifecycle : deps.data || phaseOf(config) !== 'discovery' ? null : captainLifecycle(root, config);
    const gates = data.merged ? pastGates(data.merged, { since: now - GATES_DAYS * 86_400_000 }) : null;
    const model = digestModel({ ...data, config, lifecycle: lc, pastGates: gates, now });
    const markdown = renderDigest(model, { now });
    let posted = null;
    if (post) {
      posted = postDigest(markdown, { root, ...(deps.gh ? { gh: deps.gh } : {}), ...(deps.ghJson ? { ghJson: deps.ghJson } : {}) });
      if (posted.error) {
        return fail('gh_failed', 'Could not update the digest issue', { cause_hint: posted.error, retry: 'crew labels sync (the crew:digest label may be missing), then crew digest --post' });
      }
    }
    const c = model.counts;
    // #43: a stale remote name is said, so possibly incomplete lists are not read as facts (tests pass data: no lookup);
    // #54: crew repairs it once and says so instead
    const remote = remoteCheck(root, deps, !deps.data);
    const unread = model.prs_unread ?? null;
    return reportRemote(ok(`${c.human} need a human, ${c.stale} stale, ${c.stale_review ? `${c.stale_review} in review without a PR, ` : ''}${unread ? 'PRs could not be read' : `${c.prs} PRs waiting`}, ${c.idle} idle${posted ? `; digest #${posted.issue}${posted.created ? ' created and pinned' : ' updated'}` : ''}`, {
      status: c.human || c.stale || c.stale_review || unread ? 'warning' : 'success',
      artifacts: { counts: c, sections: model.sections, markdown, issue: posted?.issue ?? null, ...(unread ? { prs_unread: unread } : {}) },
      ...(unread ? { next_actions: [prsUnreadLine(unread)] } : {}),
    }), remote);
  },
};
