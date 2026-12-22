// crew pr open — hand in the work. Proceeds only with a green crew check on the current commit.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ok, fail } from '../core/output.js';
import { git, gh, ghJson, currentBranch } from '../core/exec.js';
import { loadConfig, agentId } from '../core/config.js';
import { viewIssue, setStatus, labelValue } from '../core/issues.js';
import { WAIVABLE, readPinVar, pinnedVersion, pinUnreadableNote, waiveMarker, taskOfBranch, authorAgent, reviewMarker, reviewPolicy, needsHumanMerge, vendorOf, commitWriters, reviewCountsNow } from '../core/guard.js';
import { checkLease, leaseLostError } from '../core/lease.js';
import { isFullRun, SUBMITTABLE, checkLine, resolveBase, changedFiles, isNonCode } from './check.js';
import { sameAgent } from '../core/session.js';
import { mayBeAuthor, notOtherVendor, whoIs } from '../core/reviewer.js';
import { safeText } from '../core/issues.js';
import { REQUIRED_CHECKS } from './github.js';
import { uiFiles, listShots, shotsSection } from '../core/shots.js';
import { LOCAL_VERSION, compareVersions } from '../core/version.js';

/**
 * Whether main has protection that waits for BOTH check AND crew-guard (without them GitHub auto-merge merges the PR immediately, skipping review).
 * Names come from REQUIRED_CHECKS. Any API error, a foreign set of checks or a malformed structure — no.
 */
export function mainProtected(root, sh = (args) => gh(args, { cwd: root, allowFail: true })) {
  const r = sh(['api', 'repos/{owner}/{repo}/branches/main/protection']);
  if (r.code !== 0) return false;
  try {
    const rsc = JSON.parse(r.stdout || '{}').required_status_checks;
    if (!rsc || typeof rsc !== 'object') return false;
    const names = new Set();
    if (Array.isArray(rsc.contexts)) for (const c of rsc.contexts) if (typeof c === 'string') names.add(c);
    if (Array.isArray(rsc.checks)) for (const c of rsc.checks) if (typeof c?.context === 'string') names.add(c.context);
    return REQUIRED_CHECKS.every((n) => names.has(n));
  } catch {
    return false;
  }
}

/**
 * #129: the labels a crew PR should carry and does not yet: risk first, then agent. A label of the same kind that is
 * already there stays (crew-guard reads the PR's risk label before the task's, so it is never replaced).
 */
export function missingPrLabels(have = [], { risk, vendor } = {}) {
  const names = (have ?? []).map((l) => String(l?.name ?? l));
  const out = [];
  if (risk && !names.some((n) => n.startsWith('risk:'))) out.push(`risk:${risk}`);
  if (vendor && !names.some((n) => n.startsWith('agent:'))) out.push(`agent:${vendor}`);
  return out;
}

/** #129: what to tell the agent when the risk label did not get onto the PR. */
export function riskLabelNote(label, r = {}) {
  const said = String(r.stderr || r.stdout || 'gh pr edit failed').split('\n').map((l) => l.trim()).find(Boolean) ?? 'gh pr edit failed';
  return `the PR did not get the ${label} label (${said}): until it has one, the queue treats it as risk:high; run crew pr open again (it adds missing labels), and if the label does not exist in the repo, crew labels sync first`;
}

/**
 * #129: add each label in its own call, so one label the repo lacks does not take the others down with it.
 * → the note for a failed risk label, or null (a missing agent: label is cosmetic).
 */
export function addPrLabels(target, labels = [], sh = (args) => gh(args, { allowFail: true })) {
  let note = null;
  for (const label of labels) {
    const r = sh(['pr', 'edit', String(target), '--add-label', label]);
    if (r?.code !== 0 && label.startsWith('risk:')) note = riskLabelNote(label, r);
  }
  return note;
}

/**
 * Files that would conflict when merging origin/main into HEAD (git merge-tree, the working tree is untouched).
 * Empty when there are no conflicts or git cannot tell (old git, no origin/main): then CI and crew-guard decide.
 */
export function mainConflicts(root, sh = (args) => git(args, { cwd: root, allowFail: true })) {
  sh(['fetch', '--quiet', 'origin', 'main']);
  const r = sh(['merge-tree', '--write-tree', '--name-only', '--no-messages', 'origin/main', 'HEAD']);
  if (r.code !== 1) return [];
  return r.stdout.split('\n').slice(1).map((s) => s.trim()).filter(Boolean);
}

/** What crew pr open leaves under "## What was done" until the agent writes a summary (#114). */
export const SUMMARY_PLACEHOLDER = '_(the agent fills this in: 2–5 bullets)_';

