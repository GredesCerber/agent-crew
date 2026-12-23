// Command registry. One command = one module in src/commands/ with fields:
//   name     'task next'                - how to call it from the CLI
//   summary  one line                   - for help and the MCP description
//   args     [{ name, type, positional?, required?, description }]
//   run(opts, ctx) -> result from core/output.js
//   validateArgs?(opts) -> a command-specific bad-input message before execution
//   usesCwd  true                       - the command works with a working copy; takes an optional
//                                          cwd argument (absolute path, e.g. the task's worktree).
//                                          The MCP server runs in the project root, so without cwd
//                                          the tools would see main, not the task branch.
// The CLI (bin/crew.js) and the MCP server (src/mcp/server.js) are built from this list,
// so a new command is automatically available to both humans and agents.

import task from '../commands/task.js';
import check from '../commands/check.js';
import pr from '../commands/pr.js';
import status from '../commands/status.js';
import commit from '../commands/commit.js';
import init from '../commands/init.js';
import adapters from '../commands/adapters.js';
import labels from '../commands/labels.js';
import compliance from '../commands/compliance.js';
import doctor from '../commands/doctor.js';
import worker from '../commands/worker.js';
import github from '../commands/github.js';
import metrics from '../commands/metrics.js';
import evalCmd from '../commands/eval.js';
import kickoff from '../commands/kickoff.js';
import guard from '../commands/guard.js';
import up from '../commands/up.js';
import shots from '../commands/shots.js';
import board from '../commands/board.js';
import upgrade from '../commands/upgrade.js';
import askCmds from '../commands/ask.js';
import mergeReady from '../commands/merge-ready.js';
import prMerge from '../commands/pr-merge.js';
import digest from '../commands/digest.js';
import tick from '../commands/tick.js';
import prLogs from '../commands/pr-logs.js';
import prRead from '../commands/pr-read.js';
import ideaCmds from '../commands/idea.js';
import captainCmds from '../commands/captain.js';
import discoverCmds from '../commands/discover.js';
import skillCmds from '../commands/skills.js';
import flowCmd from '../commands/flow.js';
import factoryCmd from '../commands/factory.js';
import drift from '../commands/drift.js';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { loadConfig } from './config.js';
import { metricsRoot } from './metrics.js';
import { ok } from './output.js';

/** Shared argument for commands with usesCwd: true. */
export const CWD_ARG = {
  name: 'cwd',
  type: 'string',
  description: 'absolute path of the working copy (the task worktree from crew_task_claim -> artifacts.worktree); defaults to the current folder',
};

/** Command arguments including the shared ones (cwd). */
export const argsOf = (cmd) => [...(cmd.args ?? []), ...(cmd.usesCwd && !(cmd.args ?? []).some((a) => a.name === 'cwd') ? [CWD_ARG] : [])];

export const commands = [...task, ...kickoff, check, ...pr, prMerge, guard, status, commit, init, up, adapters, labels, ...compliance, doctor, worker, github, metrics, evalCmd, shots, board, upgrade, ...askCmds, mergeReady, digest, tick, prLogs, prRead, ...ideaCmds, ...captainCmds, ...discoverCmds, ...skillCmds, flowCmd, factoryCmd, drift];

/** For MCP: only commands safe for agents (no init/labels/adapters; a human does those). */
export const agentCommands = commands.filter((c) => c.agent !== false);

export function findCommand(words) {
  // longest name match: "task claim 42" -> 'task claim'
  let best = null;
  for (const c of commands) {
    const parts = c.name.split(' ');
    if (parts.every((p, i) => words[i] === p) && (!best || parts.length > best.name.split(' ').length)) best = c;
  }
  return best;
}

const editDistance = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // two swapped letters (captian, opne) are one typo, not two
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
};

/**
 * "Did you mean": the command closest to a mistyped one (crew taks next → task next, crew tasks lint → task lint),
 * or null when nothing is close. Compares as many words as each command name has.
 */
