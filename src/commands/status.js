// crew status — overview for the captain: queue by status, who is doing what, what is stuck (blocked, PRs without review, PRs ready to merge).
import { ok } from '../core/output.js';
import { listIssues, issueListArgs, labelValue, ownerState, holderText } from '../core/issues.js';
import { loadConfig, agentId } from '../core/config.js';
import { remoteCheck, warm, dropWarm } from '../core/exec.js';
import { loadMerged, mergedLightArgs } from '../core/merged.js';
import { reportRemote } from '../core/remote.js';
import { prQueue, openPrsArgs, readOpenPrs, prsUnreadLine, OPEN_PRS_LIMIT, unlabeledText } from '../core/queue.js';
import { reviewWithoutPr } from '../core/stale-review.js';
import { pastGates } from '../core/flow.js';
import { pastGatesLine } from './flow.js';
import { GATES_DAYS, MERGED_FIELDS, CLAIMED_ARGS, claimCommentsOf } from './digest.js';
import { loadActingCaptain, loadCaptainActivity, captainRuleFor, withCaptainRule, captainActivityReads, CAPTAIN_FETCH_ARGS, CAPTAIN_ISSUE_ARGS } from './captain.js';
import { captainSilence, silenceWarning, activityText, handoverPolicy } from '../core/captain.js';

/** PRs waiting on humans/agents: ready to merge and without review (pure function for tests). */
export function prLines(prs, { config, now = Date.now() } = {}) {
  // me/login are empty: we look through the captain view — whoever reviews, the PR is waiting.
  return prQueue(prs, { me: agentId(), login: null, reviewers: [], config, now }).map((x) => (
    x.kind === 'fix'
      ? `PR #${x.number} ${x.title} — waiting on the author: ${x.reason}${x.age > 30 ? ' ⚠' : ''}`
      : x.kind === 'merge'
        ? x.human ? `PR #${x.number} ${x.title} — ready (${x.risk}): the person reads and merges it` : `PR #${x.number} ${x.title} — ready (${x.risk}): merge it (gh pr merge ${x.number} --merge --delete-branch${x.sha ? ` --match-head-commit ${x.sha}` : ''})`
        : x.kind === 'checks'
          ? `PR #${x.number} ${x.title} — ${x.need === 0 ? 'no review needed' : 'approved'}, waiting for checks`
        : `PR #${x.number} ${x.title} — waiting for review ${x.age} min (${x.have}/${x.need})${x.age > 30 ? ' ⚠' : ''}`) + unlabeledText(x));
}

/** The open PRs crew status reads. */
export const OPEN_PRS_ARGS = openPrsArgs();

/**
 * What crew status reads from GitHub and git without needing an earlier answer, as [{ cmd, args, cwd }] (#64): the
 * same arguments the readers use, so each finds its answer ready. listIssues runs in the folder crew was started in.
 */
export const statusReads = (root) => [
  { cmd: 'gh', args: issueListArgs() },
  { cmd: 'gh', args: OPEN_PRS_ARGS, cwd: root },
  { cmd: 'gh', args: mergedLightArgs(), cwd: root },
  { cmd: 'gh', args: CLAIMED_ARGS, cwd: root },
  { cmd: 'git', args: CAPTAIN_FETCH_ARGS, cwd: root },
  ...captainActivityReads(root),
];

export default {
  name: 'status',
  summary: 'Overview: queue by status, who is doing what, what is stuck (blocked, PRs without review, PRs ready to merge)',
  args: [],
  // deps (tests): config, issues, prs, merged, claimComments, acting, captainActiveAt, now, repo, git/rule (see captainRuleFor)
  run(_ = {}, deps = {}) {
    const live = !deps.config;
    const { config, root } = live ? loadConfig() : { config: deps.config, root: '.' };
    // #64: crew waits for gh, so the reads that do not depend on each other are fetched at the same time; each
    // reader below then finds its answer ready. Answers nobody took are dropped when the command ends.
    if (live) (deps.warm ?? warm)(statusReads(root));
    try {
      return statusView({ config, root, live }, deps);
    } finally {
      if (live) dropWarm();
    }
  },
};

