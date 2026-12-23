// crew-guard: PR rules without a human "approve button". Pure functions, no network (tests run them).
//
// A human does not approve every PR. Instead, automatically:
//   1. Agents never change agent rules and CI (PROTECTED_PATHS, the event file, the committed generated files): a PR touching them will not pass. The one way in
//      without an admin merge (#53), when the team turned it on (review.captain_rule_changes, #84): the captain's GitHub account opens the PR, every commit is from that account,
//      and an approval comes from another member's account. In a solo project a human still merges as admin.
//   2. Acceptance tests: new ones may be added; changing/deleting existing ones is allowed only if
//      the PR's task (Closes #N) explicitly lists those files in the "Changes acceptance" section.
//      Such a task is written by the planner/analyst (usually from human feedback), not by a builder.
//   3. Review is done by an agent: a crew:review marker from ANOTHER agent on the PR's current commit
//      (by default from another vendor; if there is none for longer than fallback_minutes, from any other agent).
//   4. How a PR was made (no "Closes #N", no **Agent:** line, a commit without an Agent trailer, an older crew) is
//      reported and never fails the status (#80): a red status for paperwork is answered with an admin merge.
//
// Limitation: agents work under human accounts, so this does not stop a deliberate agent forging a marker.
// The goal is to catch laziness and mistakes (weakened a test, "fixed" CI, approved itself).

import { compareSemver } from './semver.js';
import { isTrustedComment } from './issues.js';
import { distinctReviewers, isOtherVendor, mayBeAuthor, plainId, reviewerKey } from './reviewer.js';
import { phaseProblems, spikesBeforeBuild } from './discovery.js';
import { scanPrFiles } from './secrets.js';
import { pathInArea } from './prd.js';
import { isSource } from './source.js';

const isBot = (c) => /\[bot\]$|^github-actions$/.test(c?.author?.login ?? '');

/**
 * Agent rules and CI files: agents do not change them (#158: only what an agent could weaken a rule through). On top of
 * these, evaluateGuard protects the event file named in config.event and the generated files the adapters commit.
 * The command supplies the list or a fallback pattern when the list is unavailable.
 */
export const PROTECTED_PATHS = ['crew.config.json', '.github/', 'AGENTS.md', 'CLAUDE.md', 'agents/'];
/** Inside .github/ but not a rule or CI file: issue forms and the PR template. A change is reported, not blocked. */
export const PROTECTED_EXEMPT = ['.github/ISSUE_TEMPLATE/', '.github/pull_request_template.md'];
/** Other files under events/ were protected before #158; a change is now reported, not blocked. */
const SOFT_PATHS = ['events/', ...PROTECTED_EXEMPT];
/**
 * The rules that fail the crew-guard status (the problems of evaluateGuard); every other rule it names is an advisory
 * (#158). One list drives the split: AGENTS.md rule tags (test/agents-rules.test.js) and the replay read it too.
 */
export const BLOCKING_RULES = ['pending_tests_not_moved', 'protected_paths', 'secret_suspected', 'spike_in_build', 'acceptance_changed', 'changes_requested'];
export const ACCEPTANCE_DIR = 'tests/acceptance/';
/** Tests from a tests task (tests_for), until a code task moves them. CI does not run them. */
export const PENDING_DIR = 'tests/pending/';

/** Rename tests/pending/... -> tests/acceptance/... without a single changed line. */
export function isPureMove(f = {}) {
  const changes = Number.isFinite(f.changes) ? f.changes : (f.additions ?? 0) + (f.deletions ?? 0);
  return (
    f.status === 'renamed' &&
    !!f.previous_filename &&
    norm(f.previous_filename).startsWith(PENDING_DIR) &&
    norm(f.filename).startsWith(ACCEPTANCE_DIR) &&
    (Number.isFinite(f.changes) || Number.isFinite(f.additions) || Number.isFinite(f.deletions)) &&
    changes === 0
  );
}

/** Markers of a task from the issue body: { taskId, testsFor, testsIssue }. */
export function taskMarkers(issueBody = '') {
  const pick = (kind, key) => new RegExp(`<!-- (?:crew|hk):${kind}\\b[^>]*?\\b${key}=(\\S+?)[\\s>]`).exec(issueBody ?? '')?.[1] ?? null;
  return { taskId: pick('task', 'id'), testsFor: pick('tests-for', 'task'), testsIssue: Number(pick('tests', 'issue')) || null };
}
export const ACCEPTANCE_SECTION = 'Changes acceptance';
export const REVIEW_MODES = ['other-vendor', 'other-agent'];
export const GUARD_CONTEXT = 'crew-guard';
/** #70: GitHub's page on its default policy for pull_request_target (the event crew-guard starts from) and how a repo allows it. */
export const PRT_POLICY_URL = 'https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target';

const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '');

const lc = (s) => String(s ?? '').toLowerCase();

/**
 * #53: how the status description starts while the captain's PR that changes the rules waits for its second look.
 * The review queue has no file list, so it follows this text (src/core/queue.js): keep the two in step.
 */
