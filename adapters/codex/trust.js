// Is a project trusted by Codex? Codex reads a project's .codex/config.toml (and so starts the crew MCP server)
// only when the USER config marks the project trusted: a table in ~/.codex/config.toml (or $CODEX_HOME/config.toml)
//   [projects.'c:\users\me\work\app']
//   trust_level = "trusted"
// This file only reads. Writing the user's Codex config would widen what Codex may do, so crew never does.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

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

/**
 * Is `root` trusted in the user's Codex config?
 * -> { state: 'trusted' | 'untrusted' | 'unknown', config, reason }. 'unknown' when reading or parsing is uncertain.
 * A missing config or a project with no entry is 'untrusted': Codex has not been told to trust it.
 * deps: env, home, platform, readFile (tests inject them; nothing here touches the real home).
 */
export function trustState({ root, env = process.env, home, platform = process.platform, readFile = (p) => readFileSync(p, 'utf8') } = {}) {
  const config = codexConfigPath({ env, home });
  let text;
  try {
    text = readFile(config);
  } catch (e) {
    if (e?.code === 'ENOENT') return { state: 'untrusted', config, reason: 'no Codex config yet' };
    return { state: 'unknown', config, reason: `could not read it: ${e?.message ?? e}` };
  }
  const want = pathKey(root, platform);
  const projects = parseProjects(text);
  if (!projects) return { state: 'unknown', config, reason: 'unclear TOML string boundaries' };
  for (const [path, level] of projects) {
    if (pathKey(path, platform) !== want) continue;
    return level === 'trusted'
      ? { state: 'trusted', config, reason: null }
      : { state: 'untrusted', config, reason: `trust_level is "${level}"` };
  }
  return { state: 'untrusted', config, reason: 'the project has no entry' };
}
