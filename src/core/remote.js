// A moved or renamed repo (#43). After a transfer or rename, a clone whose origin still names the old owner/name keeps
// working for git and most gh calls (GitHub redirects them), but a label query on the old name comes back empty. crew
// would then report "no research tasks" or "no approval" as facts and offer to create duplicates.
// The identity { remote, canonical, url, stale, fix } is resolved once per process by repoIdentity() in exec.js; the
// pure helpers here use it: label/search lists go to the canonical name, views say the remote is stale, writes refuse.
import { fail } from './output.js';

/** Same repo? GitHub owner and repo names are case-insensitive. */
export const sameRepo = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

/**
 * The command that points origin at the canonical name, in the URL form the remote already uses (https or ssh, with
 * or without .git): only the trailing owner/name changes.
 */
export function setUrlFix(url, canonical) {
  return `git remote set-url origin ${canonicalUrl(url, canonical) ?? `https://github.com/${canonical}.git`}`;
}

/**
 * The URL with its trailing owner/name replaced by canonical, in the same form (https or ssh, with or without .git),
 * or null when the form is not recognized (then crew does not guess a URL to write).
 */
export function canonicalUrl(url, canonical) {
  const s = String(url ?? '').trim();
  // git@github.com:old/name.git, https://github.com/old/name, a proxy …/git/old/name: the last two parts are the repo
  const re = /(^|[/:])[\w.-]+\/[\w.-]+?(\.git)?\/?$/;
  if (!s || !/[/:]/.test(s) || !re.test(s) || !/^[\w.-]+\/[\w.-]+$/.test(String(canonical ?? ''))) return null;
  return s.replace(re, (_, sep, git) => `${sep}${canonical}${git ?? ''}`);
}

/** The one line a command says after crew repaired the remote (#54). */
export const remoteRepairedLine = (repaired) =>
  `crew repaired the git remote: origin named ${repaired.from}, now names ${repaired.to} (GitHub moved or renamed the repo)${repaired.push_failed ? `; its push URL still names ${repaired.from}: ${repaired.push_failed}` : ''}`;

/** A result carrying the repair of the remote (one line and remote_repaired); unchanged when nothing was repaired. */
export function withRemoteRepair(result, repaired) {
  if (!repaired || !result) return result;
  return {
    ...result,
    next_actions: [remoteRepairedLine(repaired), ...(result.next_actions ?? [])],
    artifacts: { ...(result.artifacts ?? {}), remote_repaired: { from: repaired.from, to: repaired.to, url: repaired.url, ...(repaired.push_url ? { push_url: repaired.push_url } : {}) } },
  };
}

/** A view's result after the remote check: the repair said, or the stale-remote note when crew could not repair it. */
export const reportRemote = (result, check) => withRemoteRepair(noteStaleRemote(result, check?.identity), check?.repaired);

/** The identity from what git and GitHub said. canonical: null when GitHub could not tell; then nothing is stale. */
export function identityOf({ remote = null, url = null, canonical = null, ghRepoEnv = false } = {}) {
  const stale = !!(remote && canonical && !sameRepo(remote, canonical));
  const fix = !stale ? null : ghRepoEnv ? `set GH_REPO=${canonical} (it names ${remote})` : setUrlFix(url, canonical);
  return { remote, canonical, url, stale, fix };
}

/** gh list queries crew makes by label or search: these are the ones an old name answers with an empty list. */
const LISTS = new Set(['issue list', 'pr list']);

/** Does this gh call need the identity: a list query with no repo of its own (other calls never pay for the lookup)? */
export const wantsCanonical = (args = []) => LISTS.has(`${args[0]} ${args[1]}`) && !args.some((a) => a === '-R' || a === '--repo' || /^--repo=/.test(a));

/** gh args addressed to the canonical repo while the remote name is stale; any other call is returned unchanged. */
export const scopeToCanonical = (args = [], identity) => (identity?.stale && wantsCanonical(args) ? [...args, '-R', identity.canonical] : args);

/** One line for read-only views, or null when the remote is fine (or cannot be checked). */
export function staleRemoteNote(identity) {
  if (!identity?.stale) return null;
  return `the git remote names ${identity.remote}, but GitHub now calls this repo ${identity.canonical} (moved or renamed): label lists on the old name come back empty, so crew reads them from ${identity.canonical}; fix the remote: ${identity.fix}`;
}

/** A read-only result with the stale-remote note in front (a warning, never a plain success); unchanged otherwise. */
export function noteStaleRemote(result, identity) {
  const note = staleRemoteNote(identity);
  if (!note || !result) return result;
  return {
    ...result,
    status: result.status === 'success' ? 'warning' : result.status,
    summary: `${result.summary} (stale git remote: ${identity.remote} is now ${identity.canonical})`,
    next_actions: [note, ...(result.next_actions ?? [])],
    artifacts: { ...(result.artifacts ?? {}), stale_remote: { remote: identity.remote, canonical: identity.canonical, fix: identity.fix } },
  };
}

/** The refusal of a state-changing command while the remote name is stale, or null when it may go on. */
export function staleRemoteFail(identity, what) {
  if (!identity?.stale) return null;
  return fail('stale_remote', `The git remote still names ${identity.remote}, but GitHub now calls this repo ${identity.canonical}: ${what} refused`, {
    cause_hint: 'the repo was transferred or renamed; GitHub redirects git and most gh calls, but label queries on the old name come back empty, so this command could create duplicates or miss an approval',
    retry: identity.fix,
    stop_when: `the remote already names ${identity.canonical} and this repeats: run crew doctor and tell the human`,
    artifacts: { remote: identity.remote, canonical: identity.canonical },
  });
}