export const OUTSIDE_REVIEW = 'waiting for a review from another GitHub account';

/**
 * #53: is this PR the captain's own? The captain's GitHub account opened it and every commit comes from that account;
 * a commit from another account, or from one GitHub cannot name, makes it anyone's PR. A solo project has nobody to
 * give the second look, so it is never the case there.
 * #84: the team turns this way in on itself (crew.config.json → review.captain_rule_changes: true, read from main and
 * itself a protected file, so a human turns it on). Off, nothing here applies; `offer` says the captain could have it.
 * → { owns, captain, foreign: [sha], offer?, unread? }; captain is null when the way in does not exist in this repo.
 */
export function captainOwns({ prLogin = null, commits = [], config = {} } = {}) {
  const captain = config.captain ? String(config.captain) : null;
  const team = !!captain && !config.solo;
  const byCaptain = team && lc(prLogin) === lc(captain);
  if (!team || !reviewPolicy(config).captain_rule_changes) return { owns: false, captain: null, foreign: [], offer: byCaptain };
  if (!byCaptain) return { owns: false, captain, foreign: [] };
  const foreign = commits.filter((c) => lc(c.login) !== lc(captain)).map((c) => String(c.sha ?? ''));
  // no commit list (the read failed) proves nothing about who wrote the change
  return { owns: commits.length > 0 && foreign.length === 0, captain, foreign, unread: commits.length === 0 };
}

const under = (p, x) => (x.endsWith('/') ? p.startsWith(x) : p === x);

/** extra: { event: config.event, generated: [paths the adapters commit] } on top of PROTECTED_PATHS. */
export function isProtected(path, { event = null, generated = [], generatedFallback } = {}) {
  const p = norm(path);
  if (PROTECTED_EXEMPT.some((x) => under(p, x))) return false;
  if (generatedFallback?.test(p)) return true;
  return PROTECTED_PATHS.some((x) => under(p, x)) || [event, ...generated].filter(Boolean).map(norm).includes(p);
}

/** A path that is reported but does not block: the rest of events/ and the two .github/ exceptions. */
export const isSoftProtected = (path, extra) => !isProtected(path, extra) && SOFT_PATHS.some((x) => under(norm(path), x));

/** Review settings from crew.config.json -> review. Default: other-vendor when there is more than one host. */
export function reviewPolicy(config = {}) {
  const r = config.review ?? {};
  const multi = (config.hosts ?? []).length > 1;
  return {
    require: REVIEW_MODES.includes(r.require) ? r.require : multi ? 'other-vendor' : 'other-agent',
    approvals: Number.isInteger(r.approvals) && r.approvals >= 0 ? r.approvals : 1,
    approvals_high: Number.isInteger(r.approvals_high) && r.approvals_high >= 0 ? r.approvals_high : 1,
    auto_merge: r.auto_merge === true,
    fallback_minutes: Number.isFinite(r.fallback_minutes) && r.fallback_minutes >= 0 ? r.fallback_minutes : 30,
    // #84: may the captain's own PR that changes the rules pass after a review from another account (#53)? Only true turns it on.
    captain_rule_changes: r.captain_rule_changes === true,
  };
}

/** Both GitHub auto-merge and queue consumers must leave these PRs to the human. */
export function needsHumanMerge(risk, policy, solo) {
  return risk === 'high' ? !!solo : policy.approvals === 0 && !policy.auto_merge;
}

/** Task number from the PR body (Closes/Fixes/Resolves #N). */
export function linkedIssue(body = '') {
  return Number(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?) #(\d+)/i.exec(body ?? '')?.[1]) || null;
}

/** Task number from a task branch (crew/<number>-...), or null: what crew commit and crew pr open accept. */
export const taskOfBranch = (ref) => Number(/^(?:crew|hk)\/(\d+)-/.exec(String(ref ?? ''))?.[1]) || null;

