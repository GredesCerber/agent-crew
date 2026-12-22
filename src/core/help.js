// What `crew help` shows (ADR 0002, step 1): the task loop first, everything else under `crew help advanced`.
// Presentation only: every command runs, and answers --help, whichever list it is in. The lines here are short on
// purpose; a command's own summary is in its --help. A test holds each command to exactly one place, so a new command
// has to be put into a group.
export const MAIN = {
  Start: {
    up: 'Set up a project, or join one, with one command',
    doctor: 'Check that this machine and project are ready',
  },
  Work: {
    task: 'Take a task and see it through',
    check: 'Run the project\'s checks: linter, types, tests',
    commit: 'Commit the work of the task',
    pr: 'Submit, review and merge the work',
    guard: 'See why a PR may or may not be merged',
  },
  Team: {
    status: 'Who does what, and what is stuck',
    ask: 'Ask the owner of an area, or a person',
    inbox: 'Questions for you, and answers to yours',
    answer: 'Answer a question',
    idea: 'Record an idea outside your task for the captain',
  },
};
export const ADVANCED = {
  Setup: {
    init: 'Create a local project with git (crew up does more)',
    adapters: 'Write the config files of the agent hosts',
    github: 'Set up the GitHub side: protection, variable, labels',
    labels: 'Create the labels tasks use on GitHub',
    upgrade: 'Bring this project to the installed crew version',
    mcp: 'Start the MCP server (for agents)',
  },
  Planning: {
    discover: 'Research before the plan',
    kickoff: 'Turn docs/prd.md into tasks',
    captain: 'Who the captain is, and handing the role over',
    board: 'The captain\'s console in the browser',
  },
  Reports: {
    digest: 'What needs attention, for the pinned issue',
    flow: 'Throughput, lead time and the bottleneck',
    factory: 'Each station of the line at a glance',
    metrics: 'Reruns, times and frequent errors on this machine',
  },
  Optional: {
    shots: 'Before and after screenshots for UI tasks',
    compliance: 'Event mode: the event rules and the disclosure',
    worker: 'Experimental: run an agent without a window',
    eval: 'Compare agents on reference tasks',
    skills: 'The skills of the project',
  },
  Automation: {
    tick: 'Run the scheduled CI job on this machine',
    'merge-ready': 'Merge the PRs that are ready (scheduled CI job)',
    drift: 'Tell whether a shell command went around crew (hook)',
  },
};

/** The words that can follow a name: crew task → next, claim, ... */
const subcommands = (name, commands) => commands.filter((c) => c.name.startsWith(`${name} `)).map((c) => c.name.slice(name.length + 1));

export function helpText(commands, { advanced = false } = {}) {
  const groups = Object.entries(advanced ? ADVANCED : MAIN);
  const pad = Math.max(...groups.flatMap(([, names]) => Object.keys(names).map((n) => n.length)));
  const lines = ([name, what]) => {
    const subs = subcommands(name, commands);
    return [`  crew ${name.padEnd(pad)}  ${what}`, ...(subs.length ? [`       ${' '.repeat(pad)}  ${subs.join(', ')}`] : [])];
  };
  return [
    advanced ? 'crew: the other commands (crew help shows the daily ones)' : 'crew: control panel for an agent team (Claude Code, Codex, ...)',
    ...groups.flatMap(([title, names]) => ['', title, ...Object.entries(names).flatMap(lines)]),
    '',
    ...(advanced ? [] : [
      'A task goes: crew task next, crew task claim <n>, the work, crew commit, crew check, crew pr open',
      'More commands: crew help advanced (setup, planning, reports, automation)',
    ]),
    'About one command: crew <command> --help',
    'Flags: --json (machine output; enabled automatically when output is not a terminal)',
    'Environment: CREW_AGENT=claude/opus: who is working (recorded in commits and tasks)',
  ].join('\n');
}
