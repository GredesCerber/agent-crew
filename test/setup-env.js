// Loaded with `node --import` before any test (see the `test` script in package.json).
// crew changes what it does by environment: who the agent is, whether gh goes over REST, which harness
// is pinned. A test run inside an agent session (a Claude Code cloud session, a Codex worker) would
// inherit that session's values, and tests built around fixture identities and fake gh calls would
// fail for reasons that have nothing to do with the code (#126, #136). Clear them here, once, so every
// test file and every crew process it spawns starts from the same environment as CI. A test that needs
// one of these variables sets it explicitly in the env it passes.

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
