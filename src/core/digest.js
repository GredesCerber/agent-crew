// Team digest without an LLM: what waits for a human, stale leases, PRs, idle members. `crew digest` prints it;
// the sweep job posts it to one pinned issue every 15 minutes, so no agent session has to poll the repo.
import { reviewWithoutPr } from './stale-review.js';
import { labelValue, ownerState, holderText, decidePromotions, cancelledText } from './issues.js';
import { prQueue, OPEN_PRS_LIMIT, unlabeledText } from './queue.js';
import { questionMeta, HUMAN_LABEL, QUESTION_LABEL } from './questions.js';
import { IDEA_LABEL, ideaMeta } from './ideas.js';
import { RESEARCH_LABEL, budgetOf, phaseOf } from './discovery.js';
import { parseMarkers } from './issues.js';
import { captainSilence, silenceWarning, activityText } from './captain.js';

export const DIGEST_LABEL = 'crew:digest';
export const DIGEST_TITLE = 'crew digest: team status';
export const DIGEST_MARKER = '<!-- crew:digest -->';

const minsSince = (now, iso) => Math.max(0, Math.round((now - Date.parse(iso ?? '')) / 60000)) || 0;
const names = (xs) => (xs ?? []).map((x) => x.name);

/**
 * -> { sections: [{ key, title, lines }], counts } (pure, no network).
 * waiting, states: the status:waiting tasks and how every issue ended (loadDependencies in core/issues.js).
 */
