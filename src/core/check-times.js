// Which results of a check still count on one commit (pure functions). Entries are those of statusCheckRollup, as
// gh pr view gives them. Used by crew pr merge, the queue, crew tick and gh over REST (ghrest.js).

/** A time as a number, 0 when there is none: gh prints a missing time as 0001-01-01T00:00:00Z. */
export const timeOf = (s) => Math.max(Date.parse(s ?? '') || 0, 0);

/** Has this check run not finished yet? A commit status has no `status` field: its state says it. */
export const isRunning = (c) => c.status != null && String(c.status).toUpperCase() !== 'COMPLETED';

/** When a check started, to tell a current result from an older one; one still running comes after any that has ended. */
export const startOf = (c) => (isRunning(c) ? Infinity : timeOf(c.startedAt) || timeOf(c.createdAt) || timeOf(c.completedAt));

/** When a check ended. A commit status has only the time it was posted, and crew tick posts it at the end of its run. */
const endOf = (c) => (isRunning(c) ? Infinity : timeOf(c.completedAt) || startOf(c) || Infinity);

const isOneOf = (...results) => (c) => !isRunning(c) && results.includes(String(c.conclusion || c.state || '').toUpperCase());
const isSkipped = isOneOf('SKIPPED', 'NEUTRAL');
const isStopped = isOneOf('CANCELLED', 'STALE');

/**
 * Does x take the place of c? By starting after c ended, as a rerun does (GitHub reruns only what has ended). A stopped
 * run found nothing, so any run that started no earlier takes its place: GitHub cancels a run of a `concurrency` group
 * once the next one has started, and notes the end up to a second after that start. Of two stopped ones only the later.
 */
const replaces = (x, c) => (startOf(x) > startOf(c) && startOf(x) >= endOf(c))
  || (isStopped(c) && startOf(c) > 0 && (isStopped(x) ? startOf(x) > startOf(c) : startOf(x) >= startOf(c)));

/**
 * The entries of one check that still count: all but those another one replaced. Entries that ran at the same time all
 * count, so none hides what another found; so does every entry whose times do not tell. A skipped or neutral one counts
 * only when there is nothing else.
 */
export function newestOf(entries) {
  const ran = entries.filter((c) => !isSkipped(c));
  const all = ran.length ? ran : entries;
  return all.filter((c) => !all.some((x) => replaces(x, c)));
}
