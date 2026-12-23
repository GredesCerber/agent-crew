// Merged PRs, kept between runs (#64). crew status and crew digest read the newest merged PRs with their checks and
// comments on every run: one gh call of 15 s in a project with 250 PRs, for data that no longer changes. Here the
// details of a PR are fetched once and kept in .crew/ (gitignored, shared by the project's worktrees); later runs ask
// GitHub only which PRs are merged (a small list) and fetch the details of the new ones.
// Only the views use it. The gates (crew-guard, crew pr review) keep reading live data.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ghJson, repoIdentity, restMode, warm } from './exec.js';
import { metricsRoot } from './metrics.js';

/** Local state: what was fetched, for which repo and with which fields. */
export const MERGED_CACHE = join('.crew', 'merged-prs.json');
/**
 * A PR fetched sooner than this after its merge is fetched again: its checks may still be finishing, and crew reports
 * a merge while a check was running differently from a merge past a red one (#11).
 */
export const MERGED_SETTLE_MS = 2 * 3_600_000;
/** More PRs to fetch than this: one full list is cheaper than a call for each. */
export const MERGED_REFETCH_MAX = 10;

const listArgs = (fields, limit) => ['pr', 'list', '--state', 'merged', '--limit', String(limit), '--json', fields];
/** The newest merged PRs with every field: what crew asked on each run before. */
export const mergedFullArgs = (fields, limit = 100) => listArgs(fields, limit);
/** Which PRs are merged, and when: the small list each run asks. */
export const mergedLightArgs = (limit = 100) => listArgs('number,mergedAt', limit);
/** One PR with every field, in the shape of a list item. */
export const mergedViewArgs = (number, fields) => ['pr', 'view', String(number), '--json', fields];

/** The kept PRs by number, or null when the file is missing, damaged, or about another repo or other fields. */
function readKept(file, { repo, fields }) {
  try {
    const kept = JSON.parse(readFileSync(file, 'utf8'));
    if (!kept || kept.v !== 1 || kept.repo !== repo || kept.fields !== fields || !Array.isArray(kept.prs)) return null;
    const byNumber = new Map();
    for (const e of kept.prs) {
      if (!e || !Number.isInteger(e.number) || !Number.isFinite(e.fetchedAt) || !e.pr || typeof e.pr !== 'object' || e.pr.number !== e.number) return null;
      byNumber.set(e.number, e);
    }
    return byNumber;
  } catch {
    return null;
  }
}

/** Written whole and renamed into place, so a reader never sees half a file. A folder that cannot be written: no file. */
function writeKept(file, { repo, fields }, entries) {
  const part = `${file}.${process.pid}.part`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(part, JSON.stringify({ v: 1, repo, fields, prs: entries }));
    renameSync(part, file);
  } catch {
    try { rmSync(part, { force: true }); } catch { /* nothing to clean */ }
  }
}

/** Has this PR's state at the merge settled by the time it was fetched? */
const settled = (entry, mergedAt) => {
  const merged = Date.parse(mergedAt ?? entry.pr.mergedAt ?? '');
  return Number.isFinite(merged) && entry.fetchedAt - merged >= MERGED_SETTLE_MS;
};

/**
 * The newest merged PRs with `fields`, in the order of gh pr list. → the list, or null when GitHub could not be
 * read (a failed lookup is never an empty list and never yesterday's list).
 *
 * alongside: other read-only calls ([{ cmd, args, cwd }]) the caller makes next; they are fetched at the same time as
 * the PR details, so the caller's next run() of each finds its answer ready.
 * Tests pass json (args → parsed JSON or null), warmUp, file, repo and rest.
 */
export function loadMerged({
  root, fields, limit = 100, now = Date.now(), alongside = [],
  json = (args) => ghJson(args, { cwd: root, allowFail: true }),
  warmUp = warm,
  rest = restMode(),
  file = join(metricsRoot(root), MERGED_CACHE),
  repo,
} = {}) {
  const call = (args) => ({ cmd: 'gh', args, cwd: root });
  const ask = (args) => { try { return json(args); } catch { return null; } };
  const full = () => {
    const list = ask(mergedFullArgs(fields, limit));
    return Array.isArray(list) ? list : null;
  };
  if (repo === undefined) {
    const id = repoIdentity(root);
    repo = id.canonical ?? id.remote ?? null;
  }
  // Over REST (cloud sessions) crew builds these answers itself, about 400 requests for 100 PRs, so there it matters
  // most that a PR is read once (#258). They are kept apart from what gh answers: the two differ in small ways.
  const key = { repo, fields: rest ? `rest:${fields}` : fields };
  // checksUnread (ghrest.js): GitHub did not answer about the checks; shown now, asked again next time, never kept
  const write = (entries) => writeKept(file, key, entries.filter((e) => !e.pr.checksUnread));
  const keep = (list) => write(list.map((pr) => ({ number: pr.number, fetchedAt: now, pr })));
  const fullAndKeep = (also = []) => {
    if (also.length) warmUp([call(mergedFullArgs(fields, limit)), ...also]);
    const list = full();
    if (list) keep(list);
    return list;
  };

  const kept = readKept(file, key);
  if (!kept) return fullAndKeep(alongside);

  const light = ask(mergedLightArgs(limit));
  if (!Array.isArray(light) || light.some((l) => !Number.isInteger(l?.number))) return null;
  const need = light.filter((l) => !kept.has(l.number) || !settled(kept.get(l.number), l.mergedAt)).map((l) => l.number);
  if (need.length > MERGED_REFETCH_MAX) return fullAndKeep(alongside);

  const together = [...need.map((n) => call(mergedViewArgs(n, fields))), ...alongside];
  if (together.length) warmUp(together);
  const fresh = new Map();
  for (const n of need) {
    const pr = ask(mergedViewArgs(n, fields));
    if (!pr || pr.number !== n) return fullAndKeep(); // one PR could not be read: ask for the whole list instead
    fresh.set(n, { number: n, fetchedAt: now, pr });
  }
  const entries = light.map((l) => fresh.get(l.number) ?? kept.get(l.number));
  if (need.length || entries.length !== kept.size) write(entries);
  return entries.map((e) => e.pr);
}
