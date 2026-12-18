// Hand-written SessionStart hook for the crew source tree, not a product adapter.
import { fileURLToPath } from 'node:url';
import { run } from '../src/core/exec.js';

if (process.env.CLAUDE_CODE_REMOTE === 'true') {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const linked = run('npm', ['link', '--offline', '--ignore-scripts', '--no-audit'], { cwd, allowFail: true });
  if (linked.code === 0) {
    console.log('crew linked from this checkout. Run crew doctor --json before claiming a task.');
  } else {
    console.log('Could not link crew from this checkout. Do not use a global crew of unknown origin. '
      + 'Run node bin/crew.js doctor --json from the repository root, or use its crew MCP tools.');
  }
}
