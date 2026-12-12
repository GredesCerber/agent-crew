// #129: crew pr open ignored a failed risk label write, and the queue then read the PR as risk:med. In solo mode that
// handed a risk:high PR to an agent to merge. Now the write is checked, a re-run adds missing labels, and the queue
// treats a crew PR without a risk label as high (crew-guard already falls back to the task's label).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { prQueue, prRiskOf, riskOfPr } from '../src/core/queue.js';
import { missingPrLabels, addPrLabels, riskLabelNote } from '../src/commands/pr.js';
import { prLines } from '../src/commands/status.js';

const SHA = 'abcdef1234567';
const green = [{ name: 'check', conclusion: 'SUCCESS' }, { context: 'crew-guard', state: 'SUCCESS' }];
const CREW_BODY = 'Closes #1\n\n**Agent:** `claude/opus@pc`\n<!-- crew:pr version=0.22.0 -->';
const pr = ({ labels = [], body = CREW_BODY } = {}) => ({
  number: 7, title: 'x', body, headRefOid: SHA, createdAt: '2026-12-01T10:00:00Z', isDraft: false,
  author: { login: 'me' }, labels, comments: [], statusCheckRollup: green,
});
const solo = { hosts: ['claude'], solo: true, review: { approvals: 0, approvals_high: 0 } };

test('#129: a risk label on the PR wins', () => {
  assert.deepEqual(prRiskOf(pr({ labels: [{ name: 'risk:low' }] })), { risk: 'low', unlabeled: false });
  assert.deepEqual(prRiskOf(pr({ labels: ['risk:high'] })), { risk: 'high', unlabeled: false });
});

test('#129: a crew PR without a risk label is treated as high and flagged', () => {
  assert.deepEqual(prRiskOf(pr()), { risk: 'high', unlabeled: true });
  assert.deepEqual(prRiskOf(pr({ body: 'Closes #1\n<!-- crew:pr version=0.22.0 -->' })), { risk: 'high', unlabeled: true }, 'the version stamp alone marks a crew PR');
  assert.deepEqual(prRiskOf(pr({ labels: [{ name: 'risk:bogus' }] })), { risk: 'high', unlabeled: true }, 'a label crew does not know counts as missing');
  assert.equal(riskOfPr(pr()), 'high');
});

test('#129: a PR a person opened by hand without a risk label stays med', () => {
  assert.deepEqual(prRiskOf(pr({ body: 'Fix the typo' })), { risk: 'med', unlabeled: false });
  assert.deepEqual(prRiskOf({ number: 1 }), { risk: 'med', unlabeled: false });
});

test('#129: solo: an unlabeled crew PR waits for the person instead of going to an agent', () => {
  const [x] = prQueue([pr()], { me: 'claude/opus@other', config: solo });
  assert.equal(x.kind, 'merge');
  assert.equal(x.risk, 'high');
  assert.equal(x.human, true);
  assert.equal(x.risk_unlabeled, true);
  const [labeled] = prQueue([pr({ labels: [{ name: 'risk:high' }] })], { me: 'claude/opus@other', config: solo });
  assert.equal(labeled.risk_unlabeled, undefined, 'a labeled PR carries no flag');
});

test('#129: team: an unlabeled crew PR needs the high number of approvals', () => {
  const config = { hosts: ['claude', 'codex'], review: { approvals: 1, approvals_high: 2 } };
  const [x] = prQueue([pr()], { me: 'codex@pc', config });
  assert.equal(x.kind, 'review');
  assert.equal(x.need, 2);
  assert.equal(x.risk_unlabeled, true);
});

test('#129: crew status says the label is missing', () => {
  const [line] = prLines([pr()], { config: solo });
  assert.match(line, /risk label missing, treated as high/);
  assert.match(line, /gh pr edit 7 --add-label risk:/);
});

test('#129: missing labels: risk first, nothing that is already there is replaced', () => {
  assert.deepEqual(missingPrLabels([], { risk: 'high', vendor: 'claude' }), ['risk:high', 'agent:claude']);
  assert.deepEqual(missingPrLabels([{ name: 'risk:low' }, { name: 'agent:codex' }], { risk: 'high', vendor: 'claude' }), [], 'the PR label wins: crew-guard reads it first');
  assert.deepEqual(missingPrLabels([{ name: 'agent:claude' }], { risk: 'med', vendor: 'claude' }), ['risk:med']);
  assert.deepEqual(missingPrLabels(undefined, { risk: 'low' }), ['risk:low']);
});

test('#129: each label is its own call, so a failed agent label does not take the risk label with it', () => {
  const calls = [];
  const sh = (args) => { calls.push(args); return args.includes('agent:claude') ? { code: 1, stderr: "could not add label: 'agent:claude' not found" } : { code: 0 }; };
  assert.equal(addPrLabels(12, ['risk:high', 'agent:claude'], sh), null, 'only a failed risk label is worth a warning');
  assert.deepEqual(calls, [['pr', 'edit', '12', '--add-label', 'risk:high'], ['pr', 'edit', '12', '--add-label', 'agent:claude']]);
});

test('#129: a failed risk label write comes back as a note that says what to run', () => {
  const sh = (args) => (args.includes('risk:high') ? { code: 1, stderr: "could not add label: 'risk:high' not found\nmore" } : { code: 0 });
  const note = addPrLabels('https://github.com/o/r/pull/12', ['risk:high', 'agent:claude'], sh);
  assert.equal(note, riskLabelNote('risk:high', { code: 1, stderr: "could not add label: 'risk:high' not found\nmore" }));
  assert.match(note, /risk:high/);
  assert.match(note, /not found/);
  assert.ok(!note.includes('more'), 'only the first line of what gh said');
  assert.match(note, /treats it as risk:high/);
  assert.match(note, /crew pr open again/);
  assert.match(note, /crew labels sync/);
});
