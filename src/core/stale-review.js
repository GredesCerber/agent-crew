// Tasks in status:review whose PR is gone (#96). Pure functions over lists already read: crew status, crew digest and
// crew task sweep share the link rule. Link = "Closes #N" in the PR body (any of its closing references), or a head
// branch crew/<N>-*.
import { taskOfBranch } from './guard.js';
import { labelValue } from './issues.js';

const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?) #(\d+)/gi;
const closes = (body) => [...String(body ?? '').matchAll(CLOSING)].map((m) => Number(m[1]));

/** Does this PR belong to task n? */
export const linksTo = (pr, n) => taskOfBranch(pr?.headRefName) === n || closes(pr?.body).includes(n);

const isMerged = (pr) => Boolean(pr?.mergedAt) || pr?.state === 'MERGED';
const reviewIssues = (issues) => (issues ?? []).filter((i) => labelValue(i, 'status') === 'review');
const mentions = (pr, n) => new RegExp(`(?:^|[^\\w/&])#${n}(?!\\d)`).test(`${pr?.title ?? ''}\n${pr?.body ?? ''}`);

/**
 * Open review issues no open PR links to, for the views (no new reads). mergedPrs: the merged list status and digest
 * already read; the newest one that mentions #N is named. The caller passes the open PRs only when the list is whole
 * (read, and not cut at its limit). -> [{ number, title, merged, line }]
 */
export function reviewWithoutPr(issues, openPrs, mergedPrs = []) {
  const byNewest = [...(mergedPrs ?? [])].sort((a, b) => Date.parse(b.mergedAt ?? '') - Date.parse(a.mergedAt ?? '') || 0);
  return reviewIssues(issues).filter((i) => !(openPrs ?? []).some((p) => linksTo(p, i.number))).map((i) => {
    const m = byNewest.find((p) => mentions(p, i.number));
    const head = `#${i.number} ${i.title}: in review, but no open PR`;
    return {
      number: i.number, title: i.title, merged: m?.number ?? null,
      line: m ? `${head}; PR #${m.number} merged and mentions it: crew task status ${i.number} done if it is finished` : `${head}: captain, crew task release ${i.number} --force returns it to the queue (crew task sweep does it once a closed PR is older than the lease), or crew task status ${i.number} done if it is finished`,
    };
  });
}

/**
 * Review issues the sweep may move back to claimed: the newest linked PR was closed without merging more than
 * leaseMinutes ago, and no linked PR is open or merged. closedPrs: the newest PRs of any state (state, mergedAt,
 * closedAt). The caller has checked that both reads succeeded. seenFrom: when the list was cut at its limit, the
 * lowest PR number in it. Issues and PRs share one number sequence, so a PR for task N has a number above N: for
 * N below seenFrom some of its PRs (a merged one, say) may be missing, and the task is left alone.
 * -> [{ number, title, pr, closedAt }] (pr: the newest closed PR)
 */
export function staleReviews(issues, openPrs, closedPrs, { now = Date.now(), leaseMinutes = 45, seenFrom = 0 } = {}) {
  const out = [];
  for (const i of reviewIssues(issues)) {
    if (i.number < seenFrom) continue;
    if ((openPrs ?? []).some((p) => linksTo(p, i.number))) continue;
    const linked = (closedPrs ?? []).filter((p) => linksTo(p, i.number));
    if (linked.some((p) => p.state === 'OPEN' || isMerged(p))) continue;
    // The newest closing decides: a PR closed minutes ago may be one the owner is replacing right now.
    const [last] = linked
      .map((p) => ({ p, at: Date.parse(p.closedAt ?? '') }))
      .filter((x) => Number.isFinite(x.at))
      .sort((a, b) => b.at - a.at);
    if (last && now - last.at > leaseMinutes * 60000) out.push({ number: i.number, title: i.title, pr: last.p.number, closedAt: last.p.closedAt });
  }
  return out;
}
