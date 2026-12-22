// #230: one agent under two names must not approve its own PR; two real agents must not get stuck. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { distinctReviewers, isOtherVendor, mayBeAuthor, notOtherVendor, vendorNames, whoIs } from '../src/core/reviewer.js';
import { evaluateGuard, reviewCountsNow, reviewMarker, reviewPolicy, reviewState } from '../src/core/guard.js';
import { prQueue } from '../src/core/queue.js';
import { prReview } from '../src/commands/pr.js';
import { prsView } from '../src/core/board-views.js';
import { baseAgentId } from '../src/core/config.js';
import antigravity from '../adapters/antigravity/adapter.js';

const SHA = 'a'.repeat(40);
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const TWO = { hosts: ['claude', 'codex'] };
const ONE = { hosts: ['claude'] };
const counts = (author, me, config, min, extra = {}) => reviewCountsNow({ headSha: SHA, author, me, verdict: 'approve', policy: reviewPolicy(config), prCreatedAt: ago(min), ...extra });
const said = (agent, verdict = 'approve', login = 'dev') => ({ body: reviewMarker({ verdict, agent, sha: SHA }), author: { login }, authorAssociation: 'MEMBER', createdAt: ago(1) });

// author, reviewer, two hosts now, two hosts after the fallback, one host
const TABLE = [
  ['antigravity/m@pc', 'gemini@pc', false, false, false],
  ['claude/opus@pc', 'claude@pc', false, false, false],
  ['claude@pc', 'claude/opus@pc', false, false, false],
  ['codex/x@pc', 'codex@pc', false, false, false],
  ['claude/default@pc', 'claude/opus@pc', false, false, false],
  ['claude/opus', 'claude@pc', false, false, false],
  ['claude#2', 'claude/opus@pc', false, false, false],
  ['claude/opus@123456', 'claude@123456', false, false, false],
  ['claude@20260101', 'claude/opus@20260101', false, false, false],
  ['claude opus@pc', 'claude@pc', false, false, false],
  ['claude opus@20260101', 'claude/opus@20260101', false, false, false],
  ['claude/opus @pc', 'claude@pc', false, false, false],
  ['claude (opus )@pc', 'claude/opus@pc', false, false, false],
  ['codex@123456', 'claude@123456', true, true, true],
  ['claude (claude-haiku-5-5)@pc', 'claude/opus@pc', false, true, true],
  ['codex@pc', 'human@pc', false, false, false],
  ['claude@pc', 'claude@pc#2', false, false, false],
  ['Claude/Opus@PC', 'claude@pc#3', false, false, false],
  ['claude/opus@pc', 'claude/haiku@pc', false, true, true],
  ['claude@anna', 'claude@petya', false, true, true],
  ['claude/x@pc-w11', 'claude/x@pc-w22', false, true, true],
  ['claude/default@pc-w11', 'claude/opus@pc', false, true, true],
  ['claude@pc', 'cloude@pc', false, true, true],
  ['cloude@pc', 'claude@pc', false, true, true],
  ['claude@pc', 'codex@pc', true, true, true],
  ['antigravity/m@pc', 'claude@pc', true, true, true],
  ['human@pc', 'claude@pc', true, true, true],
  ['codex@anna', 'human@petya', true, true, true],
];

test('who may review whom: now, after the fallback time, and in a project with one host', () => {
  for (const [author, me, now, later, single] of TABLE) {
    assert.deepEqual([counts(author, me, TWO, 1), counts(author, me, TWO, 31), counts(author, me, ONE, 1)], [now, later, single], `${author} reviewed by ${me}`);
  }
});

