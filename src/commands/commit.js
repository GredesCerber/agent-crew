// crew commit — git commit with mandatory trailers (Agent, Issue) so the origin of the code is visible.
// Only on a task branch crew/<id>-*, only while the task is yours (lease), and without secret-looking files.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ok, fail } from '../core/output.js';
import { git, gitPaths, currentBranch } from '../core/exec.js';
import { loadConfig, agentId } from '../core/config.js';
import { checkLease, leaseLostError } from '../core/lease.js';
import { issueFromBranch } from './pr.js';

import { scanStaged } from '../core/secrets.js';

// The scanner lives in core (crew-guard runs it on the PR at merge too, #18); re-exported for existing callers.
export { scanStaged };

export default {
  name: 'commit',
  summary: 'Commit everything with Agent/Issue trailers (task branch only, no secrets)',
  usesCwd: true,
  // m is required, or its alias message (#227): checked in validateArgs, so that an MCP client does not insist on m
  args: [
    { name: 'm', type: 'string', description: 'commit message, required (Conventional Commits: feat: ..., fix: ...)' },
    { name: 'message', type: 'string', description: 'alias of m' },
  ],
  validateArgs({ m, message }) {
    if (m && message && m !== message) return 'give the commit message as m or message, not both';
    return m || message ? null : 'missing argument: m (the commit message; alias: message)';
  },
  run({ m: short, message, cwd }, deps = {}) {
    const m = short || message;
    const { root } = loadConfig(cwd);
    const branch = currentBranch(root);
    const id = issueFromBranch(branch);
    if (!id) {
      return fail('not_task_branch', `Branch ${branch} is not a task branch crew/<number>-...`, {
        cause_hint: 'commits to main and to arbitrary branches are forbidden (AGENTS.md): work happens only from a claimed task',
        retry: 'crew task next → crew task claim <id> → work in the issued worktree',
        stop_when: 'this is project setup by a human — then use a plain git commit',
      });
    }
    const me = agentId();
    const lease = (deps.checkLease ?? checkLease)({ id, me });
    if (lease.state === 'lost') return leaseLostError(fail, id, lease, me, { folder: root });

    git(['add', '-A'], { cwd: root });
    // .crew/ is gitignored (local state), but before/after screenshots belong to the PR (crew shots).
    if (existsSync(join(root, '.crew', 'shots'))) git(['add', '-f', '--', '.crew/shots'], { cwd: root });
    const names = gitPaths(['diff', '--cached', '--name-only'], { cwd: root }).paths;
    if (!names.length) return fail('nothing_to_commit', 'Nothing to commit', { retry: 'crew check' });
    const hits = scanStaged(names, git(['-c', 'core.quotepath=off', 'diff', '--cached', '-U0', '--no-color'], { cwd: root }).stdout);
    if (hits.length) {
      git(['reset', '-q'], { cwd: root }); // unstage; leave the files untouched
      return fail('secret_suspected', `Looks like secrets, commit not made: ${hits.map((h) => `${h.file} (${h.reason})`).join(', ')}`, {
        cause_hint: 'secrets belong only in .env (gitignored); the repo holds .env.example with empty values',
        retry: 'remove the file/line (or add the file to .gitignore) and run crew commit -m "..." again',
        stop_when: 'it is definitely not a secret (test fixture) — rename the value so it does not look like a key; do not bypass the check',
        artifacts: { hits },
      });
    }
    const trailers = [`Agent: ${me}`, `Issue: #${id}`];
    git(['commit', '-m', m, '-m', trailers.join('\n')], { cwd: root });
    const sha = git(['rev-parse', '--short', 'HEAD'], { cwd: root }).stdout;
    return ok(`Commit ${sha}: ${m}`, {
      status: lease.state === 'unknown' ? 'warning' : 'success',
      artifacts: { sha, issue: id, lease: lease.state, heartbeat: !!lease.heartbeat },
      next_actions: [
        ...(lease.state === 'unknown' ? [`could not verify the lease (${lease.error}) — extend it manually: crew task heartbeat ${id}`] : []),
        'crew check',
        'crew pr open',
      ],
    });
  },
};
