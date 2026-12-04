// #77: on Windows git refuses a worktree whose own data folder, <project>/.git/worktrees/<id>, is longer than
// PATH_MAX - 40 bytes ("'$GIT_DIR' too big"). crew gave the generic advice, and its long-path advice (CREW_WORKTREES)
// cannot help: the limit is on the project's own path. Seen in matstat-lab: 222 bytes, three claims rolled back.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as taskModule from '../src/commands/task.js';
import { pathRisk } from '../src/commands/doctor.js';

const { worktreeAddError } = taskModule;
// the folder the project sat in: 136 characters, 203 bytes
const PROJECT = 'C:\\Users\\GredesCerber\\Desktop\\Учеба\\4 курс\\Теория вероятностей, математическая статистика и комбинаторика\\РК - 2 matstat lab\\matstat-lab';
const TOO_BIG = { code: 128, stderr: "Preparing worktree (checking out 'crew/228-move-the-prototype-and-its-kernels-into')\nfatal: '$GIT_DIR' too big" };

test("#77 \"'$GIT_DIR' too big\": the error names the project's own path, its size and the limit, and the fix that works", () => {
  assert.equal(taskModule.GIT_DIR_MAX_BYTES, 220, 'git: PATH_MAX (260 on Windows) - 40');
  const e = worktreeAddError('C:\\crew\\matstat-lab\\228', TOO_BIG, { main: PROJECT, id: 228 });
  assert.equal(e.code, 'worktree_failed');
  assert.match(e.recovery.cause_hint, /project folder's own path is too long/);
  assert.match(e.recovery.cause_hint, /\.git\\worktrees\\228/);
  assert.match(e.recovery.cause_hint, /222 bytes/, 'the size is counted in bytes: Cyrillic letters take two');
  assert.match(e.recovery.cause_hint, /220/);
  assert.match(e.recovery.cause_hint, /too big/, "git's own words stay in the cause");
  assert.match(e.recovery.retry, /move or clone the project to a short path/);
  assert.match(e.recovery.retry, /CREW_WORKTREES[^.;]*(does|do) not help/, 'the usual long-path advice is named as not helping');
  assert.doesNotMatch(e.recovery.retry, /git worktree list, then crew claim again/, 'not the generic advice');
  assert.doesNotMatch(e.recovery.retry, /--no_worktree/, '--no_worktree is still never offered as the way out');
});

test('#77 the other git failures keep their text', () => {
  const long = worktreeAddError('C:\\long\\path\\7', { code: 128, stderr: 'error: unable to create file web/node_modules/x: Filename too long' }, { main: 'C:\\src\\app', id: 7 });
  assert.match(long.recovery.retry, /CREW_WORKTREES/);
  const other = worktreeAddError('/x/7', { code: 128, stderr: 'fatal: invalid reference: main' });
  assert.match(other.recovery.cause_hint, /invalid reference/);
  assert.match(other.recovery.retry, /git worktree list/);
});

test('#77 crew doctor warns before the first claim, also when CREW_WORKTREES is set; a project that fits is not reported', () => {
  const env = { CREW_WORKTREES: 'C:\\crew' };
  const problems = pathRisk(PROJECT, { platform: 'win32', env, longPaths: () => true });
  assert.equal(problems.length, 1, JSON.stringify(problems));
  assert.match(problems[0], /\.git\\worktrees/);
  assert.match(problems[0], /bytes/);
  assert.match(problems[0], /move or clone the project to a short path/);
  assert.match(problems[0], /CREW_WORKTREES does not help/);

  // without CREW_WORKTREES both problems are named: the task folders, then the project's own path
  const both = pathRisk(PROJECT, { platform: 'win32', env: {}, longPaths: () => false });
  assert.equal(both.length, 2, JSON.stringify(both));
  assert.match(both[0], /CREW_WORKTREES=C:\\crew/);
  assert.match(both[1], /\.git\\worktrees/);

  assert.deepEqual(pathRisk('C:\\Users\\Пользователь\\Документы\\matstat-lab', { platform: 'win32', env, longPaths: () => true }), [], 'non-ASCII but short: fits');
  assert.deepEqual(pathRisk(PROJECT, { platform: 'linux', env, longPaths: () => true }), [], 'only Windows has this limit');
});
