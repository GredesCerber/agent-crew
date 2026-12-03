// Captain handover: who may act as captain when the captain (or the captain's agent, out of usage) is away.
// The repo owner picks the rule in crew.config.json → captain_handover (crew up asks, crew captain policy changes it):
//   off       only the captain plans, decides on ideas and gets questions for a human (the default);
//   deputies  the captain may hand the role to one of the listed deputies for a while;
//   team      the captain may hand it to anyone with write access.
//   fallback_hours > 0: if the captain shows no activity for that long, the first deputy acts automatically.
// Handovers are comments with markers in one issue labelled crew:captain; only the captain's own comments count.
// Pure helpers, no network.
import { parseMarkers } from './issues.js';
import { fail } from './output.js';
import { LOGIN_RE } from './prd.js';

export const CAPTAIN_LABEL = 'crew:captain';
export const CAPTAIN_TITLE = 'crew captain: handover log';
export const HANDOVER_MODES = ['off', 'deputies', 'team'];
const lc = (s) => String(s ?? '').toLowerCase();

/** The rule with defaults filled in (a project without the key: off). */
export function handoverPolicy(config = {}) {
  const h = config.captain_handover ?? {};
  const mode = HANDOVER_MODES.includes(h.mode) ? h.mode : 'off';
  const deputies = [...new Set((Array.isArray(h.deputies) ? h.deputies : []).map((d) => String(d).replace(/^@/, '')).filter(Boolean))];
  const hours = Number(h.fallback_hours);
  return { mode, deputies, fallback_hours: mode !== 'off' && Number.isFinite(hours) && hours > 0 ? hours : 0 };
}

/** The rule in plain words, for the repo owner (crew up) and anyone running crew captain. */
export function explainPolicy(config = {}) {
  const p = handoverPolicy(config);
  const cap = config.captain ? `@${config.captain}` : 'the captain';
  const lines = [`Captain: ${cap}. Only the captain plans (kickoff), accepts or rejects ideas, and gets questions that need a human.`];
  if (p.mode === 'off') lines.push('Handover: off. Nobody else can act as captain; if the captain is away, those things wait.');
  if (p.mode === 'deputies') lines.push(`Handover: to deputies only (${p.deputies.length ? p.deputies.map((d) => `@${d}`).join(', ') : 'none listed yet'}). The captain runs "crew captain handoff @login --hours N"; it ends by itself or with "crew captain back".`);
  if (p.mode === 'team') lines.push('Handover: to anyone with write access. The captain runs "crew captain handoff @login --hours N"; it ends by itself or with "crew captain back".');
  if (p.fallback_hours) lines.push(`Automatic: if the captain shows no activity for ${p.fallback_hours} h, ${p.deputies[0] ? `@${p.deputies[0]}` : 'the first deputy'} acts as captain until the captain is back.`);
  lines.push('Change it (the captain or a repo admin): crew captain policy --mode off|deputies|team [--deputies a,b] [--fallback_hours N] --apply; change the captain: crew captain set @login --apply. Each makes a branch for a PR that a human merges (crew.config.json is protected).');
  return lines;
}

/** May the captain hand the role to login under this rule? -> null or the reason it may not. */
export function handoffProblem(login, config = {}, { members = [] } = {}) {
  const p = handoverPolicy(config);
  const who = lc(String(login ?? '').replace(/^@/, ''));
  if (!who) return 'whom to hand over to: crew captain handoff @login';
  if (who === lc(config.captain)) return 'that is the captain already';
  if (p.mode === 'off') return 'handover is off in crew.config.json (captain_handover.mode)';
  if (p.mode === 'deputies' && !p.deputies.some((d) => lc(d) === who)) return `@${who} is not a deputy (${p.deputies.join(', ') || 'none listed'})`;
  if (p.mode === 'team' && members.length && !members.some((m) => lc(m) === who)) return `@${who} has no write access to this repo`;
  return null;
}

export const handoffMarker = ({ to, until }) => `<!-- crew:handoff to=${to} until=${until} -->`;
export const handbackMarker = () => '<!-- crew:handback -->';

/**
 * Who acts as captain now (pure). comments: comments of the crew:captain issue; captainActiveAt: the captain's last
 * activity (ISO) or null when unknown. -> { login, why: 'captain'|'handoff'|'fallback', until? }
 * Only the captain's own handoff/handback comments count, and a handoff to someone the rule does not allow is ignored.
 */
