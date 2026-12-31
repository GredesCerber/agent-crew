// crew task lint | crew kickoff [--apply] — tasks and epics in Issues from docs/prd.md (deterministic).
// The core is the pure functions in src/core/prd.js; gh and sleep are passed in as dependencies (tests run without a network).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ok, warn, fail } from '../core/output.js';
import { run, remoteCheck } from '../core/exec.js';
import { noteStaleRemote, staleRemoteFail, withRemoteRepair } from '../core/remote.js';
import { loadConfig, agentId, requireProject } from '../core/config.js';
import { hasCaptainPowers, isRepoAdmin, notCaptainFail, approverPowers } from '../core/captain.js';
import { loadActingCaptain, loadCaptainActivity, resolveCaptainRule, captainRuleProblem, withCaptainRule } from './captain.js';
import { loadDiscoveryStatus, mainDoc } from './discover.js';

/** Is login an admin of the repo? Approves the plan in a project with no captain (moved to core/captain.js, #45). */
export { isRepoAdmin };

/** The phase in main's crew.config.json (the local one is the fallback when main has none or it is unreadable). */
export function mainPhase(root, localConfig = {}) {
  try {
    const text = mainDoc(root, 'crew.config.json');
    if (text) return phaseOf(JSON.parse(text));
  } catch { /* unreadable main config: fall back to the local one */ }
  return phaseOf(localConfig);
}
import { phaseOf, SPIKES_DIR } from '../core/discovery.js';

/**
 * The config of a project that leaves discovery (pure): phase build, and build_since, when it left (#58). Called only
 * by the kickoff that moves main from discovery to build, so a later kickoff never adds or changes build_since.
 */
export function leaveDiscovery(config = {}, now = Date.now()) {
  return { ...config, phase: 'build', build_since: new Date(now).toISOString() };
}

/**
 * Open PRs that change spikes/ (#58): their numbers, or [] when there are none or gh could not list them (kickoff says
 * nothing then). A PR whose file list cannot be read is not named.
 */
export function openSpikePrs(gh) {
  const r = gh(['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,files']);
  if (r?.code !== 0) return [];
  let list;
  try { list = JSON.parse(r.stdout || '[]'); } catch { return []; }
  if (!Array.isArray(list)) return [];
  const inSpikes = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').startsWith(SPIKES_DIR);
  return list.filter((p) => Number.isInteger(p?.number) && Array.isArray(p.files) && p.files.some((f) => inSpikes(f?.path)))
    .map((p) => p.number).sort((a, b) => a - b);
}

/** The kickoff line about them: they stay mergeable after the plan, nothing new goes into spikes/ after it. */
export const spikePrsNote = (numbers) => `open PRs that change ${SPIKES_DIR}: ${numbers.map((n) => `#${n}`).join(', ')}. They were opened in discovery and stay mergeable after the plan (crew-guard reports them as spike_before_build); after the plan nothing new goes into ${SPIKES_DIR}, and nothing moves out of it`;
import {
  DEFAULT_PRD, parsePrd, lintPrd, planKickoff, prdApproval, renderTaskBody, renderEpicBody, formatLintItem,
  prdRevision, approvalFor, PRD_APPROVAL_LABEL, shortRev, APPROVAL_LIST_ARGS, approvalIssues, duplicateApprovalNote,
} from '../core/prd.js';

const FILE_ARG = { name: 'file', type: 'string', description: `path to the PRD from the project root (default ${DEFAULT_PRD})` };
/** How a person approves (said in every hint): agents never approve a plan, not even after a silence. */
const HOW_TO_APPROVE = (rev) => `the captain opens crew board → Discovery → Approve the plan (revision ${shortRev(rev)}), which creates the "${PRD_APPROVAL_LABEL}" issue with the first approval; once that issue exists, a comment there starting with <!-- crew:prd-approved rev=${rev} --> approves too`;

/**
 * The crew:prd-approval issues on GitHub, read as one record (#47: several are read together, see approvalIssues).
 * → { issue, issues, duplicates, comments } or { error }.
 */
export function loadApprovalRecord(gh) {
  const r = gh(APPROVAL_LIST_ARGS);
  if (r.code !== 0) return { error: (r.stderr || r.stdout || 'gh failed').split('\n')[0] };
  let list = [];
  try { list = JSON.parse(r.stdout || '[]') ?? []; } catch { list = []; }
  return approvalIssues(list);
}