test('crew pr review, crew-guard and the queue give one answer', () => {
  for (const [author, me, now] of TABLE) {
    const pr = { number: 7, title: 't', state: 'OPEN', url: 'u', body: `Closes #1\n\n**Agent:** \`${author}\``, headRefOid: SHA, commits: [], comments: [], createdAt: ago(1), author: { login: 'dev' }, labels: [{ name: 'risk:med' }], statusCheckRollup: [] };
    const posted = [];
    const r = prReview.run({ pr: 7, verdict: 'approve', expected_head: SHA }, { agentId: () => me, tty: () => false, loadConfig: () => ({ config: TWO, root: '.' }), ghJson: () => pr, gh: (a) => posted.push(a) });
    const self = mayBeAuthor(me, author);
    assert.equal(r.error?.code ?? null, self ? 'self_review' : null, `${author} by ${me}`);
    assert.equal(posted.length, self ? 0 : 1, 'a verdict that can never count is not posted');
    if (!self) assert.equal(r.artifacts.counted_now, now, `${author} by ${me}`);
    const q = prQueue([pr], { me, login: 'dev', config: TWO }).find((x) => x.kind === 'review');
    assert.equal(q.reviewable, now, `queue: ${author} by ${me}`);
    const g = evaluateGuard({ files: [], commits: [], body: pr.body, issueBody: '', comments: [said(me)], headSha: SHA, risk: 'med', createdAt: pr.createdAt, config: TWO });
    assert.equal(g.review.approvals.length === 1, now, `guard: ${author} by ${me}`);
    if (self) assert.match(g.description, /not counted, may be the author/);
  }
});

test('the refusal tells a nameless terminal and a second name apart, and never how to rename oneself past it', () => {
  const run = (author, me) => prReview.run({ pr: 7, verdict: 'approve', expected_head: SHA }, { agentId: () => me, tty: () => false, loadConfig: () => ({ config: TWO, root: '.' }), gh: () => assert.fail('posted'),
    ghJson: () => ({ state: 'OPEN', headRefOid: SHA, body: `**Agent:** \`${author}\``, commits: [], comments: [], createdAt: ago(1) }) });
  assert.match(run('codex@pc', 'human@pc').error.retry, /a person: type it yourself in a terminal window and add --person/);
  const r = run('claude/opus@pc', 'claude@pc');
  assert.match(r.summary, /claude\/opus@pc.*claude@pc/);
  assert.match(r.error.stop_when, /do not change your name/);
});

test('a person who says so may review an agent\'s PR on the same machine, but not their own', () => {
  const run = (author, tty, { person = true, me = 'human@pc' } = {}) => {
    const posted = [];
    const r = prReview.run({ pr: 7, verdict: 'approve', expected_head: SHA, person }, { agentId: () => me, tty: () => tty, loadConfig: () => ({ config: TWO, root: '.' }), gh: (a) => posted.push(a.at(-1)),
      ghJson: () => ({ state: 'OPEN', headRefOid: SHA, body: `**Agent:** \`${author}\``, commits: [], comments: [], createdAt: ago(1) }) });
    return { r, posted };
  };
  const { r, posted } = run('codex@pc', true);
  assert.equal(r.artifacts.counted_now, true);
  assert.match(posted[0], /crew:review verdict=approve agent=human@pc sha=a+ via=person -->/);
  // crew-guard in CI reads the same from the marker
  const state = reviewState([{ ...said('human@pc'), body: posted[0] }], { headSha: SHA, author: 'codex@pc', policy: reviewPolicy(TWO), prCreatedAt: ago(1) });
  assert.deepEqual(state.approvals, ['human@pc']);
  assert.equal(run('codex@pc', false).r.error.code, 'bad_input', 'not in a terminal window');
  assert.equal(run('codex@pc', true, { person: false }).r.error.code, 'self_review', 'a terminal alone proves nothing: agents can have one');
  assert.equal(run('codex@pc', true, { me: 'claude@pc' }).r.error.code, 'bad_input', 'an agent with a name is not a person');
  assert.deepEqual([run('codex@pc', false).posted, run('codex@pc', true, { person: false }).posted], [[], []]);
  const board = prsView([{ number: 7, title: 't', body: '**Agent:** `codex@pc`', headRefOid: SHA, comments: [{ ...said('human@pc'), body: posted[0] }], createdAt: ago(1), labels: [], statusCheckRollup: [], commits: [] }], { config: TWO });
  assert.equal(board[0].reviews[0].own, false, 'the board shows it as a real review');
  const viaCommit = prsView([{ number: 8, title: 't', body: '**Agent:** `codex@pc`', headRefOid: SHA, comments: [said('claude@pc')], createdAt: ago(1), labels: [], statusCheckRollup: [], commits: [{ messageHeadline: 'x', messageBody: 'Agent: claude/opus@pc' }] }], { config: TWO });
  assert.equal(viaCommit[0].reviews[0].own, true, 'a writer named only in a commit, as crew-guard sees it');
  assert.equal(run('human@pc', true).r.error.code, 'self_review');
});

