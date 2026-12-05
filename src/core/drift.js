// Workflow drift (#29): did a shell command go around the crew workflow with a raw git/gh mutation?
// Host-neutral and without guessing: an adapter's hook hands over the command an agent's shell ran, crew answers with
// a finding for the person at the keyboard. The command line is parsed, never matched as text, and only a git/gh call
// that stands as a command of its own counts: what hides in bash -c, $(...), xargs or another repo is not reported.
// A finding is advice. The gates stay where they are: crew commit, crew pr open, crew-guard.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, posix, win32 } from 'node:path';

/**
 * A PowerShell command line rewritten so that simpleCommands (a POSIX reader) sees the same commands. Only what the
 * two shells read differently changes: a here-string (@' ... '@ or @" ... "@, the closing mark at the start of a line)
 * is one argument whatever its lines hold, so it becomes ''; a backtick is PowerShell's escape, not a substitution:
 * at the end of a line it continues the line, before another character it becomes a backslash. Separators (; && || |),
 * quotes and $( ) read alike, and a command without these marks comes back unchanged.
 */
export function fromPowerShell(line) {
  const s = typeof line === 'string' ? line : '';
  return s
    .replace(/@(['"])[ \t]*\r?\n(?:[\s\S]*?\r?\n)?\1@/g, "''")
    .replace(/`(\r?\n|[\s\S])?/g, (_, next) => (next === undefined ? '' : /\n/.test(next) ? ' ' : `\\${next}`));
}

/**
 * The words of each simple command of a shell line, in order. Text inside quotes, $(...), backticks, heredoc bodies
 * and comments is never a command; redirections and their targets are dropped. A substitution inside a word is kept
 * as "$()", so a word that was computed is recognisable as not literal.
 */
export function simpleCommands(line) {
  const s = typeof line === 'string' ? line : '';
  const out = [];
  const docs = []; // heredocs opened so far: their bodies start after the next newline
  let i = 0;
  let words = [];
  let cur = null;
  let skip = false; // the next word is the target of a redirection

  function single() { // at the opening '
    const end = s.indexOf("'", i + 1);
    const text = s.slice(i + 1, end < 0 ? s.length : end);
    i = end < 0 ? s.length : end + 1;
    return text;
  }
  function backtick() { // at the opening `
    i++;
    while (i < s.length && s[i] !== '`') i += s[i] === '\\' ? 2 : 1;
    i++;
  }
  function heredoc() { // at <<
    i += 2;
    const tabs = s[i] === '-';
    if (tabs) i++;
    while (s[i] === ' ' || s[i] === '\t') i++;
    let delim = '';
    while (i < s.length && !/[\s;&|()<>]/.test(s[i])) {
      if (!'\'"\\'.includes(s[i])) delim += s[i];
      i++;
    }
    if (delim) docs.push({ delim, tabs });
  }
  function bodies() { // right after a newline: skip the bodies of the heredocs opened before it
    for (const d of docs.splice(0)) {
      while (i < s.length) {
        const nl = s.indexOf('\n', i);
        const text = s.slice(i, nl < 0 ? s.length : nl).replace(/\r$/, '');
        i = nl < 0 ? s.length : nl + 1;
        if ((d.tabs ? text.replace(/^\t+/, '') : text) === d.delim) break;
      }
    }
  }
  function subst() { // at $( : to the matching )
    i += 2;
    for (let depth = 1; i < s.length && depth > 0;) {
      const c = s[i];
      if (c === '\\') i += 2;
      else if (c === "'") single();
      else if (c === '"') double();
      else if (c === '`') backtick();
      else if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') heredoc();
      else if (c === '\n') { i++; bodies(); }
      else {
        if (c === '(') depth++;
        else if (c === ')') depth--;
        i++;
      }
    }
  }
  function double() { // at the opening "
    let text = '';
    i++;
    while (i < s.length && s[i] !== '"') {
      if (s[i] === '\\' && '$`"\\\n'.includes(s[i + 1] ?? '')) { text += s[i + 1] === '\n' ? '' : s[i + 1] ?? ''; i += 2; }
      else if (s[i] === '$' && s[i + 1] === '(') { subst(); text += '$()'; }
      else if (s[i] === '`') { backtick(); text += '$()'; }
      else text += s[i++];
    }
    i++;
    return text;
  }
  const add = (text) => { cur = (cur ?? '') + text; };
  const endWord = () => {
    if (cur === null) return;
    if (!skip) words.push(cur);
    skip = false;
    cur = null;
  };
  const endCommand = () => {
    endWord();
    skip = false;
    if (words.length) out.push(words);
    words = [];
  };
  const dropFd = () => { // 2>file: the 2 is a file descriptor, not an argument
    if (cur !== null && /^\d+$/.test(cur)) cur = null;
    else endWord();
  };

  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      if (s[i + 1] === '\n') i += 2;
      else if (s[i + 1] === '\r' && s[i + 2] === '\n') i += 3;
      else { add(s[i + 1] ?? ''); i += 2; }
    } else if (c === "'") add(single());
    else if (c === '"') add(double());
    else if (c === '$' && s[i + 1] === '(') { subst(); add('$()'); }
    else if (c === '`') { backtick(); add('$()'); }
    else if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; }
    else if (c === '\n') { endCommand(); i++; bodies(); }
    else if (c === '#' && cur === null) { const nl = s.indexOf('\n', i); i = nl < 0 ? s.length : nl; }
    else if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') { dropFd(); heredoc(); }
    else if (c === '<' || c === '>' || (c === '&' && s[i + 1] === '>')) {
      dropFd();
      while (i < s.length && '<>&|'.includes(s[i])) i++;
      skip = true;
    } else if (';&|()'.includes(c)) { endCommand(); i++; }
    else { add(c); i++; }
  }
  endCommand();
  return out;
}

