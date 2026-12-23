const MAX_AGE = 8 * 24 * 60 * 60_000;

export const isQuotaTime = (s) => typeof s === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(s) && Number.isFinite(Date.parse(s));

export function isQuotaWindow(w) {
  return ['5h', 'weekly'].includes(w?.label) && Number.isFinite(w.used_percent) &&
    w.used_percent >= 0 && w.used_percent <= 100 && isQuotaTime(w.resets_at);
}

// Usage can only grow until reset, so even an older reading is a lower bound.
export function knownWindows(reading, now) {
  if (!isQuotaTime(reading?.read_at) || now - Date.parse(reading.read_at) > MAX_AGE || !Array.isArray(reading.windows)) return [];
  return reading.windows.filter((w) => isQuotaWindow(w) && now < Date.parse(w.resets_at));
}

export async function quotaStop(adapter, threshold, now) {
  if (!threshold) return null;
  try {
    const quota = knownWindows(await adapter.quota?.({ env: process.env, now }), now);
    const low = quota.filter((w) => 100 - w.used_percent <= threshold);
    low.sort((a, b) => Date.parse(a.resets_at) - Date.parse(b.resets_at));
    return low.length ? { quota, resets_at: low[0].resets_at } : null;
  } catch { return null; } // A missing or broken reader must never block work.
}
