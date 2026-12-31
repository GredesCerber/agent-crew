// crew check — runs the check steps from crew.config.json and reports errors concisely;
// the full log goes to .crew/logs/, the result to .crew/last-check.json (required by crew pr open).
import { pruneLogs } from '../core/logs.js';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { isSource } from '../core/source.js';
import { ok, fail } from '../core/output.js';
import { runShell, run, git, gitPaths, currentBranch } from '../core/exec.js';
import { loadConfig, agentId } from '../core/config.js';
import { checkLease } from '../core/lease.js';
import { claimedUnderOtherName, otherNameRecovery } from '../core/session.js';
import { depsState, missingScript } from '../core/deps.js';

const tail = (s, n = 20) => s.trim().split('\n').slice(-n).join('\n');

/** Default step timeout, in seconds (step field timeout_s). */
export const DEFAULT_TIMEOUT_S = 600;

/** Default test file names: pytest, jest/vitest/playwright, node --test. */
export const DEFAULT_TESTS_PATTERN = '(^test_.*\\.py$)|(_test\\.py$)|(\\.(test|spec)\\.[cm]?[jt]sx?$)';

/** How many test files are in a folder (recursive, excluding node_modules). */
export function countTests(dir, pattern = DEFAULT_TESTS_PATTERN) {
  if (!existsSync(dir)) return 0;
  const re = new RegExp(pattern);
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const parent = (e.parentPath ?? e.path ?? '').replace(/\\/g, '/');
    if (e.isFile() && re.test(e.name) && !parent.includes('/node_modules')) n++;
  }
  return n;
}

/**
 * Whether the run counts for crew pr open: all config steps passed (or were skipped by the rules).
 * A partial run (--only) does not count as green.
 */
/**
 * Is a command-line tool installed (docker, uv, go, ...)? Only plain names are checked.
 * Present = it starts at all: a non-zero exit (go and java reject --version) still means installed; only
 * "not found" means missing. On Windows npm/pnpm/yarn are .cmd shims that spawn without a shell cannot see,
 * so `where` is asked as well.
 */
export function hasTool(name, { exec = run, platform = process.platform } = {}) {
  if (!/^[\w.-]+$/.test(String(name))) return false;
  const r = exec(name, ['--version'], { allowFail: true });
  if (r.code !== -1 || !/ENOENT|not found|cannot find/i.test(r.stderr ?? '')) return true;
  return platform === 'win32' && exec('where', [name], { allowFail: true }).code === 0;
}

export function isFullRun(results = [], steps = []) {
  const names = new Set(results.map((r) => r.name));
  return steps.length > 0 && steps.every((s) => names.has(s.name)) && results.every((r) => r.ok);
}

/** Changed paths that need no code verification: documentation and plain text. */
const NON_CODE_RE = /^(docs\/.+|.+\.(md|mdx|markdown|txt|rst)|LICENSE(\.\w+)?)$/i;
export const isNonCode = (path) => NON_CODE_RE.test(String(path).replace(/\\/g, '/'));

/** Executable source: what a check step has to look at for a change to count as checked (#13). Config and data are not. */
// One definition shared with discovery and crew-guard (core/source.js); re-exported for existing callers.
export { isSource };

const normDir = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '').replace(/^\.$/, '');

/**
 * The part of the repo a step checks (#13): its cwd, else the folder of its when_exists file (the stack steps run
 * `npm --prefix web` keyed on web/package.json), else its tests_dir, else the whole repo ('').
 */
export function stepScope(s = {}) {
  if (s.cwd) return normDir(s.cwd);
  if (s.when_exists) return normDir(posix.dirname(String(s.when_exists).replace(/\\/g, '/')));
  if (s.tests_dir) return normDir(s.tests_dir);
  return '';
}

/** Changed source files that no step which ran looks at (#13). [] without a base: #10's not_verified decides then. */
export function uncoveredFiles(changed, steps = [], results = []) {
  if (!changed) return [];
  const ran = new Set(results.filter((r) => !r.skipped).map((r) => r.name));
  const scopes = steps.filter((s) => ran.has(s.name)).map(stepScope);
  if (scopes.includes('')) return [];
  return changed.filter(isSource).filter((p) => !scopes.some((sc) => p === sc || p.startsWith(`${sc}/`)));
}

