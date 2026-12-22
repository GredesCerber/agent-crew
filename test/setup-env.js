// Loaded with `node --import` before any test (see the `test` script in package.json).
// crew changes what it does by environment: who the agent is, whether gh goes over REST, which harness
// is pinned. A test run inside an agent session (a Claude Code cloud session, a Codex worker) would
// inherit that session's values, and tests built around fixture identities and fake gh calls would
// fail for reasons that have nothing to do with the code (#126, #136). Clear them here, once, so every
// test file and every crew process it spawns starts from the same environment as CI. A test that needs
// one of these variables sets it explicitly in the env it passes.
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const SESSION_VARS = [
  'CLAUDECODE',
  'CLAUDE_CODE_REMOTE',
  'CLAUDE_CODE_REMOTE_SESSION_ID',
  'CODEX_THREAD_ID', // #230: the same for Codex
  'ANTIGRAVITY_AGENT', // #155: a test run from Antigravity's terminal would otherwise be the gemini agent
  'GH_REPO',
];

export function clearSessionEnv(env = process.env) {
  for (const key of Object.keys(env)) {
    if (key.startsWith('CREW_') || SESSION_VARS.includes(key)) delete env[key];
  }
  return env;
}

clearSessionEnv();

// crew appends every command to <project root>/.crew/metrics.jsonl, and the root of a worktree is the main checkout.
// Tests spawn crew from inside this repository, so without this they fill the developer's real metrics log with
// fixture refusals (#149). A test that checks metrics sets CREW_METRICS itself.
process.env.CREW_METRICS = 'off';

/**
 * A temporary folder of its own for each test file (#237): the suite used to leave about 800 mkdtemp folders per run in
 * the system temp folder for good. node --test loads this file in every test process, not in the runner. The process
 * makes the folder, everything it spawns inherits it through TEMP / TMP / TMPDIR, and it goes when the process ends.
 * Its name is short, because fixtures inside it meet Windows path limits, and holds the process id: see sweep.
 */
export const RUN_PREFIX = 'ctest-';
export const MARK = '.agent-crew-test';
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** A folder something still holds open on Windows must not fail the run: the next test file sweeps it. */
const remove = (dir) => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* sweep */ } };

/**
 * Folders whose process has ended (killed, or a child still held a file). The temp folder is shared, so only a real
 * folder with exactly our kind of name and our mark inside goes, and never one whose process is alive, however old.
 */
export function sweep(base, { isAlive = alive } = {}) {
  for (const name of readdirSync(base)) {
    const pid = Number(/^ctest-(\d+)-[A-Za-z0-9]{6}$/.exec(name)?.[1]);
    if (!pid) continue;
    const dir = join(base, name);
    try { if (lstatSync(dir).isDirectory() && existsSync(join(dir, MARK)) && !isAlive(pid)) remove(dir); } catch { /* gone already */ }
  }
}

const base = tmpdir();
sweep(base);
const own = mkdtempSync(join(base, `${RUN_PREFIX}${process.pid}-`));
writeFileSync(join(own, MARK), '');
for (const key of ['TEMP', 'TMP', 'TMPDIR']) process.env[key] = own;
process.on('exit', () => remove(own));

// crew asks npm for its latest version once an hour and keeps the answer in the temp folder. Tests stay off the network,
// however long they run: the answer is dated a day ahead.
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
writeFileSync(join(own, 'crew-latest-npm.json'), JSON.stringify({ latest: version, at: Date.now() + 24 * 60 * 60_000 }));
