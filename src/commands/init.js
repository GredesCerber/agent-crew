// crew init <dir> [--stack web-fastapi] — create an empty product repo with all configs.
// Creates no product code: only rules, templates and checks (also compatible with event rules that forbid code written before the start).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { ok, fail } from '../core/output.js';
import { git, repoFromRemote } from '../core/exec.js';
import { HARNESS_ROOT, DEFAULT_CONFIG, isHarnessSource, harnessRepoRefusal } from '../core/config.js';
import { buildFiles, ignoreEntries, LOCAL_SECTION, sectionEntries, splitHosts } from './adapters.js';

export const STACKS_DIR = join(HARNESS_ROOT, 'templates', 'stacks');

/** Every file of a folder, by its path there. */
const filesOf = (dir) => readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath ?? e.path, e.name)));

/** owner/name from the folder's own origin, or null: no repo yet, no remote, or a remote that is a local folder. */
function originRepo(root) {
  if (!existsSync(join(root, '.git'))) return null;
  const r = git(['remote', 'get-url', 'origin'], { cwd: root, allowFail: true });
  return r.code === 0 && /^([a-z+]+:\/\/|[\w.-]+@)/i.test(r.stdout) && !/^file:/i.test(r.stdout) ? repoFromRemote(r.stdout, {}) : null;
}

const OTHER_IGNORES = ['node_modules/', '__pycache__/', '.venv/', 'dist/'];

/** Does one part of a .gitignore line fit a name? A [group] counts as any character. */
const like = (part, name) => new RegExp(`^${part.replace(/\\/g, '').replace(/\[[^\]]+\]|\*+|[?.+^${}()|[\]]/g, (m) => (m[0] === '*' ? '.*' : m === '?' || m.length > 1 ? '.' : `\\${m}`))}$`).test(name);

/**
 * Does this line of a project decide about the entry, or about files in that folder? Then a folder entry of crew would
 * change what the line says. That is an !exception that fits the entry or a path in it, and a line such as dist/* or
 * dist/**: it ignores what is in the folder one by one, so that exceptions work. Not counted: a name that may be in any
 * folder (!.env.example, !*.md), else it would keep out node_modules/ too.
 */
