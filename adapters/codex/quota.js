import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isQuotaTime, isQuotaWindow } from '../../src/core/quota.js';

// Date directories sort lexically. Within a day an older session may still be active.
function* rollouts(dir, depth = 0) {
  const entries = readdirSync(dir, { withFileTypes: true });
  if (depth < 3) {
    const dates = entries.filter((e) => e.isDirectory() && (depth ? /^\d\d$/ : /^\d{4}$/).test(e.name));
    for (const name of dates.map((e) => e.name).sort().reverse()) yield* rollouts(join(dir, name), depth + 1);
  }
  const files = entries.filter((e) => e.isFile() && /^rollout-.*\.jsonl$/.test(e.name))
    .map((e) => join(dir, e.name)).map((file) => ({ file, mtime: statSync(file).mtimeMs }));
  for (const { file } of files.sort((a, b) => b.mtime - a.mtime)) yield file;
}

// The event envelope is undocumented and can change between CLI versions.
function findLimits(value) {
  if (!value || typeof value !== 'object') return null;
  const limits = value.rate_limits;
  if (limits && typeof limits === 'object' && !Array.isArray(limits) &&
      (limits.limit_id == null || limits.limit_id === 'codex')) return limits;
  for (const child of Object.values(value)) {
    const nested = findLimits(child);
    if (nested) return nested;
  }
  return null;
}

function reading(limits, timestamp) {
  if (!isQuotaTime(timestamp)) return null;
  const windows = [];
  for (const key of ['primary', 'secondary']) {
    const w = limits[key];
    const label = w?.window_minutes === 300 ? '5h' : w?.window_minutes === 10080 ? 'weekly' : null;
    if (!label || !Number.isFinite(w.resets_at)) continue;
    const resets_at = new Date(w.resets_at * 1000).toJSON();
    const window = { label, used_percent: w.used_percent, resets_at };
    if (!isQuotaWindow(window)) continue;
    windows.push(window);
  }
  if (!windows.length) return null;
  if (limits.rate_limit_reached_type != null) {
    // The enum identifies the cause. Infer the window from usage, breaking ties in favor of 5h.
    const highest = windows.reduce((a, b) => {
      if (a.used_percent === b.used_percent) return a.label === '5h' ? a : b;
      return a.used_percent > b.used_percent ? a : b;
    });
    highest.used_percent = 100;
  }
  return { windows, read_at: timestamp, source: 'codex-rollout' };
}

// Rollouts can be large. Start at the end and carry a split line across block boundaries.
function latest(file) {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(64 * 1024);
    let end = fstatSync(fd).size;
    let tail = '';
    while (end > 0) {
      const size = Math.min(end, buf.length);
      end -= size;
      if (readSync(fd, buf, 0, size, end) !== size) return null;
      const lines = buf.toString('utf8', 0, size).split('\n');
      lines[lines.length - 1] += tail;
      tail = end ? lines.shift() : '';
      for (const line of lines.reverse()) {
        if (!line.includes('"rate_limits"')) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; } // the last line may still be in flight
        const limits = findLimits(event);
        if (limits) return reading(limits, event.timestamp);
      }
    }
    return undefined; // No limits event here. Only then try an older file.
  } finally { closeSync(fd); }
}

export function quota({ env = process.env, home = homedir() } = {}) {
  try {
    const sessions = join(env.CODEX_HOME || join(home, '.codex'), 'sessions');
    let count = 0;
    for (const file of rollouts(sessions)) {
      const result = latest(file);
      if (result !== undefined) return result;
      if (++count === 5) break;
    }
  } catch { /* Missing or unreadable sessions mean unknown quota. */ }
  return null;
}
