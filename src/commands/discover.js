// crew discover plan [--apply] | crew discover status
// Research questions from docs/discovery.md become tasks for the area owners, in the discovery phase (no product code)
// and later in build (follow-up research, the team keeps building). In discovery, status checks the exit criteria that
// crew kickoff --apply waits for; in build it lists the research apart from that gate. See src/core/discovery.js.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ok, warn, fail } from '../core/output.js';
import { gh, run, git, remoteCheck } from '../core/exec.js';
import { noteStaleRemote, reportRemote, staleRemoteFail, withRemoteRepair } from '../core/remote.js';
import { loadConfig, requireProject } from '../core/config.js';
import { HUMAN_LABEL, QUESTION_LABEL } from '../core/questions.js';
import { hasCaptainPowers } from '../core/captain.js';
import { loadActingCaptain, captainRuleFor, captainRuleProblem, withCaptainRule, captainRefusal } from './captain.js';
import {
  RESEARCH_LABEL, DISCOVERY_DOC, DECISIONS_DOC, DEFERRAL_LINE, LOOKUP_RETRY, phaseOf, parseResearch, researchTitle, researchBody, researchPlan, researchRef,
  questionOf, exitCriteria, lifecycle, SPIKES_DIR,
} from '../core/discovery.js';

/** Tracked files under spikes/ (local git, no network). */
export function spikeFiles(root) {
  const r = git(['ls-files', SPIKES_DIR], { cwd: root, allowFail: true });
  return r.code === 0 ? r.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : [];
}

/** The captain's lifecycle view for this project (#14): discovery status from GitHub and main, spikes from git. */
export const captainLifecycle = (root, config) => lifecycle({ config, status: loadDiscoveryStatus(root), spikes: spikeFiles(root) });

