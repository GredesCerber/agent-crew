// Is a project trusted by Codex? Codex reads a project's .codex/config.toml (and so starts the crew MCP server)
// only when the USER config marks the project trusted: a table in ~/.codex/config.toml (or $CODEX_HOME/config.toml)
//   [projects.'c:\users\me\work\app']
//   trust_level = "trusted"
// This file only reads. Writing the user's Codex config would widen what Codex may do, so crew never does.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** A project path as a comparison key: forward slashes, no trailing slash, no \\?\ prefix, lower case on Windows. */
export function pathKey(p, platform = process.platform) {
  let s = String(p ?? '').replace(/^\\\\\?\\/, '').replace(/\\/g, '/');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return platform === 'win32' ? s.toLowerCase() : s;
}

/** Where Codex keeps the user config. */
export function codexConfigPath({ env = process.env, home = homedir() } = {}) {
  return join(env.CODEX_HOME || join(home, '.codex'), 'config.toml');
}

/** One TOML key of a table header: 'literal', "basic" or bare. -> the string, or null. */
function headerKey(raw) {
  const s = raw.trim();
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1);
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1).replace(/\\\\/g, '\\'); }
  }
  return s || null;
}

// Track quotes even in unrelated values (including arrays). A # starts a comment only outside a string.
// Return the open multiline delimiter, an empty string outside strings, or null for uncertain boundaries.
function stringBoundary(line, quote) {
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (!quote) {
      if (c === '#') break;
      if (c !== '"' && c !== "'") continue;
      quote = line.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      i += quote.length - 1;
    } else if (c === '\\' && quote[0] === '"') {
      i++; // basic strings can escape a quote or a backslash
    } else if (line.startsWith(quote, i)) {
      if (quote.length === 3) {
        // One or two literal quotes may immediately precede the closing delimiter.
        let end = i + 3;
        while (line[end] === c) end++;
        if (end - i > 5) return null;
        i = end - 1;
      }
      quote = '';
    }
  }
  return quote.length === 1 ? null : quote;
}

/**
 * Pure: the trust levels in the text of a Codex config, as Map<project path as written, trust_level>,
 * or null when the string boundaries cannot be established.
 * Reads only `[projects.<path>]` tables and their trust_level; everything else is skipped.
 */
export function parseProjects(text) {
  const levels = new Map();
  let current = null;
  let quote = '';
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const inside = Boolean(quote);
    quote = stringBoundary(line, quote);
    if (quote === null) return null;
    if (inside || quote) continue;
    const t = line.trim();
    const head = /^\[\s*projects\s*\.\s*(.+?)\s*\]\s*(?:#.*)?$/.exec(t);
    if (head && !t.startsWith('[[')) { current = headerKey(head[1]); continue; }
    if (t.startsWith('[')) { current = null; continue; }
    if (current === null) continue;
    const m = /^trust_level\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/.exec(t);
    if (m) levels.set(current, m[1] ?? m[2]);
  }
  return quote ? null : levels;
}

const gitIn = (cwd) => (args) => {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim() || null;
  } catch {
    return null;
  }
};

/**
 * #172: where Codex may have recorded trust for `root`. Codex run in a task worktree records it on the repository root,
 * so the candidates are the folder itself, its git top level and, for a worktree, the main repository's root.
 * git(args) -> stdout or null (tests inject it; a folder outside git gives just [root]).
 */
export function projectRoots(root, git = gitIn(root)) {
  const roots = [root];
  const top = git(['rev-parse', '--show-toplevel']);
  if (top) roots.push(top);
  // git prints C:/... on Windows; read it as text so the result does not depend on the OS crew runs on
  const common = git(['rev-parse', '--git-common-dir'])?.replace(/[\\/]+$/, '');
  if (common && /(^|[\\/])\.git$/.test(common)) {
    const abs = /^([A-Za-z]:)?[\\/]/.test(common) ? common : resolve(top ?? root, common);
    roots.push(abs.replace(/[\\/]\.git$/, ''));
  }
  return roots;
}

/**
 * Is `root` trusted in the user's Codex config?
 * -> { state: 'trusted' | 'untrusted' | 'unknown', config, reason }. 'unknown' when reading or parsing is uncertain.
 * A missing config or a project with no entry is 'untrusted': Codex has not been told to trust it.
 * root: the folder whose entry decides, or where one is missing: the main checkout, also when asked from a worktree.
 * deps: env, home, platform, readFile (tests inject them; nothing here touches the real home).
 */
export function trustState({ root, roots = [root], env = process.env, home, platform = process.platform, readFile = (p) => readFileSync(p, 'utf8') } = {}) {
  const config = codexConfigPath({ env, home });
  let text;
  try {
    text = readFile(config);
  } catch (e) {
    if (e?.code === 'ENOENT') return { state: 'untrusted', config, reason: 'no Codex config yet', root: resolve(roots.at(-1)) };
    return { state: 'unknown', config, reason: `could not read it: ${e?.message ?? e}` };
  }
  const projects = parseProjects(text);
  if (!projects) return { state: 'unknown', config, reason: 'unclear TOML string boundaries' };
  const levelOf = (p) => {
    const want = pathKey(p, platform);
    for (const [path, level] of projects) if (pathKey(path, platform) === want) return level;
    return null;
  };
  // An entry on the folder itself decides, an explicit "untrusted" included; otherwise a trusted repository root does (#172).
  const own = levelOf(root);
  if (own !== null) {
    return own === 'trusted' ? { state: 'trusted', config, reason: null } : { state: 'untrusted', config, reason: `trust_level is "${own}"`, root: resolve(root) };
  }
  const others = [...new Set(roots.slice(1).map((r) => pathKey(r, platform)))].filter((k) => k !== pathKey(root, platform));
  const levels = others.map((k) => [k, levelOf(k)]).filter(([, l]) => l !== null);
  const trusted = levels.find(([, l]) => l === 'trusted');
  if (trusted) return { state: 'trusted', config, reason: null, via: trusted[0] };
  if (levels.length) return { state: 'untrusted', config, reason: `trust_level of ${levels[0][0]} is "${levels[0][1]}"`, root: resolve(roots.find((x) => pathKey(x, platform) === levels[0][0])) };
  return { state: 'untrusted', config, reason: 'the project has no entry', root: resolve(roots.at(-1)) };
}