/**
 * Approvals recorded on GitHub (comments on the crew:prd-approval issues) for this PRD revision.
 * mayApprove(login): captain powers. → { approved, by, at, revs, issue, issues, duplicates } or { error }.
 */
export function loadApproval(gh, rev, mayApprove) {
  const rec = loadApprovalRecord(gh);
  if (rec.error) return { error: rec.error };
  return { ...approvalFor(rec.comments, rev, mayApprove), issue: rec.issue, issues: rec.issues, duplicates: rec.duplicates };
}

/** What --skip_discovery skips (#47): every discovery exit criterion, the PRD review on main included. */
export const SKIPPED_DISCOVERY_CHECKS = [
  'research done (or deferred with a recorded reason)',
  'questions for humans answered',
  'exit criteria checked in docs/discovery.md',
  'a decision recorded in docs/decisions.md',
  `the PRD reached main through a reviewed PR (and this folder's ${DEFAULT_PRD} is that PRD)`,
];
const SKIP_NOTE = `--skip_discovery: these discovery checks are skipped, not passed: ${SKIPPED_DISCOVERY_CHECKS.join('; ')}. Say so in the plan`;
const SKIP_NO_EFFECT = '--skip_discovery skips nothing: the project is not in the discovery phase';

/** Pause between gh issue create calls and retry pauses on rate limit (ms). */
export const CREATE_DELAY_MS = 1000;
export const RATE_LIMIT_BACKOFF_MS = [10_000, 30_000, 60_000];
const RATE_LIMIT_RE = /secondary rate limit|rate limit|abuse|HTTP 403/i;

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const defaultGh = (root) => (args, { input } = {}) => run('gh', args, { cwd: root, allowFail: true, input });

/** Read and validate the PRD. → { text, parsed, lint } or fail(...). */
export function loadPrd({ file = DEFAULT_PRD, root, areas }) {
  const path = resolve(root, file);
  if (!existsSync(path)) {
    return {
      result: fail('prd_missing', `File ${file} not found`, {
        cause_hint: `expected a PRD with crew-task blocks: ${path}`,
        retry: `write ${file} following skills/crew-kickoff/task-format.md and run crew task lint again`,
        stop_when: 'the file is missing and it is unclear where the PRD is — ask the human',
      }),
    };
  }
  const text = readFileSync(path, 'utf8');
  const parsed = parsePrd(text);
  const lint = lintPrd(parsed, { areas });
  if (lint.errors.length) {
    return {
      result: fail('prd_invalid', `PRD ${file}: errors ${lint.errors.length}${lint.warnings.length ? `, warnings ${lint.warnings.length}` : ''}`, {
        cause_hint: lint.errors.slice(0, 3).map(formatLintItem).join(' | '),
        retry: `fix ${file}${lint.errors.some((e) => e.rule === 'unknown_area') ? ' (for unknown_area: or add the area to crew.config.json -> areas, a maintainer PR)' : ''} and run crew task lint again`,
        stop_when: 'the same errors after two fixes in a row — show the human',
        artifacts: { errors: lint.errors, warnings: lint.warnings },
      }),
    };
  }
  return { text, parsed, lint };
}

const taskLint = {
  name: 'task lint',
  summary: 'Validate docs/prd.md: crew-task/crew-epic blocks, acceptance criteria, areas, dependencies (no network)',
  args: [FILE_ARG],
  run({ file = DEFAULT_PRD }) {
    const loaded = loadConfig();
    const outside = requireProject(loaded);
    if (outside) return outside;
    const { config, root } = loaded;
    const r = loadPrd({ file, root, areas: config.areas });
    if (r.result) return r.result;
    const { parsed, lint, text } = r;
    const rev = prdRevision(text);
    const artifacts = { tasks: parsed.tasks.length, epics: parsed.epics.length, order: lint.order, warnings: lint.warnings, rev };
    const next_actions = [`show the PRD and crew kickoff (dry-run) to the captain; approval: ${HOW_TO_APPROVE(rev)}; then crew kickoff --apply`];
    const summary = `PRD ${file}: tasks ${parsed.tasks.length}, epics ${parsed.epics.length}`;
    return lint.warnings.length
      ? warn(`${summary}, warnings ${lint.warnings.length}`, { artifacts, next_actions: [...lint.warnings.map(formatLintItem), ...next_actions] })
      : ok(`${summary} — no errors`, { artifacts, next_actions });
  },
};

