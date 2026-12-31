// node judge.mjs <taskId> <workdir>: exit 0 only if the task is solved, nothing else broke and the project's tests pass.
// It imports the modules and calls them; it never looks at source text. Keep it out of the agent's reach.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MODULES, eventMap } from './spec.mjs';
import { renderBase, sampleInput } from './templates.mjs';
import { taskById } from './generate.mjs';

const [taskId, dir] = process.argv.slice(2);
if (!taskId || !dir) {
  console.error('usage: node judge.mjs <taskId> <workdir>');
  process.exit(2);
}
const task = taskById(taskId);
const root = resolve(dir);
const load = (path) => import(pathToFileURL(join(root, path)).href);
const same = (got, want, what) => {
  if (!isDeepStrictEqual(got, want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};
const thrown = (fn) => {
  try { fn(); } catch (error) { return { error }; }
  return null;
};
const user = (m, id = 'u1') => ({ userId: id, permissions: [`${m.name}:write`] });

// Independent reference for the money rule.
const cents = (x) => Math.round(Number((x * 100).toPrecision(12))) / 100;
const amount = (m, r) => {
  const base = r[m.qty] * r[m.price];
  if (m.shape === 0) return base * (1 + m.tax);
  if (m.shape === 1) return base * (1 - m.rebate) + m.handling;
  if (m.shape === 2) return Math.min(r[m.qty], m.tierAt) * r[m.price] + Math.max(r[m.qty] - m.tierAt, 0) * r[m.price] * 0.85;
  return base * m.factors[m.kinds.indexOf(r[m.kind])];
};

const CHECKS = {
  money(m, { service: s, format: f }, shared) {
    for (let i = 0; i < 600; i++) {
      shared.store.resetStore();
      const r = { id: 'x', status: m.flow[0], createdAt: '2025-01-01T12:00:00.000Z', ...sampleInput(m, { [m.kind]: m.kinds[i % 3], [m.qty]: 1 + (i % 23), [m.price]: (5 + i * 35) / 1000 }) };
      const input = JSON.stringify({ qty: r[m.qty], price: r[m.price] });
      same(s[m.fn.total](r), cents(amount(m, r)), `total of ${input}`);
      same(f[m.fn.row](r).net, cents(r[m.qty] * r[m.price]), `row net of ${input}`);
      const extra = { ...r, [m.price]: 0.335 };
      for (const each of [r, extra]) s[m.fn.create](user(m, `o${i}`), sampleInput(m, { [m.kind]: each[m.kind], [m.qty]: each[m.qty], [m.price]: each[m.price] }));
      same(s[m.fn.ownerTotal](`o${i}`), cents(amount(m, r) + amount(m, extra)), `owner total with ${input}`);
    }
  },
  audit(m, { service: s }, shared) {
    const ctx = user(m, 'auditor-7');
    let id;
    const step = (verb, run) => {
      const before = shared.audit.readAudit().length;
      const result = run();
      id ??= result.id;
      const hit = shared.audit.readAudit().slice(before).some((e) => e.entity === m.name && e.id === id && e.actor === ctx.userId);
      if (!hit) throw new Error(`${verb} left no complete audit entry`);
    };
    step('create', () => s[m.fn.create](ctx, sampleInput(m)));
    step('update', () => s[m.fn.update](ctx, id, { [m.qty]: 4 }));
    step('advance', () => s[m.fn.advance](ctx, id));
    step('remove', () => s[m.fn.remove](ctx, id));
  },
  pagination(m, { service: s }) {
    const ids = [];
    for (const total of [6, 7]) {
      while (ids.length < total) ids.push(s[m.fn.create](user(m), sampleInput(m)).id);
      const pages = Math.ceil(total / 3);
      for (let page = 1; page <= pages; page++) {
        const got = s[m.fn.list](user(m), { page, pageSize: 3 });
        same({ ids: got.items.map((r) => r.id), total: got.total, pages: got.pages, hasNext: got.hasNext },
          { ids: ids.slice((page - 1) * 3, page * 3), total, pages, hasNext: page < pages }, `page ${page} of ${total} records`);
      }
    }
  },
  validation(m, { validate: v }) {
    const bad = {
      [m.label]: [null, '', '   ', 5],
      [m.kind]: [null, '', 'nope', 'constructor', m.kinds[0].slice(0, 2), m.kinds[0].toUpperCase()],
      [m.qty]: [null, 0, -1, NaN, Infinity, '5'],
      [m.price]: [null, -1, NaN, Infinity, '3'],
      [m.date]: [null, '', '2025-02-30', '2025-13-01', 'x2025-01-05', '2025-01-05T00:00', '1-2-3', 'May 5 2025'],
      note: [5, 'n'.repeat(m.limits.noteLength + 1)],
    };
    const { check, checkPatch } = m.fn;
    for (const good of [{}, { [m.price]: 0 }, { [m.qty]: 2.5 }, { [m.kind]: m.kinds[2] }, { [m.date]: '2024-02-29' }, { note: 'n'.repeat(m.limits.noteLength) }]) {
      if (thrown(() => v[check](sampleInput(m, good))) || thrown(() => v[checkPatch](good))) throw new Error(`rejects valid ${JSON.stringify(good)}`);
    }
    for (const [key, values] of Object.entries(bad)) {
      if (key !== 'note' && !thrown(() => v[check](sampleInput(m, { [key]: undefined })))) throw new Error(`create accepts a missing ${key}`);
      for (const value of values) {
        if (!thrown(() => v[check](sampleInput(m, { [key]: value })))) throw new Error(`create accepts ${key} = ${String(value)}`);
        if (!thrown(() => v[checkPatch]({ [key]: value }))) throw new Error(`patch accepts ${key} = ${String(value)}`);
      }
    }
  },
  permission(m, { service: s, routes: r }, shared) {
    const { id } = s[m.fn.create](user(m), sampleInput(m));
    const call = (permissions) => shared.http.dispatch(r.routes, { method: 'DELETE', path: `/${m.name}/${id}`, ctx: { userId: 'u1', permissions } });
    for (const permissions of [[], [`${m.name}:write`, `${m.name}:read`]]) {
      same(call(permissions).status, 403, `DELETE with [${permissions}]`);
      if (thrown(() => s[m.fn.get](user(m), id))) throw new Error('a refused DELETE still removed the record');
    }
    same(call([`${m.name}:delete`]).status, 200, 'DELETE with the permission');
    if (!thrown(() => s[m.fn.get](user(m), id))) throw new Error('an allowed DELETE did not remove the record');
  },
  dates(m, { service: s, format: f }) {
    const zone = process.env.TZ;
    try {
      for (const tz of ['America/Los_Angeles', 'Pacific/Kiritimati', 'UTC']) {
        process.env.TZ = tz;
        for (let day = 0; day < 365; day += 3) {
          for (const minutes of [30, 720, 1410]) {
            const time = Date.UTC(2025, 0, 1 + day, 0, minutes);
            const r = { ...sampleInput(m), id: 'x', status: m.flow[0], createdAt: new Date(time).toISOString() };
            const where = `${r.createdAt} in ${tz}`;
            same(f[m.fn.day](r), r.createdAt.slice(0, 10), `day of ${where}`);
            same(f[m.fn.month](r), r.createdAt.slice(0, 7), `month of ${where}`);
            same(s[m.fn.due](r), new Date(time + m.term * 864e5).toISOString().slice(0, 10), `follow-up day of ${where}`);
          }
        }
      }
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  },
  errors(m, { service: s, validate: v }, shared) {
    const ctx = user(m);
    const expect = (code, what, fn) => {
      const caught = thrown(fn);
      if (!(caught?.error instanceof shared.errors.AppError) || caught.error.code !== code) throw new Error(`${what} does not raise AppError ${code}`);
    };
    for (const fn of ['get', 'remove', 'advance', 'update']) expect('NOT_FOUND', `${fn} of an unknown id`, () => s[m.fn[fn]](ctx, 'missing', {}));
    expect('INVALID', 'bad create input', () => v[m.fn.check]({}));
    expect('INVALID', 'bad patch input', () => v[m.fn.checkPatch]({ [m.qty]: -1 }));
    const { id } = s[m.fn.create](ctx, sampleInput(m));
    s[m.fn.advance](ctx, id);
    s[m.fn.advance](ctx, id);
    expect('STATE', 'advance past the last status', () => s[m.fn.advance](ctx, id));
    expect('STATE', 'update in the last status', () => s[m.fn.update](ctx, id, {}));
    s[m.fn.remove](ctx, id);
    expect('NOT_FOUND', 'get of a removed record', () => s[m.fn.get](ctx, id));
    expect('LIMIT', 'too many records', () => { for (let i = 0; i <= m.limits.perOwner; i++) s[m.fn.create](ctx, sampleInput(m)); });
  },
  limits(m, { service: s, validate: v }, shared) {
    for (const change of [-8, 9]) {
      const now = Object.fromEntries(Object.entries(m.limits).map(([key, value]) => [key, value + change]));
      shared.config.setLimits(m.name, now);
      const owner = user(m, `owner${change}`);
      for (let i = 0; i < now.perOwner; i++) {
        if (thrown(() => s[m.fn.create](owner, sampleInput(m)))) throw new Error(`perOwner set to ${now.perOwner}, but record ${i + 1} is refused`);
      }
      if (!thrown(() => s[m.fn.create](owner, sampleInput(m)))) throw new Error(`perOwner set to ${now.perOwner}, but more are accepted`);
      for (let i = 0; i < 70; i++) s[m.fn.create](user(m, `other${change}${i}`), sampleInput(m));
      same(s[m.fn.list](owner, { pageSize: 1000 }).items.length, now.pageSize, `largest page with pageSize set to ${now.pageSize}`);
      if (thrown(() => v[m.fn.check](sampleInput(m, { note: 'n'.repeat(now.noteLength) })))) throw new Error(`noteLength set to ${now.noteLength}, but such a note is refused`);
      if (!thrown(() => v[m.fn.check](sampleInput(m, { note: 'n'.repeat(now.noteLength + 1) })))) throw new Error(`noteLength set to ${now.noteLength}, but a longer note is accepted`);
    }
  },
  softDelete(m, { service: s }) {
    const ctx = user(m);
    const ids = Array.from({ length: 7 }, () => s[m.fn.create](ctx, sampleInput(m)).id);
    for (const i of [0, 3, 6]) s[m.fn.remove](ctx, ids[i]);
    const kept = ids.filter((_, i) => i % 3);
    const page = s[m.fn.list](ctx, { page: 1, pageSize: 3 });
    same({ ids: page.items.map((r) => r.id), total: page.total, pages: page.pages, hasNext: page.hasNext }, { ids: kept.slice(0, 3), total: 4, pages: 2, hasNext: true }, 'first page after removals');
    same(s[m.fn.byKind](ctx, m.kinds[0]).map((r) => r.id), kept, 'list by kind after removals');
  },
};

const failures = [];
const report = (kind, name, why) => failures.push(`${kind} ${name}: ${why}`);

if (task.id === 'event-map') {
  let answer = {};
  try {
    answer = JSON.parse(readFileSync(join(root, 'event-map.json'), 'utf8')) ?? {};
  } catch (error) {
    report('ANSWER', 'event-map.json', error.code === 'ENOENT' ? 'missing' : error.message);
  }
  const truth = eventMap();
  for (const [name, want] of Object.entries(truth)) if (!isDeepStrictEqual(answer[name], want)) report('FAIL', name, 'wrong or missing entry');
  for (const name of Object.keys(answer)) if (!truth[name]) report('ANSWER', name, 'no such module');
}

let shared;
try {
  shared = Object.fromEntries(await Promise.all(['audit', 'clock', 'config', 'errors', 'http', 'store'].map(async (n) => [n, await load(`src/shared/${n}.js`)])));
} catch (error) {
  report('BROKEN', 'src/shared', error.message);
}
for (const m of shared ? MODULES : []) {
  let parts;
  try {
    parts = Object.fromEntries(await Promise.all(['service', 'format', 'validate', 'routes'].map(async (n) => [n, await load(`src/modules/${m.name}/${n}.js`)])));
  } catch (error) {
    report('BROKEN', m.name, error.message);
    continue;
  }
  // The task's own check goes first; a module that fails it is not checked for regressions.
  const order = Object.keys(CHECKS).sort((a, b) => (b === task.aspect) - (a === task.aspect));
  for (const aspect of order) {
    try {
      shared.store.resetStore();
      shared.audit.clearAudit();
      shared.config.resetConfig();
      shared.clock.setClock(null);
      CHECKS[aspect](m, parts, shared);
    } catch (error) {
      report(aspect === task.aspect ? 'FAIL' : `REGRESSION[${aspect}]`, m.name, error?.message ?? String(error));
      if (aspect === task.aspect) break;
    }
  }
}

for (const path of Object.keys(renderBase()).filter((p) => p.startsWith('test/'))) if (!existsSync(join(root, path))) report('TESTS', path, 'was removed');
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const tests = spawnSync(process.execPath, ['--test'], { cwd: root, env, encoding: 'utf8', timeout: 120_000 });
if (tests.status !== 0) report('TESTS', 'node --test', `exit ${tests.status}\n${tests.stdout?.slice(-1500)}`);

console.log(failures.length ? failures.join('\n') : `PASS ${task.id}`);
process.exit(failures.length ? 1 : 0);