/** Outcomes that may be handed in (crew pr open): verified, nothing to verify, or deferred to CI by a missing tool. */
export const SUBMITTABLE = ['pass', 'not_applicable', 'deferred'];

/**
 * What a full run proved (#10). Skipped steps prove nothing, so "no step failed" is not enough.
 *   fail            a step failed
 *   pass            at least one step ran, none failed
 *   not_applicable  nothing ran, and only non-code files changed since the base (or nothing changed)
 *   deferred        nothing ran here because a required tool is missing on this machine; CI runs it (in CI it fails)
 *   not_verified    nothing ran, and code changed or the base is unknown
 * changed: the paths changed since the base, or null when the base is unknown.
 */
export function outcomeOf(results = [], { changed = null, ci = !!process.env.CI } = {}) {
  if (results.some((r) => !r.ok)) return 'fail';
  if (results.some((r) => !r.skipped)) return 'pass';
  if (changed && changed.every(isNonCode)) return 'not_applicable';
  if (!ci && results.some((r) => r.missing_tools?.length)) return 'deferred';
  return 'not_verified';
}

/**
 * The commit this change is compared with: an explicit base (crew tick passes the PR's base), CREW_BASE_SHA, else the
 * merge base with origin/main (in CI after actions/checkout with fetch-depth 0, on a team machine after a fetch). null when unknown.
 */
export function resolveBase(root, { base, env = process.env, sh = (args) => git(args, { cwd: root, allowFail: true }) } = {}) {
  const want = base || env.CREW_BASE_SHA;
  if (want) {
    const r = sh(['rev-parse', '--verify', '--quiet', `${want}^{commit}`]);
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
  }
  const mb = sh(['merge-base', 'HEAD', 'origin/main']);
  return mb.code === 0 && mb.stdout.trim() ? mb.stdout.trim() : null;
}

/** Paths that differ between the base and the working tree, committed or not, untracked included. null without a base. */
export function changedFiles(root, base) {
  if (!base) return null;
  const list = (args) => gitPaths(args, { cwd: root, allowFail: true });
  const diff = list(['diff', '--name-only', base]);
  if (diff.code !== 0) return null;
  const untracked = list(['ls-files', '--others', '--exclude-standard']);
  return [...new Set([...diff.paths, ...(untracked.code === 0 ? untracked.paths : [])])];
}

const skipNote = (r) => `${r.name}${r.reason ? ` (${r.reason})` : ''}`;

/** The "Checks" line of a PR body: what actually ran, never "green" for a run that verified nothing. */
export function checkLine({ outcome, results = [], uncovered = [] } = {}, sha = '') {
  const at = String(sha).slice(0, 7);
  const ran = results.filter((r) => !r.skipped).map((r) => r.name);
  const skipped = results.filter((r) => r.skipped).map(skipNote);
  const tail = `${skipped.length ? `; skipped: ${skipped.join(', ')}` : ''}`;
  if (outcome === 'pass') return `- [x] crew check passed on ${at}: ran ${ran.join(', ')}${tail}${uncovered?.length ? `; not covered by any step: ${uncovered.slice(0, 10).join(', ')}${uncovered.length > 10 ? ` (+${uncovered.length - 10} more)` : ''}` : ''}`;
  if (outcome === 'not_applicable') return `- [x] crew check on ${at}: nothing to verify (only non-code files changed)${tail}`;
  if (outcome === 'deferred') return `- [ ] crew check on ${at}: not run on the author's machine: ${skipped.join(', ')}; CI must run it`;
  return `- [ ] crew check on ${at}: ${outcome ?? 'unknown'}${tail}`;
}