/** Author agent from the PR body (crew pr open writes **Agent:** `codex/x`). */
export function authorAgent(body = '') {
  return /\*\*Agent:\*\*\s*`([^`]+)`/.exec(body ?? '')?.[1] ?? null;
}

/** Vendor from an agent id: claude/opus@petya -> claude. */
export const vendorOf = (agent) => String(agent ?? '').split(/[/@]/)[0] || null;

/** The reviewer principal behind an agent id: its sessions (#2), case variants (#4) and second vendor names are one reviewer. */
export const principalOf = (agent) => reviewerKey(agent);

/**
 * Who wrote a PR's commits: their Agent: trailers. Accepts both shapes crew reads commits in: { agent } (crew guard,
 * from the REST API and git interpret-trailers) and { messageHeadline, messageBody } (gh pr list / gh pr view).
 */
export function commitWriters(commits = []) {
  return (commits ?? []).map((c) => c.agent ?? /^Agent:[ \t]*(\S[^\r\n]*)$/im.exec(`${c.messageHeadline ?? ''}\n${c.messageBody ?? ''}`)?.[1]?.trim() ?? null).filter(Boolean);
}

/**
 * Would a verdict by `me` on this head count right now? The same decision crew-guard makes (#4): every writer (PR body
 * author and commit writers), the vendor policy and its fallback. crew pr review reports it as counted_now.
 */
export function reviewCountsNow({ comments = [], headSha, author, commits = [], me, person = false, login = null, verdict, policy, prCreatedAt, now = Date.now() }) {
  const mine = { body: reviewMarker({ verdict, agent: me, sha: headSha, person }), author: { login }, authorAssociation: 'MEMBER', createdAt: new Date(now).toISOString() };
  const state = (list) => reviewState(list, { headSha, author, authors: commitWriters(commits), policy, prCreatedAt, now });
  const isMe = (a) => principalOf(a) === principalOf(me);
  const rs = state([...comments, mine]);
  if (verdict !== 'approve') return rs.changes.some(isMe);
  // an approval next to one that may be mine under another name adds nothing (#230); renewing my own is fine
  const before = state(comments).approvals;
  return rs.approvals.some(isMe) && (rs.approvals.length > before.length || before.some(isMe));
}

/**
 * Which existing acceptance tests the task allows changing: the "Changes acceptance" section of the issue body.
 * Lines with paths inside tests/acceptance/; `dir/**` means the whole folder. Everything else is ignored.
 */
export function allowedAcceptanceChanges(issueBody = '') {
  const lines = String(issueBody ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{2,4}\s+/.test(l) && l.replace(/^#+\s+/, '').trim() === ACCEPTANCE_SECTION);
  if (start < 0) return [];
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,4}\s+/.test(l)) break;
    for (const m of l.matchAll(/(?:^|[\s`,(])((?:\.\/)?tests\/acceptance\/[^\s`,)]+)/g)) out.push(norm(m[1]));
  }
  return [...new Set(out)];
}

const covered = (path, allowed) =>
  allowed.some((a) => (a.endsWith('/**') ? path.startsWith(a.slice(0, -2)) : a.endsWith('/') ? path.startsWith(a) : path === a));

/**
 * Changed PR files (as in GitHub API pulls/N/files: filename, status, previous_filename)
 * -> violations of protected paths and acceptance tests.
 */
export function fileViolations(files = [], { allowedAcceptance = [], protect = {} } = {}) {
  const protectedHits = [];
  const softHits = [];
  const acceptanceHits = [];
  for (const f of files) {
    const paths = [f.filename, f.previous_filename].filter(Boolean).map(norm);
    if (paths.some((p) => isProtected(p, protect))) protectedHits.push(norm(f.filename));
    else if (paths.some((p) => isSoftProtected(p, protect))) softHits.push(norm(f.filename));
    // Moving tests written by another agent from tests/pending/ to tests/acceptance/ unchanged is allowed.
    if (isPureMove(f)) continue;
    // tests/pending/ (tests from a tests task) are frozen the same way as tests/acceptance/.
    const prevPending = f.previous_filename && norm(f.previous_filename).startsWith(PENDING_DIR);
    if ((f.status !== 'added' && norm(f.filename).startsWith(PENDING_DIR)) || prevPending) {
      acceptanceHits.push(norm(f.previous_filename ?? f.filename));
      continue;
    }
    // new files in tests/acceptance are allowed; changing/deleting/renaming an existing one only by task
    const touchesExisting =
      (f.status !== 'added' && norm(f.filename).startsWith(ACCEPTANCE_DIR)) ||
      (f.previous_filename && norm(f.previous_filename).startsWith(ACCEPTANCE_DIR));
    if (touchesExisting) {
      const target = norm(f.previous_filename ?? f.filename);
      if (!covered(target, allowedAcceptance)) acceptanceHits.push(target);
    }
  }
  return { protectedHits: [...new Set(protectedHits)], softHits: [...new Set(softHits)], acceptanceHits: [...new Set(acceptanceHits)] };
}

const NOTE_MAX = 8_000;
/** What a reviewer wrote, without the marker, crew's own heading and hidden comments (#241). */
function reviewNote(body) {
  const text = String(body ?? '').replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n/g, '\n').trim().replace(/^(?:✅|❌) \*\*Review by [^\n]*\n*/, '').trim();
  return { note: text.slice(0, NOTE_MAX), truncated: text.length > NOTE_MAX };
}

/**
 * Review markers: <!-- crew:review verdict=approve|changes agent=<id> sha=<commit> [via=person] -->. via=person:
 * crew pr review --person, so a nameless reviewer is a person and not an agent that lost its name (#230).
 * The last verdict of each agent is taken; only verdicts on the current head count. A reviewer that may be a writer
 * under another name does not count, also after the fallback time: that relaxes the vendor, not who the author is (#230).
 * authors: every agent that wrote this PR (the **Agent:** line and the commits' Agent: trailers). Sibling sessions
 * of an author (claude@pc#2 for claude@pc) are the author too. Work that names no agent is held against its GitHub
 * account instead: with no known author at all (a PR made outside crew) a review from the account that opened the PR
 * does not count, and neither does one from rawLogins, the accounts behind commits without an Agent trailer (#80).
 */
