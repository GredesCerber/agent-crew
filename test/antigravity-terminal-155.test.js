import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseAgentId } from '../src/core/config.js';

test('#155 the terminal of Antigravity\'s agent is the gemini agent, not a human', () => {
  assert.match(baseAgentId({ ANTIGRAVITY_AGENT: '1', COMPUTERNAME: 'box' }), /^gemini@/);
});

test('#155 CREW_AGENT still wins, and a plain terminal stays human', () => {
  assert.match(baseAgentId({ ANTIGRAVITY_AGENT: '1', CREW_AGENT: 'gemini/flash' }), /^gemini\/flash@/);
  assert.match(baseAgentId({}), /^human@/);
  assert.match(baseAgentId({ ANTIGRAVITY_AGENT: '0' }), /^human@/);
});