test('a PR that names no agent: an unknown vendor still waits', () => {
  const state = (agent) => reviewState([said(agent)], { headSha: SHA, author: null, prLogin: 'someone', policy: reviewPolicy(TWO), prCreatedAt: ago(1) }).approvals.length;
  assert.deepEqual([state('claude@pc'), state('cloude@pc')], [1, 0]);
});

test('an agent named only in a commit is a writer too, and any one writer is enough', () => {
  const commits = [{ agent: 'claude/opus@pc' }];
  assert.equal(counts('codex@pc', 'claude@pc', TWO, 31, { commits }), false);
  assert.equal(counts('codex@pc', 'gemini@pc', TWO, 1, { commits }), true);
});

test('two approvals need two agents', () => {
  const state = (...c) => reviewState(c, { headSha: SHA, author: 'codex@pc', policy: reviewPolicy(TWO), prCreatedAt: ago(1) });
  assert.deepEqual(state(said('claude@pc'), said('claude/opus@pc')).approvals, ['claude/opus@pc']);
  assert.deepEqual(state(said('gemini@pc'), said('antigravity/m@pc')).approvals, ['antigravity/m@pc']);
  assert.deepEqual(state(said('claude@pc'), said('claude/opus@pc'), said('claude/haiku@pc')).approvals, ['claude/opus@pc', 'claude/haiku@pc'], 'a bare name does not hide that two models are two');
  assert.deepEqual(state(said('claude@pc'), said('gemini@pc')).approvals, ['claude@pc', 'gemini@pc']);
  const accounts = state(said('claude@pc', 'approve', 'anna'), said('claude/opus@pc', 'approve', 'petya'));
  assert.deepEqual([accounts.approvals.length, accounts.accounts], [2, ['anna', 'petya']], 'two GitHub accounts are two people');
  assert.deepEqual(distinctReviewers([]), []);
  // whoever writes first, the number is the same
  const orders = (x) => (x.length < 2 ? [x] : x.flatMap((y, i) => orders([...x.slice(0, i), ...x.slice(i + 1)]).map((z) => [y, ...z])));
  const n = (ids) => distinctReviewers(ids.map((agent) => ({ agent, login: 'dev' }))).length;
  const pool = ['claude/opus', 'claude/opus@a', 'claude/opus@b', 'claude/haiku@a', 'claude@a', 'claude', 'gemini@a', 'antigravity/m@a', 'human@a', 'human', 'cloude@a', 'codex/x@a-w1', 'codex/x@a-w2'];
  for (const a of pool) for (const b of pool) for (const c of pool) for (const d of pool) {
    if (new Set([a, b, c, d]).size < 4 || !(a < b && b < c && c < d)) continue;
    assert.equal(new Set(orders([a, b, c, d]).map(n)).size, 1, [a, b, c, d].join(', '));
  }
  for (const [ids, want] of [[['claude/opus', 'claude/opus@a', 'claude/opus@b'], 2], [['human@pc', 'claude@pc', 'gemini@pc'], 2], [['claude@pc', 'claude/opus@pc', 'claude/haiku@pc', 'human@pc'], 2], [['gemini@pc', 'antigravity/m@pc', 'claude'], 2]]) {
    for (const o of orders(ids)) assert.equal(n(o), want, o.join(', '));
  }
});