function decides(line, entry) {
  const not = line.startsWith('!');
  const path = line.replace(/^!/, '').replace(/\/+$/, '');
  const parts = path.replace(/^(\*\*)?\//, '').split('/');
  const want = entry.split('/').filter(Boolean);
  // the line from its part `from` on against the entry from its part `skip` on
  const fits = (from, skip) => want.slice(skip).every((name, i) => parts.slice(from, from + i + 1).includes('**') || like(parts[from + i] ?? '', name))
    && (not || /^\*/.test(parts[from + want.length - skip] ?? ''));
  // an entry such as dist/ is a folder at any depth: a part of the line has to name it, * alone does not
  if (want.length === 1 && entry.endsWith('/')) return parts.some((p, i) => !/^\*+$/.test(p) && fits(i, 0));
  return !path.includes('/') || path.startsWith('**/') ? want.some((_, i) => fits(0, i)) : fits(0, 0);
}

/**
 * The text of .gitignore: crew's entries, and every line a project already has. git goes by the last line that matches,
 * so what is missing goes above the project's lines, and its own !exceptions keep their effect. git never looks into an
 * ignored folder, so a folder entry is left out where the project decides about files in it. local: the entries of the
 * "# crew: local files" section, which crew task claim reads, so they are looked for there and put there; a section
 * the project already has may be below its exceptions, so there a file entry is left out for them too.
 * → { text, left }: left are the entries left out. The secrets (.env, .env.*) are no folders, so never among them.
 */
export function mergeIgnore(text, local) {
  const own = text.replace(/^\xEF\xBB\xBF/, ''); // read as latin1: a byte order mark stays the first thing in the file
  const lines = own.split('\n');
  const cr = own.includes('\r\n') ? '\r' : '';
  const rules = lines.map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const has = (e) => rules.includes(e) || (e.endsWith('/') && rules.includes(e.slice(0, -1)));
  const section = lines.findIndex((l) => l.trim() === LOCAL_SECTION);
  const left = [];
  const fits = (e) => {
    const out = (e.endsWith('/') || (section >= 0 && local.includes(e))) && rules.some((l) => decides(l, e));
    if (out) left.push(e);
    return !out;
  };
  const missing = (entries) => entries.filter((e) => !has(e) && fits(e));

  const listed = sectionEntries(own);
  const add = ['.crew/', ...local].filter((e) => !listed.includes(e) && fits(e));
  if (section >= 0 && add.length) {
    const at = section + 1 + listed.length;
    if (at === lines.length) { lines[at - 1] += cr; lines.push(''); } // the last line had no line end
    lines.splice(at, 0, ...add.map((e) => e + cr));
  }
  const secrets = missing(['.env', '.env.*']);
  if (secrets.includes('.env.*')) secrets.push('!.env.example');
  const blocks = [section < 0 && add.length ? [LOCAL_SECTION, ...add] : [], secrets.length ? ['# secrets', ...secrets] : [], missing(OTHER_IGNORES)].filter((b) => b.length);
  const above = blocks.map((b) => b.map((l) => `${l}${cr}\n`).join('')).join(`${cr}\n`);
  return { text: text.slice(0, text.length - own.length) + above + (above && own ? `${cr}\n` : '') + lines.join('\n'), left };
}

export default {
  name: 'init',
  summary: 'Create a product repo: AGENTS.md, roles, skills, GitHub templates, CI, agent configs',
  agent: false,
  args: [
    { name: 'dir', type: 'string', positional: true, required: true, description: 'new project folder' },
    { name: 'stack', type: 'string', description: 'stack preset from templates/stacks (default web-fastapi)' },
    { name: 'hosts', type: 'string', description: 'hosts, comma-separated (default claude,codex)' },
    { name: 'force', type: 'boolean', description: 'write into a non-empty folder' },
    { name: 'solo', type: 'boolean', description: 'one person with one agent: no second-agent review, no discovery phase, one host (claude unless --hosts)' },
  ],
  async run({ dir, stack = 'web-fastapi', hosts, force, solo = false }) {
    const root = resolve(dir);
    if (isHarnessSource(root)) return harnessRepoRefusal('crew init');
    if (existsSync(root) && readdirSync(root).length && !force) {
      return fail('dir_not_empty', `${root} is not empty`, { retry: `crew init ${dir} --force (if you really need to)` });
    }
    const stackPath = join(STACKS_DIR, `${stack}.json`);
    if (!existsSync(stackPath)) {
      const list = readdirSync(STACKS_DIR).map((f) => f.replace(/\.json$/, ''));
      return fail('unknown_stack', `No preset ${stack}`, { cause_hint: `available: ${list.join(', ')}`, retry: `crew init ${dir} --stack ${list[0]}` });
    }
    const preset = JSON.parse(readFileSync(stackPath, 'utf8'));
    mkdirSync(root, { recursive: true });
    // what the files crew writes held before, to name the ones it replaced
    const before = new Map();
    const textOf = (p) => readFileSync(p, 'latin1').replace(/\r\n/g, '\n');
    const note = (paths) => { for (const p of paths) if (existsSync(join(root, p))) before.set(p.replaceAll('\\', '/'), textOf(join(root, p))); };

    // 1. Product template (AGENTS.md, .github, contracts/, events/, ...)
    // An existing README.md is the user's own: --force refreshes crew files, not their project description.
    const templateReadme = join(HARNESS_ROOT, 'templates', 'product', 'README.md');
    const keepReadme = existsSync(join(root, 'README.md'));
    // docs/STATUS.md is the team's own notes once it exists (#227)
    const own = ['README.md', join('docs', 'STATUS.md')].filter((p) => existsSync(join(root, p))).map((p) => resolve(HARNESS_ROOT, 'templates', 'product', p));
    note(filesOf(join(HARNESS_ROOT, 'templates', 'product')).filter((p) => !own.includes(resolve(HARNESS_ROOT, 'templates', 'product', p))));
    cpSync(join(HARNESS_ROOT, 'templates', 'product'), root, { recursive: true, force: true, filter: (src) => !own.includes(resolve(src)) });
    if (keepReadme) {
      // keep their text, add only the newcomer line (once) under the first heading
      const own = readFileSync(join(root, 'README.md'), 'utf8');
      const joinLine = readFileSync(templateReadme, 'utf8').split('\n').find((l) => l.startsWith('> **New on the team?**'));
      if (joinLine && !own.includes('**New on the team?**')) {
        const lines = own.split('\n');
        const at = lines[0]?.startsWith('#') ? 1 : 0;
        lines.splice(at, 0, ...(at ? ['', joinLine] : [joinLine, '']));
        writeFileSync(join(root, 'README.md'), lines.join('\n'));
      }
    }
    // The newcomer line names the repo. crew up fills it in for a new project; here the remote of an existing one does.
    const repo = originRepo(root);
    const readmeFile = join(root, 'README.md');
    if (repo) writeFileSync(readmeFile, keepReadme
      ? readFileSync(readmeFile, 'utf8').split('\n').map((l) => (l.startsWith('> **New on the team?**') ? l.replaceAll('{{repo}}', repo) : l)).join('\n')
      : readFileSync(readmeFile, 'utf8').replaceAll('{{repo}}', repo));
    const unnamed = readFileSync(readmeFile, 'utf8').split('\n').some((l) => (!keepReadme || l.startsWith('> **New on the team?**')) && l.includes('{{repo}}'));
    // 2. Vendor-neutral roles and skills → agents/ (source for adapters)
    for (const d of ['roles', 'skills']) note(filesOf(join(HARNESS_ROOT, d)).map((p) => join('agents', d, p)));
    cpSync(join(HARNESS_ROOT, 'roles'), join(root, 'agents', 'roles'), { recursive: true });
    cpSync(join(HARNESS_ROOT, 'skills'), join(root, 'agents', 'skills'), { recursive: true });
    // 3. Config
    const config = {
      ...DEFAULT_CONFIG,
      stack,
      areas: preset.areas ?? DEFAULT_CONFIG.areas,
      check: preset.check ?? [],
      scaffold: preset.scaffold ?? [],
      hosts: hosts ? splitHosts(hosts) : solo ? ['claude'] : DEFAULT_CONFIG.hosts,
      // a new team project researches first: no product code until the plan (crew kickoff --apply switches to build).
      // Solo: one person decides alone, so no discovery gate and no second agent to review: CI checks and the
      // protected-file rules stay, a PR merges when they are green; risk:high still waits for the person to merge.
      phase: solo ? 'build' : 'discovery',
      ...(solo ? { solo: true, review: { ...DEFAULT_CONFIG.review, approvals: 0, approvals_high: 0 } } : {}),
      ecc: JSON.parse(readFileSync(join(HARNESS_ROOT, 'ecc', 'profile.json'), 'utf8')),
      mcp: JSON.parse(readFileSync(join(HARNESS_ROOT, 'templates', 'mcp.optional.json'), 'utf8')),
    };
    note(['crew.config.json']);
    writeFileSync(join(root, 'crew.config.json'), JSON.stringify(config, null, 2) + '\n');
    // 4. Per-host configs; machine-specific ones go to .gitignore
    const { files } = await buildFiles(root, config);
    note(files.map((f) => f.path).filter((p) => !before.has(p)));
    for (const f of files) {
      mkdirSync(dirname(join(root, f.path)), { recursive: true });
      writeFileSync(join(root, f.path), f.content);
    }
    const ignoreFile = join(root, '.gitignore');
    const ignore = mergeIgnore(existsSync(ignoreFile) ? readFileSync(ignoreFile, 'latin1') : '', ignoreEntries(files));
    writeFileSync(ignoreFile, ignore.text, 'latin1');
    // 5. git
    if (!existsSync(join(root, '.git'))) git(['init', '-b', 'main'], { cwd: root });

    const replaced = [...before].filter(([p, text]) => textOf(join(root, p)) !== text).map(([p]) => p);
    const look = replaced.length ? [`files you had that now hold crew's text: ${replaced.slice(0, 10).join(', ')}${replaced.length > 10 ? ` and ${replaced.length - 10} more (artifacts.replaced)` : ''}. Put back what you need before the commit; git diff shows the changes in the files you had committed`] : [];
    if (ignore.left.length) look.push(`crew's entries that are not in .gitignore, because your own lines there decide about these paths: ${ignore.left.join(', ')}. Before the commit, see in git status that nothing of them is added that should stay on this machine`);
    const nameIt = unnamed ? ['README.md: put <owner>/<name> of the GitHub repo in place of {{repo}} (crew up does it for you)'] : [];
    return ok(`Project created: ${root} (stack ${stack}, hosts ${config.hosts.join(', ')}${solo ? ', solo' : ''})`, {
      artifacts: { root, stack, hosts: config.hosts, files: files.length, solo, phase: config.phase, ...(replaced.length ? { replaced } : {}) },
      next_actions: solo ? [
        `cd ${dir}`,
        ...look,
        ...nameIt,
        'git add -A && git commit -m "chore: crew init"',
        'gh repo create <you>/<name> --private --source . --push (or crew up for the whole setup)',
        'crew github setup --apply (main protection: CI must be green; no review by a second agent in solo)',
        'tasks: write issues with Given/When/Then criteria and crew task status <n> ready, or a PRD and crew kickoff; your agent: crew task next',
      ] : [
        `cd ${dir}`,
        ...look,
        ...nameIt,
        'git add -A && git commit -m "chore: crew init"',
        'gh repo create <org>/<name> --private --source . --push',
        'crew github setup --apply (main protection, auto-merge, labels, CREW_HARNESS)',
        'optional event mode: fill in events/event.json (start time, team) and set "event" in crew.config.json',
        'paste the organizers brief into docs/brief.md as is → tell the agent: "analyze the brief with the crew-brief-analysis skill" → then crew-kickoff',
      ],
    });
  },
};