export function reviewState(comments = [], { headSha, author, authors = [], prLogin = null, rawLogins = [], policy, prCreatedAt, now = Date.now() }) {
  const writers = [...new Set([author, ...authors].filter(Boolean))];
  const lower = (s) => String(s ?? '').toLowerCase();
  const unattributed = new Set([...(writers.length ? [] : [prLogin]), ...rawLogins].map(lower).filter(Boolean));
  const latest = new Map();
  for (const c of comments) {
    // in a public repo anyone can comment: review markers only count from repo members, never from bots
    // (a workflow that echoes text into a comment must not become an approval).
    if (!isTrustedComment(c) || isBot(c)) continue;
    if (unattributed.has(lower(c.author?.login))) continue;
    for (const m of String(c.body ?? '').matchAll(/<!-- (?:crew|hk):review((?: \w+=\S+)*) -->/g)) {
      const f = Object.fromEntries([...m[1].matchAll(/(\w+)=(\S+)/g)].map((x) => [x[1], x[2]]));
      if (!f.agent || !f.verdict || !f.sha) continue;
      // one principal per reviewer (#4): its sessions (claude@pc#2) and case variants share one slot, the latest verdict wins
      latest.set(principalOf(f.agent), { agent: f.agent, verdict: f.verdict, sha: f.sha, at: c.createdAt, login: c.author?.login ?? null, person: f.via === 'person', body: c.body });
    }
  }
  const onHead = [...latest.values()].filter((r) => headSha && r.sha.length >= 7 && headSha.startsWith(r.sha));
  const byWriter = (r) => writers.some((w) => mayBeAuthor(r.agent, w, { person: r.person }));
  const notAuthor = onHead.filter((r) => !byWriter(r));
  const otherVendor = notAuthor.filter((r) => isOtherVendor(r.agent, writers));
  const created = Date.parse(prCreatedAt ?? '');
  const fallback = policy.require === 'other-vendor' && Number.isFinite(created) && now - created > policy.fallback_minutes * 60_000;
  const eligible = policy.require === 'other-agent' || fallback ? notAuthor : otherVendor;
  const approved = distinctReviewers(eligible.filter((r) => r.verdict === 'approve'));
  const asked = eligible.filter((r) => r.verdict === 'changes');
  return {
    approvals: approved.map((r) => r.agent),
    // the GitHub account each counted approval was written from, in the same order (#53); null when unknown
    accounts: approved.map((r) => r.login),
    changes: asked.map((r) => r.agent),
    // #241: their words, for the author; only of verdicts that count, so a stranger's comment never gets here
    change_notes: asked.map((r) => ({ from: r.agent, sha: r.sha, ...reviewNote(r.body) })),
    stale: [...latest.values()].filter((r) => !onHead.includes(r)).map((r) => r.agent),
    self: onHead.some(byWriter),
    // verdicts on this head that may be the author's own, so nobody wonders why they do not count
    maybe_self: onHead.filter(byWriter).map((r) => r.agent),
    fallback,
  };
}

/**
 * PR summary -> { state: success|pending|failure, description (<=140 chars for the status), problems[] }.
 * failure: a rule is violated (the agent must redo it); pending: all fine, waiting for an agent review.
 */
/** The crew version that opened the PR (crew pr open stamps it), or null. */
export const prCrewVersion = (body = '') => /<!-- crew:pr version=(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?) -->/.exec(body)?.[1] ?? null;
/** The version pinned by the repo: CREW_HARNESS = "@gredescerber/agent-crew@1.2.3" (or a legacy github:…#v1.2.3). */
export const pinnedVersion = (spec = '') => /@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s*$|#v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s*$/.exec(String(spec))?.slice(1).find(Boolean) ?? null;
/**
 * #128: read the CREW_HARNESS variable without mistaking "could not read" for "not set". A Claude Code cloud session's
 * GitHub proxy answers `gh variable get` with HTTP 403, and every reader used to take that for "no pin" and skip its
 * guard silently. gh: (args, opts) => { code, stdout, stderr } (tests pass a fake); args: the gh arguments, default
 * `variable get CREW_HARNESS`. → { state: 'set', pin } (the raw value) | { state: 'unset' } (gh says 404 / not found,
 * or the value is empty) | { state: 'unreadable', reason } (anything else; reason: the first line gh said).
 * Same 404 test as crew github setup (pinGuard).
 */
export function readPinVar(gh, { args = ['variable', 'get', 'CREW_HARNESS'], cwd } = {}) {
  let r;
  try { r = gh(args, { cwd, allowFail: true }); } catch (e) { r = { code: 1, stdout: '', stderr: String(e?.message ?? e) }; }
  if (r?.code === 0) {
    const pin = String(r.stdout ?? '').trim();
    return pin ? { state: 'set', pin } : { state: 'unset' };
  }
  const said = `${r?.stderr ?? ''}\n${r?.stdout ?? ''}`.trim();
  if (/not found|HTTP 404/i.test(said)) return { state: 'unset' };
  return { state: 'unreadable', reason: said.split('\n')[0] || 'gh failed' };
}
/** #128: the sentence a command adds when the pin is unreadable; `skipped` says what it could not do because of that. */
export const pinUnreadableNote = (reason, skipped) => `could not read CREW_HARNESS (${reason}), so ${skipped}`;
// SemVer order: a release candidate is older than its release (0.13.0-rc.1 < 0.13.0)
const older = (a, b) => compareSemver(a, b) === -1;

