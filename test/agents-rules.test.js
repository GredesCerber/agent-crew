// #19: rule bookkeeping for templates/product/AGENTS.md. A rule ends with a tag that says what backs it:
//   <!-- rule: enforced guard:<rule> -->     a crew-guard rule that blocks the merge
//   <!-- rule: enforced cmd:<code> -->       a crew command refuses with this error code
//   <!-- rule: detected <report>:<name> -->  reported, not blocking: guard:<advisory> or digest:<section>
//   <!-- rule: advice -->                    prose only: nothing in the code checks it
// One tag per line, at its end. In the sections of REQUIRED_SECTIONS every list item (bullet, checkbox, numbered step)
// is a rule line and must have a tag; anywhere else a tag is optional and is checked the same way.
// What a tag may name is read from src/ at test time, so a tag cannot outlive the rule or error code it points at.
// Reads files of this repository only; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { evaluateGuard, WAIVABLE } from '../src/core/guard.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (...parts) => readFileSync(join(ROOT, ...parts), 'utf8');
const template = () => read('templates', 'product', 'AGENTS.md');

/** Sections of the product AGENTS.md where every list item is a rule (the start of the `## ` heading). */
export const REQUIRED_SECTIONS = ['The work cycle', 'Boundaries', 'Forbidden', 'Definition of Done'];

const TAG = /<!-- rule: (advice|enforced|detected)(?: ([a-z]+):(\w+))? -->\s*$/;
const ANY_TAG = /<!--\s*rule\b/gi;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;

/**
 * Pure: the rule tags of an AGENTS.md text.
 * -> { rules: [{ line, section, level, kind, name }], untagged: [{ line, section, text }], malformed: [{ line, text }] }
 *   rules      one per tag; level is enforced | detected | advice, kind:name is what backs it (null for advice)
 *   untagged   list items of the required sections that have no tag
 *   malformed  lines with a rule comment that is not exactly one well-formed tag at the end of the line
 */
export function ruleTags(text = '') {
  const out = { rules: [], untagged: [], malformed: [] };
  let section = '';
  String(text).split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const heading = /^##\s+(.+)$/.exec(raw);
    if (heading) {
      section = heading[1].trim();
      return;
    }
    const mentions = raw.match(ANY_TAG)?.length ?? 0;
    const m = TAG.exec(raw);
    // advice names nothing; enforced and detected name what backs the rule
    if (m && mentions === 1 && (m[1] === 'advice') === !m[2]) out.rules.push({ line, section, level: m[1], kind: m[2] ?? null, name: m[3] ?? null });
    else if (mentions) out.malformed.push({ line, text: raw.trim() });
    else if (ITEM.test(raw) && REQUIRED_SECTIONS.some((s) => section.startsWith(s))) out.untagged.push({ line, section, text: raw.trim() });
  });
  return out;
}

/** Pure: how much of the protocol the code backs. ratio = (enforced + detected) / total; 0 when there are no tags. */
export function ruleRatio(rules = []) {
  const count = (level) => rules.filter((r) => r.level === level).length;
  const [enforced, detected, advice] = ['enforced', 'detected', 'advice'].map(count);
  const total = rules.length;
  return { enforced, detected, advice, total, ratio: total ? (enforced + detected) / total : 0 };
}

const names = (text, re) => [...new Set([...text.matchAll(re)].map((m) => m[1]))];

/**
 * What a tag may name, read from the code (never a copied list).
 * -> { enforced: { guard: [blocking crew-guard rules], cmd: [error codes] }, detected: { guard: [advisories], digest: [sections] } }
 * A new kind of report (say `detected check:<name>`) gets a line here that reads its names from its source file.
 */