const read = (root, rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : '');
const myLogin = () => {
  const r = run('gh', ['api', 'user', '--jq', '.login'], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() || null : null;
};

/**
 * A gh list call -> { issues, error }. A call that failed, or answered with something that is not a list, is an error
 * and never an empty list (#34): "no research tasks" would create duplicates, and "no open questions" would read as done.
 */
function listOrError(call, args, root) {
  const r = call(args, { cwd: root, allowFail: true });
  if (r.code !== 0) return { issues: null, error: (r.stderr || r.stdout || '').split('\n')[0].trim() || `gh exited with code ${r.code}` };
  try {
    const list = JSON.parse(r.stdout || '[]');
    return Array.isArray(list) ? { issues: list, error: null } : { issues: null, error: 'gh did not answer with a list of issues' };
  } catch {
    return { issues: null, error: 'gh did not answer with a list of issues' };
  }
}

/** Research issues, open and closed (body for the id marker and the question; state and its reason for the status). */
const researchIssues = (root, call = gh) => listOrError(call, ['issue', 'list', '--state', 'all', '--label', RESEARCH_LABEL, '--limit', '200', '--json', 'number,title,body,state,stateReason,labels'], root);

/**
 * A document as it is on main (reviewed), not in this checkout: ticking a box locally must not end discovery.
 * Without a remote at all (a local experiment) the checkout is all there is.
 */
export function mainDoc(root, rel) {
  if (git(['rev-parse', '--verify', '--quiet', 'origin/main'], { cwd: root, allowFail: true }).code !== 0) return read(root, rel) || null;
  const r = git(['show', `origin/main:${rel}`], { cwd: root, allowFail: true });
  return r.code === 0 ? r.stdout : null;
}

/**
 * Everything the exit criteria look at, from this checkout and GitHub. What GitHub did not answer is passed on as
 * unknown, not as empty. gh: the gh runner (tests stub it).
 */
export function loadDiscoveryStatus(root, { gh: call = gh } = {}) {
  git(['fetch', '--quiet', 'origin', 'main'], { cwd: root, allowFail: true });
  const discoveryText = mainDoc(root, DISCOVERY_DOC) ?? '';
  const research = researchIssues(root, call);
  const human = listOrError(call, ['issue', 'list', '--state', 'open', '--label', `${QUESTION_LABEL},${HUMAN_LABEL}`, '--limit', '100', '--json', 'number'], root);
  return exitCriteria({
    planned: parseResearch(discoveryText).items,
    research: research.issues,
    humanOpen: human.issues,
    unknown: [research.error && `research tasks (${research.error})`, human.error && `questions for humans (${human.error})`].filter(Boolean),
    discoveryText,
    decisionsText: mainDoc(root, DECISIONS_DOC) ?? '',
    prdOnMain: mainDoc(root, 'docs/prd.md'),
    prdLocal: read(root, 'docs/prd.md') || null,
  });
}

const plan = {
  name: 'discover plan',
  summary: 'Turn the research questions of docs/discovery.md into research tasks (dry-run; --apply creates them, captain)',
  args: [{ name: 'apply', type: 'boolean', description: 'create the missing research tasks (the captain or the acting captain)' }],
  // #54: a remote crew repaired on the way is said in whatever the plan returns, --apply included
  run(args = {}, deps = {}) {
    const seen = {};
    return withRemoteRepair(plan.steps(args, deps, seen), seen.repaired);
  },
  steps({ apply = false } = {}, deps = {}, seen = {}) {
    const loaded = deps.config ? { config: deps.config, root: deps.root ?? '.', path: 'deps' } : loadConfig();
    const outside = requireProject(loaded);
    if (outside) return outside;
    const { config, root } = loaded;
    const text = deps.text ?? read(root, DISCOVERY_DOC);
    if (!text) {
      return fail('no_discovery_doc', `${DISCOVERY_DOC} is missing`, {
        cause_hint: 'research tasks come from the crew-research blocks of this file; projects made before 0.9 do not have it',
        retry: `write ${DISCOVERY_DOC}: crew-research blocks (id, question, area, owner, budget_hours) and an "## Exit criteria" checklist; the template is in a new project`,
        stop_when: 'nobody knows the open questions yet: analyze the brief first (skill crew-brief-analysis)',
      });
    }
    const { items, errors } = parseResearch(text);
    if (errors.length) return fail('bad_discovery_doc', `${DISCOVERY_DOC}: ${errors.join('; ')}`, {
      cause_hint: 'every crew-research block needs id, question, area, owner and budget_hours; ids must be unique',
      retry: `fix ${DISCOVERY_DOC} and run crew discover plan again`,
      stop_when: 'the same error after two fixes: show the block to the human',
    });
    // #43: on a moved or renamed repo the old name answers label lists with nothing: create nothing on top of that.
    // #54: crew repairs the remote first; only a remote it could not repair still refuses.
    const remote = remoteCheck(root, deps, !deps.config);
    seen.repaired = remote.repaired;
    const identity = remote.identity;
    if (apply && identity?.stale) return staleRemoteFail(identity, 'creating research tasks');
    const phase = phaseOf(config);
    const call = deps.gh ?? gh;
    const lookup = deps.existing !== undefined ? { issues: deps.existing, error: null } : researchIssues(root, call);
    const row = (i) => ({ id: i.id, title: researchTitle(i), area: i.area, owner: i.owner, budget_hours: i.budget_hours });
    // What exists is unknown: no plan is shown as if nothing existed, and --apply creates nothing (below).
    if (lookup.error && !apply) {
      return noteStaleRemote(warn(`Research plan: ${items.length} question(s) in ${DISCOVERY_DOC}; which of them already have a task is unknown, GitHub could not be read (dry-run)`, {
        artifacts: { research: items.map((i) => ({ ...row(i), exists: null })), phase, lookup_error: lookup.error },
        next_actions: ['crew doctor (is gh signed in, is GitHub reachable?), then crew discover plan again'],
      }), identity);
    }
    const rows = lookup.error ? [] : researchPlan(items, lookup.issues);
    const todo = rows.filter((r) => r.state === 'new').map((r) => r.item);
    const view = rows.map(({ item, issue, state, changed }) => ({ ...row(item), exists: !!issue, ...(issue ? { ...(issue.number ? { number: issue.number } : {}), state, ...(changed ? { changed: true } : {}) } : {}) }));
    // A changed question is reported, with the task it has: updating that task or adding a follow-up id is a person's call.
    const changed = rows.filter((r) => r.changed).map(({ item, issue, state }) => ({ id: item.id, number: issue.number ?? null, state, existing_question: questionOf(issue), planned_question: item.question }));
    const followUp = (c) => `keep the ${c.id} block as it was and add a new block with a new id (for example ${c.id}-2) whose question mentions #${c.number}`;
    const notes = [
      ...changed.map((c) => `${c.id}: the question in ${DISCOVERY_DOC} ("${c.planned_question}") differs from its task #${c.number} (${c.existing_question === null ? 'whose Question section cannot be read' : `"${c.existing_question}"`}). Nothing was changed. ${c.state === 'open'
        ? `If the research has not started on the old wording, update #${c.number} yourself (its title and Question section); otherwise ${followUp(c)}`
        : `#${c.number} is closed (${c.state === 'answered' ? 'answered' : 'not planned'}) and stays as the record of the old question: ${followUp(c)}`}`),
      ...rows.filter((r) => r.state === 'deferred' && !r.changed).map((r) => `${r.item.id}: #${r.issue.number} is closed as not planned (deferred), so it is not created again; reopen #${r.issue.number} to resume it`),
    ];
    const changedNote = changed.length ? `, ${changed.length} with a changed question` : '';
    if (!apply) {
      return noteStaleRemote(ok(`Research plan: ${todo.length} to create, ${items.length - todo.length} already exist${changedNote} (dry-run)`, {
        status: changed.length ? 'warning' : 'success',
        artifacts: { research: view, phase, ...(changed.length ? { changed } : {}) },
        next_actions: [...(todo.length ? ['show it to the human; then crew discover plan --apply (captain)'] : notes.length ? [] : ['crew discover status']), ...notes],
      }), identity);
    }
    // who is captain and the handover rule: main's, never this checkout's (#44)
    const rule = captainRuleFor(root, config, deps);
    const refused = captainRuleProblem(rule);
    if (refused) return refused;
    const captainConfig = withCaptainRule(config, rule);
    const login = deps.login !== undefined ? deps.login : myLogin();
    const acting = deps.acting !== undefined ? deps.acting : deps.loadActing ? deps.loadActing(captainConfig) : deps.config ? null : loadActingCaptain(root, captainConfig);
    if (!hasCaptainPowers(login, captainConfig, acting)) {
      return captainRefusal(root, captainConfig, deps, { login, acting: acting ?? undefined, what: 'plan the research', reason: 'the team has one research plan: a second one creates duplicate research tasks', retry: 'members: take research tasks from crew task next', stop_when: 'immediately' });
    }
    if (lookup.error) {
      return fail('gh_failed', 'Could not read the existing research tasks from GitHub: no research task was created', {
        cause_hint: `${lookup.error} (without the list, every question would look new and get a duplicate task)`,
        retry: 'crew doctor (is gh signed in, is GitHub reachable?), then crew discover plan --apply',
        stop_when: 'it fails again after crew doctor: tell the human, and do not create the research tasks by hand',
      });
    }
    const created = [];
    for (const item of todo) {
      const labels = [RESEARCH_LABEL, 'status:ready', ...(config.areas?.[item.area] ? [`area:${item.area}`] : [])];
      const args = ['issue', 'create', '--title', researchTitle(item), '--label', labels.join(','), '--body-file', '-', ...(item.owner ? ['--assignee', item.owner] : [])];
      const r = call(args, { cwd: root, allowFail: true, input: researchBody(item, phase) });
      const number = Number(/\/issues\/(\d+)/.exec(r.stdout ?? '')?.[1]);
      if (r.code !== 0 || !number) {
        return fail('gh_failed', `Created ${created.length} of ${todo.length}, failed on ${item.id}`, { cause_hint: (r.stderr || r.stdout || '').split('\n')[0], retry: 'crew labels sync (crew:research may be missing), then crew discover plan --apply (created ones are skipped)', stop_when: 'it fails again after crew labels sync: run crew doctor and tell the human', artifacts: { created } });
      }
      created.push({ id: item.id, number });
    }
    const tell = phase === 'discovery'
      ? ['tell the team: research tasks are in the queue (crew task next); no product code until the plan', 'crew discover status — what is left before the PRD']
      : ['tell the team: follow-up research is in the queue (crew task next); the build goes on, only tasks that explicitly wait for it are held', 'crew discover status — open and answered research'];
    return ok(`Research tasks created: ${created.length}${changed.length ? `; ${changed.length} question(s) differ from their existing task (nothing was changed)` : ''}`, {
      status: changed.length ? 'warning' : 'success',
      artifacts: { created, ...(changed.length ? { changed } : {}) },
      next_actions: [...(created.length ? tell : ['crew discover status']), ...notes],
    });
  },
};

const status = {
  name: 'discover status',
  summary: 'Discovery: what is left before the plan (research, questions for humans, decisions, exit checklist, the reviewed PRD). Build: open, answered and deferred research',
  args: [],
  run(_ = {}, deps = {}) {
    const loaded = deps.config ? { config: deps.config, root: deps.root ?? '.', path: 'deps' } : loadConfig();
    const outside = requireProject(loaded);
    if (outside) return outside;
    const { config, root } = loaded;
    // #43: a stale remote name is said in every view, so possibly empty lists are not read as facts
    // #54: or repaired once and said
    const note = (r) => reportRemote(r, remoteCheck(root, deps, !deps.config));
    const s = deps.status ?? loadDiscoveryStatus(root);
    const phase = phaseOf(config);
    // #14: the captain's next step, and an advisory when spikes/ grows source code during discovery
    const lc = lifecycle({ config, status: s, spikes: deps.spikes ?? spikeFiles(root) });
    const advice = phase === 'discovery' ? [...(lc.drift ? [lc.drift] : []), lc.stay] : [];
    // GitHub could not be read: the state is unknown, in either phase. Never "done", never "nothing open".
    if (s.unknown) {
      return note(warn(`Phase ${phase}: the state is unknown: ${s.missing[0]}`, {
        artifacts: { phase, ...(phase === 'discovery' ? s : { unknown: true }), lifecycle: lc },
        next_actions: [LOOKUP_RETRY, ...(phase === 'discovery' ? [...s.missing.slice(1), ...advice] : [])],
      }));
    }
    const research = s.research ?? { open: [], answered: [], deferred: [], not_created: [] };
    // deferred is shown as deferred, with the reason from docs/decisions.md: it is not an answer
    const deferred = research.deferred.filter((d) => d.reason).map((d) => `deferred, not answered: ${researchRef(d)}: ${d.reason} (reopen the task to resume it)`);
    // closed as not planned with no reason: a blocker of the initial gate (it is in s.missing); in build it is only said
    const noReason = research.deferred.filter((d) => !d.reason).map((d) => `closed as not planned, no reason recorded: ${researchRef(d)} (a line "${DEFERRAL_LINE}" in ${DECISIONS_DOC} records one; reopen the task to resume it)`);
    // Build: the initial gate is behind. Research is ordinary tracked work here, and open research holds nothing by itself.
    if (phase !== 'discovery') {
      const next = [
        ...(research.not_created.length ? [`crew discover plan --apply (captain): ${research.not_created.join(', ')} in ${DISCOVERY_DOC} ${research.not_created.length > 1 ? 'have' : 'has'} no research task yet`] : []),
        ...(research.open.length ? [`research in progress: ${research.open.map(researchRef).join(', ')} (crew task next hands it out). The build goes on: only a task that explicitly waits for one of them is held`] : []),
      ];
      return note(ok(`Phase build: the initial discovery gate no longer applies. Research: ${research.open.length} open, ${research.answered.length} answered, ${research.deferred.length} deferred`, {
        artifacts: { phase, research, lifecycle: lc },
        next_actions: [...(next.length ? next : [`nothing to do: no research is open. A new question later: add a crew-research block to ${DISCOVERY_DOC}, then crew discover plan --apply; the project stays in build`]), ...deferred, ...noReason],
      }));
    }
    const head = `Phase ${phase}: research ${s.done.research}/${s.done.of} answered${deferred.length ? `, ${deferred.length} deferred` : ''}, ${s.done.decisions} decision(s) recorded`;
    if (s.ready) {
      return note(ok(`${head}. Discovery is done. Next: ${lc.next}`, {
        status: lc.drift ? 'warning' : 'success',
        artifacts: { phase, ...s, lifecycle: lc },
        next_actions: [lc.next, ...deferred, ...advice],
      }));
    }
    return note(warn(`${head}. Not done yet: ${s.missing.length} item(s). Next: ${lc.next}`, {
      artifacts: { phase, ...s, lifecycle: lc },
      next_actions: [...s.missing, ...deferred, ...advice],
    }));
  },
};

export default [plan, status];