/** --summary as bullets: one per non-empty line, "- " added when missing; HTML comments escaped so it cannot forge crew markers. */
export function summaryBullets(text) {
  return String(text ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    .map((s) => safeText(/^[-*] /.test(s) ? s : `- ${s}`)).join('\n');
}

/** The body with `bullets` as the whole "## What was done" section (up to the next "## " heading); appended when there is none. */
export function withSummary(body, bullets) {
  const text = String(body ?? '');
  if (!bullets) return text;
  const section = /^## What was done[ \t]*\r?\n[\s\S]*?(?=^## |(?![\s\S]))/m;
  if (!section.test(text)) return `${text.trimEnd()}\n\n## What was done\n${bullets}\n`;
  return text.replace(section, () => `## What was done\n${bullets}\n\n`);
}

/** The PR body still has the placeholder: nobody wrote what was done. */
export const summaryMissing = (body) => String(body ?? '').includes(SUMMARY_PLACEHOLDER);

const SUMMARY_HINT = 'write what was done in the PR description: crew pr open --summary "<2–5 lines, one bullet each>" (on an open PR it only replaces that section of the description)';

/** The task of a task branch; one definition with crew-guard, which reads it for a PR made outside crew (#80). */
export function issueFromBranch(branch) {
  return taskOfBranch(branch);
}

/**
 * Merge policy by task risk (continuous merge instead of integration windows).
 * low/med → GitHub auto-merge after checks and required reviews. Merging without review requires explicit opt-in.
 * high → no auto-merge: the integrator merges manually and FIRST (this is the foundation: auth, data, demo path).
 * A regular merge (--merge), not squash: otherwise the Agent/Issue trailers are lost, and compliance depends on them.
 */
export function mergePolicy(risk = 'med', { draft = false, review = reviewPolicy(), solo = false } = {}) {
  const r = ['low', 'med', 'high'].includes(risk) ? risk : 'med';
  const need = r === 'high' ? review.approvals_high : review.approvals;
  if (draft) return { risk: r, need, auto: false, note: 'draft — auto-merge is not enabled' };
  if (needsHumanMerge(r, review, solo)) {
    const reason = r === 'high' ? 'risk:high in solo' : 'no review required';
    return { risk: r, need, auto: false, human: true, note: `${reason} — auto-merge not enabled; the human merges` };
  }
  if (r === 'high') return { risk: r, need, auto: false, note: 'risk:high — the integrator merges manually, first' };
  const reviews = need ? ` and ${need} review${need === 1 ? '' : 's'}` : '';
  return { risk: r, need, auto: true, args: ['--auto', '--merge', '--delete-branch'], note: `auto-merge after green checks${reviews}` };
}

/**
 * crew pr review <n> --verdict approve|changes — the reviewer agent verdict.
 * Writes a PR comment with a crew:review marker for the current commit; the crew-guard workflow
 * recomputes the status itself. A new push to the PR resets approvals (the new commit needs a review).
 */
export const prReview = {
  name: 'pr review',
  summary: 'PR review verdict (approve / changes) — counted by the crew-guard check',
  args: [
    { name: 'pr', type: 'number', positional: true, required: true, description: 'PR number' },
    { name: 'verdict', type: 'string', required: true, enum: ['approve', 'changes'], description: 'approve — OK to merge; changes — fixes needed' },
    { name: 'note', type: 'string', description: 'summary of the crew-review checklist; for changes — the specific fixes (required)' },
    { name: 'expected_head', type: 'string', description: 'full SHA of the commit actually reviewed (required for external reviews; legacy local calls warn)' },
    { name: 'person', type: 'boolean', description: 'you are a person reviewing by hand, not an agent (only in a terminal window)' },
  ],
  run({ pr, verdict, note, expected_head, person = false }, deps = {}) {
    const { config, root } = (deps.loadConfig ?? loadConfig)();
    const me = (deps.agentId ?? agentId)();
    const expected = expected_head == null ? null : String(expected_head).toLowerCase();
    if (expected !== null && !/^[a-f0-9]{40}$/.test(expected)) {
      return fail('bad_input', '--expected-head must be a full 40-character commit SHA', { retry: `gh pr view ${pr} --json headRefOid; inspect that commit before submitting a verdict` });
    }
    if (verdict === 'changes' && !note) {
      return fail('bad_input', 'changes requires --note with the specific fixes', { retry: `crew pr review ${pr} --verdict changes --note "1) ... 2) ..."` });
    }
    const view = (deps.ghJson ?? ghJson)(['pr', 'view', String(pr), '--json', 'number,body,headRefOid,state,url,commits,comments,createdAt'], { cwd: root });
    if (!view || view.state !== 'OPEN') {
      return fail('pr_not_open', `PR #${pr} is not open`, { retry: 'gh pr list', stop_when: 'PR is already merged or closed' });
    }
    if (!/^[a-f0-9]{40}$/i.test(view.headRefOid ?? '')) return fail('head_unknown', `PR #${pr} has no valid full head SHA`, { retry: `gh pr view ${pr} --json headRefOid`, stop_when: 'the reviewed commit cannot be established' });
    if (expected !== null && expected !== view.headRefOid.toLowerCase()) {
      return fail('stale_head', `PR #${pr} changed since the reviewed commit`, {
        cause_hint: `reviewed ${expected}; current ${view.headRefOid}`,
        retry: `review the new head of PR #${pr}, then crew pr review ${pr} --expected-head ${view.headRefOid} --verdict ${verdict} --note with new evidence`,
        stop_when: 'the PR changes again: do not reuse the old verdict',
        artifacts: { pr, expected_head: expected, current_head: view.headRefOid },
      });
    }
    const author = authorAgent(view.body);
    // A PR without an **Agent:** line (made outside crew, waived): its commits' Agent: trailers name who wrote it.
    const writers = [author, ...commitWriters(view.commits)].filter(Boolean);
    if (writers.some((w) => sameAgent(w, me))) {
      return fail('self_review', `You wrote PR #${pr} yourself (${me}) — a review of your own work does not count`, {
        retry: 'crew task next or review someone else PR',
        stop_when: 'there are no other PRs to review',
      });
    }
    // A person has no CREW_AGENT, and neither has an agent that lost it: only the person can tell them apart, by saying so.
    const nameless = whoIs(me).vendor === 'human';
    if (person && !(nameless && (deps.tty ?? (() => !!(process.stdin.isTTY && process.stdout.isTTY)))())) {
      return fail('bad_input', `--person is for someone typing in a terminal window; this call runs as ${me}${nameless ? ' without one' : ''}`, {
        cause_hint: 'an agent reviews under its own name, and its own PR is reviewed by another agent or a person',
        retry: 'an agent: crew pr review without --person; a person: open a terminal window without CREW_AGENT and type it there',
        stop_when: 'you are an agent: never pass --person',
      });
    }
    const twin = writers.find((w) => mayBeAuthor(me, w, { person }));
    if (twin) {
      return fail('self_review', `PR #${pr} was written by ${twin}, and you are ${me}: on one machine these names can be one agent, so the review would not count`, {
        cause_hint: nameless
          ? 'this terminal has no agent name (CREW_AGENT is not set), so crew cannot tell a person from the agent that wrote the PR'
          : 'one agent often has two names: vendor/model in its terminal and the bare vendor in its crew MCP server',
        retry: nameless
          ? `an agent: use your crew MCP tools, or set CREW_AGENT to your own vendor/model; a person: type it yourself in a terminal window and add --person`
          : 'crew task next: leave this PR to a reviewer from another vendor, or to one whose name and whose author name both say the model',
        stop_when: 'you wrote this PR: do not change your name to review it',
      });
    }
    const policy = reviewPolicy(config);
    const sha = expected ?? view.headRefOid; // never re-read and substitute a later head when posting the marker
    const head = verdict === 'approve' ? `✅ **Review by ${me}: OK to merge**` : `❌ **Review by ${me}: changes needed**`;
    const body = [reviewMarker({ verdict, agent: me, sha, person }), `${head} (commit ${sha.slice(0, 7)})`, '', safeText(note ?? '')].join('\n').trim() + '\n';
    (deps.gh ?? gh)(['pr', 'comment', String(pr), '--body', body], { cwd: root });
    // counted_now: the same decision crew-guard makes (#4), every writer and the fallback included
    const countsWith = (comments, login = null) => reviewCountsNow({ comments, headSha: sha, author, commits: view.commits ?? [], me, person, login, verdict, policy, prCreatedAt: view.createdAt, now: Date.now() });
    const others = view.comments ?? [];
    const alone = countsWith([]);
    // an approval already there may be mine under another name, or another person's: the GitHub account tells
    const myLogin = () => (deps.login ?? (() => gh(['api', 'user', '--jq', '.login'], { cwd: root, allowFail: true }).stdout?.trim() || null))();
    const notCounted = !countsWith(others) && !(alone && countsWith(others, myLogin()));
    const why = !notCounted ? ''
      : alone ? ' (adds no approval: one already there may be yours under another name; the next one has to come from another agent)'
        : ` (not counted yet: ${notOtherVendor(me, writers)} — it counts only if no reviewer from another vendor appears within ${policy.fallback_minutes} min)`;
    const strange = whoIs(me).known ? [] : [`crew does not know the vendor in your name (${me}): check CREW_AGENT, it should start with your agent's vendor`];
    return ok(`Review of PR #${pr} recorded: ${verdict}${why}${expected === null ? ' (legacy call: no --expected-head; reviewed revision not independently established)' : ''}`, {
      status: notCounted || expected === null ? 'warning' : 'success',
      artifacts: { pr, verdict, agent: me, sha, author, counted_now: !notCounted, head_pinned: expected !== null },
      next_actions: verdict === 'approve' ? [...strange, `crew guard --pr ${pr} (status)`, 'crew task next'] : [...strange, 'the author applies the fixes and pushes; then a new review is needed', 'crew task next'],
    });
  },
};

/**
 * #128: what the repo pins, for the outdated_crew refusal of crew pr open. → { requiredVersion, pinNote }: requiredVersion
 * is the pinned version or null (no pin); pinNote is set only when gh could not read the variable (a cloud session's
 * proxy answers 403). Then the check is left to CI and nothing is refused: refusing would block every cloud PR.
 */
export function pinGate(sh, root) {
  const pin = readPinVar(sh, { cwd: root });
  return {
    requiredVersion: pin.state === 'set' ? pinnedVersion(pin.pin) : null,
    pinNote: pin.state === 'unreadable' ? pinUnreadableNote(pin.reason, 'the check that this crew is not older than the one the repo pins was skipped here: it is left to CI (crew-guard reads the variable there and reports outdated_crew)') : null,
  };
}

/** The "## Checks" section of a PR body replaced by `line` (up to the next "## " heading); appended when there is none. */
export function withChecks(body, line) {
  const text = String(body ?? '');
  const section = /^## Checks[ \t]*\r?\n[\s\S]*?(?=^## |(?![\s\S]))/m;
  if (!section.test(text)) return `${text.trimEnd()}\n\n## Checks\n${line}\n`;
  return text.replace(section, () => `## Checks\n${line}\n\n`);
}

/**
 * Why `lc` (the last crew check receipt) does not allow a READY PR for commit `sha`; null when it does.
 * A draft does not need it, but its description says what this returns (the verification state).
 */
export function receiptProblem({ lc, sha, full, outcome, unverifiedCode = [] }) {
  if (lc && lc.green && !lc.partial && full && SUBMITTABLE.includes(outcome) && !unverifiedCode.length && lc.sha === sha && !lc.dirty) return null;
  return !lc ? 'crew check has not been run yet'
    : lc.partial ? 'the last run was partial (--only)'
    : outcome === 'not_verified' ? 'the last crew check verified nothing: no check step ran on this change (crew check says what to do)'
    : unverifiedCode.length ? `the last crew check found nothing to verify, but compared with origin/main this change touches code: ${unverifiedCode.slice(0, 5).join(', ')}; run crew check without CREW_BASE_SHA`
    : !lc.green || !full ? 'the last check was red or did not run all crew.config.json steps'
    : lc.sha !== sha ? `the last crew check was for commit ${String(lc.sha ?? '').slice(0, 7) || '(unknown)'}, this is ${String(sha).slice(0, 7)}`
    : 'the last crew check ran with uncommitted changes in the tree, so it does not describe a commit: commit them, then run crew check again';
}

/** The "## Checks" line of a PR that has no usable receipt (a draft). */
export const unverifiedLine = (sha, problem) => `- [ ] crew check on ${String(sha).slice(0, 7)}: not verified (${problem})`;

/** Why main has no protection crew-guard needs, from the repo's visibility ("PUBLIC"/"PRIVATE"/…; null when unknown). */
export function protectionNote(visibility) {
  const v = String(visibility ?? '').toLowerCase();
  if (v === 'private') return { why: 'private repo: main protection needs a paid GitHub plan or a public repo', human: 'main protection: a public repo or GitHub Pro/Team, then crew github setup --apply' };
  if (v === 'public') return { why: 'protection that waits for check and crew-guard is not set up on main', human: 'main protection: crew github setup --apply' };
  return { why: 'protection that waits for check and crew-guard is not set up on main (or could not be read)', human: 'main protection: crew github setup --apply (a private repo on the free plan needs a public repo or GitHub Pro/Team first)' };
}

// Both gh and the REST fallback report a missing branch PR on stderr. Only that specific
// answer (or a closed PR) establishes that a new draft can be pushed without a receipt.
function branchPr(gh, root, branch) {
  const r = gh(['pr', 'view', branch, '--json', 'url,state,number,body,labels,isDraft,autoMergeRequest'], { cwd: root, allowFail: true });
  if (r.code !== 0) {
    if (r.code === 1 && r.stderr?.trim() === `no pull requests found for branch "${branch}"`) return { existing: null };
    return { error: r.stderr?.split('\n')[0] || `gh pr view exited with code ${r.code}` };
  }
  try {
    const pr = JSON.parse(r.stdout);
    if (pr?.state === 'OPEN' && pr.number && pr.url) return { existing: pr };
    if (pr?.state === 'CLOSED' || pr?.state === 'MERGED') return { existing: null };
  } catch { /* unreadable response */ }
  return { error: 'gh pr view returned an invalid PR' };
}

const real = { loadConfig, git, gh, currentBranch, viewIssue, setStatus, agentId, checkLease, pinGate, mainConflicts, mainProtected };

/** crew pr open. `deps` replaces the outside world in tests (CLI and MCP calls cannot fill it). */
function openPr({ draft, summary, cwd }, deps = {}) {
  const { loadConfig, git, gh, currentBranch, viewIssue, setStatus, agentId, checkLease, pinGate, mainConflicts, mainProtected } = { ...real, ...deps };
  const { root, config: cfg } = loadConfig(cwd);
  const branch = currentBranch(root);
  const id = issueFromBranch(branch);
  if (!id) {
    return fail('not_task_branch', `Branch ${branch} does not look like crew/<number>-...`, {
      cause_hint: 'work must start from a claimed task',
      retry: 'crew task next → crew task claim <id>',
    });
  }
  const warnings = []; // what the agent must do next although the PR was opened/updated
  const dirtyTree = Boolean(git(['status', '--porcelain'], { cwd: root }).stdout);
  const lcPath = join(root, '.crew', 'last-check.json');
  const sha = git(['rev-parse', 'HEAD'], { cwd: root }).stdout;
  const lc = existsSync(lcPath) ? JSON.parse(readFileSync(lcPath, 'utf8')) : null;
  // A PR for this branch may already be open (rework after review). Whether it is a draft is read from the PR,
  // not from the flag: --draft on a ready PR must not skip the receipt.
  const { existing, error: lookupError } = branchPr(gh, root, branch);
  const open = Boolean(existing);
  const isDraftNow = open && existing.isDraft === true;
  const staysDraft = Boolean(draft) && !lookupError && (!open || isDraftNow);
  // Compared against the FULL list of config steps: a partial run (--only) or an old config does not count.
  const full = Boolean(lc) && isFullRun(lc.results ?? [], cfg.check ?? []);
  // What the run proved (#10). An older crew wrote no outcome and green:true for a run where every step was skipped.
  const outcome = lc ? (lc.outcome ?? ((lc.results ?? []).some((r) => !r.ok) ? 'fail' : (lc.results ?? []).some((r) => !r.skipped) ? 'pass' : 'not_verified')) : null;
  // "Nothing to verify" rests on the base the check compared with, which the agent being checked could have set
  // (CREW_BASE_SHA). Compare with main again here, ignoring it: code changed means the check proved nothing.
  let unverifiedCode = [];
  if (outcome === 'not_applicable') {
    const changed = changedFiles(root, resolveBase(root, { env: {} }));
    unverifiedCode = changed === null ? ['(no origin/main to compare with: git fetch origin)'] : changed.filter((p) => !isNonCode(p));
  }
  const problem = receiptProblem({ lc, sha, full, outcome, unverifiedCode });
  // A ready PR needs the receipt; a draft (new, or already one and staying one) may be pushed without it.
  if (problem && !staysDraft) {
    return fail('check_required', 'No green full crew check for the current commit', {
      cause_hint: lookupError ? `could not verify draft status (${lookupError}). ${problem}` : problem,
      retry: 'crew check',
      stop_when: 'crew check stays red on the same commit after a fix: stop and report in the issue',
    });
  }
  if (lookupError) {
    return fail('pr_lookup_failed', `Could not check for an open PR on ${branch}`, {
      cause_hint: lookupError, retry: draft ? 'crew pr open --draft' : 'crew pr open',
    });
  }
  const checksLine = problem ? unverifiedLine(sha, problem) : checkLine({ outcome, results: lc?.results ?? [], uncovered: lc?.uncovered ?? [] }, sha);
  if (dirtyTree) {
    warnings.push(`there are uncommitted changes: they are not in the PR (only commit ${sha.slice(0, 7)} is pushed); if they belong in it: crew commit -m "...", crew check, crew pr open`);
  }
  const issue = viewIssue(id);
  const agent = agentId();
  const vendor = vendorOf(agent);
  // Is the task still mine? Otherwise (the lease was taken away, someone else claimed it) — two PRs for one task.
  const lease = checkLease({ id, me: agent, view: () => issue });
  if (lease.state === 'lost') return leaseLostError(fail, id, lease, agent, { folder: root });
  // An outdated local crew opened PRs that bypassed review at the hackathon. Now a warning (crew-guard in CI reports it
  // too), and we do not request auto-merge until the PR is made with the pinned version.
  // #128: a pin that cannot be read (a cloud session's proxy answers 403) is not "no pin": say so and leave the check to CI.
  const { requiredVersion, pinNote } = pinGate(gh, root);
  const outdated = Boolean(requiredVersion) && compareVersions(LOCAL_VERSION, requiredVersion) === -1;
  if (outdated) {
    warnings.push(`this repo uses agent-crew ${requiredVersion}, your crew is ${LOCAL_VERSION}. Ask the human to run npm i -g @gredescerber/agent-crew@${requiredVersion}, restart the agent session, then run crew pr open again`);
  }
  // A PR that conflicts with main sits silently (CI does not even start): say it here, with the exact files.
  const conflicts = mainConflicts(root);
  if (conflicts.length) {
    warnings.push(`the branch conflicts with main in ${conflicts.length} file(s): ${conflicts.slice(0, 5).join(', ')}. Run git merge origin/main → resolve the conflicts (keep both sides where they just add) → crew commit -m "merge main" → crew check → crew pr open. If you cannot tell which side is right, run crew ask <area of the file> --text "..."`);
  }
  const holdAuto = outdated || conflicts.length > 0;
  if (holdAuto && existing?.autoMergeRequest) {
    warnings.push(`auto-merge stays on for PR #${existing.number}. Disable it in GitHub until the problem is resolved`);
  } else if (holdAuto && open && existing.autoMergeRequest === undefined) {
    warnings.push(`Check auto-merge on PR #${existing.number} in GitHub. Its current setting could not be read`);
  }
  const withHold = (p) => (holdAuto && p.auto ? { ...p, auto: false, note: `${outdated ? 'outdated crew' : 'conflicts with main'} — no auto-merge requested` } : p);
  const risk = labelValue(issue, 'risk') ?? 'med';
  const rp = reviewPolicy(cfg);
  const policyFor = (risk, isDraft = false) => withHold(mergePolicy(risk, { draft: isDraft, review: rp, solo: cfg.solo }));
  // GitHub auto-merge on a branch without protection merges the PR at once, skipping review and crew-guard: only enable it when main waits for both.
  const autoMerge = (target, policy) => {
    const number = existing?.number ?? target.split('/').pop();
    if (policy.human) return { merge: `${policy.note} (after their yes: crew pr merge ${number} --expected-head ${sha})`, warn: null };
    if (!policy.auto) return { merge: policy.note, warn: null };
    if (!mainProtected(root)) {
      const prot = protectionNote(visibilityOf(gh, root));
      warnings.push(`do not merge yourself: crew task next hands out the merge (kind: merge) when checks and required reviews pass; for the human — ${prot.human}`);
      return { merge: `main is not protected (${prot.why}) — auto-merge not enabled; the agent that crew task next hands the merge to will merge after checks and required reviews pass`, warn: true };
    }
    const r = gh(['pr', 'merge', String(target), ...policy.args], { cwd: root, allowFail: true });
    if (r.code !== 0) return { merge: `auto-merge did not enable: ${(r.stderr || r.stdout).split('\n')[0]}`, warn: true };
    return { merge: policy.note, warn: null, enabled: true, disable: `gh pr merge ${number} --disable-auto` };
  };

  git(['push', '-u', 'origin', branch], { cwd: root });
  if (open) {
    // Re-stamp the crew version (crew guard fails PRs made with a crew older than the repo pins) and the checks line.
    const stamp = `<!-- crew:pr version=${LOCAL_VERSION} -->`;
    const oldBody = String(existing.body ?? '');
    const stamped = /<!-- crew:pr version=[^>]*-->/.test(oldBody) ? oldBody.replace(/<!-- crew:pr version=[^>]*-->/, stamp) : `${oldBody.trimEnd()}\n${stamp}\n`;
    const newBody = withChecks(withSummary(stamped, summaryBullets(summary)), checksLine);
    const restamp = newBody !== oldBody ? gh(['pr', 'edit', String(existing.number), '--body-file', '-'], { cwd: root, allowFail: true, input: newBody }) : { code: 0 };
    setStatus(id, 'review', { from: ['claimed', 'blocked'] });
    // a failed re-stamp leaves the outdated_crew advisory on the PR although everything else worked: say so
    if (restamp.code !== 0) warnings.push(`the description of PR #${existing.number} (crew version stamp, summary, checks) was not updated (${(restamp.stderr || restamp.stdout || 'gh pr edit failed').split('\n')[0]}): run crew pr open again; if crew-guard says outdated_crew, tell the human`);
    const noSummary = summaryMissing(restamp.code === 0 ? newBody : oldBody);
    // #129: a label write that failed when the PR was opened is repaired here; labels already on the PR stay.
    // Only when the labels could be read: adding blind could put a second risk label next to the one there.
    const risks = new Set((existing.labels ?? []).map(l => l?.name ?? l));
    risks.add(`risk:${mergePolicy(risk).risk}`);
    const policyRisk = ['high', 'med', 'low'].find(level => risks.has(`risk:${level}`));
    const policy = policyFor(policyRisk);
    const labelNote = Array.isArray(existing.labels)
      ? addPrLabels(existing.number, missingPrLabels(existing.labels, { risk: policyRisk, vendor }), (a) => gh(a, { cwd: root, allowFail: true }))
      : null;
    let ready = false;
    let am = null;
    if (isDraftNow && !draft) {
      // draft → ready goes through here, not through a bare gh pr ready: the receipt was required above.
      const r = gh(['pr', 'ready', String(existing.number)], { cwd: root, allowFail: true });
      ready = r.code === 0;
      if (!ready) warnings.push(`PR #${existing.number} was not marked ready (${(r.stderr || r.stdout || 'gh pr ready failed').split('\n')[0]}): run crew pr open again`);
      else am = autoMerge(existing.url, policy);
    } else if (!isDraftNow && draft) {
      warnings.push(`PR #${existing.number} is not a draft: --draft was ignored and it stays ready (its receipt was required)`);
    }
    if (noSummary) warnings.push(SUMMARY_HINT);
    const merge = am?.merge;
    const verb = ready ? 'PR updated and marked ready' : 'PR updated';
    return ok(`${verb}: ${existing.url} (commit ${sha.slice(0, 7)})${merge ? ` (${merge})` : ''}${problem ? ' — NOT verified: a draft' : ''}${policy.need ? ' — a new review of this commit is needed' : ''}${noSummary ? '; "What was done" is still empty' : ''}`, {
      status: warnings.length || labelNote || am?.warn ? 'warning' : 'success',
      artifacts: { pr: existing.url, issue: id, branch, updated: true, sha, stamped: restamp.code === 0, summary: !noSummary, risk_labeled: Array.isArray(existing.labels) ? !labelNote : null, pin_read: !pinNote, draft: staysDraft || (isDraftNow && !ready), verified: !problem, ready, ...(ready ? { auto_merge: Boolean(am.enabled), reviews_needed: policy.need } : {}) },
      next_actions: [
        ...(labelNote ? [labelNote] : []),
        ...(pinNote ? [pinNote] : []),
        ...warnings,
        ...(staysDraft ? ['still a draft: crew check (green), then crew pr open without --draft marks it ready'] : []),
        ...(am?.enabled ? [am.disable] : []),
        ...(policy.need ? [`reviewer: crew pr review ${existing.number} --verdict approve|changes (old approvals do not apply to the new commit)`] : []),
        'crew task next',
      ],
    });
  }
  const bullets = summaryBullets(summary);
  const body = [
    `Closes #${id}`,
    '',
    `**Agent:** \`${agent}\``,
    `<!-- crew:pr version=${LOCAL_VERSION} -->`,
    '',
    '## What was done',
    bullets || SUMMARY_PLACEHOLDER,
    '',
    '## Checks',
    checksLine,
    '',
    '## Review checklist (filled in by a reviewer from another vendor)',
    '- [ ] No behavioural regressions / demo path not broken',
    '- [ ] Security assumptions (secrets, auth, input, prompt injection)',
    '- [ ] Data integrity and conformance to contracts/',
    '- [ ] Error handling (no swallowed exceptions, fallbacks exist)',
    '- [ ] Rollout safety (rollback possible, does not break main)',
  ].join('\n');
  // Visual change: show the human and the reviewer what it looked like before and after (crew shots).
  const changed = git(['diff', '--name-only', 'origin/main...HEAD'], { cwd: root, allowFail: true }).stdout.split('\n').filter(Boolean);
  const ui = uiFiles(changed);
  const shots = listShots(root, id);
  const repoSlug = /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(git(['remote', 'get-url', 'origin'], { cwd: root, allowFail: true }).stdout)?.[1];
  const visual = repoSlug ? shotsSection({ repo: repoSlug, sha, shots }) : '';
  const fullBody = visual ? `${body}\n\n${visual}` : body;
  const noShots = ui.length > 0 && !Object.keys(shots).length;
  const args = ['pr', 'create', '--head', branch, '--title', `${issue.title} (#${id})`, '--body', fullBody];
  if (draft) args.push('--draft');
  const url = gh(args, { cwd: root }).stdout.split('\n').pop();
  const policy = policyFor(risk, Boolean(draft));
  const labelNote = addPrLabels(url, missingPrLabels([], { risk: policy.risk, vendor }), (a) => gh(a, { cwd: root, allowFail: true }));
  setStatus(id, 'review', { from: ['claimed'] });
  const am = autoMerge(url, policy);
  const merge = am.merge;
  const mergeWarn = Boolean(am.warn);
  const need = policy.need;
  const who = rp.require === 'other-vendor' ? `an agent from another vendor (not ${vendor})` : `another agent (not ${agent})`;
  return ok(`PR opened: ${url} (${merge})${bullets ? '' : '; "What was done" is still empty'}${problem ? ' — NOT verified: a draft' : ''}`, {
    status: bullets && !labelNote && !warnings.length && !mergeWarn ? 'success' : 'warning',
    artifacts: { pr: url, issue: id, branch, risk: policy.risk, auto_merge: Boolean(am.enabled), reviews_needed: need, summary: Boolean(bullets), risk_labeled: !labelNote, pin_read: !pinNote, draft: Boolean(draft), verified: !problem },
    next_actions: [
      ...(labelNote ? [labelNote] : []),
      ...(pinNote ? [pinNote] : []),
      ...warnings,
      ...(bullets ? [] : [SUMMARY_HINT]),
      ...(draft ? [problem ? 'a draft without a receipt: crew check (green), then crew pr open without --draft marks it ready' : 'a draft: crew pr open without --draft marks it ready'] : []),
      ...(am.enabled ? [am.disable] : []),
      ...(need ? [`review: ${who}, approvals needed — ${need}${policy.risk === 'high' ? ' (one of them is a security review)' : ''}: skill crew-review → crew pr review <n> --verdict approve|changes`] : []),
      ...(noShots ? [`UI files changed (${ui.slice(0, 3).join(', ')}${ui.length > 3 ? ', …' : ''}) but there are no before/after screenshots: crew shots after --url <page>, crew commit, crew check, crew pr open (and next time crew shots before at the start of the task)`] : []),
      'crew task next',
    ],
  });
}

export const prOpen = {
  name: 'pr open',
  summary: 'Open a PR for the current task (a ready PR only after a green crew check; --draft or an existing draft needs none)',
  usesCwd: true,
  args: [
    { name: 'draft', type: 'boolean', description: 'draft PR: may be opened or pushed without a green crew check; its description says it is not verified. Run again without --draft after a green check to mark it ready' },
    { name: 'summary', type: 'string', description: 'what was done, for the PR description: one line per bullet, in English' },
  ],
  run({ draft, summary, cwd }, deps = {}) {
    return openPr({ draft, summary, cwd }, deps);
  },
};

/** The repo's visibility from gh ("PUBLIC"/"PRIVATE"/…), or null when it cannot be read. */
function visibilityOf(sh, root) {
  const r = sh(['repo', 'view', '--json', 'visibility'], { cwd: root, allowFail: true });
  try { return r.code === 0 ? JSON.parse(r.stdout || '{}').visibility ?? null : null; } catch { return null; }
}


/**
 * crew pr waive <n> --rule <r> --reason "..." — a human records why a paperwork rule does not apply to this commit
 * (a PR made outside crew: cloud session, plain git). crew-guard then ignores that rule for this head commit only.
 * Protected files, acceptance tests and the review can never be waived.
 */
export const prWaive = {
  name: 'pr waive',
  summary: 'Human: waive a paperwork rule of crew-guard (closes, agent_trailer, not_crew_pr) for the current commit, with a reason',
  agent: false,
  args: [
    { name: 'pr', type: 'number', positional: true, required: true, description: 'PR number' },
    { name: 'rule', type: 'string', required: true, enum: WAIVABLE, description: 'the crew-guard rule to waive' },
    { name: 'reason', type: 'string', required: true, description: 'why (kept in the PR for the record)' },
  ],
  run({ pr, rule, reason }) {
    const { root } = loadConfig();
    const view = ghJson(['pr', 'view', String(pr), '--json', 'headRefOid,state'], { cwd: root, allowFail: true });
    if (!view || view.state !== 'OPEN') return fail('pr_not_open', `PR #${pr} is not open`, { retry: 'gh pr list' });
    const sha = view.headRefOid.slice(0, 12);
    gh(['pr', 'comment', String(pr), '--body', `${waiveMarker({ rule, sha })}
**Waived \`${rule}\`** for commit ${sha.slice(0, 7)}: ${safeText(reason)}`], { cwd: root });
    return ok(`Rule ${rule} waived for PR #${pr} at ${sha.slice(0, 7)}`, {
      artifacts: { pr, rule, sha },
      next_actions: ['crew-guard recomputes on this comment; the PR still needs a review', `a new push needs a new waiver: crew pr waive ${pr} --rule ${rule} --reason "..."`],
    });
  },
};

export default [prOpen, prReview, prWaive];
