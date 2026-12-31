// What an agent should do next (pure functions, no network): merge a ready PR, review, take a task.
// Used by crew task next and crew status. Without it PRs hang without review
// and the whole queue waits behind the skeleton.
import { authorAgent, linkedIssue, reviewPolicy, needsHumanMerge, reviewState, reviewCountsNow, principalOf, commitWriters, OUTSIDE_REVIEW } from './guard.js';
import { labelValue, tierAllows } from './issues.js';
import { isOtherVendor, mayBeAuthor } from './reviewer.js';
import { sameAgent } from './session.js';
import { CHECK_WORKFLOW } from './localci.js';
import { newestOf } from './check-times.js';
import { gh as ghReal } from './exec.js';

/** What the queue needs of each open PR: body (author agent), comments (reviews), checks, commits (who wrote code). */
export const OPEN_PR_FIELDS = 'number,title,body,headRefOid,createdAt,isDraft,author,labels,comments,statusCheckRollup,mergeable,isCrossRepository,autoMergeRequest,commits,headRefName';
/**
 * How many open PRs one read asks for (#67). GitHub refuses a query that could return more than 500,000 nodes, counted
 * from the page sizes gh asks for and not from the data. With these fields one PR counts as 10,402 nodes (`commits` is
 * 100 commits, each with up to 100 authors), so the old limit of 50 was refused in every repository and each reader
 * saw "no open PRs". 48 is the most that fits; 40 leaves room. test/open-prs-node-limit-067.test.js pins the numbers.
 */
export const OPEN_PRS_LIMIT = 40;
/** The one read of the open PRs: crew task next, status, digest, board and merge-ready all ask exactly this. */
export const openPrsArgs = () => ['pr', 'list', '--state', 'open', '--limit', String(OPEN_PRS_LIMIT), '--json', OPEN_PR_FIELDS];

/**
 * #69: the open PRs, with whether they could be read. → { prs, error }: error is null, or the first line of what gh
 * answered; prs is then [] and must not be taken for an empty queue (that is how #67 stayed unnoticed). gh: the runner
 * (tests pass a stub); cwd: the project root.
 */
export function readOpenPrs({ cwd, gh = ghReal } = {}) {
  const r = gh(openPrsArgs(), { cwd, allowFail: true });
  if (r?.code !== 0) return { prs: [], error: String(r?.stderr || r?.stdout || '').split('\n').map((l) => l.trim()).find(Boolean) ?? `gh pr list exited with code ${r?.code ?? '?'}` };
  try {
    const prs = JSON.parse(r.stdout || 'null');
    if (Array.isArray(prs)) return { prs, error: null };
  } catch { /* said below */ }
  return { prs: [], error: 'gh pr list answered something that is not a list' };
}

/** One line for an agent or a person: the list is unknown, not empty. */
export const prsUnreadLine = (error) => `the open PRs could not be read (${error}): reviews, merges and PRs that wait for a fix are unknown, this is not an empty queue; crew doctor checks gh`;

/**
 * #129: the risk the queue acts on. → { risk, unlabeled }. The PR's risk:* label wins. crew pr open always adds one, so
 * a crew PR (its **Agent:** line or version stamp) without it means the label write failed: treated as high, the safe
 * side (in solo a person merges it, not an agent), and flagged so the views can say so. A PR a person opened by hand
 * stays med, as crew-guard reads it when its task has no label either.
 */
export function prRiskOf(pr = {}) {
  const label = (pr.labels ?? []).map((l) => String(l?.name ?? l)).find((n) => n.startsWith('risk:'))?.slice(5);
  if (['low', 'med', 'high'].includes(label)) return { risk: label, unlabeled: false };
  const body = String(pr.body ?? '');
  const crew = !!authorAgent(body) || /<!-- crew:pr version=/.test(body);
  return crew ? { risk: 'high', unlabeled: true } : { risk: 'med', unlabeled: false };
}
export const riskOfPr = (pr) => prRiskOf(pr).risk;
/** #129: the words the views add to a PR whose risk label is missing. */
export const unlabeledText = (x) => (x?.risk_unlabeled ? ` [risk label missing, treated as high: gh pr edit ${x.number} --add-label risk:<the task's risk>]` : '');

