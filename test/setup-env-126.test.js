import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clearSessionEnv } from './setup-env.js';

test('#126 #136: the session variables crew reads are cleared; the rest of the env stays', () => {
  const env = clearSessionEnv({
    CLAUDECODE: '1', CLAUDE_CODE_REMOTE: 'true', CLAUDE_CODE_REMOTE_SESSION_ID: 's1',
    CREW_AGENT: 'codex/x', CREW_AGENT_ID: 'someone@elsewhere', CREW_GH_REST: '1', CREW_HARNESS: '0.1.0',
    GH_REPO: 'a/b', PATH: '/bin', HOME: '/home/u', CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet',
  });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/home/u', CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet' });
});

test('#126: npm test loads the setup before any test file', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts.test, /--import \.\/test\/setup-env\.js/);
});