export function suggestCommand(words = [], list = commands) {
  let best = null;
  for (const c of [...list.map((x) => x.name), 'mcp']) {
    const n = c.split(' ').length;
    const typed = words.slice(0, n).join(' ');
    if (!typed) continue;
    const dist = editDistance(typed.toLowerCase(), c);
    // on a tie the longer name wins: "ide list" means "idea list", not "idea"
    if (dist <= Math.max(1, Math.floor(c.length / 4)) && (!best || dist < best.dist || (dist === best.dist && n > best.n))) best = { name: c, dist, n };
  }
  return best?.name ?? null;
}

/** A command's help is derived from the same spec that parses its arguments. */
export function commandHelp(cmd) {
  const args = argsOf(cmd);
  const positionals = args.filter((a) => a.positional).map((a) => a.required ? `<${a.name}>` : `[${a.name}]`);
  const usage = [`crew ${cmd.name}`, ...positionals, '[options]'].join(' ');
  return ok(cmd.summary, { artifacts: { command: cmd.name, usage, args } });
}

export const flagName = (name) => name.length === 1 ? `-${name}` : `--${name.replace(/_/g, '-')}`;

function unknownFlag(cmd, spelling) {
  const names = [...argsOf(cmd).map((a) => a.name), 'help', 'json'];
  const typed = spelling.replace(/^-+/, '').replace(/_/g, '-');
  let closest = null;
  let distance = Infinity;
  for (const name of names) {
    const flag = name.replace(/_/g, '-');
    const d = editDistance(typed, flag);
    if (d <= Math.max(1, Math.floor(flag.length / 4)) && d < distance) {
      closest = flagName(name);
      distance = d;
    }
  }
  const flags = names.map((name) => name === 'help' ? '-h/--help' : flagName(name)).join(', ');
  return `Unknown flag "${spelling}" for crew ${cmd.name}. Known flags: ${flags}.` +
    (closest ? ` Did you mean "${closest}"?` : '');
}

export function toolName(cmd) {
  return 'crew_' + cmd.name.replace(/[\s-]+/g, '_');
}

export function inputSchema(cmd) {
  const properties = {};
  const required = [];
  for (const a of argsOf(cmd)) {
    properties[a.name] = { type: a.type === 'number' ? 'number' : a.type === 'boolean' ? 'boolean' : 'string', description: a.description };
    if (a.enum) properties[a.name].enum = a.enum;
    if (a.required) required.push(a.name);
  }
  return { type: 'object', properties, required, additionalProperties: false };
}

// A flag that needs a value but got none (#131). parseArgs records it here, validate reports it.
// A symbol key: it never reaches a command, JSON or metrics.
const NO_VALUE = Symbol('crew.no_value');
const UNKNOWN_FLAG = Symbol('crew.unknown_flag');
const CLI_HELP = Symbol('crew.cli_help');
const isHelp = (word) => word === '--help' || word === '-h';
export const wantsCommandHelp = (opts) => opts[CLI_HELP] === true;
const BOOL = { true: true, false: false, 1: true, 0: false, yes: true, no: false };
const toBool = (v) => (v === 1 || v === 0 ? v === 1 : typeof v === 'string' && v.toLowerCase() in BOOL ? BOOL[v.toLowerCase()] : v);
// '' and '  ' are not 0: Number('') would turn a missing value into a number.
const toNumber = (v) => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v);

/** argv words -> options object per the args spec. */
export function parseArgs(cmd, rest) {
  const opts = {};
  const missing = [];
  const specs = argsOf(cmd);
  const positionals = specs.filter((a) => a.positional);
  let pi = 0;
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    if (isHelp(w)) {
      Object.defineProperty(opts, CLI_HELP, { value: true });
      break;
    }
    const isShort = /^-[a-zA-Z](=|$)/.test(w); // -m "msg", as in git
    if (w.startsWith('--') || isShort) {
      const body = w.slice(isShort ? 1 : 2);
      const eq = body.indexOf('='); // --body=a=b keeps "a=b"
      const k = eq < 0 ? body : body.slice(0, eq);
      const v = eq < 0 ? undefined : body.slice(eq + 1);
      const spec = specs.find((a) => a.name === k.replace(/-/g, '_'));
      const key = spec?.name ?? k.replace(/-/g, '_');
      const next = rest[i + 1];
      const noNext = next === undefined || next.startsWith('--') || isHelp(next);
      if (!spec && !opts[UNKNOWN_FLAG]) Object.defineProperty(opts, UNKNOWN_FLAG, { value: eq < 0 ? w : w.slice(0, w.indexOf('=')) });
      if (spec?.type === 'boolean') {
        opts[key] = v === undefined ? true : toBool(v);
      } else if (spec) {
        if (v === undefined && noNext) missing.push(key);
        else opts[key] = v ?? rest[++i];
      } else if (v === undefined && noNext) {
        opts[key] = true; // retain the parsed value; validate refuses the unknown flag before dispatch
      } else {
        opts[key] = v ?? rest[++i];
      }
    } else if (pi < positionals.length) {
      opts[positionals[pi++].name] = w;
    }
  }
  for (const a of specs) {
    if (a.type !== 'number' || opts[a.name] === undefined) continue;
    if (String(opts[a.name]).trim() === '') missing.push(a.name);
    else opts[a.name] = Number(opts[a.name]);
  }
  if (missing.length) Object.defineProperty(opts, NO_VALUE, { value: missing });
  return opts;
}