/**
 * PR check summary from statusCheckRollup: { check, guard } -> 'success' | 'failure' | 'pending' | null.
 * A check can report several times on one commit: the newest result counts (newestOf), so an older green one does not
 * hide a later failure where main is not protected (#287); of runs that overlapped each has to pass. A skipped, neutral
 * or cancelled one is no result: it neither hides a result nor stands for one. The status crew tick posts stands for the
 * crew workflow's `check`, so it takes the place of a job GitHub never started (#286). A `check` job of another workflow
 * counts too.
 * checksUnread: GitHub did not answer about all the checks, so a green one may not be the whole result: pending.
 */
export function prChecks(pr) {
  const seen = { check: new Map(), guard: new Map() };
  let guardText = '';
  for (const c of pr.statusCheckRollup ?? []) {
    const name = c.name ?? c.context;
    const key = name === 'check' ? 'check' : name === 'crew-guard' ? 'guard' : null;
    const from = c.workflowName || CHECK_WORKFLOW;
    if (key) seen[key].set(from, [...(seen[key].get(from) ?? []), c]);
    if (key === 'guard' && c.description) guardText = c.description;
  }
  const sum = (bySource) => {
    if (!bySource.size) return null;
    const result = (c) => String(c.conclusion || c.state || '').toUpperCase();
    const ran = (cs) => cs.filter((c) => !['SKIPPED', 'NEUTRAL', 'CANCELLED', 'STALE'].includes(result(c)));
    const xs = [...bySource.values()].flatMap((cs) => newestOf(ran(cs))).map(result);
    if (xs.length && xs.every((s) => s === 'SUCCESS')) return pr.checksUnread ? 'pending' : 'success';
    if (xs.some((s) => ['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED'].includes(s))) return 'failure';
    return 'pending';
  };
  return { check: sum(seen.check), guard: sum(seen.guard), ...(guardText ? { guardText } : {}) };
}

/**
 * PRs waiting for the team. -> [{ kind: 'merge'|'review', number, title, risk, age, reviewable, why_not }]
 * merge: risk:high, reviews collected, checks green: there is no auto-merge, someone must merge.
 * review: approval needed; reviewable is whether this particular agent can give it (and whether it will count).
 * reviewers: logins with the review area in crew-team; they review first, the others after fallback_minutes.
 */