function statusView({ config, root, live }, deps) {
  const issues = deps.issues ?? listIssues();
  const by = {};
  for (const i of issues) (by[labelValue(i, 'status') ?? 'no-status'] ??= []).push(i);
  const counts = Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.length]));
  const now = deps.now ?? Date.now();
  const who = (i) => i.assignees.map((a) => a.login).join(',') || '?';
  // #98: the agent from the claim marker (sessions often share one login) and the quiet time by the owner's last
  // marker, the rule sweep and digest use; no comments (a failed read, a label set by hand): the login and updatedAt
  const claimComments = deps.claimComments ?? (live && by.claimed?.length ? claimCommentsOf(root) : {});
  const working = (by.claimed ?? []).map((i) => {
    const c = claimComments[i.number] ?? [];
    const s = ownerState(c, { now, leaseMinutes: config.lease_minutes });
    const quiet = Math.max(0, Math.round((now - Date.parse((s.owner && s.lastActivityAt) || i.updatedAt)) / 60000));
    const stale = s.owner && s.lastActivityAt ? s.stale : quiet > config.lease_minutes;
    return `#${i.number} ${i.title} — ${holderText(i, c)}, quiet ${quiet} min${stale ? ' ⚠ going stale' : ''}`;
  });
  const blocked = [...(by.blocked ?? []), ...(by['needs-spec'] ?? [])].map((i) => `#${i.number} ${i.title} (${labelValue(i, 'status')}, area ${labelValue(i, 'area') ?? '?'}, ${who(i)})`);
  // #69: a failed read is said below, never shown as "no PRs wait"
  const read = deps.prs ? { prs: deps.prs, error: null } : (deps.readPrs ?? (() => readOpenPrs({ cwd: root })))();
  const prs = read.prs;
  const waiting_prs = prLines(prs, { config, now });
  // #11: the last week's merges that went past the gates (counts here; crew digest lists them). No --search: GitHub
  // search can be unavailable for a repo while plain listing works, so the newest merges are filtered by date here.
  // #46: the captain (main's rule, #44), their last activity (with the PRs fetched above) and the warning when
  // captain-only steps wait for a silent captain with nobody else able to act
  const captainConfig = withCaptainRule(config, captainRuleFor(root, config, deps));
  const cap = captainConfig.captain;
  // #64: merged PRs are kept between runs (loadMerged); the details of new ones are fetched together with the
  // captain reads that had to wait for the captain's login. A failed lookup is said below, never shown as "0" (#258).
  const next = live && cap ? [...captainActivityReads(root, cap).slice(captainActivityReads(root).length), ...(handoverPolicy(captainConfig).mode === 'off' ? [] : [{ cmd: 'gh', args: CAPTAIN_ISSUE_ARGS, cwd: root }])] : [];
  const mergedRead = deps.merged ?? (deps.readMerged ?? (() => loadMerged({ root, fields: MERGED_FIELDS, now, alongside: next })))();
  const merged = mergedRead ?? [];
  const since = now - GATES_DAYS * 86_400_000;
  const g = pastGates(merged, { since });
  const unread = merged.filter((p) => p.checksUnread && Date.parse(p.mergedAt) >= since).length;
  const activeAt = !cap ? undefined : deps.captainActiveAt !== undefined ? deps.captainActiveAt : deps.config ? undefined : loadCaptainActivity(root, cap, { prs: [...prs, ...merged] });
  const acting = !cap ? null : deps.acting !== undefined ? deps.acting : deps.config ? null : loadActingCaptain(root, captainConfig, { activeAt, now });
  const silence = captainSilence({ config: captainConfig, activeAt, acting, now });
  const silent = silenceWarning(silence);
  const actingNote = acting?.login && acting.why !== 'captain' ? `; acting now: @${acting.login} (${acting.why === 'handoff' ? `handed over until ${acting.until}` : 'automatic fallback'})` : '';
  const captainLine = cap ? `@${cap}${silence ? `, ${activityText(silence)}` : ''}${actingNote}${captainConfig.captain_unverified ? ' (unverified)' : ''}` : null;
  // #96: open review tasks no open PR links to (only when the open PRs were read whole: a failed or cut read is not "no PR")
  const stale_review = read.error || prs.length >= OPEN_PRS_LIMIT ? [] : reviewWithoutPr(issues, prs, merged).map((x) => x.line);
  const past_gates = { red_at_merge: g.red_at_merge.length, pending_at_merge: g.pending_at_merge.length, outside_crew: g.outside_crew.length };
  const gatesLine = pastGatesLine(g, GATES_DAYS);
  const next_actions = [
    ...(read.error ? [prsUnreadLine(read.error)] : []),
    ...(mergedRead ? [] : ['the merged PRs could not be read: merges past the gates are unknown, not 0; run crew status again']),
    ...(unread ? [`GitHub did not answer about the checks of ${unread} merged PR(s): whether they went past the gates is unknown; the next crew status asks again`] : []),
    ...(silent ? [silent] : []),
    ...(gatesLine ? [`${gatesLine} (crew digest lists them)`] : []),
    ...stale_review,
    ...(blocked.length ? ['captain: triage the stuck ones — gh issue view <id>; answer and return to the queue: crew task release <id> --force --note "answer: ..."; or add a task to the PRD for the right area and run crew kickoff --apply'] : []),
    ...(waiting_prs.length ? ['PRs waiting: reviewer — crew task next (hands out review/merge first)'] : []),
    'crew task next',
  ];
  // #43: a stale remote name is said, so possibly incomplete lists are not read as facts; #54: or repaired and said
  return reportRemote(ok(`Open tasks: ${issues.length} · ${Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(' · ')}${read.error ? ' · PRs: could not be read' : waiting_prs.length ? ` · PRs waiting: ${waiting_prs.length}` : ''}`, {
    status: silent || read.error || !mergedRead ? 'warning' : 'success',
    artifacts: { ...(read.error ? { prs_unread: read.error } : {}),...(captainLine ? { captain: captainLine, ...(silence ? { captain_last_active: silence.at } : {}) } : {}), counts, working, blocked, ...(stale_review.length ? { stale_review } : {}), waiting_prs, ...(mergedRead ? { past_gates } : {}) },
    next_actions,
  }), remoteCheck(root, deps));
}
