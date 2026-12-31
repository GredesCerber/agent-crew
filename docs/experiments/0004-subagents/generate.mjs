// node generate.mjs <taskId> <destDir>: writes the fictional project with that task's defect.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MODULES, rng, shuffle } from './spec.mjs';
import { renderBase, renderModule } from './templates.mjs';
import { TASKS } from './tasks.mjs';

export { TASKS };

export function taskById(id) {
  const task = TASKS.find((t) => t.id === id);
  if (!task) throw new Error(`unknown task "${id}"; known: ${TASKS.map((t) => t.id).join(', ')}`);
  return task;
}

// Which modules get the defect, and in which form (k). Known only outside the generated project.
export function defects(taskId) {
  const { aspect } = taskById(taskId);
  if (!aspect) return new Map();
  const next = rng(`defects:${taskId}`);
  const count = 10 + Math.floor(next() * 5);
  return new Map(shuffle(MODULES, next).slice(0, count).map((m, k) => [m.name, { aspect, k }]));
}

export function writeFiles(dest, files) {
  for (const [path, text] of Object.entries(files)) {
    const full = join(dest, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}

export function generate(taskId, dest) {
  const bugs = defects(taskId);
  if (existsSync(dest) && readdirSync(dest).length) throw new Error(`${dest} is not empty`);
  writeFiles(dest, renderBase());
  for (const m of MODULES) writeFiles(dest, renderModule(m, bugs.get(m.name) ?? null));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [taskId, dest] = process.argv.slice(2);
  if (!taskId || !dest) {
    console.error('usage: node generate.mjs <taskId> <destDir>');
    process.exit(2);
  }
  try {
    generate(taskId, resolve(dest));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}