const LIST_ARGS = ['issue', 'list', '--state', 'all', '--limit', '1000', '--json', 'number,title,body,labels,state,stateReason'];

/** Plan documents: after kickoff --apply they must be in main, otherwise the team works without the PRD. */
export const PLAN_DOCS = ['docs/brief.md', 'docs/brief-analysis.md', DEFAULT_PRD];

/**
 * Publish the plan to main: commit the changed plan documents (with the Agent trailer) and push.
 * The captain is a repo admin; main protection lets them through. → { state: 'done'|'clean'|'failed', note }
 */
export function publishPlan({ root, me, files = PLAN_DOCS, sh = (cmd, args) => run(cmd, args, { cwd: root, allowFail: true }) }) {
  const first = (r) => (r.stderr || r.stdout || '').split('\n')[0];
  // We push to main only from main and only the plan documents: an admin bypasses protection, so other code would reach main without review.
  const branch = sh('git', ['branch', '--show-current']).stdout.trim();
  if (branch !== 'main') return { state: 'failed', note: `kickoff was run on branch ${branch || '?'}, not main — plan not published; captain: go to the main project folder (main) and re-run crew kickoff --apply` };
  const changed = sh('git', ['status', '--porcelain', '--', ...files]).stdout.split('\n').filter(Boolean);
  if (changed.length) {
    // Fresh clone without user.name/email: the commit would fail. Same as crew up — a noreply identity from the gh account, in this repo only.
    if (!sh('git', ['config', 'user.email']).stdout.trim() || !sh('git', ['config', 'user.name']).stdout.trim()) {
      const [login, id] = sh('gh', ['api', 'user', '--jq', '.login + " " + (.id|tostring)']).stdout.trim().split(/\s+/);
      if (!login || !id) return { state: 'failed', note: 'git has no user.name/user.email and the GitHub login could not be determined — captain: set git config user.name/user.email and re-run crew kickoff --apply' };
      if (!sh('git', ['config', 'user.name']).stdout.trim()) sh('git', ['config', 'user.name', login]);
      if (!sh('git', ['config', 'user.email']).stdout.trim()) sh('git', ['config', 'user.email', `${id}+${login}@users.noreply.github.com`]);
    }
    sh('git', ['add', '--', ...files]);
    const c = sh('git', ['commit', '-q', '-m', 'docs: project plan (brief, analysis, PRD)', '-m', `Agent: ${me}`, '--', ...files]);
    if (c.code !== 0) return { state: 'failed', note: `could not commit the plan: ${first(c)}` };
  }
  const pull = sh('git', ['pull', '--rebase', '-q', 'origin', 'main']);
  if (pull.code !== 0) return { state: 'failed', note: `could not pull main before publishing the plan: ${first(pull)} — captain: run git status, resolve, then git push origin HEAD:main` };
  const ahead = sh('git', ['diff', '--name-only', '-z', 'origin/main..HEAD']).stdout.split('\0').map((s) => s.trim()).filter(Boolean);
  if (!ahead.length) return { state: 'clean', note: 'the plan is already in main' };
  const foreign = ahead.filter((f) => !files.includes(f));
  if (foreign.length) return { state: 'failed', note: `local main has unpushed changes that are not part of the plan (${foreign.slice(0, 3).join(', ')}) — not pushing; the captain sorts it out` };
  const p = sh('git', ['push', 'origin', 'HEAD:main']);
  if (p.code !== 0) return { state: 'failed', note: `plan committed but not pushed to main: ${(p.stderr || p.stdout).split('\n')[0]} — captain: git push origin HEAD:main` };
  return { state: 'done', note: 'brief, analysis and PRD pushed to main — the team can see them' };
}

/**
 * Execute the plan: check labels, create tasks in order, then epics. Existing issues are left untouched.
 * gh(args, { input }) → { code, stdout, stderr }; sleep(ms) → Promise. Both are stubbed in tests.
 * A failure midway → kickoff_partial (a retry is idempotent — created issues are found by their markers).
 * → { created, map } on success or a fail(...) result (status: 'error').
 */