/**
 * MCP arguments -> the types of the spec (#131). Clients send "false" for false or "5" for 5;
 * without this a "false" string is truthy. A value it cannot read stays as it is, so validate reports it.
 */
export function coerceArgs(cmd, args = {}) {
  const out = { ...args };
  for (const a of argsOf(cmd)) {
    const v = out[a.name];
    if (v === null) delete out[a.name]; // a client's "not set"
    if (v === undefined || v === null) continue;
    if (a.type === 'boolean') out[a.name] = toBool(v);
    else if (a.type === 'number') out[a.name] = toNumber(v);
    else if (typeof v === 'number') out[a.name] = String(v);
  }
  return out;
}

/**
 * cwd may only point inside the crew project and only the same repository crew runs in
 * (the main copy or its worktree). Otherwise an agent could commit/push to another repo on the machine.
 * home is the project root where crew/the MCP server runs (default process.cwd()).
 */
export function cwdScopeError(cwd, home = process.cwd()) {
  const target = loadConfig(cwd);
  if (!target.path) return `cwd is not a crew project (no crew.config.json up the folder tree): ${cwd}`;
  const here = loadConfig(home);
  if (!here.path) return null; // crew runs outside a project: it is enough that cwd itself is a crew project
  const real = (p) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
  const norm = (p) => {
    const s = real(p).replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? s.toLowerCase() : s;
  };
  if (norm(metricsRoot(target.root)) !== norm(metricsRoot(here.root))) {
    return `cwd is outside the current project: ${cwd} (only ${here.root} and its worktrees are allowed)`;
  }
  return null;
}

export function validate(cmd, opts) {
  if (opts[UNKNOWN_FLAG]) return unknownFlag(cmd, opts[UNKNOWN_FLAG]);
  const missing = opts[NO_VALUE];
  if (missing?.length) {
    const name = missing[0];
    const flag = !argsOf(cmd).find((a) => a.name === name)?.positional;
    return `${name} needs a value${flag ? ` (a value that starts with -- goes after =: --${name.replace(/_/g, '-')}=<value>)` : ''}`;
  }
  const invalid = cmd.validateArgs?.(opts);
  if (invalid) return invalid;
  if (cmd.usesCwd && opts.cwd !== undefined) {
    if (typeof opts.cwd !== 'string' || !isAbsolute(opts.cwd)) return 'cwd must be an absolute path';
    if (!existsSync(opts.cwd)) return `cwd does not exist: ${opts.cwd}`;
    const scope = cwdScopeError(opts.cwd);
    if (scope) return scope;
  }
  for (const a of argsOf(cmd)) {
    const v = opts[a.name];
    if (a.required && (v === undefined || v === '')) return `missing argument: ${a.name}`;
    if (v === undefined) continue;
    if (a.type === 'number' && (typeof v !== 'number' || !Number.isFinite(v))) return `${a.name} must be a number`;
    if (a.type === 'boolean' && typeof v !== 'boolean') return `${a.name} must be true or false`;
    if ((a.type ?? 'string') === 'string' && typeof v !== 'string') return `${a.name} must be a string`;
    if (a.enum && opts[a.name] !== undefined && !a.enum.includes(opts[a.name])) return `${a.name}: one of ${a.enum.join(', ')}`;
  }
  return null;
}
