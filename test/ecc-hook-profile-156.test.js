import { test } from 'node:test';
import assert from 'node:assert/strict';
import claude from '../adapters/claude/adapter.js';
import { frontmatter } from '../src/commands/adapters.js';

const settings = (config) => {
  const files = claude.generate({ config, roles: [], skills: [], frontmatter, platform: 'linux' });
  return JSON.parse(files.find((f) => f.path === '.claude/settings.json').content);
};

test('#156 ECC runs the minimal hook profile by default', () => {
  const s = settings({});
  assert.ok(s.enabledPlugins['ecc@ecc']);
  assert.equal(s.env.ECC_HOOK_PROFILE, 'minimal');
  assert.equal(s.env.CREW_AGENT, 'claude');
});

test('#156 a project can choose a stronger ECC hook profile on purpose', () => {
  assert.equal(settings({ ecc: { hook_profile: 'standard' } }).env.ECC_HOOK_PROFILE, 'standard');
  assert.equal(settings({ ecc: { hook_profile: 'strict' } }).env.ECC_HOOK_PROFILE, 'strict');
  assert.equal(settings({ ecc: { hook_profile: 'bogus' } }).env.ECC_HOOK_PROFILE, 'minimal');
});

test('#156 no ECC profile when ECC is off', () => {
  const s = settings({ ecc: { enabled: false } });
  assert.equal(s.enabledPlugins, undefined);
  assert.equal(s.env.ECC_HOOK_PROFILE, undefined);
});