let scanned = null;
function ruleSources() {
  if (scanned) return scanned;
  const guard = read('src', 'core', 'guard.js');
  // blocking: pushed to crew-guard's problems, plus the phase rules (core/discovery.js) that evaluateGuard spreads into them
  const blocking = [...names(guard, /problems\.push\(\{\s*rule: '(\w+)'/g), ...names(read('src', 'core', 'discovery.js'), /\brule: '(\w+)'/g)];
  // advisory: every other rule crew-guard names; it is reported and the status does not change
  const advisory = names(guard, /\brule: '(\w+)'/g).filter((r) => !blocking.includes(r));
  const src = join(ROOT, 'src');
  const code = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(src, f), 'utf8')).join('\n');
  scanned = {
    enforced: { guard: blocking, cmd: names(code, /\bfail\(\s*'(\w+)'/g) },
    detected: { guard: advisory, digest: names(read('src', 'core', 'digest.js'), /\bkey: '(\w+)'/g) },
  };
  return scanned;
}

/** Pure: tags that name nothing in the code -> messages (empty = fine). */
function tagProblems(rules, sources) {
  const out = [];
  for (const r of rules.filter((x) => x.level !== 'advice')) {
    const tag = `line ${r.line}: <!-- rule: ${r.level} ${r.kind}:${r.name} -->`;
    const mine = sources[r.level];
    const other = sources[r.level === 'enforced' ? 'detected' : 'enforced'];
    if (!Object.hasOwn(mine, r.kind)) out.push(`${tag}: ${r.level} takes ${Object.keys(mine).map((k) => `${k}:<name>`).join(' or ')}`);
    else if (mine[r.kind].includes(r.name)) continue;
    else if (Object.hasOwn(other, r.kind) && other[r.kind].includes(r.name)) out.push(`${tag}: ${r.name} ${r.level === 'enforced' ? 'is reported and does not block: tag it detected' : 'blocks: tag it enforced'}`);
    else out.push(`${tag}: nothing in src/ is named ${r.name}`);
  }
  return out;
}

test('ruleTags: reads level, kind and name; lists untagged rule lines of the required sections and malformed tags', () => {
  const text = [
    '# Rules',
    '- a list outside the required sections needs no tag',
    '**Lease.** Keep it alive. <!-- rule: enforced cmd:lease_lost -->',
    '## The work cycle (mandatory)',
    '1. `crew task next` <!-- rule: advice -->',
    '2. `crew task claim <id>`',
    'A paragraph in a required section needs no tag.',
    '## Boundaries',
    '- Stay in your area. <!-- rule: detected guard:outside_area -->',
    '- [ ] Never touch the rules. <!-- rule: enforced guard:protected_paths -->',
    '- A typo in the level. <!-- rule: enforce guard:protected_paths -->',
    '- A tag in the middle <!-- rule: advice --> of the line.',
    '- Advice names nothing. <!-- rule: advice guard:closes -->',
    '- Enforced names what enforces it. <!-- rule: enforced -->',
    '## Style',
    '- free text',
  ].join('\r\n');
  const { rules, untagged, malformed } = ruleTags(text);
  assert.deepEqual(rules, [
    { line: 3, section: '', level: 'enforced', kind: 'cmd', name: 'lease_lost' },
    { line: 5, section: 'The work cycle (mandatory)', level: 'advice', kind: null, name: null },
    { line: 9, section: 'Boundaries', level: 'detected', kind: 'guard', name: 'outside_area' },
    { line: 10, section: 'Boundaries', level: 'enforced', kind: 'guard', name: 'protected_paths' },
  ]);
  assert.deepEqual(untagged, [{ line: 6, section: 'The work cycle (mandatory)', text: '2. `crew task claim <id>`' }]);
  assert.deepEqual(malformed.map((m) => m.line), [11, 12, 13, 14]);
});

test('ruleRatio: (enforced + detected) / total, a number even with no tags', () => {
  const level = (l) => ({ level: l });
  assert.deepEqual(ruleRatio([level('enforced'), level('enforced'), level('detected'), level('advice')]), { enforced: 2, detected: 1, advice: 1, total: 4, ratio: 0.75 });
  assert.deepEqual(ruleRatio([]), { enforced: 0, detected: 0, advice: 0, total: 0, ratio: 0 });
});

test('the scan of src/ agrees with crew-guard: its problems are blocking rules, its advisories are reports', () => {
  const { enforced, detected } = ruleSources();
  // a PR made outside crew that changes code, a protected file and no test: crew-guard returns a problem and advisories
  const change = (filename) => ({ filename, status: 'modified', additions: 1, deletions: 0, changes: 1 });
  const v = evaluateGuard({ files: [change('src/app.js'), change('AGENTS.md')], body: '', headSha: 'e'.repeat(40) });
  assert.ok(v.problems.length && v.advisories.length, 'the fixture produces problems and advisories');
  for (const p of v.problems) assert.ok(enforced.guard.includes(p.rule) && !detected.guard.includes(p.rule), `${p.rule} blocks`);
  for (const a of v.advisories) assert.ok(detected.guard.includes(a.rule) && !enforced.guard.includes(a.rule), `${a.rule} is advisory`);
  // #80: what a human may waive is paperwork, and paperwork is reported, never blocking
  for (const r of WAIVABLE) assert.ok(detected.guard.includes(r) && !enforced.guard.includes(r), `the waivable rule ${r} is a report`);
  assert.ok(enforced.cmd.length && detected.digest.length, 'error codes and digest sections were found');
});

test('a tag that names a rule, an error code or a report the code does not have is a problem', () => {
  const sources = ruleSources();
  const tags = (...refs) => ruleTags(['## Forbidden', ...refs.map((r) => `- x <!-- rule: ${r} -->`)].join('\n')).rules;
  const real = ['advice', `enforced guard:${sources.enforced.guard[0]}`, `enforced cmd:${sources.enforced.cmd[0]}`, `detected guard:${sources.detected.guard[0]}`, `detected digest:${sources.detected.digest[0]}`];
  assert.deepEqual(tagProblems(tags(...real), sources), []);
  const missing = tagProblems(tags('enforced guard:no_such_rule', 'enforced cmd:no_such_code', 'detected guard:no_such_advisory', 'detected digest:no_such_section'), sources);
  assert.equal(missing.length, 4);
  for (const m of missing) assert.match(m, /nothing in src\/ is named no_such_/);
  // the level must match what the code does with the rule
  assert.match(tagProblems(tags(`enforced guard:${sources.detected.guard[0]}`), sources)[0], /does not block: tag it detected/);
  assert.match(tagProblems(tags(`detected guard:${sources.enforced.guard[0]}`), sources)[0], /blocks: tag it enforced/);
  // an unknown kind of enforcement or report
  assert.match(tagProblems(tags('enforced digest:gates'), sources)[0], /enforced takes guard:<name> or cmd:<name>/);
  assert.match(tagProblems(tags('detected nowhere:x'), sources)[0], /detected takes guard:<name> or digest:<name>/);
});

test('templates/product/AGENTS.md: every rule line of the work cycle, Boundaries, Forbidden and Definition of Done has a tag', () => {
  const text = template();
  for (const s of REQUIRED_SECTIONS) assert.ok(text.split(/\r?\n/).some((l) => l.startsWith(`## ${s}`)), `the section "## ${s}" is in the template`);
  const { untagged, malformed } = ruleTags(text);
  const where = (x) => `line ${x.line}: ${x.text.length > 90 ? `${x.text.slice(0, 90)}…` : x.text}`;
  assert.deepEqual(malformed.map(where), [], 'one tag per line, at its end: <!-- rule: enforced guard:<rule> | enforced cmd:<code> | detected <report>:<name> | advice -->');
  assert.deepEqual(untagged.map(where), [], 'end each of these rules with <!-- rule: enforced guard:<rule> | enforced cmd:<code> | detected <report>:<name> | advice -->');
});

test('templates/product/AGENTS.md: every tag names a crew-guard rule, an error code or a report that exists in src/', () => {
  assert.deepEqual(tagProblems(ruleTags(template()).rules, ruleSources()), []);
});

test('templates/product/AGENTS.md: the share of rules backed by code is a number and is printed', (t) => {
  const stats = ruleRatio(ruleTags(template()).rules);
  // tracked, not enforced: issue #19 names 80% as the target, and no threshold is asserted here
  t.diagnostic(`AGENTS.md rules backed by code: (${stats.enforced} enforced + ${stats.detected} detected) / ${stats.total} = ${(stats.ratio * 100).toFixed(1)}% (${stats.advice} advice)`);
  assert.equal(typeof stats.ratio, 'number');
  assert.ok(stats.total > 0, 'the template has rule tags');
  assert.ok(stats.ratio >= 0 && stats.ratio <= 1);
});
