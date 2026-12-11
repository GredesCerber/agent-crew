// #94, command_failed: the summary names the command, not its payload (a comment or PR body could be hundreds of
// words, and the cause came after them), and a network failure says "run it again" instead of "stop".
// No network: a fake spawn answers every call.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { run, commandLabel, networkFailure } from '../src/core/exec.js';

const failing = (stderr, status = 1) => () => ({ status, stdout: '', stderr });
const caught = (cmd, args, stderr, status) => {
  try {
    run(cmd, args, { spawn: failing(stderr, status) });
  } catch (e) {
    return e.toResult();
  }
  assert.fail('run did not throw');
};

const BODY = `## Handoff\n\n${'Reduce the linked chart height from 200 to about 160 px on screens below 1100 px. '.repeat(6)}`;

test('#94: a long body is not in the summary; the summary ends with the exit code', () => {
  const r = caught('gh', ['issue', 'comment', '5', '--body', BODY], 'boom', 1);
  assert.equal(r.error.code, 'command_failed');
  assert.ok(r.summary.length < 200, r.summary);
  assert.match(r.summary, /exited with code 1$/);
  assert.ok(!r.summary.includes('linked chart'), r.summary);
  assert.match(r.summary, /^gh issue comment 5 --body <\d+ chars>/);
});

test('#94: key=value keeps its key', () => {
  assert.equal(commandLabel('gh', ['api', '-f', `body=${'x'.repeat(80)}`]), 'gh api -f body=<80 chars>');
});

test('#94: short arguments stay as they are', () => {
  const branch = 'crew/289-scientific-instrument-pilot-compact-orbi';
  assert.equal(commandLabel('git', ['push', '-u', 'origin', branch]), `git push -u origin ${branch}`);
  assert.equal(commandLabel('gh', ['issue', 'comment', '5', '--body', 'done']), 'gh issue comment 5 --body done');
});

test('#94: a text with a newline is shortened even when short', () => {
  assert.equal(commandLabel('git', ['commit', '-m', 'a\nb']), 'git commit -m <3 chars>');
});

test('#94: many arguments still give a bounded summary', () => {
  const label = commandLabel('gh', Array.from({ length: 80 }, (_, i) => `arg${i}`));
  assert.ok(label.length <= 160, label);
  assert.match(label, /…$/);
});

test('#94: a network timeout carries a retry instead of "stop and report"', () => {
  const r = caught('gh', ['issue', 'comment', '5', '--body', BODY],
    'Post "https://api.github.com/graphql": dial tcp 140.82.121.5:443: connectex: A connection attempt failed because the connected party did not properly respond after a period of time', 1);
  assert.equal(r.error.code, 'command_failed');
  assert.ok(r.error.retry, 'retry is set');
  assert.notDeepEqual(r.next_actions, ['stop and report in the issue']);
  assert.match(r.error.stop_when, /3 times|three times/);
});

test('#94: what counts as a network failure', () => {
  for (const s of [
    'dial tcp: lookup api.github.com: no such host',
    'fatal: unable to access \'https://github.com/x/y.git/\': Could not resolve host: github.com',
    'error connecting to api.github.com',
    'read tcp 10.0.0.2:5000->140.82.121.5:443: wsarecv: An existing connection was forcibly closed by the remote host.',
    'net/http: TLS handshake timeout',
    'HTTP 502: Bad Gateway (https://api.github.com/graphql)',
    'HTTP 503: Service Unavailable',
    'fatal: unable to access: Failed to connect to github.com port 443 after 21045 ms: Timed out',
    'connection reset by peer',
    'i/o timeout',
  ]) assert.ok(networkFailure(s), s);
  for (const s of [
    "fatal: '$GIT_DIR' too big",
    'HTTP 404: Not Found',
    'HTTP 422: Validation Failed',
    'error: failed to push some refs',
    'GraphQL: Could not resolve to an issue or pull request with the number of 999',
    '',
  ]) assert.ok(!networkFailure(s), s);
});

test('#94: only gh and git failures count as network ones; a bare "timed out" never does', () => {
  assert.ok(!networkFailure('test timed out after 30000 ms', 'gh'));
  assert.ok(!networkFailure('dial tcp 1.2.3.4:443: i/o timeout', 'npm'));
  assert.ok(networkFailure('dial tcp 1.2.3.4:443: i/o timeout', 'git'));
  const r = caught('npm', ['test'], 'hook timed out', 1);
  assert.equal(r.error.retry, null);
});

test('#94: the retry says to check that the last attempt did not already go through', () => {
  const r = caught('gh', ['pr', 'create', '--title', 'x'], 'HTTP 502: Bad Gateway', 1);
  assert.match(r.error.retry, /did not already go through/);
});

test('#94: the cut does not split a character', () => {
  const label = commandLabel('gh', Array.from({ length: 60 }, () => '😀😀'));
  assert.ok(!/[\uD800-\uDBFF]…$/.test(label), label);
  assert.equal(Array.from(label).length, 160);
});

test('#94: any other failure keeps retry null and the stop hint', () => {
  const r = caught('git', ['push', '-u', 'origin', 'crew/1-x'], "fatal: '$GIT_DIR' too big | fatal: remote helper 'https' aborted session", 128);
  assert.equal(r.error.retry, null);
  assert.deepEqual(r.next_actions, ['stop and report in the issue']);
  assert.equal(r.summary, 'git push -u origin crew/1-x exited with code 128');
});
