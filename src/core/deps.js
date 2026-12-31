// Dependency state of a working copy (#92): a new task worktree has no node_modules, and after merging main
// node_modules can be older than package-lock.json. crew never installs anything: it names the command.
// Only folders that a check step which would run on this machine works in are considered.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { countTests, hasTool as realHasTool } from '../commands/check.js';

const norm = (p) => posix.normalize(String(p ?? '').replace(/\\/g, '/').replace(/^"|"$|^'|'$/g, '')).replace(/^\.\/+/, '').replace(/\/+$/, '') || '.';
const join2 = (a, b) => norm(posix.join(a === '.' ? '' : a, b));

// Folder flags per package manager: npm --prefix, pnpm --dir (or -C right after pnpm), yarn --cwd. Quotes are optional.
const FLAGS = [
  /\bnpm\b[^&|;\n]*?--prefix[ =]+("[^"]*"|'[^']*'|[^\s"'&|;]+)/g,
  /\bpnpm\b[^&|;\n]*?--dir[ =]+("[^"]*"|'[^']*'|[^\s"'&|;]+)/g,
  /\bpnpm\s+-C\s+("[^"]*"|'[^']*'|[^\s"'&|;]+)/g,
  /\byarn\b[^&|;\n]*?--cwd[ =]+("[^"]*"|'[^']*'|[^\s"'&|;]+)/g,
];
// Only a step that runs a Node tool needs node_modules: a pytest or cargo step next to a tooling lockfile does not.
const NODE_TOOL = /(^|[\s&|;(])(npm|npx|pnpm|pnpx|yarn|node|bun|bunx)(\.cmd|\.exe)?(?=\s|$)/;
// A folder inside the project: not absolute, not above the root.
const inside = (d) => !/^([a-zA-Z]:)?\//.test(String(d).replace(/\\/g, '/')) && d !== '..' && !d.startsWith('../');

/** Folders (relative to the root, '.' = root) a step works in, if it runs a Node tool. */
function stepFolders(s) {
  const run = String(s.run ?? '');
  if (!NODE_TOOL.test(run)) return [];
  const base = s.cwd ? norm(s.cwd) : '.';
  if (!inside(base)) return [];
  const found = [];
  for (const re of FLAGS) for (const m of run.matchAll(re)) found.push(join2(base, m[1]));
  return (found.length ? found : [base]).filter(inside);
}

/**
 * `npm run <script> --if-present` ends with 0 when package.json has no such script: the step would count as passed
 * although nothing ran (#287). → why it is skipped, or null when it runs. Only the plain command, as in templates/stacks.
 */
export function missingScript(s, root) {
  const script = /^npm(?:\s+--prefix[ =]\S+)?\s+run\s+([\w:.-]+)\s+--if-present$/.exec(String(s.run ?? '').trim())?.[1];
  const [dir] = script ? stepFolders(s) : [];
  if (!dir) return null;
  try {
    const pkg = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
    return pkg.scripts?.[script] ? null : `${dir === '.' ? '' : `${dir}/`}package.json has no "${script}" script`;
  } catch { return null; } // missing or unreadable: npm says what is wrong
}

/** Would the step run on this machine? Mirrors the skip rules of crew check. */
function stepRuns(s, root, { env, hasTool }) {
  if (s.when_exists && !existsSync(join(root, s.when_exists))) return false;
  if (missingScript(s, root)) return false;
  if ((s.requires ?? []).some((t) => !hasTool(t))) return false;
  if (s.tests_dir && countTests(join(root, s.tests_dir), s.tests_pattern) === 0) return false;
  return true;
}

const q = (d) => (/\s/.test(d) ? `"${d}"` : d);
const LOCKS = [
  { file: 'package-lock.json', npm: true, install: (d) => (d === '.' ? 'npm ci' : `npm --prefix ${q(d)} ci`) },
  { file: 'pnpm-lock.yaml', install: (d) => (d === '.' ? 'pnpm install --frozen-lockfile' : `pnpm --dir ${q(d)} install --frozen-lockfile`) },
  { file: 'yarn.lock', install: (d) => (d === '.' ? 'yarn install --immutable' : `yarn --cwd ${q(d)} install --immutable`) },
];

const hasPackages = (path) => {
  try {
    const j = JSON.parse(readFileSync(path, 'utf8'));
    const pk = Object.keys(j.packages ?? {}).filter((k) => k !== '');
    return pk.length > 0 || Object.keys(j.dependencies ?? {}).length > 0;
  } catch { return true; } // unreadable: let the install decide
};

/** The folder itself and its ancestors up to and including the root, as relative paths. */
function chain(dir) {
  const out = [];
  let d = dir;
  for (let i = 0; i < 64; i++) {
    out.push(d);
    if (d === '.' || d === '/') return out;
    d = posix.dirname(d);
  }
  return out;
}

/**
 * → [{ dir, lockfile, state: 'ok' | 'missing' | 'stale', install }] for the folders the check steps work in.
 * uv is not reported: `uv run` syncs the environment by itself. In CI nothing is reported: installing is the
 * workflow's job there, and its own steps say what is missing. Never throws.
 */
export function depsState(root, config = {}, { env = process.env, hasTool = realHasTool } = {}) {
  try {
    if (!root || !existsSync(root) || env.CI) return [];
    const folders = new Set();
    for (const s of config.check ?? []) if (stepRuns(s, root, { env, hasTool })) stepFolders(s).forEach((f) => folders.add(f));
    const out = [];
    for (const dir of folders) {
      const lock = LOCKS.find((l) => existsSync(join(root, dir, l.file)));
      if (!lock) continue;
      const lockPath = join(root, dir, lock.file);
      if (lock.npm && !hasPackages(lockPath)) continue;
      const lockfile = dir === '.' ? lock.file : `${dir}/${lock.file}`;
      const up = chain(dir);
      const nm = up.find((d) => existsSync(join(root, d, 'node_modules')));
      const pnp = up.some((d) => existsSync(join(root, d, '.pnp.cjs')));
      let state = 'ok';
      if (!nm && !pnp) state = 'missing';
      else if (lock.npm && nm) {
        const hidden = join(root, nm, 'node_modules', '.package-lock.json');
        if (!existsSync(hidden) || statSync(hidden).mtimeMs < statSync(lockPath).mtimeMs) state = 'stale';
      }
      out.push({ dir, lockfile, state, install: lock.install(dir) });
    }
    return out;
  } catch { return []; }
}

/** The line claim and resume show for entries that need an install. */
export const installLine = (d) => `install dependencies: ${d.install} (1–3 min: run it with a 10-minute tool timeout or in the background)`;

export const needsInstall = (entries = []) => entries.filter((e) => e.state === 'missing' || e.state === 'stale');