export function actingCaptain({ config = {}, comments = [], captainActiveAt = null, members = [], now = Date.now() } = {}) {
  const captain = config.captain ?? null;
  const p = handoverPolicy(config);
  if (!captain || p.mode === 'off') return { login: captain, why: 'captain' };
  const own = comments.filter((c) => lc(c.author?.login) === lc(captain));
  const last = parseMarkers(own).filter((m) => m.kind === 'handoff' || m.kind === 'handback').pop();
  if (last?.kind === 'handoff') {
    const until = Date.parse(last.until ?? '');
    if (Number.isFinite(until) && until > now && !handoffProblem(last.to, config, { members })) {
      return { login: last.to, why: 'handoff', until: new Date(until).toISOString() };
    }
  }
  const quiet = captainActiveAt ? now - Date.parse(captainActiveAt) : NaN;
  if (p.fallback_hours && p.deputies[0] && Number.isFinite(quiet) && quiet > p.fallback_hours * 3_600_000) {
    return { login: p.deputies[0], why: 'fallback' };
  }
  return { login: captain, why: 'captain' };
}

/** Hours of captain silence after which the views warn, when the handover rule sets no fallback_hours (#46). */
export const CAPTAIN_QUIET_HOURS = 48;

const loginOf = (x) => x?.login ?? x?.user?.login ?? x?.author?.login ?? x?.actor?.login ?? null;
const timeOf = (x) => x?.at ?? x?.updated_at ?? x?.created_at ?? x?.submittedAt ?? x?.createdAt ?? x?.commit?.author?.date ?? null;

/**
 * The captain's last activity in this repo (pure): the newest time among
 *   commits   the captain's commits on the default branch (ISO strings, already fetched by author, or objects);
 *   comments  issue/PR comments ({ login, at } or the REST / gh shapes);
 *   prs       pull requests (gh shape): opened by the captain, merged by the captain, the captain's comments and reviews;
 *   events    repo events ({ login, at } or the REST shape): pushes to any branch, PRs, reviews, comments.
 * -> ISO string, or null when nothing of the captain's is known (never a guess). The automatic fallback and the views
 * use this one function, so they agree.
 */
export function captainLastActive(login, { commits = [], comments = [], prs = [], events = [] } = {}) {
  const me = lc(String(login ?? '').replace(/^@/, ''));
  if (!me) return null;
  const times = [];
  const add = (who, at) => { if (lc(who) === me && Number.isFinite(Date.parse(at ?? ''))) times.push(Date.parse(at)); };
  for (const c of commits ?? []) typeof c === 'string' ? add(me, c) : add(loginOf(c) ?? me, timeOf(c));
  for (const c of [...(comments ?? []), ...(events ?? [])]) add(loginOf(c), timeOf(c));
  for (const p of prs ?? []) {
    add(p.author?.login, p.createdAt);
    add(p.mergedBy?.login, p.mergedAt);
    for (const c of [...(p.comments ?? []), ...(p.reviews ?? []), ...(p.latestReviews ?? [])]) add(loginOf(c), timeOf(c));
  }
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
}

/**
 * How long the captain has been quiet, and whether captain-only steps wait for them (pure).
 * activeAt: captainLastActive's answer (null: nothing found; undefined: not looked up -> null result).
 * threshold: the rule's fallback_hours when set, else CAPTAIN_QUIET_HOURS. waiting: quiet past the threshold while
 * nobody else acts as captain (handover off, or no handoff and the fallback has not fired). Unknown activity never warns.
 * -> null | { captain, at, hours, threshold, waiting }
 */
export function captainSilence({ config = {}, activeAt, acting = null, now = Date.now() } = {}) {
  if (!config.captain || activeAt === undefined) return null;
  const t = Date.parse(activeAt ?? '');
  const hours = Number.isFinite(t) ? Math.max(0, (now - t) / 3_600_000) : null;
  const threshold = handoverPolicy(config).fallback_hours || CAPTAIN_QUIET_HOURS;
  const someoneElse = !!acting?.login && acting.why !== 'captain' && lc(acting.login) !== lc(config.captain);
  return { captain: config.captain, at: Number.isFinite(t) ? new Date(t).toISOString() : null, hours, threshold, waiting: hours !== null && hours > threshold && !someoneElse };
}

/** "last active N h ago" | "no activity found", for the views. */
export function activityText(s) {
  if (!s || s.hours === null) return 'no activity found';
  return s.hours < 1 ? 'last active less than 1 h ago' : `last active ${Math.floor(s.hours)} h ago`;
}

/** The one-line warning when captain-only steps wait for a silent captain, with the way out; null otherwise. */
export function silenceWarning(s) {
  if (!s?.waiting) return null;
  return `@${s.captain} has shown no activity for ${Math.floor(s.hours)} h (over ${s.threshold} h) and nobody else acts as captain: kickoff, plan approval, ideas and handover wait for them. Way out: crew captain shows the rule; the captain can allow a handover (crew captain policy); a repo admin can change captain in crew.config.json through a PR (crew captain set @login --apply)`;
}

/**
 * Is login an admin of the repo (GitHub permission "admin")? One read-only call through gh (injected). Only a lookup
 * that succeeds and says admin counts: a failed, thrown or odd answer is "not an admin", never "admin" (#45).
 */
