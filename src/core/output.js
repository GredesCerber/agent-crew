// Single response shape for all crew commands (schema crew/v1).
// Any agent (Claude, Codex, ...) gets the same thing: status, summary, next_actions, artifacts, error.

export const SCHEMA = 'crew/v1';

export function ok(summary, { next_actions = [], artifacts = {}, status = 'success' } = {}) {
  return { schema: SCHEMA, status, summary, next_actions, artifacts, error: null };
}

export function warn(summary, opts = {}) {
  return ok(summary, { ...opts, status: 'warning' });
}

/** #127: the stop condition of an error that names none of its own; an agent must never be left without one. */
export const DEFAULT_STOP_WHEN = 'the retry fails the same way again: stop and report in the issue';

/**
 * Error with a recovery contract: every error carries a cause hint,
 * a safe retry and a stop condition. There are no errors without next_actions.
 */
export function fail(code, summary, { cause_hint = '', retry = null, stop_when = '', next_actions = [], artifacts = {} } = {}) {
  stop_when = String(stop_when ?? '').trim() || DEFAULT_STOP_WHEN;
  return {
    schema: SCHEMA,
    status: 'error',
    summary,
    next_actions: next_actions.length ? next_actions : retry ? [retry] : ['stop and report in the issue'],
    artifacts,
    error: { code, cause_hint, retry, stop_when },
  };
}

export class CrewError extends Error {
  constructor(code, summary, recovery = {}) {
    super(summary);
    this.code = code;
    this.recovery = recovery;
  }
  toResult() {
    return fail(this.code, this.message, this.recovery);
  }
}

/** Other people's text for a terminal: control characters could move the cursor or hide lines, so they go. */
const plain = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069]/g, '');

/** A list longer than this is shown by its count and its first names: a person needs the rest only in --json. */
const LIST_WIDTH = 100;

/** One artifact for a person (#242). The JSON output has every value whole. */
function shown(value) {
  if (value === null || typeof value !== 'object') return String(value);
  if (typeof value.title === 'string' && typeof value.body === 'string') { // the task text of a claim (#224)
    const text = `${plain(value.title)}\n\n${plain(value.body)}${value.truncated ? '\n[cut here: gh issue view shows the rest]' : ''}`;
    return `\n${text.split('\n').map((l) => (l ? `    | ${l}` : '    |')).join('\n')}`;
  }
  const whole = JSON.stringify(value);
  if (Array.isArray(value) && whole.length > LIST_WIDTH && value.every((x) => typeof x === 'string' && x.length < 60)) {
    return `${value.length}: ${value.slice(0, 3).join(', ')}, ... (all with --json)`;
  }
  return whole;
}

export function render(result, { json }) {
  if (json) return JSON.stringify(result, null, 2);
  const icon = { success: '✔', warning: '!', error: '✖' }[result.status] ?? '?';
  const lines = [`${icon} ${result.summary}`];
  if (result.error) {
    if (result.error.cause_hint) lines.push(`  cause:      ${result.error.cause_hint}`);
    if (result.error.stop_when) lines.push(`  stop if:    ${result.error.stop_when}`);
  }
  for (const [k, v] of Object.entries(result.artifacts ?? {})) {
    const text = shown(v);
    lines.push(`  ${k}:${text.startsWith('\n') ? '' : ' '}${text}`);
  }
  if (result.next_actions?.length) {
    lines.push('  next:');
    for (const a of result.next_actions) lines.push(`    → ${a}`);
  }
  return lines.join('\n');
}