test('a second approval that adds nothing says so, in crew pr review and in the queue', () => {
  const pr = { number: 7, title: 't', state: 'OPEN', body: '**Agent:** `codex@pc`', headRefOid: SHA, commits: [], comments: [said('claude/opus@pc')], createdAt: ago(1), author: { login: 'dev' }, labels: [{ name: 'risk:med' }], statusCheckRollup: [] };
  const r = prReview.run({ pr: 7, verdict: 'approve', expected_head: SHA }, { agentId: () => 'claude@pc', tty: () => false, login: () => 'dev', loadConfig: () => ({ config: TWO, root: '.' }), ghJson: () => pr, gh: () => {} });
  assert.match(r.summary, /adds no approval/);
  const petya = prReview.run({ pr: 7, verdict: 'approve', expected_head: SHA }, { agentId: () => 'claude@pc', tty: () => false, login: () => 'petya', loadConfig: () => ({ config: TWO, root: '.' }), ghJson: () => pr, gh: () => {} });
  assert.equal(petya.artifacts.counted_now, true, 'as crew-guard will count it');
  assert.doesNotMatch(r.summary, /same vendor as a writer/);
  const q = (me) => prQueue([pr], { me, login: 'dev', config: { ...TWO, review: { approvals: 2 } } })[0];
  assert.match(q('claude@pc').why_not, /may be yours under another name/);
  assert.equal(q('gemini@pc').reviewable, true);
  const after = (first, me, login = 'dev') => prQueue([{ ...pr, comments: [said(first)] }], { me, login, config: { ...TWO, review: { approvals: 2 } } })[0];
  assert.match(after('claude@pc', 'claude/opus@pc').why_not, /may be yours/, 'also when the new name says more');
  assert.match(after('gemini@pc', 'antigravity@pc').why_not, /already reviewed/);
  assert.equal(after('claude@pc', 'claude/opus@pc', 'petya').reviewable, true, 'another GitHub account is another person');
  assert.match(prQueue([{ ...pr, comments: [] }], { me: 'codex/x@pc', login: 'dev', config: TWO })[0].why_not, /your own PR under another name/);
});

test('the status text stays whole: the note about a second name goes last', () => {
  const g = evaluateGuard({ files: [], commits: [], body: '**Agent:** `claude/opus@pc`', issueBody: '', comments: [said('claude@pc')], headSha: SHA, risk: 'med', createdAt: ago(1), config: TWO });
  assert.ok(g.description.length <= 140);
  assert.match(g.description, /waiting for review by an agent from another vendor: 0\/1/);
});

test('an @ inside a model id is not the machine: one agent does not clear another\'s verdict', () => {
  assert.deepEqual([whoIs('claude/m@20260101@pc-w1').model, whoIs('claude/m@20260101@pc-w1').machine, whoIs('claude/m@20260101').machine], ['m@20260101', 'pc-w1', '']);
  const state = reviewState([said('claude/m@2025@pc-w1', 'changes'), said('claude/m@2025@pc-w2')], { headSha: SHA, author: 'codex@pc', policy: reviewPolicy(TWO), prCreatedAt: ago(1) });
  assert.deepEqual([state.changes, state.approvals], [['claude/m@2025@pc-w1'], ['claude/m@2025@pc-w2']]);
});

test('a name with a space survives the marker', () => {
  const state = reviewState([said('claude (claude-haiku-5-5)@pc')], { headSha: SHA, author: 'codex@pc', policy: reviewPolicy(TWO), prCreatedAt: ago(1) });
  assert.equal(state.approvals.length, 1);
  assert.equal(mayBeAuthor(state.approvals[0], 'claude (claude-haiku-5-5)@pc'), true);
  for (const id of ['claude opus@pc', 'claude (haiku 5)@pc', ' claude (x)@pc', 'claude/opus@pc']) {
    const agent = /agent=(\S+) sha=/.exec(reviewMarker({ verdict: 'approve', agent: id, sha: SHA }))[1];
    assert.deepEqual(whoIs(agent), whoIs(id), id);
  }
  assert.equal(distinctReviewers([{ agent: 'claude/opus@pc', login: 'dev' }, { agent: 'claude@pc', login: 'dev' }]).length, 1);
});

test('any id reads the same before and after the marker', () => {
  const parts = ['claude', 'opus', 'human', 'cloude', 'pc', '123456', '20260101', 'default', ' ', '  ', '/', '@', '(', ')', '#2', '-w12', ''];
  let seed = 230;
  const pick = () => parts[(seed = (seed * 1103515245 + 12345) % 2147483648) % parts.length];
  for (let i = 0; i < 4000; i++) {
    const id = Array.from({ length: 1 + (i % 7) }, pick).join('');
    const agent = /agent=(\S*) sha=/.exec(reviewMarker({ verdict: 'approve', agent: id, sha: SHA }))[1];
    assert.deepEqual(whoIs(agent), whoIs(id), JSON.stringify(id));
    if (id.trim()) assert.equal(mayBeAuthor(agent, id), true, JSON.stringify(id));
  }
});

