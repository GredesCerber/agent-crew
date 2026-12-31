// node selftest.mjs: proves for every task that the judge rejects the fresh project, naming exactly the
// injected modules, and accepts it after the reference fix. Works in a temporary directory.
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MODULES, eventMap, rng, shuffle } from './spec.mjs';
import { TASKS, defects, generate, writeFiles } from './generate.mjs';
import { renderModule, sampleInput } from './templates.mjs';

const temp = mkdtempSync(join(tmpdir(), 'bench-selftest-'));
const judgePath = fileURLToPath(new URL('./judge.mjs', import.meta.url));
const judge = (task, dir) => {
  const run = spawnSync(process.execPath, [judgePath, task, dir], { encoding: 'utf8' });
  const lines = run.stdout.split('\n').filter(Boolean);
  return { status: run.status, out: run.stdout + run.stderr, named: lines.filter((l) => l.startsWith('FAIL ')).map((l) => l.split(/[ :]/)[1]).sort(), other: lines.filter((l) => !/^(FAIL|PASS) /.test(l)) };
};
const expectFail = (task, dir, names, other = 0) => {
  const got = judge(task, dir);
  assert.equal(got.status, 1, got.out);
  assert.deepEqual(got.named, [...names].sort(), got.out);
  assert.equal(got.other.length, other, got.out);
};
const expectPass = (task, dir) => {
  const got = judge(task, dir);
  assert.equal(got.status, 0, got.out);
};

// Runs the real code and records who publishes and who subscribes, to check the event map itself.
async function observedEvents(dir) {
  const load = (path) => import(pathToFileURL(join(dir, path)).href);
  const { bus } = await load('src/shared/events.js');
  const seen = Object.fromEntries(MODULES.map((m) => [m.name, { emits: new Set(), consumes: new Set() }]));
  for (const [method, side] of [['emit', 'emits'], ['on', 'consumes']]) {
    const original = bus[method].bind(bus);
    bus[method] = (topic, arg) => {
      const owner = new Error().stack.match(/src\/modules\/([\w-]+)\//)?.[1];
      if (owner) seen[owner][side].add(topic);
      return original(topic, arg);
    };
  }
  (await load('src/app.js')).startApp();
  for (const m of MODULES) {
    const s = await load(`src/modules/${m.name}/service.js`);
    const ctx = { userId: 'u1' };
    const { id } = s[m.fn.create](ctx, sampleInput(m));
    s[m.fn.update](ctx, id, {});
    s[m.fn.advance](ctx, id);
    s[m.fn.advance](ctx, id);
    s[m.fn.remove](ctx, id);
  }
  return Object.fromEntries(Object.entries(seen).map(([name, e]) => [name, { emits: [...e.emits].sort(), consumes: [...e.consumes].sort() }]));
}

let failed = 0;
try {
  assert.equal(TASKS.length, 10);
  for (const task of TASKS) {
    const dir = join(temp, task.id);
    try {
      generate(task.id, dir);
      const twin = join(temp, `${task.id}-twin`);
      generate(task.id, twin);
      const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
      for (const file of files) assert.equal(readFileSync(file, 'utf8'), readFileSync(file.replace(dir, twin), 'utf8'), 'generation is not deterministic');
      let note;
      if (task.aspect) {
        const bugs = defects(task.id);
        assert.ok(bugs.size >= 8 && bugs.size <= 14);
        expectFail(task.id, dir, bugs.keys());
        // Fixing all but one module must not be enough.
        const [last, ...rest] = MODULES.filter((m) => bugs.has(m.name));
        for (const m of rest) writeFiles(dir, renderModule(m));
        expectFail(task.id, dir, [last.name]);
        writeFiles(dir, renderModule(last));
        note = `${bugs.size} modules named: ${[...bugs.keys()].sort().join(', ')}`;
      } else {
        const truth = eventMap();
        assert.deepEqual(await observedEvents(dir), truth, 'event map differs from the running code');
        expectFail(task.id, dir, Object.keys(truth), 1);
        const wrong = shuffle(Object.keys(truth), rng('wrong')).slice(0, 10);
        const answer = structuredClone(truth);
        for (const name of wrong) answer[name].consumes.push('zz.unknown');
        writeFileSync(join(dir, 'event-map.json'), JSON.stringify(answer));
        expectFail(task.id, dir, wrong);
        writeFileSync(join(dir, 'event-map.json'), JSON.stringify(truth, null, 2));
        note = `no answer: all ${MODULES.length} modules named; 10 wrong entries: exactly those named`;
      }
      expectPass(task.id, dir);
      const lines = files.reduce((sum, file) => sum + readFileSync(file, 'utf8').split('\n').length - 1, 0);
      console.log(`ok   ${task.id} (${files.length} files, ${lines} lines): ${note}; fixed: pass`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL ${task.id}: ${error.message}`);
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
console.log(failed ? `${failed} task(s) failed` : `all ${TASKS.length} tasks ok`);
process.exit(failed ? 1 : 0);
