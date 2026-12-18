#!/usr/bin/env node
// crew: control panel for an agent team. See README.md.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { commands, findCommand, parseArgs, validate, suggestCommand, commandHelp, wantsCommandHelp, flagName } from '../src/core/registry.js';
import { CrewError, fail, render } from '../src/core/output.js';
import { HARNESS_ROOT, identityProblem } from '../src/core/config.js';
import { recordCommand } from '../src/core/metrics.js';

const argv = process.argv.slice(2);
// Every command that writes under the agent's name must know exactly which session is calling; these do not.
const NO_IDENTITY = new Set(['status', 'idea list', 'captain', 'discover status', 'doctor', 'board', 'digest', 'pr logs', 'task lint', 'metrics', 'eval', 'labels sync', 'github setup', 'init', 'up', 'adapters build', 'upgrade', 'guard', 'merge-ready', 'pr merge', 'task sweep', 'task promote', 'task cleanup', 'worker', 'compliance check', 'compliance disclosure', 'shots', 'drift']);
const json = argv.includes('--json') || process.env.CREW_JSON === '1' || !process.stdout.isTTY;
const words = argv.filter((a) => a !== '--json');

function help() {
  const width = Math.max(...commands.map((c) => c.name.length));
  return [
    'crew: control panel for an agent team (Claude Code, Codex, ...)',
    '',
    'Commands:',
    ...commands.map((c) => `  crew ${c.name.padEnd(width)}  ${c.summary}`),
    `  crew ${'mcp'.padEnd(width)}  Start the MCP server (for agents)`,
    '',
    'Flags: --json (machine output; enabled automatically when output is not a terminal)',
    'Environment: CREW_AGENT=claude/opus: who is working (recorded in commits and tasks)',
  ].join('\n');
}

function printCommandHelp(cmd) {
  const result = commandHelp(cmd);
  if (json) return console.log(render(result, { json }));
  const { usage, args } = result.artifacts;
  const entries = args.map(({ name, positional, required, description, type, enum: choices }) => {
    const flag = flagName(name);
    const label = positional ? '<' + name + '>' : flag + (type === 'boolean' ? '' : ' <' + (choices?.join('|') ?? type ?? 'string') + '>');
    return '  ' + label + (required ? ' (required)' : '') + '  ' + (description ?? '');
  });
  console.log([
    result.summary, '', 'Usage: ' + usage, '', ...entries,
    '  -h, --help  Show this help', '  --json     Machine output',
  ].join('\n'));
}

const mcpCommand = { name: 'mcp', summary: 'Start the MCP server (for agents)' };

async function main() {
  if (!words.length || ['help', '--help', '-h'].includes(words[0])) return console.log(help());
  if (['--version', '-v', 'version'].includes(words[0])) {
    return console.log(JSON.parse(readFileSync(join(HARNESS_ROOT, 'package.json'), 'utf8')).version);
  }
  const cmd = words[0] === 'mcp' ? mcpCommand : findCommand(words);
  if (!cmd) {
    const guess = suggestCommand(words);
    console.log(render(fail('unknown_command', `Unknown command: ${words.join(' ')}${guess ? `. Did you mean "crew ${guess}"?` : ''}`, {
      cause_hint: guess ? `closest command: crew ${guess}` : 'no command with a similar name',
      retry: guess ? `crew ${guess} ...` : 'crew help (the list of commands)',
      ...(guess ? { artifacts: { suggestion: guess } } : {}),
    }), { json }));
    process.exitCode = 2;
    return;
  }
  const opts = parseArgs(cmd, words.slice(cmd.name.split(' ').length));
  if (wantsCommandHelp(opts)) return printCommandHelp(cmd);
  const err = validate(cmd, opts);
  if (!err && cmd === mcpCommand) {
    const { startServer } = await import('../src/mcp/server.js');
    return startServer();
  }
  const started = Date.now();
  let result;
  const ambiguous = !err && !NO_IDENTITY.has(cmd.name) ? identityProblem() : null;
  if (err) result = fail('bad_input', err, { retry: `crew ${cmd.name} --help` });
  else if (ambiguous) {
    result = fail('ambiguous_agent', `Several agent sessions are running on this machine (${ambiguous.join(', ')}); this terminal call cannot tell which one it is`, {
      cause_hint: 'each session has its own name from its crew MCP server; acting under a guessed name could review or claim as another session',
      retry: `use the crew MCP tools (crew_*) of your session, or run inside your task worktree, or set CREW_AGENT_ID to your session's name`,
      stop_when: 'you do not know your session name: ask the human',
    });
  } else {
    try {
      result = await cmd.run(opts, {});
    } catch (e) {
      result = e instanceof CrewError ? e.toResult() : fail('internal', e.message, { stop_when: 'it repeats: report to a human' });
    }
  }
  // .crew/metrics.jsonl; never throws. A command a hook runs all the time (crew drift) opts out with metrics: false.
  if (cmd.metrics !== false) recordCommand({ command: cmd.name, opts, result, started });
  console.log(render(result, { json }));
  if (result.status === 'error') process.exitCode = 1;
}

main();
