// An outdated crew on a member's machine means fixes do not take effect until the person installs the new version.
// crew compares itself with the version published on npm: a GitHub tag exists before the npm release is approved,
// so a tag can name a version that cannot be installed yet.
import { compareSemver } from './semver.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HARNESS_ROOT } from './config.js';
import { run } from './exec.js';

export const LOCAL_VERSION = JSON.parse(readFileSync(join(HARNESS_ROOT, 'package.json'), 'utf8')).version;
/** The npm package members install and CI pins (CREW_HARNESS = <package>@<version>). */
export const NPM_PACKAGE = '@gredescerber/agent-crew';
const CACHE = join(tmpdir(), 'crew-latest-npm.json');
const TTL_MS = 60 * 60_000;

/** '0.2.10' > '0.2.9' (numbers, not strings). Not a version: null. */
export function compareVersions(a, b) {
  // SemVer order, pre-releases included: 0.13.0-rc.1 is older than 0.13.0
  return compareSemver(a, b);
}

/**
 * `npm view <package> version`, without a shell. On Windows npm is npm.cmd, which cannot be spawned without a shell:
 * then it goes through `cmd /c npm ...` (as crew doctor probes tools). → { code, stdout, stderr }, never throws.
 */
export function npmView({ platform = process.platform, sh = run, spec = NPM_PACKAGE } = {}) {
  const args = ['view', spec, 'version'];
  const r = sh('npm', args, { allowFail: true });
  if (r.code === 0 || platform !== 'win32') return r;
  return sh('cmd', ['/c', 'npm', ...args], { allowFail: true });
}

/**
 * Is exactly this version published on npm? true, false, or null when npm could not tell. A pushed tag is not a
 * release: until the npm publication is approved, CI could not install that version. npm answers a version it does
 * not have with nothing.
 */
export function isPublished(version, { fetch = () => npmView({ spec: `${NPM_PACKAGE}@${version}` }) } = {}) {
  let r;
  try { r = fetch(); } catch { return null; }
  if (!r || r.code !== 0) return null;
  return String(r.stdout ?? '').trim() === String(version);
}

/** The latest version kept in tmp while it is less than an hour old, else null. */
function keptLatest(now, cache) {
  try {
    const c = JSON.parse(readFileSync(cache, 'utf8'));
    return now - c.at < TTL_MS && c.latest ? c.latest : null;
  } catch {
    return null; // no cache
  }
}

/**
 * The npm lookup latestVersion() would make now, as [{ cmd, args }] for warm() (#64): nothing while the kept answer is
 * fresh. On Windows only the `cmd /c npm` form is named: npm itself cannot start there without a shell (see npmView).
 */
export function latestVersionReads({ now = Date.now(), cache = CACHE, platform = process.platform } = {}) {
  if (keptLatest(now, cache)) return [];
  const args = ['view', NPM_PACKAGE, 'version'];
  return [platform === 'win32' ? { cmd: 'cmd', args: ['/c', 'npm', ...args] } : { cmd: 'npm', args }];
}

/** Latest version published on npm (cached for an hour in tmp). No network/npm: null, does not interfere with work. */
export function latestVersion({ now = Date.now(), fetch = () => npmView(), cache = CACHE } = {}) {
  const kept = keptLatest(now, cache);
  if (kept) return kept;
  let r;
  try { r = fetch(); } catch { return null; }
  if (!r || r.code !== 0) return null;
  const found = String(r.stdout ?? '').split('\n').map((s) => s.trim()).filter((t) => compareVersions(t, '0.0.0') !== null);
  const latest = found.sort((a, b) => compareVersions(b, a))[0]?.replace(/^v/, '') ?? null;
  if (latest) {
    try { writeFileSync(cache, JSON.stringify({ at: now, latest })); } catch { /* tmp unavailable: no cache */ }
  }
  return latest;
}

/** Advice to update if the local crew is older than the latest published version; otherwise null. */
export function updateHint({ local = LOCAL_VERSION, latest = latestVersion() } = {}) {
  if (!latest || compareVersions(local, latest) !== -1) return null;
  return `crew ${local} is outdated, ${latest} is available: npm i -g ${NPM_PACKAGE}@${latest}, then restart the agent sessions (fixes do not take effect until you update)`;
}