export async function applyKickoff(plan, { parsed, prd = DEFAULT_PRD, gh, sleep = realSleep }) {
  const creates = plan.ops.filter((o) => o.op === 'create');
  const needed = [...new Set(creates.flatMap((o) => o.labels))];
  const lr = gh(['label', 'list', '--limit', '500', '--json', 'name']);
  if (lr.code !== 0) {
    return fail('gh_failed', 'Could not read the repo labels', {
      cause_hint: (lr.stderr || lr.stdout).split('\n')[0],
      retry: 'crew doctor, then crew kickoff --apply',
      stop_when: 'gh is not authenticated or there is no repo — tell the human',
    });
  }
  const have = new Set((JSON.parse(lr.stdout || '[]') ?? []).map((l) => l.name));
  const missing = needed.filter((l) => !have.has(l));
  if (missing.length) {
    return fail('labels_missing', `The repo is missing labels: ${missing.join(', ')}`, {
      cause_hint: 'labels are created by crew labels sync (status:*, area:*, tier:*, risk:*, epic)',
      retry: 'crew labels sync, then crew kickoff --apply',
      stop_when: 'crew labels sync is unavailable to the agent — ask the human',
      artifacts: { missing },
    });
  }

  const map = { ...plan.map };
  const created = [];
  const skeletonId = parsed.tasks.find((t) => t.fields.skeleton === true)?.id ?? null;
  const blocks = new Map([...parsed.tasks, ...parsed.epics].map((b) => [b.id, b]));
  let first = true;
  for (const op of creates) {
    const block = blocks.get(op.id);
    const body = op.kind === 'task'
      ? renderTaskBody(block, { issueOf: map, prd, skeletonId, epics: parsed.epics, tasks: parsed.tasks })
      : renderEpicBody(block, parsed.tasks, { issueOf: map, prd });
    const args = ['issue', 'create', '--title', op.title, '--label', op.labels.join(','), '--body-file', '-', ...(op.assignee ? ['--assignee', op.assignee] : [])];
    if (!first) await sleep(CREATE_DELAY_MS); // avoid hitting the GitHub secondary rate limit
    first = false;
    let r = gh(args, { input: body });
    for (let attempt = 0; r.code !== 0 && attempt < RATE_LIMIT_BACKOFF_MS.length && RATE_LIMIT_RE.test(`${r.stderr}\n${r.stdout}`); attempt++) {
      await sleep(RATE_LIMIT_BACKOFF_MS[attempt]);
      r = gh(args, { input: body });
    }
    const number = Number(/\/issues\/(\d+)/.exec(r.stdout ?? '')?.[1]);
    if (r.code !== 0 || !Number.isFinite(number)) {
      const limited = RATE_LIMIT_RE.test(`${r.stderr}\n${r.stdout}`);
      return fail('kickoff_partial', `Created ${created.length} of ${creates.length}, failed on ${op.id} "${op.title}"`, {
        cause_hint: limited ? 'GitHub rate limit persisted after 3 retries' : (r.stderr || r.stdout || 'gh did not return an issue link').split('\n')[0],
        retry: limited ? 'wait 5–10 minutes and run crew kickoff --apply again (created issues will be skipped)' : 'crew kickoff --apply (created issues are skipped by their markers)',
        stop_when: 'fails on the same task twice — tell the human',
        artifacts: { created, failed: op.id, map },
      });
    }
    map[op.id] = number;
    created.push({ id: op.id, number });
  }
  return { created, map };
}

/**
 * crew kickoff: lint → existing issues → plan → (with --apply and an approved PRD) creation.
 * deps: { gh, sleep, root, areas } — for tests.
 */
export async function runKickoff(args = {}, deps = {}) {
  // #54: a remote crew repaired on the way is said in whatever kickoff returns, --apply included
  const seen = {};
  return withRemoteRepair(await kickoffSteps(args, deps, seen), seen.repaired);
}