export function digestModel({ issues = [], prs = [], prs_error = null, questions = [], ideas = [], team = null, claimComments = {}, lastCommits = {}, acting = null, captainActiveAt, collaborators = [], config = {}, lifecycle = null, pastGates = null, waiting = [], states = [], merged = [], now = Date.now() } = {}) {
  const lease = config.lease_minutes ?? 45;
  const reviewWait = config.review?.fallback_minutes ?? 30;
  const st = (i) => labelValue(i, 'status');
  const who = (i) => (i.assignees ?? []).map((a) => `@${a.login}`).join(' ') || 'no owner';
  const tasks = issues.filter((i) => !names(i.labels).some((n) => ['epic', QUESTION_LABEL, DIGEST_LABEL, IDEA_LABEL].includes(n)));
  const ready = tasks.filter((i) => st(i) === 'ready');
  const claimed = tasks.filter((i) => st(i) === 'claimed');

  // #46: the captain's last activity (captainActiveAt: ISO, null = none found, undefined = not looked up), and one
  // line here when captain-only steps wait for a silent captain with nobody else able to act
  const silence = captainSilence({ config, activeAt: captainActiveAt, acting, now });
  const silent = silenceWarning(silence);
  const human = [...(silent ? [silent] : []), ...questions.filter((q) => names(q.labels).includes(HUMAN_LABEL))
    .map((q) => `#${q.number} ${q.title} (asked by ${questionMeta(q)?.from ?? 'an agent'})`)];
  const blocked = tasks.filter((i) => ['blocked', 'needs-spec'].includes(st(i))).map((i) => `#${i.number} ${i.title} (${st(i)}, ${who(i)})`);
  // #34: the same decision as crew task promote. A waiting task whose dependency was closed as "not planned" is never
  // promoted, and only a human can re-plan it, so it is listed here instead of waiting silently.
  const waitingOf = new Map(waiting.map((i) => [i.number, i]));
  const cancelledDeps = decidePromotions(waiting, new Map(states.map((i) => [i.number, i]))).cancelled.map((c) =>
    `#${c.number} ${waitingOf.get(c.number).title} (waiting, ${who(waitingOf.get(c.number))}): depends on ${cancelledText(c)}, so it is not promoted; re-plan it, or drop the dependency and move it to ready by hand (crew task status ${c.number} ready)`);
  // Same rule as the sweep: the owner's last crew marker, not the issue's updatedAt (any bystander comment bumps that).
  // A commit on the task branch counts too (lastCommits: issue number -> ISO), so the board never calls a lease stale
  // that the sweep and the task drawer still see as alive.
  const quiet = (i) => {
    const commit = lastCommits[i.number] ?? null;
    const c = claimComments[i.number];
    const s = c ? ownerState(c, { now, leaseMinutes: lease, lastCommitAt: commit }) : null;
    const times = [s ? s.lastActivityAt ?? i.updatedAt : i.updatedAt, commit].map((t) => Date.parse(t ?? '')).filter(Number.isFinite);
    const min = times.length ? Math.max(0, Math.round((now - Math.max(...times)) / 60000)) : 0;
    return { stale: s ? s.stale : min > lease, min };
  };
  const stale = claimed.filter((i) => quiet(i).stale)
    .map((i) => `#${i.number} ${i.title} (${holderText(i, claimComments[i.number])}, quiet ${quiet(i).min} min, lease ${lease})`);
  const prLines = prQueue(prs, { me: 'crew-digest', login: null, reviewers: [], config, now }).map((x) => (
    x.kind === 'fix' ? `#${x.number} ${x.title}: waits for its author (${x.reason})`
      : x.kind === 'merge' ? `#${x.number} ${x.title}: ready to merge${x.human ? ' (risk:high in solo: a person reads and merges it)' : ''}`
        : x.kind === 'checks' ? `#${x.number} ${x.title}: ${x.need === 0 ? 'no review needed' : 'approved'}, waiting for checks`
          : `#${x.number} ${x.title}: waits for review ${x.age} min${x.age > reviewWait ? ' (slow)' : ''}`) + unlabeledText(x));
  const unanswered = questions.filter((q) => !names(q.labels).includes(HUMAN_LABEL))
    .map((q) => `#${q.number} ${q.title} (to ${who(q)}, ${minsSince(now, q.createdAt ?? q.updatedAt)} min)`);
  // Research taken longer ago than its budget ([Nh] in the title): one research task must not eat the whole discovery.
  const overBudget = claimed.filter((i) => names(i.labels).includes(RESEARCH_LABEL) && budgetOf(i.title)).flatMap((i) => {
    const claims = parseMarkers(claimComments[i.number] ?? []).filter((m) => m.kind === 'claim');
    const since = claims.length ? claims[claims.length - 1].at ?? claims[claims.length - 1].createdAt : i.updatedAt;
    const hours = minsSince(now, since) / 60;
    return hours > budgetOf(i.title) ? [`#${i.number} ${i.title} (${who(i)}, ${hours.toFixed(1)} h of ${budgetOf(i.title)} h)`] : [];
  });
  const ideaLines = ideas.map((i) => { const m = ideaMeta(i); return `#${i.number} ${i.title}${m?.who ? ` (from @${m.who})` : ''}, ${minsSince(now, i.createdAt)} min`; });
  // People with write access who are not in the crew-team block yet (added in GitHub settings): the captain gives them an
  // area; meanwhile their agents take free tasks from anyone.
  const inTeam = new Set((team?.members ?? []).map((m) => m.login.toLowerCase()));
  const newcomers = team ? collaborators.filter((l) => !inTeam.has(String(l).toLowerCase()) && !/\[bot\]$/.test(l))
    .map((l) => `@${l}: has access but no area in docs/prd.md (crew-team); until then their agent takes free tasks`) : [];
  const idle = [];
  for (const m of team?.members ?? []) {
    const lc = m.login.toLowerCase();
    const mine = (i) => (i.assignees ?? []).some((a) => a.login.toLowerCase() === lc);
    if (claimed.some(mine)) continue;
    // a member whose PR is open (in review or waiting for their fixes) is not idle
    if (prs.some((p) => !p.isDraft && String(p.author?.login ?? '').toLowerCase() === lc)) continue;
    const waiting = ready.filter(mine).length;
    idle.push(`@${m.login}: nothing in progress, ${waiting ? `${waiting} ready task(s) assigned` : 'no ready tasks assigned'}`);
  }

  // #11: merges that went past the gates (from pastGates() in core/flow), shown only when there are some
  const by = (p) => (p.mergedBy ? `, merged by @${p.mergedBy}` : '');
  const gateLines = pastGates ? [
    ...pastGates.red_at_merge.map((p) => `#${p.number} red at merge (${(p.contexts ?? []).join(', ')})${by(p)}`),
    ...pastGates.pending_at_merge.map((p) => `#${p.number} still running or missing at merge (${[...(p.late ?? []), ...(p.missing ?? [])].join(', ')})${by(p)}`),
    ...pastGates.outside_crew.map((p) => `#${p.number} not opened by crew pr open${by(p)}`),
  ] : [];
  // #96: open review tasks no open PR links to; a failed or cut PR read says nothing (the list would be wrong, not empty)
  const reviewLines = prs_error || prs.length >= OPEN_PRS_LIMIT ? [] : reviewWithoutPr(issues, prs, merged).map((x) => x.line);
  const sections = [
    ...(gateLines.length ? [{ key: 'gates', title: 'Merged past the gates', lines: gateLines }] : []),
    { key: 'human', title: 'Needs a human', lines: [...human, ...blocked, ...cancelledDeps] },
    { key: 'stale', title: 'Stale leases', lines: stale },
    ...(reviewLines.length ? [{ key: 'review', title: 'In review without an open PR', lines: reviewLines }] : []),
    // #69: a list that could not be read is said, not shown as "none"
    { key: 'prs', title: 'Pull requests', lines: prs_error ? [`could not be read (${prs_error}): reviews and merges that wait are unknown, not none`] : prLines },
    { key: 'ideas', title: 'Ideas waiting for the captain', lines: ideaLines },
    { key: 'questions', title: 'Open questions between agents', lines: unanswered },
    { key: 'idle', title: 'Idle members', lines: idle },
    { key: 'newcomers', title: 'Joined without an area', lines: newcomers },
    { key: 'research', title: 'Research over budget', lines: overBudget },
  ];
  // who decides right now (the captain, or a deputy during a handover / automatic fallback)
  // unverified: main's crew.config.json could not be read, so this is the local rule (#44)
  const captain = config.captain ? { captain: config.captain, acting: acting?.login && acting.why !== 'captain' ? acting : null, ...(silence ? { activity: activityText(silence), last_active: silence.at } : {}), ...(config.captain_unverified ? { unverified: true } : {}) } : null;
  return {
    captain,
    phase: phaseOf(config),
    lifecycle: lifecycle ?? null,
    sections,
    ...(prs_error ? { prs_unread: prs_error } : {}),
    counts: { ready: ready.length, claimed: claimed.length, human: human.length + blocked.length + cancelledDeps.length, stale: stale.length, stale_review: reviewLines.length, prs: prLines.length, questions: unanswered.length, ideas: ideaLines.length, idle: idle.length, newcomers: newcomers.length },
  };
}

