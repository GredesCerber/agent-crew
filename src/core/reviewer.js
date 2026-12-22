// Is a review by someone other than the author? (#230) One comparison for crew pr review, crew-guard and the queue.
// An agent id is <vendor>[/<model>]@<machine>, and the first part is free text (CREW_AGENT). One agent often carries two
// names in one task: claude/opus in its terminal, claude in its crew MCP server. That is an accident, not an attack: an
// agent that wants to lie can write any marker. So a review counts only where the names show two different agents.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HARNESS_ROOT } from './config.js';
import { sameAgent } from './session.js';

const HUMAN = 'human';
let shipped = null;

/** The vendor adapters/<host>/vendor.json names, else the folder's own name (no file, or one that cannot be read). */
function vendorOfHost(root, host) {
  try {
    const { vendor } = JSON.parse(readFileSync(join(root, host, 'vendor.json'), 'utf8'));
    if (typeof vendor === 'string' && vendor.trim()) return vendor.trim().toLowerCase();
  } catch { /* the usual case: the host is its own vendor */ }
  return host.toLowerCase();
}

/**
 * Vendor names crew knows → the vendor behind them. A host's folder name is its vendor, unless adapters/<host>/vendor.json
 * names another one: the host's name is then a second name of that vendor. core/ itself names no vendor.
 */
export function vendorNames(dir = null) {
  if (!dir && shipped) return shipped;
  const root = dir ?? join(HARNESS_ROOT, 'adapters');
  const names = new Map([[HUMAN, HUMAN]]);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const vendor = vendorOfHost(root, entry.name);
    names.set(entry.name.toLowerCase(), vendor);
    names.set(vendor, vendor);
  }
  if (!dir) shipped = names;
  return names;
}

/** An id as one word, the form a review marker holds and whoIs reads: "claude opus @pc" is claude/opus@pc. */
export const plainId = (id) => String(id ?? '').trim().replace(/\s*([/@#])\s*/g, '$1').replace(/\s+/g, '/');

/**
 * The parts of an id that matter for a review. A session number (#2) is no proof of another agent. A worker's machine
 * part (pc-w1234) is: crew worker gives its agent one fixed name for the terminal and the MCP server alike, so another
 * name belongs to another process. "default" is what crew worker writes when no model was named.
 */
export function whoIs(id, names = vendorNames()) {
  const text = plainId(id).toLowerCase().replace(/#\d+$/, '');
  // the last @ starts the machine, unless it belongs to a model id with a date (vendor/model@20260101)
  const at = text.lastIndexOf('@');
  const dated = text.lastIndexOf('/', at) >= 0 && /@20\d{6}$/.test(text);
  const [name, machine] = at < 0 || dated ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
  // the first word is the vendor, the rest the model: vendor/model, or "vendor (model)" as some agents write themselves
  const [vendor = '', ...rest] = name.split(/[\s/()]+/).filter(Boolean);
  const model = rest.join('/');
  return {
    vendor: names.get(vendor) ?? vendor,
    known: names.has(vendor),
    model: model === 'default' ? '' : model,
    machine,
  };
}

/** One slot per reviewer: sessions, letter case and second names of a vendor share it, so the latest verdict wins. */
export function reviewerKey(id, names = vendorNames()) {
  const { vendor, model, machine } = whoIs(id, names);
  return `${vendor}/${model}@${machine}`;
}

/**
 * May the reviewer be this writer? True for the same name, and on one machine when nothing in the names shows two agents:
 * one vendor with a model missing on either side, or a reviewer called human (a terminal that lost CREW_AGENT). A name
 * without a machine shows no other machine. person: someone at a keyboard (see crew pr review), so not an agent that
 * lost its name: they said so with --person. A human writer is not held against an agent: a person's own PR needs a reviewer too.
 */
export function mayBeAuthor(reviewer, writer, { names = vendorNames(), person = false } = {}) {
  if (!reviewer || !writer) return false;
  if (sameAgent(reviewer, writer)) return true;
  const [r, w] = [whoIs(reviewer, names), whoIs(writer, names)];
  if (r.machine && w.machine && r.machine !== w.machine) return false;
  if (r.vendor === HUMAN) return !person || w.vendor === HUMAN;
  return r.vendor === w.vendor && (!r.model || !w.model || r.model === w.model);
}

/** Does the reviewer come from another vendor than every writer? A name crew does not know proves nothing, on either side. */
export function isOtherVendor(reviewer, writers, names = vendorNames()) {
  const r = whoIs(reviewer, names);
  return r.known && writers.map((w) => whoIs(w, names)).every((w) => w.known && w.vendor !== r.vendor);
}

/** Why a verdict does not count as another vendor's, in words for the agent. */
export function notOtherVendor(reviewer, writers, names = vendorNames()) {
  const strange = [reviewer, ...writers].find((x) => !whoIs(x, names).known);
  if (!strange) return 'same vendor as a writer of this PR';
  const list = [...names.keys()].filter((n) => n !== HUMAN).sort().join(', ');
  return `crew does not know the vendor in "${String(strange).split('@')[0]}" (it knows ${list}), so it cannot tell whether two vendors are involved`;
}

/**
 * Approvals that show different agents: two names that may be one agent give one approval (a project may need two).
 * The names that say most go first (model, then machine, then account) and human last, so the answer does not depend on
 * who wrote first, and claude next to claude/haiku and claude/opus does not hide that those are two. Different GitHub accounts are different people.
 * reviews: [{ agent, login, person }]. The result keeps the order they came in.
 */
export function distinctReviewers(reviews, names = vendorNames()) {
  const rank = (r) => { const w = whoIs(r.agent, names); return (w.vendor === HUMAN ? 8 : w.model ? 0 : 4) + (w.machine ? 0 : 2) + (r.login ? 0 : 1); };
  const kept = [];
  for (const r of [...reviews].sort((a, b) => rank(a) - rank(b))) {
    const twin = kept.some((k) => (mayBeAuthor(r.agent, k.agent, { names, person: r.person }) || mayBeAuthor(k.agent, r.agent, { names, person: k.person }))
      && !(r.login && k.login && r.login.toLowerCase() !== k.login.toLowerCase()));
    if (!twin) kept.push(r);
  }
  return reviews.filter((r) => kept.includes(r));
}