export function isRepoAdmin(gh, login) {
  if (!login || !LOGIN_RE.test(String(login))) return false;
  try {
    const r = gh(['api', `repos/{owner}/{repo}/collaborators/${login}/permission`, '--jq', '.permission'], { allowFail: true });
    return r?.code === 0 && String(r.stdout ?? '').trim() === 'admin';
  } catch {
    return false;
  }
}

/** Who acts as captain now and why, in words (for errors). acting: actingCaptain's answer, or null when not looked up. */
export function actingText(acting, config = {}) {
  const cap = config.captain;
  const p = handoverPolicy(config);
  if (!cap) return 'nobody: there is no captain in crew.config.json';
  if (!acting) return p.mode === 'off' ? `@${cap}, the captain (handover is off)` : 'not looked up';
  if (acting.why === 'handoff') return `@${acting.login}, handed over by the captain until ${acting.until}`;
  if (acting.why === 'fallback') return `@${acting.login}, automatic fallback: the captain has been quiet for over ${p.fallback_hours} h`;
  return `@${acting.login ?? cap}, the captain (${p.mode === 'off' ? 'handover is off' : 'no handover in force'})`;
}

/**
 * With which powers login approves now (#47), pure: read at this moment, so it can change (a handoff ends, the
 * captain is back after a fallback). acting: actingCaptain's answer or null.
 * -> { powers: 'captain'|'handoff'|'fallback'|'admin'|null, text }
 */
export function approverPowers(login, config = {}, acting = null) {
  const who = String(login ?? '').replace(/^@/, '');
  if (!who) return { powers: null, text: '' };
  if (!config.captain) return { powers: 'admin', text: `@${who}, a repo admin (the project has no captain)` };
  if (lc(who) === lc(config.captain)) return { powers: 'captain', text: `@${who}, the captain` };
  if (acting?.login && lc(acting.login) === lc(who)) {
    if (acting.why === 'handoff') return { powers: 'handoff', text: `@${who}, acting captain by handoff until ${acting.until ?? '?'}` };
    const h = handoverPolicy(config).fallback_hours;
    if (acting.why === 'fallback') return { powers: 'fallback', text: `@${who}, acting captain by automatic fallback (the captain @${config.captain} has been quiet ${h ? `for over ${h} h` : 'past the fallback limit'})` };
  }
  return { powers: null, text: `@${who}, without captain powers now` };
}

/**
 * The one not_captain error (#45): what was refused and, so the person can act, the configured captain, who acts now
 * and why, the captain's last activity, and the next commands (crew captain; the admin route, crew captain set).
 * allowed: who may do it, in words. activeAt: ISO, null (nothing found) or undefined (not looked up). admin: the
 * caller is a repo admin. reason / retry / stop_when: the command's own words, kept as they were.
 */
export function notCaptainFail({ config = {}, login = null, acting = null, activeAt, admin = false, what, allowed, reason = '', retry = '', stop_when = 'immediately: tell the human', artifacts = {}, now = Date.now() } = {}) {
  const cap = config.captain ?? null;
  const who = allowed ?? (cap ? `the captain @${cap} (or whoever acts as captain now)` : 'the captain');
  const last = activeAt === undefined ? 'last activity not looked up' : activityText(captainSilence({ config: { captain: cap }, activeAt, now }));
  const facts = [
    `Captain: ${cap ? `@${cap}` : 'none in crew.config.json on main'}.`,
    `Acting now: ${actingText(acting, config)}.`,
    ...(cap ? [`@${cap}${activeAt === null || activeAt === undefined ? ': ' : ' '}${last}.`] : []),
  ].join(' ');
  const see = 'crew captain: who is captain, who acts as captain now, and the handover rule';
  const route = admin
    ? 'you are a repo admin: crew captain set @login --apply changes the captain (a branch and a PR that a human merges)'
    : 'a repo admin can change the captain: crew captain set @login --apply (a branch and a PR that a human merges)';
  return fail('not_captain', `Only ${who} can ${what}${login ? `, and you are @${String(login).replace(/^@/, '')}` : ''}`, {
    cause_hint: `${reason ? `${reason.replace(/[.\s]*$/, '')}. ` : ''}${facts}`,
    retry: `crew captain (who acts now)${retry ? `; ${retry}` : ''}`,
    stop_when,
    next_actions: [see, ...(retry ? [retry] : []), route],
    artifacts: { captain: cap, acting, last_active: activeAt ?? null, you: login ?? null, repo_admin: !!admin, ...artifacts },
  });
}

/** Captain powers: the captain always, plus whoever acts as captain now. A team without a captain: anyone. */
export function hasCaptainPowers(login, config = {}, acting = null) {
  if (!config.captain) return true;
  const me = lc(login);
  return !!me && (me === lc(config.captain) || (!!acting?.login && me === lc(acting.login)));
}