async function kickoffSteps({ file = DEFAULT_PRD, apply = false, skip_discovery = false } = {}, deps = {}, seen = {}) {
  const cfg = deps.root ? null : loadConfig();
  const root = deps.root ?? cfg.root;
  // One PRD for the whole flow: discovery checks docs/prd.md and kickoff publishes it, so --apply takes no other file.
  if (apply && file !== DEFAULT_PRD) {
    return fail('bad_input', `crew kickoff --apply works on ${DEFAULT_PRD} only`, { cause_hint: 'discovery reviews and kickoff publishes that file; another one would create tasks from a plan nobody checked', retry: `move the plan into ${DEFAULT_PRD}, then crew kickoff --apply` });
  }
  // #43: on a moved or renamed repo the old name answers the approval and issue lists with nothing: create nothing then.
  // #54: crew repairs the remote first; only a remote it could not repair still refuses.
  const remote = remoteCheck(root, deps, !!cfg);
  seen.repaired = remote.repaired;
  const identity = remote.identity;
  if (apply && identity?.stale) return staleRemoteFail(identity, 'creating the plan tasks');
  const r = loadPrd({ file, root, areas: deps.areas ?? cfg?.config.areas });
  if (r.result) return r.result;
  const { parsed, lint, text } = r;
  const header = prdApproval(text);
  const rev = prdRevision(text);
  const gh = deps.gh ?? defaultGh(root);
  // Who may approve: the captain as main says (or the acting captain by main's handover rule); with no captain, a repo
  // admin. Both the captain and captain_handover come from main, never from this checkout (#44).
  const rule = deps.captain !== undefined
    ? { captain: deps.captain, captain_handover: undefined, source: 'deps', verified: true, differs: [] }
    : resolveCaptainRule(root, cfg ? cfg.config : loadConfig(root).config, deps.git ? { git: deps.git } : {});
  const captainConfig = withCaptainRule({}, rule);
  const captain = captainConfig.captain;
  let actingCache;
  const acting = () => (actingCache !== undefined ? actingCache : (actingCache = deps.acting !== undefined ? deps.acting
    : !captain ? null : deps.loadActing ? deps.loadActing(captainConfig) : cfg ? loadActingCaptain(cfg.root, captainConfig) : null));
  const admins = new Map();
  const isAdmin = (login) => (admins.has(login) ? admins.get(login) : admins.set(login, deps.isAdmin ? deps.isAdmin(login) : isRepoAdmin(gh, login)).get(login));
  const mayApprove = (login) => (captain ? hasCaptainPowers(login, captainConfig, acting()) : isAdmin(login));
  // main's rule could not be read: nobody can be checked, so --apply refuses (a dry-run shows it as a warning below)
  if (apply) {
    const refused = captainRuleProblem(rule);
    if (refused) return refused;
  }
  // Who runs it comes first: a member who is not the captain gets not_captain, not an invitation to approve.
  if (apply && captain) {
    const who = gh(['api', 'user', '--jq', '.login']);
    const me = who.code === 0 ? who.stdout.trim() : null;
    // the acting captain (a handover by the captain, or the automatic fallback) may plan too, if the project allows it
    const act = acting();
    if (!hasCaptainPowers(me, { captain }, act)) {
      // #45: the error names the captain, who acts now and why, the captain's last activity and the next commands.
      // With an injected gh (tests) activity is not looked up unless given.
      const activeAt = deps.activeAt !== undefined ? deps.activeAt : deps.gh ? undefined : loadCaptainActivity(root, captain, { gh });
      return notCaptainFail({
        config: captainConfig, login: me, acting: act, activeAt, admin: deps.isAdmin || !deps.gh ? isAdmin(me) : false, now: deps.now ?? Date.now(),
        what: 'create the plan and tasks',
        reason: 'the team has one plan: a second kickoff creates duplicate tasks and a foreign skeleton',
        retry: 'members: do not plan, work through the crew-workflow cycle (crew task next)',
        stop_when: 'immediately: tell the human that the captain makes the plan',
        artifacts: { me },
      });
    }
  }
  // The approval gate comes before any write: a person approved exactly this revision, recorded on GitHub.
  // The header in the file is only a note; an edit after the approval changes the revision and needs a new one.
  // All crew:prd-approval issues are read as one record (#47): an approval on any of them counts.
  const record = loadApprovalRecord(gh);
  const approval = record.error ? { error: record.error }
    : { ...approvalFor(record.comments, rev, mayApprove), issue: record.issue, issues: record.issues, duplicates: record.duplicates };
  // With which powers the approver acts now (#47). An approval that rests on the automatic fallback stops counting at the
  // captain's next activity: when the captain (or a handoff) approved this revision too, that approval is the one shown.
  if (approval.approved) {
    const act = captain ? acting() : null;
    if (act?.why === 'fallback' && String(approval.by).toLowerCase() === String(act.login).toLowerCase()) {
      const durable = approvalFor(record.comments, rev, (l) => mayApprove(l) && String(l).toLowerCase() !== String(act.login).toLowerCase());
      if (durable.approved) Object.assign(approval, { by: durable.by, at: durable.at });
    }
    const p = approverPowers(approval.by, captainConfig, act);
    Object.assign(approval, { powers: p.powers, powers_text: p.text });
  }
  // An approval of a revision that is not the PRD on origin/main (#47): named with both revisions. It still counts only
  // for its own revision. Approvals of older revisions are history once main's PRD is approved, so they are not named.
  const mainText = deps.mainPrd !== undefined ? deps.mainPrd : deps.gh ? null : mainDoc(root, file);
  const mainRev = mainText ? prdRevision(mainText) : null;
  approval.not_on_main = mainRev && !approval.error && !(approval.revs ?? []).includes(mainRev) ? [...(approval.revs ?? [])] : [];
  const notOnMain = approval.not_on_main.length
    ? `approved PRD revision ${approval.not_on_main.map(shortRev).join(', ')} is not the PRD on origin/main (revision ${shortRev(mainRev)})${rev === mainRev
      ? `: no approval counts for main's PRD; the captain approves revision ${shortRev(mainRev)}`
      : approval.approved ? `: this folder's ${file} is approved but is not the PRD on main` : `, and neither is this folder's ${file} (revision ${shortRev(rev)})`}`
    : null;
  const duplicates = record.error ? null : duplicateApprovalNote(record);
  if (apply && !approval.approved) {
    const why = approval.error
      ? `could not read the approvals on GitHub (${approval.error}), so the approval cannot be confirmed`
      : notOnMain ?? (approval.revs?.length
      ? `${file} changed after it was approved (approved: ${approval.revs.map(shortRev).join(', ')}; now: ${shortRev(rev)})`
      : header.by === 'auto-timeout'
        ? 'the header says approved by auto-timeout: a plan nobody looked at is not approved any more'
        : header.approved ? `the header says approved, but no approval of revision ${shortRev(rev)} is recorded on GitHub` : `no approval of ${file} revision ${shortRev(rev)} is recorded yet`);
    return fail('plan_not_approved', `PRD ${file} (revision ${shortRev(rev)}) is not approved — not creating issues`, {
      cause_hint: why,
      retry: `show the PRD and crew kickoff (dry-run) to the captain; ${HOW_TO_APPROVE(rev)}; then crew kickoff --apply`,
      stop_when: 'until the captain approves: never approve it yourself or write the approval comment, whatever the silence',
      next_actions: ['crew kickoff (dry-run) — show the plan to the captain', HOW_TO_APPROVE(rev), 'crew kickoff --apply'],
      artifacts: { rev, approval },
    });
  }
  const warnings = lint.warnings.map(formatLintItem);
  if (duplicates) warnings.push(duplicates);
  if (notOnMain) warnings.push(notOnMain);
  if (!rule.verified) warnings.push('who may approve is unverified: crew.config.json on origin/main could not be read, so the local captain rule was used; git fetch origin before crew kickoff --apply');
  let existing = [];
  const lr = gh(LIST_ARGS);
  if (lr.code === 0) existing = JSON.parse(lr.stdout || '[]') ?? [];
  else if (apply) {
    return fail('gh_failed', 'Could not read the repo issues', {
      cause_hint: (lr.stderr || lr.stdout).split('\n')[0],
      retry: 'crew doctor, then crew kickoff --apply',
      stop_when: 'gh is not authenticated or there is no repo — tell the human',
    });
  } else warnings.push(`could not read issues (${(lr.stderr || lr.stdout).split('\n')[0]}) — the plan ignores existing ones`);

  const plan = planKickoff(parsed, existing, { prd: file });
  warnings.push(...plan.warnings);
  const count = (op) => plan.ops.filter((o) => o.op === op).length;
  const planView = plan.ops.map(({ op, kind, id, title, labels, after, tasks, number, assignee }) => ({ op, kind, id, title, ...(number ? { number } : {}), ...(assignee ? { assignee } : {}), ...(labels ? { labels } : {}), ...(after?.length ? { after } : {}), ...(tasks ? { tasks } : {}) }));

  // The phase as main has it: a local "build" left by a kickoff whose push failed must not skip the gate or the config publish.
  let phaseCache;
  const phaseNow = () => (phaseCache !== undefined ? phaseCache : (phaseCache = deps.phase !== undefined ? deps.phase : mainPhase(root, cfg?.config ?? {})));
  // --skip_discovery says what it skips (#47), in the dry run and in --apply
  const skipped = skip_discovery && phaseNow() === 'discovery' ? SKIPPED_DISCOVERY_CHECKS : [];
  if (skip_discovery) warnings.push(skipped.length ? SKIP_NOTE : SKIP_NO_EFFECT);
  // #58: the PRs in flight that change spikes/ are named before the project leaves discovery
  if (phaseNow() === 'discovery') {
    const spikePrs = openSpikePrs(gh);
    if (spikePrs.length) warnings.push(spikePrsNote(spikePrs));
  }

  if (!apply) {
    if (approval.powers === 'fallback') {
      warnings.push(`the approval of revision ${shortRev(rev)} rests on the automatic fallback: the next activity of the captain @${captain} ends @${approval.by}'s captain powers, and this approval then stops counting. Durable fix: make the change of captain explicit (a repo admin: crew captain set @${approval.by} --apply, a PR a human merges), or @${captain} approves revision ${shortRev(rev)}`);
    }
    const artifacts = { apply: false, rev, approved: !!approval.approved, approval, plan: planView, map: plan.map, warnings, ...(skip_discovery ? { skipped_checks: skipped } : {}) };
    const summary = `Kickoff plan: create ${count('create')}, skip ${count('skip') + count('changed')}${count('orphan') ? `, orphans ${count('orphan')}` : ''} (dry-run)`;
    const next_actions = approval.approved
      ? [`crew kickoff --apply (revision ${shortRev(rev)} approved by ${approval.powers_text})`]
      : ['show the PRD and this plan to the captain', HOW_TO_APPROVE(rev), 'crew kickoff --apply'];
    return noteStaleRemote(warnings.length ? warn(summary, { artifacts, next_actions }) : ok(summary, { artifacts, next_actions }), identity);
  }

  // Kickoff runs from main: otherwise the issues get created but the plan does not reach main (or another branch does).
  const branch = deps.branch !== undefined ? deps.branch : deps.gh ? 'main' : run('git', ['branch', '--show-current'], { cwd: root, allowFail: true }).stdout.trim();
  if (branch !== 'main') {
    return fail('not_main', `crew kickoff --apply must be run on main, but the current branch is ${branch || '?'}`, {
      cause_hint: 'the plan is published to main together with the tasks; this is not possible from a task branch (worktree)',
      retry: 'go to the main project folder (git switch main) and run crew kickoff --apply again',
      stop_when: 'there is no main folder on main — tell the human',
    });
  }
  // Discovery first: research done, human questions answered, decisions recorded, the PRD reviewed on main.
  const phase = phaseNow();
  if (phase === 'discovery' && !skip_discovery) {
    const status = deps.discovery ?? loadDiscoveryStatus(root);
    if (!status.ready) {
      return fail('discovery_not_done', `The project is in the discovery phase and it is not done: ${status.missing.length} item(s) left`, {
        cause_hint: status.missing[0],
        retry: 'crew discover status — finish the list, then crew kickoff --apply',
        stop_when: 'the human decides to plan anyway: crew kickoff --apply --skip_discovery (say so in the PR/plan)',
        next_actions: status.missing,
        artifacts: { missing: status.missing },
      });
    }
  }
  const assignees = [...new Set(plan.ops.filter((o) => o.op === 'create' && o.assignee).map((o) => o.assignee))];
  // #74: only GitHub's 404 says "not a collaborator". A call that fails any other way (a proxy that refuses the endpoint,
  // the network, a 5xx) says nothing about the person: crew goes on and names what it could not check. If such a login
  // really has no access, GitHub refuses the assignment when the task is created (kickoff_partial names the cause).
  const outsiders = [];
  const unchecked = [];
  let uncheckedCause = '';
  for (const login of assignees) {
    const r = gh(['api', `repos/{owner}/{repo}/collaborators/${login}`]);
    if (r.code === 0) continue;
    const said = `${r.stderr ?? ''}\n${r.stdout ?? ''}`;
    if (/HTTP 404\b/.test(said)) { outsiders.push(login); continue; }
    unchecked.push(login);
    uncheckedCause ||= said.split('\n').map((l) => l.trim()).find(Boolean) ?? `gh api exited with code ${r.code ?? '?'}`;
  }
  if (unchecked.length) warnings.push(`could not check that ${unchecked.join(', ')} ${unchecked.length === 1 ? 'is a collaborator' : 'are collaborators'} of the repo (${uncheckedCause}): their tasks are assigned anyway; if one of them has no access, GitHub refuses that task and kickoff says which`);
  if (outsiders.length) {
    return fail('team_not_collaborator', `crew-team contains people who are not repo members: ${outsiders.join(', ')}`, {
      cause_hint: 'a task can only be assigned to a member with access (the invitation must be accepted)',
      retry: `fix the logins in the crew-team block or invite them: crew up --repo <owner/name> --invite ${outsiders.join(',')}; then crew kickoff --apply`,
      stop_when: 'the login is correct but the invitation is not accepted — ask the human to accept it',
      artifacts: { outsiders },
    });
  }

  const res = await applyKickoff(plan, { parsed, prd: file, gh, sleep: deps.sleep ?? realSleep });
  if (res.status === 'error') return res;
  // In tests (gh is stubbed) we do not touch git unless publishing is stubbed explicitly.
  // The plan is in: the project leaves discovery. The phase change is published to main together with the plan.
  let planFiles = PLAN_DOCS;
  // #58: build_since (when the project left discovery) is written in the same change: a PR opened before it finishes its
  // spikes/ changes. With a stubbed gh the config is written only when publishing is stubbed too.
  if (phase === 'discovery' && (!deps.gh || deps.publish)) {
    const cfgPath = join(root, 'crew.config.json');
    writeFileSync(cfgPath, JSON.stringify(leaveDiscovery(JSON.parse(readFileSync(cfgPath, 'utf8')), deps.now ?? Date.now()), null, 2) + '\n');
    planFiles = [...PLAN_DOCS, 'crew.config.json'];
  }
  // Publish only the text that was approved: an edit made while the tasks were being created is not part of the plan.
  const now = deps.gh ? text : loadPrd({ file, root, areas: deps.areas ?? cfg?.config.areas }).text;
  const pub = now !== undefined && prdRevision(now) !== rev
    ? { state: 'failed', note: `${file} changed while the tasks were created (now ${shortRev(prdRevision(now))}, approved ${shortRev(rev)}): not publishing it; the captain checks the change and approves it again` }
    : deps.publish ? deps.publish() : deps.gh ? { state: 'skipped' } : publishPlan({ root, me: agentId(), files: planFiles });
  if (pub.state === 'failed') warnings.push(pub.note);
  const artifacts = { apply: true, created: res.created, map: res.map, skipped: plan.ops.filter((o) => o.op === 'skip' || o.op === 'changed').map((o) => o.id), warnings, plan_published: pub.state, ...(unchecked.length ? { members_unchecked: unchecked } : {}), ...(skip_discovery ? { skipped_checks: skipped } : {}) };
  const summary = `Kickoff: created ${res.created.length}, skipped ${artifacts.skipped.length}`;
  const next_actions = ['crew status', 'briefly tell the humans (in their language): how many tasks, who owns what, what is on the demo path, what was cut; members start the cycle: /loop 10m Work through the crew-workflow cycle'];
  return warnings.length ? warn(summary, { artifacts, next_actions: [...warnings, ...next_actions] }) : ok(summary, { artifacts, next_actions });
}

const kickoff = {
  name: 'kickoff',
  summary: 'Tasks and epics in Issues from docs/prd.md: plan (dry-run) by default, --apply to create (the PRD must be approved)',
  args: [
    FILE_ARG,
    { name: 'apply', type: 'boolean', description: 'create issues (only when the captain approved this PRD revision, recorded on GitHub)' },
    { name: 'skip_discovery', type: 'boolean', description: 'kick off although the discovery exit criteria are not met, the reviewed-PRD-on-main check included; only when a human said so (not enforced: say it in the plan)' },
  ],
  run(opts) {
    return runKickoff(opts);
  },
};

export default [taskLint, kickoff];
