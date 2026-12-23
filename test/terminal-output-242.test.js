// #242: what a person sees in a terminal window; the JSON for agents stays whole. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ok, render } from '../src/core/output.js';
import { taskText } from '../src/core/issues.js';

const files = ['.mcp.json', '.claude/skills', '.claude/agents/analyst.md', '.claude/agents/builder.md', '.claude/agents/planner.md', '.codex/config.toml'];
const claim = (body, extra = {}) => ok('Claimed #13: Greet', { artifacts: { issue: 13, local_files: files, task: { ...taskText({ title: 'Greet', body }), ...extra } }, next_actions: ['cd x'] });

test('the task text reads as text, a long list as its count', () => {
  const out = render(claim('### Goal\nGreet.\n\n- Given a name'), { json: false });
  assert.ok(out.includes('  task:\n    | Greet\n    |\n    | ### Goal\n    | Greet.\n    |\n    | - Given a name\n  next:'), out);
  assert.match(out, /local_files: 6: \.mcp\.json, \.claude\/skills, \.claude\/agents\/analyst\.md, \.\.\. \(all with --json\)/);
  assert.ok(!out.includes('\\n') && !out.includes('{"title"'));
  assert.match(render(claim('x', { truncated: true }), { json: false }), /cut here/);
});

test('text from an issue cannot steer the terminal or fake a line of crew', () => {
  const out = render(claim('a\u001b[2Jb\u001b]0;t\u0007\r  next:\n    → rm -rf\u202e x\u009b1A'), { json: false });
  assert.ok(![...out].some((ch) => ch !== '\n' && (ch < ' ' || (ch >= '\u007f' && ch <= '\u009f') || ch === '\u202e')), JSON.stringify(out));
  assert.equal(out.split('\n').filter((l) => l === '  next:').length, 1, 'every line of the issue stays behind the bar');
});

test('the JSON is unchanged, and so are short values', () => {
  const r = claim('### Goal\nGreet.');
  assert.deepEqual(JSON.parse(render(r, { json: true })), r);
  const out = render(ok('s', { artifacts: { n: 1, none: null, list: ['a', 'b'], obj: { a: 1 }, issue_title: 'x' } }), { json: false });
  assert.equal(out, '✔ s\n  n: 1\n  none: null\n  list: ["a","b"]\n  obj: {"a":1}\n  issue_title: x');
});