export function prQueue(prs = [], { me, login, reviewers = [], config = {}, now = Date.now() } = {}) {
  const policy = reviewPolicy(config);
  const lc = (s) => String(s ?? '').toLowerCase();
  const isReviewer = !!login && reviewers.some((r) => lc(r) === lc(login));
  const out = [];
  for (const pr of prs) {
    if (pr.isDraft) continue;
    // PR from a fork (public repo): its text and diff are foreign, so we do not hand it to agents for review (prompt injection).
    if (pr.isCrossRepository) continue;
    const author = authorAgent(pr.body);
    // every writer, as crew-guard sees them (#4): the PR body author and the Agent: trailers of its commits
    const authors = commitWriters(pr.commits);
    const writers = [...new Set([author, ...authors].filter(Boolean))];
    // mine (exact name) decides who gets the fix; own (any session of any writer) decides who may not review it
    const mine = !!author && author === me;
    const own = writers.some((w) => mayBeAuthor(me, w));
    const { risk, unlabeled } = prRiskOf(pr);
    const flag = unlabeled ? { risk_unlabeled: true } : {};
    const need = risk === 'high' ? policy.approvals_high : policy.approvals;
    const rs = reviewState(pr.comments ?? [], { headSha: pr.headRefOid, author, authors, prLogin: pr.author?.login ?? null, policy, prCreatedAt: pr.createdAt, now });
    const age = Math.max(0, Math.round((now - Date.parse(pr.createdAt ?? '')) / 60000)) || 0;
    const checks = prChecks(pr);
    const conflict = String(pr.mergeable ?? '').toUpperCase() === 'CONFLICTING';
    // PR is waiting for its author: reviewer requests changes, red check or conflict with main. The author fixes it before new tasks.
    // A red crew-guard means a rule is broken (protected files, acceptance tests, paperwork): only the author can fix it.
    const fixWhy = rs.changes.length ? `reviewer requests changes (${rs.changes.join(', ')})` : conflict ? 'conflict with main'
      : checks.check === 'failure' ? 'red check' : checks.guard === 'failure' ? `crew-guard: ${checks.guardText || `a rule is broken (crew guard --pr ${pr.number} shows which)`}` : null;
    if (fixWhy) {
      out.push({ kind: 'fix', number: pr.number, title: pr.title, issue: linkedIssue(pr.body), risk, ...flag, age, mine, reason: fixWhy, ...(rs.change_notes.length ? { notes: rs.change_notes } : {}), reviewable: false });
      continue;
    }
    // #53: the captain's PR that changes the rules needs an approval from another GitHub account, however many it has.
    // The queue has no file list, so it follows what crew-guard reported.
    const outside = checks.guard === 'pending' && String(checks.guardText ?? '').startsWith(OUTSIDE_REVIEW);
    if (rs.approvals.length >= need && !outside) {
      // risk:high is merged manually; low/med if GitHub auto-merge did not turn on (no autoMergeRequest).
      const manual = risk === 'high' || ('autoMergeRequest' in pr && !pr.autoMergeRequest);
      const human = needsHumanMerge(risk, policy, config.solo);
      if (manual && checks.check === 'success' && checks.guard === 'success') out.push({ kind: 'merge', number: pr.number, title: pr.title, risk, ...flag, age, sha: pr.headRefOid, reviewable: false, ...(human ? { human } : {}) });
      // approved, checks still running (or auto-merge pending): nobody has to act, but humans should see it
      // need: 0 means no review was required at all, so the views must not call the PR approved (#112)
      else if (checks.check !== 'success' || checks.guard !== 'success') out.push({ kind: 'checks', number: pr.number, title: pr.title, risk, ...flag, age, need, have: rs.approvals.length, reviewable: false });
      continue;
    }
    const sha7 = String(pr.headRefOid ?? '').slice(0, 7);
    const reviewedHead = !!sha7 && (pr.comments ?? []).some((c) => [...String(c.body ?? '').matchAll(/<!-- (?:crew|hk):review [^>]*?agent=(\S+) [^>]*?sha=(\S+)/g)]
      .some(([, agent, sha]) => sha.startsWith(sha7) && principalOf(agent) === principalOf(me)));
    const vendorOk = policy.require === 'other-agent' || rs.fallback || isOtherVendor(me, writers);
    // the decision crew-guard will make about my approval, next to the ones already there
    const counts = vendorOk && reviewCountsNow({ comments: pr.comments ?? [], headSha: pr.headRefOid, author, commits: pr.commits, me, login: login ?? null, verdict: 'approve', policy, prCreatedAt: pr.createdAt, now });
    const authorIsReviewer = reviewers.some((r) => lc(r) === lc(pr.author?.login));
    const turn = isReviewer || !reviewers.length || authorIsReviewer || age >= policy.fallback_minutes;
    const sameAccount = outside && !!login && lc(login) === lc(pr.author?.login);
    const why_not = own ? (writers.some((w) => sameAgent(me, w)) ? 'own PR' : 'may be your own PR under another name') : reviewedHead ? 'already reviewed this commit' : sameAccount ? 'the PR changes rules or CI: it needs a reviewer on another GitHub account than its author' : !vendorOk ? 'needs a reviewer from another vendor' : !counts ? 'an approval already there may be yours under another name' : !turn ? `the team reviewer goes first (${reviewers.join(', ')})` : null;
    out.push({ kind: 'review', number: pr.number, title: pr.title, risk, ...flag, age, need, have: rs.approvals.length, reviewable: !why_not, why_not, sha: pr.headRefOid });
  }
  const rank = (x) => ({ fix: 0, merge: 10, review: 20, checks: 30 }[x.kind] ?? 40) + (x.risk === 'high' ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || a.number - b.number);
}

/**
 * Ready tasks ordered "assigned to me -> nobody's -> in someone else's area" (assignment = area owner from crew-team).
 * -> [{ issue, owners, mine }]
 */
export function taskOrder(ready = [], { login, area, tier = 'high' } = {}) {
  const me = String(login ?? '').toLowerCase();
  return ready
    .filter((i) => !area || labelValue(i, 'area') === area)
    .filter((i) => tierAllows(tier, labelValue(i, 'tier')))
    .map((i) => {
      const owners = (i.assignees ?? []).map((a) => a.login);
      const mine = !!me && owners.some((o) => o.toLowerCase() === me);
      // priority:high / priority:low (set by a human, e.g. on crew board) order tasks inside each group
      const p = { high: 0, low: 2 }[labelValue(i, 'priority')] ?? 1;
      return { issue: i, owners, mine, rank: (mine ? 0 : owners.length ? 2 : 1) * 10 + p };
    })
    .sort((a, b) => a.rank - b.rank || a.issue.number - b.issue.number);
}
