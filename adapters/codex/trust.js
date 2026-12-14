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

/**
 * Pure: the trust levels in the text of a Codex config, as Map<project path as written, trust_level>.
 * Reads only `[projects.<path>]` tables and their trust_level; everything else is skipped.
 */
export function parseProjects(text) {
  const levels = new Map();
  let current = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const t = line.trim();
    const head = /^\[\s*projects\s*\.\s*(.+?)\s*\]\s*(?:#.*)?$/.exec(t);
    if (head && !t.startsWith('[[')) { current = headerKey(head[1]); continue; }
    if (t.startsWith('[')) { current = null; continue; }
    if (current === null) continue;
    const m = /^trust_level\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/.exec(t);
    if (m) levels.set(current, m[1] ?? m[2]);
  }
  return levels;
}

/**
 * Is `root` trusted in the user's Codex config?
 * -> { state: 'trusted' | 'untrusted' | 'unknown', config, reason }. 'unknown' only when the config cannot be read.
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
  for (const [path, level] of parseProjects(text)) {
    if (pathKey(path, platform) !== want) continue;
    return level === 'trusted'
      ? { state: 'trusted', config, reason: null }
      : { state: 'untrusted', config, reason: `trust_level is "${level}"` };
  }
  return { state: 'untrusted', config, reason: 'the project has no entry' };
}
