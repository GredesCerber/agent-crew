// The discipline replay (#7, step 1), fetch step: one repository's merged PRs → one local JSON file holding the
// fields crew's pure rule functions read. Read-only: gh calls one after another, no GitHub search (it can return
// nothing for a repository while plain listing works), nothing is written to GitHub.
//
//   node evals/replay/fetch.js --repo <owner>/<name> [--out <file>] [--limit 1000]
//
// The file holds PR bodies, patches and logins. It defaults to .crew/replay/ (gitignored) and is never committed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { gh as realGh, git as realGit } from '../../src/core/exec.js';
import { linkedIssue, taskOfBranch, taskMarkers, PENDING_DIR } from '../../src/core/guard.js';

export const DATA_SCHEMA = 'crew-replay-data/v1';

/** Where the fetched file goes unless --out says otherwise: inside .crew/, which is gitignored. */
export const defaultOut = (repo) => join('.crew', 'replay', `${String(repo).replace('/', '__')}.json`);

// What crew guard asks gh for (src/commands/guard.js), plus the merge itself and the status contexts for pastGates.
const PR_FIELDS = 'number,body,createdAt,mergedAt,mergedBy,headRefOid,headRefName,baseRefOid,labels,comments,statusCheckRollup,author';
const FILES_JQ = '.[] | {filename, status, previous_filename, additions, deletions, changes, patch}';
const COMMITS_JQ = '.[] | {sha, message: .commit.message, parents: (.parents | length), login: .author.login}';
const ISSUE_JQ = '{body, labels: [.labels[].name], authorAssociation: .author_association, isPullRequest: has("pull_request")}';