/**
 * #17 is an advisory about observable file changes, not proof of coverage or test quality.
 * Follow the existing check source convention, with common native-language extensions.
 * Tests are recognized by conventional filenames or dedicated acceptance/pending/e2e paths.
 */
const sourcePath = isSource; // one definition shared with crew check and discovery (core/source.js)
const testPath = (path) => sourcePath(path) && (
  /(^|\/)(test_[^/]+\.py|[^/]+_test\.(py|go)|[^/]+\.(test|spec)\.[cm]?[jt]sx?|[^/]+(?:Test|Tests)\.(java|kt|cs|swift))$/i.test(path) ||
  /^tests\/(?:acceptance|pending|e2e)\//i.test(path)
);

// #16: net line loss is a review signal, not proof that test coverage decreased.
function configuredTest(path, config) {
  if (testPath(path)) return true;
  return (config.check ?? []).some(step => {
    if (!step.tests_pattern) return false;
    const dir = step.tests_dir ? norm(step.tests_dir).replace(/\/+$/, '') : '';
    if (dir && dir !== '.' && !path.startsWith(dir + '/')) return false;
    try { return new RegExp(step.tests_pattern).test(path.split('/').at(-1)); }
    catch { return false; }
  });
}

function reductionPermissions(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  const start = lines.findIndex(l => /^#{1,6}\s+Changes acceptance\s*$/i.test(l));
  if (start < 0) return [];
  const entries = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break;
    const value = line.trim().replace(/^[-*]\s+/, '').replace(/^\x60([^\x60]+)\x60$/, '$1');
    if (value && !/\s/.test(value) && !value.includes('..') && !value.startsWith('/') && !value.startsWith('\\')) entries.push(norm(value));
  }
  return entries;
}

export function testReductionAdvisory(files, { config = {}, issueBody, issueTrusted, issue } = {}) {
  const permissions = issue && issueTrusted ? reductionPermissions(issueBody) : [];
  const reduced = [];
  for (const f of files) {
    const previous = norm(f.previous_filename ?? f.filename ?? '');
    const current = norm(f.filename ?? '');
    if (!configuredTest(previous, config)) continue;
    if (previous.startsWith('tests/acceptance/') || previous.startsWith('tests/pending/')) continue;
    if (f.status === 'removed' ||
        (f.status === 'renamed' && !configuredTest(current, config)) ||
        (f.status !== 'added' && Number(f.deletions ?? 0) > Number(f.additions ?? 0))) reduced.push(previous);
  }
  const paths = [...new Set(reduced)];
  const allowed = paths.filter(path => permissions.some(p => p === path || (p.endsWith('/**') && path.startsWith(p.slice(0, -2)))));
  const remaining = paths.filter(path => !allowed.includes(path));
  return {
    allowed,
    advisory: remaining.length ? {
      rule: 'tests_weakened', files: remaining,
      message: 'Test files were removed, reduced or renamed outside test discovery. Inspect whether behavior coverage was lost; list intentional changes in the linked task Changes acceptance section.',
    } : null,
  };
}

export function testChangeAdvisory(files = [], { issueBody = '', issueTrusted = false, issueRisk, issue } = {}) {
  const code = [...new Set(files.flatMap(f => [f.filename, f.previous_filename].filter(Boolean).map(norm))
    .filter(p => sourcePath(p) && !testPath(p)))];
  if (!code.length) return { advisory: null, exception: null };
  const hasTestChange = files.some(f => {
    if (!f.filename || !testPath(norm(f.filename)) || f.status === 'removed') return false;
    if (isPureMove(f)) return true;
    if (f.status === 'added' || f.status === 'modified') return true;
    if (f.status !== 'renamed') return false;
    return (f.changes ?? ((f.additions ?? 0) + (f.deletions ?? 0))) > 0;
  });
  if (hasTestChange) return { advisory: null, exception: null };
  if (issue && issueTrusted) {
    const reason = /^[ \t]*(?:[-*][ \t]+)?No test change:[ \t]*(\S[^\r\n]*)$/im.exec(String(issueBody ?? ''))?.[1]?.trim();
    if (reason) return { advisory: null, exception: reason };
    if (issueRisk === 'low') return { advisory: null, exception: 'linked task is risk:low' };
  }
  return {
    advisory: {
      rule: 'no_tests_changed',
      message: 'source files changed without an added or modified test file; check whether existing tests cover the change. If no test change is needed, record the reason on the linked task',
      files: code,
    },
    exception: null,
  };
}

/** Paths every task may touch, whatever its area (#15): its own acceptance tests and the changelog. */
const ANY_AREA = ['tests/acceptance/', 'tests/pending/', 'CHANGELOG.md'];