/** Markdown for the pinned issue (and the terminal). */
export function renderDigest(model, { now = Date.now() } = {}) {
  const c = model.counts;
  const stamp = new Date(now).toISOString().replace('T', ' ').slice(0, 16);
  const out = [DIGEST_MARKER, `_Updated ${stamp} UTC by \`crew digest\` (no LLM). Edits here are overwritten._`, '',
    `**${c.ready}** ready · **${c.claimed}** in progress · **${c.human}** need a human · **${c.stale}** stale · ${model.prs_unread ? 'PRs: could not be read' : `**${c.prs}** PRs waiting`}`, ''];
  // The issue is rewritten every 15 minutes: break @mentions (ours and any in titles) so nobody gets pinged each time.
  const quiet = (l) => l.replace(/@(?=[\w-])/g, '@​');
  if (model.phase === 'discovery') {
    const lc = model.lifecycle;
    out.push(`**Phase:** discovery: research and decisions, no product code until the plan. Next: ${lc?.next ?? '`crew discover status`'}${lc?.blocker ? `. Blocked by: ${lc.blocker}` : ''}`, '');
    if (lc?.drift) out.push(`**Possible workflow drift:** ${lc.drift.replace(/^possible workflow drift: /, '')}`, '');
  }
  const cap = model.captain;
  const unverified = cap?.unverified ? ' _(unverified: from a local crew.config.json, origin/main could not be read)_' : '';
  const active = cap?.activity ? `, ${cap.activity}` : '';
  if (cap) out.push(quiet(cap.acting ? `**Captain:** @${cap.captain}${active}; **acting now:** @${cap.acting.login} (${cap.acting.why === 'handoff' ? `handed over until ${cap.acting.until}` : 'the captain has been quiet, automatic fallback'})${unverified}` : `**Captain:** @${cap.captain}${active}${unverified}`), '');
  for (const s of model.sections) out.push(`### ${s.title}`, ...(s.lines.length ? s.lines.map((l) => `- ${quiet(l)}`) : ['- none']), '');
  return out.join('\n');
}