// words that may stand before the command itself: shell keywords and thin wrappers
const BEFORE = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'time', 'command', 'exec', 'env', 'nohup', 'sudo']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);
const PUSH_VALUE = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
const ABSOLUTE = /^(?:[\\/]|[A-Za-z]:[\\/])/;

/** A path written out in the command, not computed ($VAR, $(...), ~, a glob, "cd -"). */
const literal = (w) => typeof w === 'string' && w !== '' && w !== '-' && !/^~|[$`*?]/.test(w);
/** Where a cd (or git -C) leads: an absolute folder always; a relative one only from the starting folder. */
const moveTo = (where, target) => (!literal(target) ? null : ABSOLUTE.test(target) || where === undefined ? target : null);

/** What git push sends: { targets: branch names the command spells out, current: the current branch too }, or null. */
function pushTargets(args) {
  const positional = [];
  let tags = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-')) positional.push(a);
    // nothing is pushed (dry run, help), or a remote ref is deleted: not this pilot
    else if (['--dry-run', '--delete', '--help'].includes(a) || (/^-[A-Za-z]+$/.test(a) && /[ndh]/.test(a))) return null;
    else if (a === '--tags') tags = true;
    else if (PUSH_VALUE.has(a)) i++;
  }
  const specs = positional.slice(1); // the first one is the repository
  const targets = [];
  let current = !specs.length && !tags;
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i].replace(/^\+/, '');
    if (spec === 'tag') { i++; continue; }
    if (spec.startsWith(':')) continue;
    const [src, dst = src] = spec.split(':');
    if (src.startsWith('refs/tags/') || dst.startsWith('refs/tags/') || !literal(dst)) continue;
    if (dst === 'HEAD' || dst === '@') current = true;
    else targets.push(dst.replace(/^refs\/heads\//, ''));
  }
  return { targets, current };
}

/**
 * The raw git/gh mutations of a command line, in order: [{ verb, where, moved?, targets?, current?, admin? }].
 * where: undefined = the folder the shell was in; a string = the folder a cd or git -C named; null = unknown
 * (a computed path, another repo). moved: the branch was switched later in the same line.
 */
export function observe(line) {
  const found = [];
  let where;
  for (const all of simpleCommands(line)) {
    let k = 0;
    let unknown = false;
    while (k < all.length && (BEFORE.has(all[k]) || ASSIGNMENT.test(all[k]))) {
      if (/^GIT_(DIR|WORK_TREE)=/.test(all[k])) unknown = true;
      k++;
    }
    const name = (all[k] ?? '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '');
    const args = all.slice(k + 1);
    const has = (...flags) => args.some((a) => flags.includes(a));
    if (name === 'cd' || name === 'pushd') where = moveTo(where, args.find((a) => !/^-./.test(a)));
    else if (name === 'popd') where = null;
    else if (name === 'git') {
      let j = 0;
      let dir = where;
      while (j < args.length && args[j].startsWith('-')) {
        if (args[j] === '-C') dir = moveTo(dir, args[j + 1]);
        if (/^--(git-dir|work-tree)(=|$)/.test(args[j])) unknown = true;
        j += GIT_VALUE.has(args[j]) ? 2 : 1;
      }
      const at = unknown ? null : dir;
      const rest = args.slice(j + 1);
      if (args[j] === 'checkout' || args[j] === 'switch') for (const f of found) f.moved = true;
      else if (args[j] === 'commit' && !rest.some((a) => ['--dry-run', '--help', '-h'].includes(a))) found.push({ verb: 'git commit', where: at });
      else if (args[j] === 'push') {
        const sent = pushTargets(rest);
        if (sent) found.push({ verb: 'git push', where: at, ...sent });
      }
    } else if (name === 'gh') {
      const plain = [];
      for (let j = 0; j < args.length; j++) {
        if (args[j] === '-R' || args[j] === '--repo') { unknown = true; j++; } // another repository, named in the command
        else if (/^(--repo=|-R.)/.test(args[j])) unknown = true;
        else if (!args[j].startsWith('-')) plain.push(args[j]);
      }
      const at = unknown ? null : where;
      if (plain[0] !== 'pr' || has('--help', '-h')) continue;
      // --web hands the form to a person; --dry-run creates nothing
      if (plain[1] === 'create' && !has('--dry-run', '--web', '-w')) found.push({ verb: 'gh pr create', where: at });
      if (plain[1] === 'merge' && has('--admin')) found.push({ verb: 'gh pr merge', admin: true, where: at });
    }
  }
  return found;
}

/**
 * The folder a command ran in, from the folder the shell was in (cwd) and what observe() saw (where); null when it
 * cannot be told. A relative folder below cwd: that folder when it exists, else cwd itself (a host may report the
 * folder after the cd). Git Bash drive paths (/c/Users/...) are read on Windows.
 */
export function effectiveDir(cwd, where, { platform = process.platform, exists = existsSync } = {}) {
  if (where === undefined) return cwd;
  if (!literal(where)) return null;
  const p = platform === 'win32' ? win32 : posix;
  const target = platform === 'win32' ? where.replace(/^\/([A-Za-z])(\/|$)/, '$1:/') : where;
  if (p.isAbsolute(target)) return p.resolve(target);
  if (target.split(/[\\/]/).includes('..')) return null;
  const below = p.join(cwd, target);
  return exists(below) ? below : cwd;
}

const TASK_BRANCH = /^(?:crew|hk)\/\d+-/; // what crew commit and crew pr open accept (issueFromBranch)
const UPGRADE_BRANCH = /^crew\/upgrade-/; // made and pushed by crew upgrade --apply; its retry lines are plain git and gh

const TEXT = {
  commit: 'The commit has no Agent/Issue trailers and skipped the lease and secret checks of crew commit; crew-guard reports a PR that contains it (agent_trailer), and a review from this GitHub account does not count on that PR until a human waives the rule.',
  commitOutside: 'It is also outside a claimed task: AGENTS.md forbids commits to main and to arbitrary branches, and crew pr open refuses this branch.',
  commitNextTask: 'Make further commits with crew commit -m "...". This commit is for a human to settle: agents do not rewrite history, and the captain can waive agent_trailer for the PR with crew pr waive.',
  commitNextOutside: 'Take a task (crew task next, then crew task claim <id>) and work in the worktree it creates, committing with crew commit. Project setup that a human asked for is the documented exception.',
  pushMain: 'A direct push to main skips the pull request, crew check and the crew-guard review. If main is not protected on GitHub, the commits are already there, unreviewed.',
  pushMainNext: 'Look at what landed (git log origin/main -5) and tell the captain. Work reaches main through crew task claim, crew commit and crew pr open. Exceptions: project setup that a human asked for, or a push that a crew command printed as its own retry (crew kickoff does).',
  pushOther: 'This branch is not a task branch (crew/<number>-...): crew pr open refuses it, and crew-guard and crew digest report a PR opened from it by hand (not_crew_pr).',
  pushOtherNext: 'If this is task work, take the task (crew task next, then crew task claim <id>) and move the work into its worktree. If a human asked for this branch, there is nothing to do.',
  create: 'The PR was not opened by crew pr open: no green crew check behind it and no Agent line, so crew-guard reports it (not_crew_pr) and crew digest lists it as not opened by crew pr open. It is not failed for that: it still needs its review, and the rules about what it changes apply.',
  createNext: 'Open the next PR the documented way from the task branch: crew check, then crew pr open. If crew pr open failed, tell the human why. A human can record this PR as accepted with crew pr waive <n> --rule not_crew_pr --reason "..." (the review is never waived).',
  admin: '--admin merges past the required checks (check, crew-guard) and the review. AGENTS.md forbids it, and crew digest lists such merges under "Merged past the gates".',
  adminNext: 'Tell the captain which PR was merged; crew guard --pr <n> shows what it had not passed. Agents merge only what crew task next hands out (kind: merge), with gh pr merge <n> --merge --delete-branch.',
};

/**
 * One observed mutation in its context → { level, rule, observed, branch, consequence, next }, or null.
 * context: { branch, firstCommit, headHasTrailer }, the state after the command ran. branch is the current branch of
 * the folder it ran in (null or "HEAD": unknown); firstCommit: HEAD has no parent (the setup commit after crew init);
 * headHasTrailer: HEAD carries crew commit's Agent trailer, so no raw commit landed. Nothing from the command line is
 * put into the finding: observed is one of four fixed strings.
 */
export function classify(o, context = {}) {
  const known = !o.moved && typeof context.branch === 'string' && context.branch && context.branch !== 'HEAD';
  const branch = known ? context.branch : null;
  const task = known && TASK_BRANCH.test(branch);
  const finding = (level, rule, observed, consequence, next) => ({ level, rule, observed, branch, consequence, next });
  if (o.verb === 'git commit') {
    if (!known || context.headHasTrailer) return null;
    if (task) return finding('warning', 'raw_commit', 'git commit', TEXT.commit, TEXT.commitNextTask);
    return context.firstCommit ? null : finding('warning', 'raw_commit', 'git commit', `${TEXT.commit} ${TEXT.commitOutside}`, TEXT.commitNextOutside);
  }
  if (o.verb === 'git push') {
    const own = known && (o.current || o.targets.includes(branch)); // the current branch is what goes out
    if (o.targets.includes('main') || (own && branch === 'main')) return finding('warning', 'raw_push', 'git push', TEXT.pushMain, TEXT.pushMainNext);
    return own && !task && !UPGRADE_BRANCH.test(branch) ? finding('notice', 'raw_push', 'git push', TEXT.pushOther, TEXT.pushOtherNext) : null;
  }
  if (o.verb === 'gh pr create') return !known || UPGRADE_BRANCH.test(branch) ? null : finding('warning', 'raw_pr_create', 'gh pr create', TEXT.create, TEXT.createNext);
  if (o.verb === 'gh pr merge' && o.admin) return finding('warning', 'admin_merge', 'gh pr merge --admin', TEXT.admin, TEXT.adminNext);
  return null;
}

/**
 * Every finding of a command line with the context it was judged in, warnings first: [{ finding, context }].
 * context is { branch, firstCommit, headHasTrailer } for the folder the shell was in (a command that went elsewhere is then not
 * judged), or a function (where) => context | null that looks into the folder the command names.
 */
export function findings(line, context = {}) {
  const at = typeof context === 'function' ? context : (where) => (where === undefined ? context : null);
  const out = [];
  for (const o of observe(line)) {
    const ctx = o.where === null ? null : at(o.where);
    const finding = ctx ? classify(o, ctx) : null;
    if (finding) out.push({ finding, context: ctx });
  }
  return [...out.filter((x) => x.finding.level === 'warning'), ...out.filter((x) => x.finding.level !== 'warning')];
}

/** The most serious finding of a command line, or null. */
export const classifyCommand = (line, context) => findings(line, context)[0]?.finding ?? null;

/** " on <branch>" for an ordinary branch name; an odd or very long one is not printed. */
export const onBranch = (finding) => (finding.branch && /^[\w./-]{1,80}$/.test(finding.branch) ? ` on ${finding.branch}` : '');

/** The text for the person at the keyboard. */
export function formatDrift(f) {
  return [
    `crew ${f.level.toUpperCase()} (${f.rule}): the agent ran ${f.observed}${onBranch(f)}, ${f.level === 'notice' ? 'possibly ' : ''}outside the crew workflow.`,
    `Why it matters: ${f.consequence}`,
    `Next: ${f.next}`,
    'This note approves nothing and dismissing it waives nothing: crew commit, crew pr open and crew-guard still decide.',
  ].join('\n');
}

/** How many findings the state file remembers. */
export const MAX_SEEN = 100;

/** One finding of one session on one branch. */
export const driftKey = ({ session, branch, rule, observed }) => [session ?? '', branch ?? '', rule, observed].join('|');

/**
 * Was this finding already shown? Remembers it when not: { seen: { key: time } } in the state file, newest MAX_SEEN.
 * Never throws: a missing or corrupt file starts over, and a file that cannot be written means the warning is shown
 * again.
 */
export function alreadyShown(file, key, now = Date.now()) {
  let seen = {};
  try {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (state && typeof state.seen === 'object' && state.seen !== null && !Array.isArray(state.seen)) seen = state.seen;
  } catch { /* missing or corrupt: start over */ }
  if (Object.hasOwn(seen, key)) return true;
  const older = Object.entries(seen).filter(([, at]) => typeof at === 'string').sort((a, b) => b[1].localeCompare(a[1]));
  const kept = [[key, new Date(now).toISOString()], ...older].slice(0, MAX_SEEN);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, JSON.stringify({ seen: Object.fromEntries(kept) }, null, 2) + '\n');
    renameSync(tmp, file); // whole file or nothing: another session never reads half of it
  } catch {
    try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
  }
  return false;
}