/** Paths a task lists under an "Other areas" section (one per line, bare or in backticks). */
function otherAreasListed(issueBody = '') {
  const lines = String(issueBody ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s+Other areas\s*$/i.test(l));
  if (start < 0) return [];
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(l)) break;
    const m = /^\s*[-*]?\s*`?([^\s`]+)`?/.exec(l);
    if (m && !m[1].includes('..')) out.push(norm(m[1]));
  }
  return out;
}

/**
 * #15: files outside the task's area (config.areas[<area:* label>] globs). Advisory in this release (the ADR rollout
 * rule). Files the trusted task lists under "Other areas" are fine. Inactive without an area label or its globs.
 */
export function outsideAreaAdvisory(files = [], { config = {}, issueArea = null, issueBody = '', issueTrusted = false, issue = null } = {}) {
  const globs = issueArea ? config.areas?.[issueArea] : null;
  if (!globs?.length) return null;
  const listed = issue && issueTrusted ? otherAreasListed(issueBody) : [];
  const ok = (p, l) => p === l || (l.endsWith('/**') && p.startsWith(l.slice(0, -2))) || (l.endsWith('/') && p.startsWith(l));
  const out = [...new Set(files.map((f) => norm(f.filename ?? '')).filter(Boolean))]
    .filter((p) => !pathInArea(p, globs) && !ANY_AREA.some((a) => ok(p, a)) && !listed.some((l) => ok(p, l)));
  return out.length ? {
    rule: 'outside_area',
    files: out,
    message: `the PR changes files outside area:${issueArea} (${out.slice(0, 5).join(', ')}${out.length > 5 ? ', ...' : ''}): ask the owner of that area (crew ask <area>), or have the task list them under "Other areas"`,
  } : null;
}

/**
 * #58: a PR opened while the project was in discovery finishes its spikes/ changes under the rules it was opened
 * under. Reported, never blocking; moving a file out of spikes/ stays spike_in_build (core/discovery.js).
 */
export function spikeBeforeBuildAdvisory(files = [], { config = {}, createdAt } = {}) {
  const before = spikesBeforeBuild(files, config, { createdAt });
  return before.length ? {
    rule: 'spike_before_build',
    files: before,
    message: `the PR was opened while the project was in discovery (before build_since ${config.build_since}), so its spikes/ changes (${before.slice(0, 3).join(', ')}${before.length > 3 ? ', ...' : ''}) are finished under those rules; after the plan nothing new goes into spikes/, and nothing moves out of it`,
  } : null;
}

export function evaluateGuard({ files = [], body = '', headRef = null, issueBody = '', issueTrusted = true, issueRisk = null, issueArea = null, prLogin = null, requiredVersion = null, comments = [], commits = [], commitAccounts = null, headSha, risk = 'med', createdAt, config = {}, now = Date.now(), pendingFiles = [], generated = [], generatedUnread = null, generatedFallback = null }) {
  // everything found; BLOCKING_RULES decides which of it fails the status, the rest is reported (#158)
  const problems = [];
  // #80: paperwork is how the PR was made, not what it changes. It is reported and never fails the status: a red
  // status for paperwork taught teams to merge as admin, which skips every rule below.
  const paperwork = [];
  // The task: what the description closes; for a PR made outside crew, the task of its branch (crew/<number>-...).
  const closes = linkedIssue(body);
  const issue = closes ?? taskOfBranch(headRef);
  const testChange = testChangeAdvisory(files, { issueBody, issueTrusted, issueRisk, issue });
  const reductions = testReductionAdvisory(files, { config, issueBody, issueTrusted, issue });
  const advisories = [testChange.advisory, reductions.advisory, outsideAreaAdvisory(files, { config, issueArea, issueBody, issueTrusted, issue }), spikeBeforeBuildAdvisory(files, { config, createdAt })].filter(Boolean);
  if (!closes) {
    paperwork.push({
      rule: 'closes',
      message: issue
        ? `the PR description has no "Closes #${issue}": the task is taken from the branch, but the merge will not close it. Add the line to the description`
        : 'the PR names no task (no "Closes #N" in the description, and its branch is not crew/<number>-...): the rules that read a task were not applied',
    });
  }
  // A crew PR (it has the **Agent:** line) with no stamp was opened by a crew older than the stamp itself.
  const used = prCrewVersion(body);
  if (requiredVersion && authorAgent(body) && (!used || older(used, requiredVersion))) {
    paperwork.push({ rule: 'outdated_crew', message: `opened with agent-crew ${used ?? 'older than 0.7.1'}, the repo pins ${requiredVersion}: update crew, then crew pr open (it refreshes the stamp)` });
  }

  const raw = commits.filter((c) => !String(c.agent ?? '').trim());
  if (raw.length) {
    paperwork.push({
      rule: 'agent_trailer',
      message: `commits without an Agent trailer: ${raw.map((c) => c.sha.slice(0, 7)).join(', ')} (use crew commit). A review from the GitHub account that wrote them does not count until a human waives the rule (crew pr waive)`,
      commits: raw.map((c) => c.sha),
    });
  }

  // Tests and code are by different agents: a tests task touches only its own tests/pending/<T>/ folder,
  // a code task must move all those tests to tests/acceptance/ unchanged.
  const tm = taskMarkers(issueBody);
  if (tm.testsFor) {
    const dir = `${PENDING_DIR}${tm.testsFor}/`;
    const outside = files.map((f) => norm(f.filename)).filter((p) => !p.startsWith(dir));
    if (outside.length) {
      problems.push({ rule: 'tests_task_scope', message: `the tests task only changes ${dir}, but the PR touches: ${outside.join(', ')}`, files: outside });
    }
  }
  if (pendingFiles.length) {
    const moved = new Set(files.filter(isPureMove).map((f) => norm(f.previous_filename)));
    const left = pendingFiles.map(norm).filter((p) => !moved.has(p));
    if (left.length) {
      problems.push({
        rule: 'pending_tests_not_moved',
        message: `tests from the tests task were not moved to tests/acceptance/ unchanged: ${left.join(', ')} (git mv, no edits)`,
        files: left,
      });
    }
  }

  // The task text can relax the acceptance rule only if the team made it a task (an outsider's issue has no labels).
  const allowedAcceptance = issueTrusted ? allowedAcceptanceChanges(issueBody) : [];
  const { protectedHits, softHits, acceptanceHits } = fileViolations(files, { allowedAcceptance, protect: { event: config.event, generated, generatedFallback } });
  const unreadNote = generatedUnread ? `the generated file list could not be built (${generatedUnread})` : '';
  if (generatedUnread) {
    advisories.push({ rule: 'generated_files_unread', message: unreadNote });
  }
  if (softHits.length) {
    advisories.push({
      rule: 'protected_soft',
      message: `the PR changes ${softHits.join(', ')}: issue forms, the PR template or event files other than the active one are reported, not blocked`,
      files: softHits,
    });
  }
  // #53: the captain changes the rules through review, not through an admin merge that skips every rule. The captain's
  // own PR is not failed for it: it waits for an approval from another member's GitHub account (below), and the change
  // stays reported.
  // commitAccounts: every commit with its account, merge commits included (a merge can carry a change of its own)
  const captain = protectedHits.length ? captainOwns({ prLogin, commits: commitAccounts ?? commits, config }) : { owns: false, captain: null, foreign: [] };
  if (captain.owns) {
    advisories.push({
      rule: 'protected_by_captain',
      message: `the captain (@${captain.captain}) changes agent rules or CI (${protectedHits.join(', ')}): the PR passes only with an approval written from another member's GitHub account`,
      files: protectedHits,
    });
  } else if (protectedHits.length) {
    const who = !captain.captain
      ? `a human changes these and merges as admin${captain.offer ? '. The team can turn on another way for the captain\'s own PR (review.captain_rule_changes: true in crew.config.json, which a human changes): it then passes after an approval from another member\'s GitHub account' : ''}`
      : captain.foreign.length
        ? `the captain (@${captain.captain}) opened this PR, but ${captain.foreign.map((s) => s.slice(0, 7)).join(', ')} ${captain.foreign.length > 1 ? 'are' : 'is'} not from the captain's GitHub account, so it is treated as anyone's`
        : captain.unread
          ? `the captain (@${captain.captain}) opened this PR, but its commits could not be read, so it is treated as anyone's: run crew guard again`
          : `only the captain (@${captain.captain}) changes these, in a PR the captain's GitHub account opens and another member's account approves`;
    problems.push({
      rule: 'protected_paths',
      message: `${unreadNote ? unreadNote + '. ' : ''}the PR changes protected paths (${protectedHits.join(', ')}): not allowed for agents; ${who}`,
      files: protectedHits,
    });
  }
  // #18: secrets at merge, the same check as crew commit, so a plain git commit + push cannot skip it. Never waivable;
  // the message names the file and the kind of secret, never the value.
  const secrets = scanPrFiles(files);
  if (secrets.length) {
    problems.push({
      rule: 'secret_suspected',
      message: `looks like secrets: ${secrets.map((s) => `${s.file} (${s.reason})`).join(', ')}. Remove them from the PR (secrets belong in .env, which is gitignored) and rotate any real key that was pushed`,
      files: [...new Set(secrets.map((s) => s.file))],
    });
  }
  // The phase (crew.config.json from main): no product code during discovery, no spikes after it (a PR opened before
  // build_since finishes its spikes/ changes, #58).
  problems.push(...phaseProblems(files, config, { createdAt }));
  if (acceptanceHits.length) {
    problems.push({
      rule: 'acceptance_changed',
      message: `the PR changes existing acceptance tests (${acceptanceHits.join(', ')}), but task #${issue ?? '?'} does not allow it (section "${ACCEPTANCE_SECTION}")`,
      files: acceptanceHits,
    });
  }

  const policy = reviewPolicy(config);
  const author = authorAgent(body);
  const authors = commits.map((c) => String(c.agent ?? '').trim()).filter(Boolean);
  if (!author) {
    paperwork.push({
      rule: 'not_crew_pr',
      message: `the PR description has no **Agent:** line: it was not opened via crew pr open${authors.length ? '' : '. Its commits name no agent either, so a review from the GitHub account that opened it does not count'}`,
    });
  }

  // A human may waive a paperwork rule for this commit (crew pr waive): it leaves the report and is listed as waived.
  // Protected files, acceptance tests and the review itself can never be waived.
  const waivers = waivedRules(comments, headSha);
  const waived = paperwork.filter((p) => WAIVABLE.includes(p.rule) && waivers.has(p.rule)).map((p) => p.rule);
  advisories.push(...paperwork.filter((p) => !waived.includes(p.rule)));

  const need = risk === 'high' ? policy.approvals_high : policy.approvals;
  // Nobody can say which agent wrote a commit without a trailer, so its GitHub account cannot review the PR (the
  // account that opened the PR stands in when GitHub knows none). A human waiver of agent_trailer vouches for them.
  const rawLogins = waived.includes('agent_trailer') ? [] : raw.map((c) => c.login ?? prLogin).filter(Boolean);
  const review = reviewState(comments, { headSha, author, authors, prLogin, rawLogins, policy, prCreatedAt: createdAt, now });
  if (review.changes.length) {
    problems.push({ rule: 'changes_requested', message: `reviewer requests changes: ${review.changes.join(', ')}` });
  }

  // #158: only BLOCKING_RULES fail the status; a tests task outside its folder or a PR outside the discovery docs is reported
  advisories.push(...problems.filter((p) => !BLOCKING_RULES.includes(p.rule)));
  const blocking = problems.filter((p) => BLOCKING_RULES.includes(p.rule));
  const fail = blocking.length > 0;
  // #53: the second look at a rule change is another person's account, not another agent of the captain
  const outside = captain.owns ? review.accounts.filter((l) => l && lc(l) !== lc(captain.captain)) : null;
  const needsOutside = !!outside && outside.length === 0;
  const reviewed = review.approvals.length >= need && !needsOutside;
  const state = fail ? 'failure' : reviewed ? 'success' : 'pending';
  const who = policy.require === 'other-vendor' && !review.fallback ? 'an agent from another vendor' : 'another agent';
  const description = (fail
    ? blocking.map((p) => p.rule).join(', ')
    : reviewed
      ? `ok: review ${review.approvals.join(', ') || 'not required'}`
      : needsOutside
        ? `${OUTSIDE_REVIEW} (the PR changes rules or CI): 0/1`
        : `waiting for review by ${who}: ${review.approvals.length}/${need}`) + (waived.length && !fail ? ` (waived: ${waived.join(', ')})` : '')
    // last, because the status text is cut at 140 characters
    + (state === 'pending' && review.maybe_self.length ? `; not counted, may be the author: ${review.maybe_self[0]}` : '');
  const told = advisories.length && !fail ? `advisory: ${advisories.map(a => a.rule).join(', ')}` : '';
  return {
    state,
    // the queue reads the start of the text that waits for the other account, so that one goes before the advisories
    description: (!told ? description : needsOutside ? `${description}; ${told}` : `${told}; ${description}`).slice(0, 140),
    problems: blocking,
    advisories,
    test_change_exception: testChange.exception,
    allowed_test_reductions: reductions.allowed,
    waived,
    issue,
    author,
    // the words of the reviewers go to the author only, marked as data (crew task next, #241)
    review: { ...review, change_notes: undefined, need, require: policy.require, ...(outside ? { outside_account: outside.length > 0 } : {}) },
    allowed_acceptance: allowedAcceptance,
  };
}