const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
/** gh --paginate --jq output: one JSON value per line. null when a line is not JSON. */
const parseLines = (text) => {
  try { return String(text ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return null; }
};
const rollupEntry = (c) => (c.context !== undefined || c.__typename === 'StatusContext'
  ? { __typename: c.__typename, context: c.context, state: c.state, startedAt: c.startedAt }
  : { __typename: c.__typename, name: c.name, workflowName: c.workflowName, status: c.status, conclusion: c.conclusion, startedAt: c.startedAt, completedAt: c.completedAt });

/**
 * Fetch a repository's merged PRs. gh and git are injected (tests stub them); both take (args, { allowFail, input })
 * and return { code, stdout, stderr }, as src/core/exec.js does. A failed call is recorded in fetch.failures and
 * never thrown; a PR that could not be read completely is listed in fetch.skipped and left out, so the replay only
 * sees complete PRs. A missing crew.config.json or linked issue (HTTP 404) is an answer, stored as null.
 * → { schema, repo, fetchedAt, fetch: { calls, failures, skipped }, config, configCommits, issues, prs }
 */
export function fetchReplayData({ repo, limit = 1000, gh = realGh, git = realGit, now = () => new Date(), log = () => {} } = {}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(String(repo ?? ''))) throw new Error(`repo must be <owner>/<name>, got: ${repo}`);
  const api = `repos/${repo}`;
  let calls = 0;
  const failures = [];
  const call = (args, { pr = null, optional = false } = {}) => {
    calls++;
    const r = gh(args, { allowFail: true });
    if (r.code === 0) return { ok: true, stdout: r.stdout ?? '' };
    const missing = /HTTP 404/.test(r.stderr ?? '');
    if (!(optional && missing)) {
      const what = args.filter((a, i) => a !== '--jq' && args[i - 1] !== '--jq' && a !== '--json' && args[i - 1] !== '--json').join(' ');
      failures.push({ call: what, ...(pr ? { pr } : {}), error: String(r.stderr ?? '').split('\n')[0].slice(0, 200) });
    }
    return { ok: false, missing, stdout: '' };
  };
  // Git tells a real trailer from an "Agent:" line in the subject or the text; local, no network (as crew guard does).
  const agentOf = (message) => /^Agent:[ \t]*(\S[^\r\n]*)$/im.exec(git(['interpret-trailers', '--parse'], { input: message, allowFail: true }).stdout ?? '')?.[1]?.trim() ?? null;

  // The guard config comes from the default branch, as in CI. Its history shows whether it changed in the window.
  const rawConfig = call(['api', '-H', 'Accept: application/vnd.github.raw+json', `${api}/contents/crew.config.json`], { optional: true });
  const config = rawConfig.ok ? parse(rawConfig.stdout) : null;
  const history = call(['api', `${api}/commits?path=crew.config.json&per_page=100`, '--jq', '.[] | {sha, date: .commit.committer.date}'], { optional: true });
  const configCommits = history.ok ? parseLines(history.stdout) ?? [] : [];

  const list = call(['pr', 'list', '-R', repo, '--state', 'merged', '--limit', String(limit), '--json', 'number,mergedAt']);
  const numbers = (list.ok ? parse(list.stdout) ?? [] : []).map((p) => p.number).sort((a, b) => a - b);
  const issues = {};
  const prs = [];
  const skipped = [];
  for (const n of numbers) {
    log(`#${n}`);
    const viewed = call(['pr', 'view', String(n), '-R', repo, '--json', PR_FIELDS], { pr: n });
    const view = viewed.ok ? parse(viewed.stdout) : null;
    const filesOut = view ? call(['api', '--paginate', `${api}/pulls/${n}/files`, '--jq', FILES_JQ], { pr: n }) : null;
    const files = filesOut?.ok ? parseLines(filesOut.stdout) : null;
    const commitsOut = files ? call(['api', '--paginate', `${api}/pulls/${n}/commits`, '--jq', COMMITS_JQ], { pr: n }) : null;
    const commits = commitsOut?.ok ? parseLines(commitsOut.stdout) : null;
    if (!view || !files || !commits) { skipped.push(n); continue; }

    // The task the PR closes: its text, labels and who wrote it. Several PRs may share one; it is fetched once.
    const issueNo = linkedIssue(view.body) ?? taskOfBranch(view.headRefName); // #80: as crew guard finds the task
    if (issueNo && !(issueNo in issues)) {
      const got = call(['api', `${api}/issues/${issueNo}`, '--jq', ISSUE_JQ], { pr: n, optional: true });
      if (!got.ok && !got.missing) { skipped.push(n); continue; } // a transient error: the PR's replay would be inexact
      issues[issueNo] = got.ok ? parse(got.stdout) : null;
    }
    // Tests of a tests task that a code task must move (tests/pending/<T>/ in the base commit), as crew guard reads them.
    const tm = taskMarkers(issues[issueNo]?.body ?? '');
    let pendingFiles = [];
    if (tm.testsIssue && tm.taskId && view.baseRefOid) {
      const tree = call(['api', `${api}/git/trees/${view.baseRefOid}?recursive=1`, '--jq', '.tree[] | select(.type == "blob") | .path'], { pr: n });
      pendingFiles = tree.ok ? tree.stdout.split('\n').filter((p) => p.startsWith(`${PENDING_DIR}${tm.taskId}/`)) : [];
    }
    prs.push({
      number: view.number,
      body: view.body ?? '',
      createdAt: view.createdAt,
      mergedAt: view.mergedAt,
      mergedBy: Boolean(view.mergedBy), // presence only
      headRefOid: view.headRefOid,
      headRefName: view.headRefName ?? null,
      baseRefOid: view.baseRefOid ?? null,
      author: { login: view.author?.login ?? null },
      labels: (view.labels ?? []).map((l) => l.name),
      comments: (view.comments ?? []).map((c) => ({ author: { login: c.author?.login ?? null }, authorAssociation: c.authorAssociation, body: c.body ?? '', createdAt: c.createdAt })),
      // GitHub merge / "Update branch" commits need no Agent trailer
      commits: commits.filter((c) => (c.parents ?? 0) <= 1).map((c) => ({ sha: c.sha, agent: agentOf(c.message ?? ''), login: c.login ?? null })),
      statusCheckRollup: (view.statusCheckRollup ?? []).map(rollupEntry),
      files,
      issue: issueNo,
      pendingFiles,
    });
  }
  return { schema: DATA_SCHEMA, repo, fetchedAt: now().toISOString(), fetch: { calls, failures, skipped }, config, configCommits, issues, prs };
}

function main(argv) {
  const { values: v } = parseArgs({ args: argv, options: { repo: { type: 'string' }, out: { type: 'string' }, limit: { type: 'string' } } });
  if (!v.repo) {
    process.stderr.write('usage: node evals/replay/fetch.js --repo <owner>/<name> [--out <file>] [--limit 1000]\n');
    return 2;
  }
  const out = resolve(v.out ?? defaultOut(v.repo));
  const data = fetchReplayData({ repo: v.repo, limit: Number(v.limit) || 1000, log: (m) => process.stderr.write(`${m} `) });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(data)}\n`);
  const { calls, failures, skipped } = data.fetch;
  process.stderr.write('\n');
  process.stdout.write(`${JSON.stringify({ out, prs: data.prs.length, calls, failures: failures.length, skipped, failed_calls: failures.map((f) => `${f.call}: ${f.error}`) }, null, 2)}\n`);
  return data.prs.length ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
