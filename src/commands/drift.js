// crew drift — did this shell command go around the crew workflow? (#29)
// The operator-warning hook of an agent host calls it after the agent's shell ran a command: one JSON object on stdin
// ({ command, cwd, session, shell? }), a crew/v1 answer back with the text to show the person. It only reports: it cannot
// block, approve, acknowledge or waive anything, and the gates (crew commit, crew pr open, crew-guard) do not read it.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ok, warn, fail } from '../core/output.js';
import { git, currentBranch } from '../core/exec.js';
import { metricsRoot } from '../core/metrics.js';
import { findings, fromPowerShell, effectiveDir, formatDrift, onBranch, driftKey, alreadyShown } from '../core/drift.js';

/** Which findings a session has already been shown, per branch. Local state (.crew/ is gitignored), shared by a project's worktrees. */
export const STATE_FILE = join('.crew', 'drift.json');

/**
 * The root of the git repository a folder is in, when that repository is a crew project (crew.config.json at its
 * root); else null. A throwaway repository made inside the project folder (a test fixture) is not the project.
 */
function crewRepo(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return existsSync(join(d, 'crew.config.json')) ? d : null;
    if (dirname(d) === d) return null;
  }
}

/** The question on stdin: { command, cwd?, session? }, or null when it is not that. */
function readQuestion(stdin) {
  let text = stdin;
  if (text === undefined) {
    if (process.stdin.isTTY) return null; // a person typed crew drift: do not wait for input
    try { text = readFileSync(0, 'utf8'); } catch { return null; }
  }
  try {
    const q = JSON.parse(text);
    return q && typeof q === 'object' && !Array.isArray(q) && typeof q.command === 'string' ? q : null;
  } catch {
    return null;
  }
}

export default {
  name: 'drift',
  summary: 'Tell whether a shell command went around the crew workflow (for the operator-warning hook; reports only, approves nothing)',
  agent: false,
  metrics: false, // a hook runs it after every git/gh command of a session: that is not an event of the work cycle
  args: [{ name: 'command', type: 'string', description: 'a shell command line to classify by hand; the hook sends a JSON object {command, cwd, session} on stdin instead' }],
  // deps: { stdin, cwd } for tests.
  run({ command } = {}, deps = {}) {
    const byHand = command !== undefined;
    const question = byHand ? { command: String(command), cwd: deps.cwd } : readQuestion(deps.stdin);
    if (!question) {
      return fail('bad_input', 'crew drift needs one shell command: --command "..." or a JSON object on stdin', {
        cause_hint: 'no --command, and stdin held no JSON object with a "command" string',
        retry: 'crew drift --command "git push origin main" (or pipe {"command": "...", "cwd": "...", "session": "..."} to crew drift)',
        stop_when: 'you are an agent: this command serves the operator-warning hook and a person trying it; it is not a step of the work cycle',
      });
    }
    const cwd = typeof question.cwd === 'string' && question.cwd ? question.cwd : process.cwd();
    // The state of the repository the command ran in, when that repository is a crew project; otherwise nothing to say.
    const at = (where) => {
      const dir = effectiveDir(cwd, where);
      const root = dir && existsSync(dir) ? crewRepo(dir) : null;
      if (!root) return null;
      const sh = (args) => git(args, { cwd: dir, allowFail: true });
      return {
        root,
        branch: currentBranch(dir),
        // The command has already run, so HEAD is what it left. A commit without a parent is the project's first one
        // (README: crew init, then git commit); a HEAD that carries the Agent trailer means no raw commit landed.
        get firstCommit() { return sh(['rev-parse', '-q', '--verify', 'HEAD~1']).code !== 0; },
        get headHasTrailer() { return /^Agent:\s*\S/m.test(sh(['log', '-1', '--format=%B']).stdout); },
      };
    };
    // A hook names the shell when it is not a POSIX one: PowerShell reads here-strings and backticks differently.
    const line = question.shell === 'powershell' ? fromPowerShell(question.command) : question.command;
    const [hit] = findings(line, at);
    if (!hit) return ok('No workflow drift in this command', { artifacts: { drift: null, repeat: false, message: null } });

    const { finding, context } = hit;
    // Only the hook's question carries a session, so only the hook can mark a finding as shown.
    const session = !byHand && typeof question.session === 'string' && question.session ? question.session : null;
    const repeat = session !== null && alreadyShown(join(metricsRoot(context.root), STATE_FILE), driftKey({ session, ...finding }));
    const what = `${finding.level === 'warning' ? 'Workflow drift' : 'Possible workflow drift'} (${finding.rule}): ${finding.observed}${onBranch(finding)}`;
    return warn(repeat ? `${what} (already shown in this session)` : what, {
      artifacts: { drift: finding, repeat, message: repeat ? null : formatDrift(finding) },
      next_actions: [finding.next],
    });
  },
};