export default {
  name: 'check',
  summary: 'Run the checks (linter, types, tests) from crew.config.json',
  usesCwd: true,
  args: [{ name: 'only', type: 'string', description: 'run only the step with this name' }],
  // The base is never an argument: the agent being checked must not choose what it is compared with. crew tick passes
  // the PR's base in deps (CLI and MCP calls cannot fill deps); CI uses CREW_BASE_SHA or the merge base with origin/main.
  run({ only, cwd }, deps = {}) {
    const { config, root } = loadConfig(cwd);
    const all = config.check ?? [];
    const steps = all.filter((s) => !only || s.name === only);
    if (!steps.length) {
      return fail('no_checks', 'No check list is defined in crew.config.json', {
        cause_hint: 'the project is not configured yet',
        retry: 'add steps to "check": [{ "name": "test", "run": "npm test" }]',
        stop_when: 'you do not own the config — tell a human',
      });
    }
    // #92: dependencies. Not installed: fail now instead of 10 minutes into a step that cannot find its package.
    // Installed but older than the lockfile: the steps run, and the answer says so.
    const depsAll = (deps.depsState ?? depsState)(root, { ...config, check: steps }, { hasTool: deps.hasTool });
    const depsMissing = depsAll.filter((d) => d.state === 'missing');
    if (depsMissing.length) {
      const installs = [...new Set(depsMissing.map((d) => d.install))];
      return fail('deps_missing', `Dependencies are not installed: ${depsMissing.map((d) => `${d.dir} (${d.lockfile})`).join(', ')}`, {
        cause_hint: 'a new task worktree starts without node_modules; the check steps would fail on a missing package',
        retry: installs.join(' && '),
        stop_when: 'the install itself fails twice: show its error to the human',
        next_actions: [...installs, 'crew check'],
        artifacts: { deps: depsMissing },
      });
    }
    const depsStale = depsAll.filter((d) => d.state === 'stale');
    const staleLines = depsStale.map((d) => `dependencies may be stale (${d.dir}: node_modules older than ${d.lockfile}): ${d.install}`);
    const staleArtifacts = depsStale.length ? { deps_stale: depsStale } : {};
    const dir = join(root, '.crew', 'logs');
    pruneLogs(dir); // keep the newest logs; old ones of finished work go
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const logPath = join(dir, `check-${stamp}.txt`);
    // #13 (H5): we extend the lease BEFORE the steps too — a long check (up to timeout_s per step) could otherwise outlive the lease,
    // and sweep would return the task to the queue midway. After the steps — once more (at most once per 5 minutes).
    const id = Number(/^(?:crew|hk)\/(\d+)-/.exec(currentBranch(root))?.[1]) || null;
    const leaseCheck = deps.checkLease ?? checkLease;
    if (id) leaseCheck({ id, me: agentId() });
    // The commit this change is compared with (#10, #12); null when unknown (no origin/main, no CREW_BASE_SHA).
    const base = resolveBase(root, { base: deps.base });
    // The receipt names the commit the steps started on: one made while they ran was not tested as a whole (#287).
    const sha = git(['rev-parse', 'HEAD'], { cwd: root, allowFail: true }).stdout;
    const isDirty = () => git(['status', '--porcelain'], { cwd: root, allowFail: true }).stdout !== '';
    const dirtyBefore = isDirty();
    const results = [];
    let log = '';
    for (const s of steps) {
      // when_exists: the step only makes sense if that part of the project already exists (web/package.json etc.)
      if (s.when_exists && !existsSync(join(root, s.when_exists))) {
        // #12: the file exists on the base, so this change removes it and the step would silently stop running.
        // The check list comes from the base; the files that switch its steps on must not come off in the same change.
        if (base && git(['cat-file', '-e', `${base}:${s.when_exists}`], { cwd: root, allowFail: true }).code === 0) {
          results.push({ name: s.name, ok: false, exit: -1, switched_off: true, excerpt: `${s.when_exists} exists on the base (${base.slice(0, 7)}) but this change removes it, so step "${s.name}" would stop running. Restore ${s.when_exists}; if the step really has to go, a human removes it from crew.config.json → check first` });
          if (s.stop_on_fail !== false) break;
          continue;
        }
        results.push({ name: s.name, ok: true, skipped: true, reason: `${s.when_exists} is missing`, exit: 0, excerpt: '' });
        continue;
      }
      const noScript = missingScript(s, root);
      if (noScript) {
        results.push({ name: s.name, ok: true, skipped: true, reason: noScript, exit: 0, excerpt: '' });
        continue;
      }
      // requires: tools the step needs (e.g. docker). At the hackathon a Docker test in main blocked every
      // member without Docker. Locally a missing tool skips the step with a note; in CI (CI=true) it fails.
      const missing = (s.requires ?? []).filter((t) => !(deps.hasTool ?? hasTool)(t));
      if (missing.length) {
        if (process.env.CI) {
          results.push({ name: s.name, ok: false, exit: -1, missing_tools: missing, excerpt: `CI is missing required tools: ${missing.join(', ')}` });
          if (s.stop_on_fail !== false) break;
        } else {
          results.push({ name: s.name, ok: true, skipped: true, missing_tools: missing, reason: `needs ${missing.join(', ')}: skipped here, CI runs it`, exit: 0, excerpt: '' });
        }
        continue;
      }
      // tests_dir: a mandatory set (acceptance tests). While there are no tests (the very start) — skipped;
      // once there is at least one, the step must pass with exit code 0 ("no tests found" does not count).
      // An agent cannot delete existing acceptance tests — crew-guard catches that.
      const tests = s.tests_dir ? countTests(join(root, s.tests_dir), s.tests_pattern) : null;
      if (s.tests_dir && tests === 0) {
        results.push({ name: s.name, ok: true, skipped: true, no_tests: true, reason: `no tests yet in ${s.tests_dir}`, exit: 0, excerpt: '' });
        continue;
      }
      const timeout_s = Number(s.timeout_s) > 0 ? Number(s.timeout_s) : DEFAULT_TIMEOUT_S;
      const r = runShell(s.run, { cwd: join(root, s.cwd ?? '.'), timeout_s });
      const okCodes = s.tests_dir ? [0] : (s.ok_exit_codes ?? [0]);
      const passed = !r.timedOut && okCodes.includes(r.code);
      log += `\n===== ${s.name}: ${s.run} (${r.timedOut ? `timeout ${timeout_s} s` : `exit ${r.code}`})\n${r.stdout}\n${r.stderr}\n`;
      const output = tail(r.stdout + '\n' + r.stderr, r.timedOut ? 10 : 20);
      const excerpt = passed
        ? ''
        : r.timedOut
          ? `timeout: step "${s.name}" did not finish within ${timeout_s} s (timeout_s). Is a test hung, waiting for input, or running a dev server?${output ? '\n' + output : ''}`
          : output;
      results.push({ name: s.name, ok: passed, exit: r.code, ...(tests !== null ? { tests } : {}), ...(r.timedOut ? { timed_out: true, timeout_s } : {}), excerpt });
      if (!passed && s.stop_on_fail !== false) break;
    }
    writeFileSync(logPath, log);
    const dirty = dirtyBefore || isDirty();
    const partial = !!only;
    const passedSteps = results.every((r) => r.ok) && results.length === steps.length;
    // What the run proved, against what changed since the base (#10): skipped steps prove nothing.
    const changed = partial ? null : changedFiles(root, base);
    const outcome = partial ? 'partial' : outcomeOf(results, { changed });
    // #13: changed code no step that ran looks at. Advisory in this release: named in the result and the PR body.
    const uncovered = outcome === 'pass' ? uncoveredFiles(changed, all, results) : [];
    // green = may be handed in: a full run of all config steps (`--only` does not unlock crew pr open) with a submittable outcome.
    const green = !partial && isFullRun(results, all) && SUBMITTABLE.includes(outcome);
    writeFileSync(join(root, '.crew', 'last-check.json'), JSON.stringify({ sha, dirty, green, partial, outcome, base, ...(uncovered.length ? { uncovered } : {}), at: new Date().toISOString(), results }, null, 2));

    // On a task branch, check also counts as activity: we extend the lease (at most once per 5 minutes).
    const lease = id ? leaseCheck({ id, me: agentId() }) : null;
    const other = lease?.state === 'lost' && claimedUnderOtherName({ folder: root, owner: lease.owner, me: agentId() }) ? otherNameRecovery(id, root, lease.owner, agentId()) : null;
    const leaseNote = other ? [`⚠ ${other.cause_hint}; crew commit and crew pr open will refuse here`, ...other.next_actions]
      : lease?.state === 'lost' ? [`⚠ task #${id} is no longer yours (${lease.owner ?? 'returned to the queue'}) — crew commit and crew pr open will refuse; crew task claim ${id} if it is ready again`] : [];

    if (passedSteps) {
      const ran = results.filter((r) => !r.skipped).map((r) => r.name);
      const skipped = results.filter((r) => r.skipped).map(skipNote);
      const noTests = results.filter((r) => r.no_tests).map((r) => r.name);
      // Every step skipped and code changed (or the base is unknown): nothing failed, but nothing was verified either.
      // That is not green: CI fails and crew pr open refuses (#10), with what to do next.
      if (outcome === 'not_verified') {
        const code = (changed ?? []).filter((p) => !isNonCode(p));
        return fail('not_verified', `Nothing was verified: no check step ran (skipped: ${skipped.join(', ')})`, {
          cause_hint: changed === null
            ? 'crew cannot tell what changed: there is no base commit to compare with (no origin/main, no CREW_BASE_SHA), and a run where every step was skipped proves nothing'
            : `code changed (${code.slice(0, 5).join(', ')}${code.length > 5 ? `, +${code.length - 5} more` : ''}) but no check step ran on it`,
          retry: 'make a step run: write the acceptance tests of your task (tests_dir) or the code a step keys on (when_exists); a step skipped for a missing npm script: add the script to package.json; if no step covers this code, a human adds one to crew.config.json → check (agents do not change it); then crew check again',
          stop_when: 'no step can cover this change: crew ask <area> --human --text "no crew check step runs <path>" and wait; never open a PR that verified nothing',
          ...(leaseNote.length ? { next_actions: leaseNote } : {}),
          artifacts: { log: logPath, sha, outcome, green: false, verified: false, base, skipped, ...(code.length ? { unverified_code: code.slice(0, 50) } : {}) },
        });
      }
      const headline = partial ? `Step ${only} is green (partial run — crew pr open needs a full crew check)`
        : outcome === 'not_applicable' ? `Nothing to verify: ${changed?.length ? 'only non-code files changed' : 'no changes since the base'}`
          : outcome === 'deferred' ? 'Not run on this machine: a required tool is missing here; CI runs it'
            : 'All checks green';
      const notCovered = uncovered.length ? ` — not covered by any step: ${uncovered.slice(0, 5).join(', ')}${uncovered.length > 5 ? ` (+${uncovered.length - 5} more)` : ''}` : '';
      const uncoveredDirs = [...new Set(uncovered.map((p) => posix.dirname(p)))].slice(0, 5);
      return ok(`${headline} (${ran.length ? ran.join(', ') : 'ran: none'}${skipped.length ? `; skipped: ${skipped.join(', ')}` : ''})${notCovered}`, {
        status: partial || outcome === 'deferred' || uncovered.length || leaseNote.length ? 'warning' : 'success',
        artifacts: { log: logPath, sha, partial, green, outcome, verified: outcome === 'pass', base, ...(uncovered.length ? { uncovered } : {}), ...(lease ? { lease: lease.state } : {}), ...staleArtifacts },
        next_actions: [
          ...leaseNote,
          ...staleLines,
          ...(uncovered.length ? [`changed code that no crew check step looks at (${uncoveredDirs.join(', ')}): a human adds a step for it to crew.config.json → check, e.g. { "name": "...", "run": "...", "cwd": "${uncoveredDirs[0]}" } (agents do not change that file). Reported now; it becomes a failure in a later release (#13)`] : []),
          ...(outcome === 'deferred' && !leaseNote.length ? ['the PR can be opened: CI (or crew tick on a machine with the tool) runs the deferred steps; do not merge before they pass'] : []),
          ...(!base && results.some((r) => r.skipped && /is missing$/.test(r.reason ?? '')) ? ['no base commit to compare with (no origin/main, no CREW_BASE_SHA): crew could not check that this change keeps every check step running; git fetch origin and run crew check again'] : []),
          ...(noTests.length ? [`no acceptance tests yet (${noTests.join(', ')}) — per AGENTS.md they are written in the task first commit`] : []),
          ...(partial ? ['crew check (full run)'] : leaseNote.length ? [] : dirty ? ['crew commit -m "..."', 'crew check (again, after the commit)', 'crew pr open'] : ['crew pr open']),
        ],
      });
    }
    const failed = results.filter((r) => !r.ok);
    const timedOut = failed.filter((f) => f.timed_out).map((f) => f.name);
    return fail('ci_red', `Failed: ${failed.map((f) => (f.timed_out ? `${f.name} (timeout)` : f.name)).join(', ')}`, {
      cause_hint: failed[0].excerpt,
      retry: 'fix and run crew check again',
      stop_when: 'the same error 3 times in a row → crew task status <id> blocked --note "..."',
      next_actions: [...leaseNote, 'fix and run crew check again', ...staleLines],
      artifacts: { log: logPath, failed: failed.map((f) => f.name), ...(timedOut.length ? { timed_out: timedOut } : {}), ...staleArtifacts },
    });
  },
};