/** Rules a human can waive with crew pr waive (paperwork only). */
export const WAIVABLE = ['closes', 'agent_trailer', 'not_crew_pr'];

/** Waived rules for this head commit: <!-- crew:waive rule=<r> sha=<head> --> in trusted, non-bot comments. */
export function waivedRules(comments = [], headSha = '') {
  const out = new Set();
  for (const c of comments) {
    if (!isTrustedComment(c) || /\[bot\]$|^github-actions$/.test(c.author?.login ?? '')) continue;
    for (const m of String(c.body ?? '').matchAll(/<!-- crew:waive((?: \w+=\S+)*) -->/g)) {
      const f = Object.fromEntries([...m[1].matchAll(/(\w+)=(\S+)/g)].map((x) => [x[1], x[2]]));
      if (f.rule && f.sha && f.sha.length >= 7 && String(headSha).startsWith(f.sha)) out.add(f.rule);
    }
  }
  return out;
}

export const waiveMarker = ({ rule, sha }) => `<!-- crew:waive rule=${rule} sha=${sha} -->`;

/** Review marker text for a comment. */
export const reviewMarker = ({ verdict, agent, sha, person = false }) => `<!-- crew:review verdict=${verdict} agent=${plainId(agent)} sha=${sha}${person ? ' via=person' : ''} -->`;