test('spaces, slashes and brackets between the words of a name make no second agent', () => {
  const gaps = ['/', ' ', ' (', '( ', ' / ', '//', ') ', ' ( '];
  let seed = 42;
  const gap = () => gaps[(seed = (seed * 1103515245 + 12345) % 2147483648) % gaps.length];
  for (const machine of ['pc', '123456', 'pc-w12']) {
    for (let i = 0; i < 400; i++) {
      const id = `claude${gap()}opus${gap()}5${['', ')', ' )', ' '][i % 4]}@${machine}`;
      assert.deepEqual(whoIs(id), { vendor: 'claude', known: true, model: 'opus/5', machine }, id);
    }
  }
});

test('Codex keeps its name where it reads no project config', () => {
  assert.match(baseAgentId({ CODEX_THREAD_ID: 'x' }), /^codex@/);
  assert.match(baseAgentId({ CODEX_THREAD_ID: 'x', CREW_AGENT: 'codex/m' }), /^codex\/m@/);
  assert.match(baseAgentId({ CODEX_THREAD_ID: 'x', CLAUDECODE: '1' }), /^claude@/);
  assert.match(baseAgentId({}), /^human@/);
});

test('one agent under two vendor names has one verdict, the latest', () => {
  const state = reviewState([said('gemini@pc', 'changes'), said('antigravity@pc')], { headSha: SHA, author: 'codex@pc', policy: reviewPolicy(TWO), prCreatedAt: ago(1) });
  assert.deepEqual([state.changes, state.approvals], [[], ['antigravity@pc']]);
});

test('changes requested under a second name of the author do not block, a real reviewer\'s do', () => {
  const state = (c) => reviewState([c], { headSha: SHA, author: 'claude/opus@pc', policy: reviewPolicy(TWO), prCreatedAt: ago(1) });
  assert.deepEqual(state(said('claude@pc', 'changes')).changes, []);
  assert.deepEqual(state(said('codex@pc', 'changes')).changes, ['codex@pc']);
});

test('vendor names come from the adapters; core names none', (t) => {
  const names = vendorNames();
  assert.deepEqual([names.get('antigravity'), names.get('gemini'), names.get('claude'), names.get('codex')], ['gemini', 'gemini', 'claude', 'codex']);
  const mcp = JSON.parse(antigravity.generate({ root: '/p', config: {}, roles: [], skills: [], frontmatter: () => ({}), platform: 'linux' }).find((f) => f.path.endsWith('mcp_config.json')).content);
  assert.equal(mcp.mcpServers.crew.env.CREW_AGENT, names.get('antigravity'), 'vendor.json and the adapter agree');
  assert.doesNotMatch(readFileSync(new URL('../src/core/reviewer.js', import.meta.url), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, ''), /claude|codex|gemini|antigravity/);
  const dir = mkdtempSync(join(tmpdir(), 'crew-230-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const h of ['alpha', 'beta']) mkdirSync(join(dir, h));
  writeFileSync(join(dir, 'beta', 'vendor.json'), '{"vendor":"Gamma"}');
  for (const [h, text] of [['broken', '{'], ['empty', '{}'], ['odd', '{"vendor":7}']]) { mkdirSync(join(dir, h)); writeFileSync(join(dir, h, 'vendor.json'), text); }
  writeFileSync(join(dir, 'README.md'), 'not a host');
  const own = vendorNames(dir);
  assert.deepEqual([own.get('alpha'), own.get('beta'), own.get('gamma')], ['alpha', 'gamma', 'gamma']);
  assert.deepEqual([own.get('broken'), own.get('empty'), own.get('odd'), own.has('readme.md'), own.has('undefined')], ['broken', 'empty', 'odd', false, false]);
  assert.equal(isOtherVendor('claude@pc', ['alpha@pc'], own), false, 'not one of these hosts');
  assert.match(notOtherVendor('cloude@pc', ['codex@pc']), /does not know the vendor in "cloude"/);
  assert.deepEqual(whoIs('claude (claude-haiku-5-5)@pc'), { vendor: 'claude', known: true, model: 'claude-haiku-5-5', machine: 'pc' });
});
