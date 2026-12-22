// Run external commands with a timeout that kills the WHOLE process tree.
// spawnSync with timeout only kills the direct child (cmd.exe / sh), while grandchildren (npm test, dev server,
// claude under cmd /c) keep the pipes open: spawnSync hangs and the processes stay alive.
// So the synchronous call goes through supervisor.js: it launches the command itself, kills the
// tree on timeout (reporting Windows cleanup failures) and exits without waiting for descendant pipes.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SUPERVISOR = fileURLToPath(new URL('./supervisor.js', import.meta.url));
const MAX_BUFFER = 64 * 1024 * 1024;

/** Null on success; keep an OS refusal distinct from a successfully terminated Windows tree. */
export function killWindowsTree(pid, run = spawnSync) {
  const r = run('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
  if (!r.error && r.status === 0) return null;
  const why = r.error?.code ?? r.error?.message ?? (r.signal ? `signal ${r.signal}` : `exit ${r.status}`);
  return `Cannot confirm process-tree termination (taskkill ${why}); descendants may still be running.`;
}

/** On Windows return a cleanup diagnostic if the OS refuses. POSIX requires a detached process group. */
export function killTree(child, { graceMs = 10_000 } = {}) {
  if (!child?.pid) return;
  if (process.platform === 'win32') return killWindowsTree(child.pid);
  try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* already exited */ } }
  setTimeout(() => {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
  }, graceMs);
}

/**
 * Run a command synchronously with a timeout covering the whole process tree.
 * @param {{cmd: string, args?: string[], shell?: boolean, cwd?: string, env?: object, input?: string, timeoutMs?: number, spawn?: Function}} spec (spawn: tests)
 * @returns {{code: number, stdout: string, stderr: string, timedOut: boolean, error: string|null}}
 */
export function runSupervised({ cmd, args = [], shell = false, cwd, env, input, timeoutMs, spawn = spawnSync }) {
  const job = JSON.stringify({ cmd, args, shell, cwd, input: input ?? null, timeoutMs: timeoutMs ?? null });
  const r = spawn(process.execPath, [SUPERVISOR], {
    input: job,
    env: env ?? process.env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: MAX_BUFFER * 2 + 1024 * 1024,
    // safety net in case the supervisor itself hangs
    timeout: timeoutMs ? timeoutMs + 30_000 : undefined,
  });
  try {
    return JSON.parse(r.stdout);
  } catch {
    // #108: no readable result is a failure. The supervisor's own exit code says nothing about the command (it is 0
    // after a result that was cut off), so it must never stand in for it.
    return {
      code: r.status ? r.status : -1,
      stdout: '',
      stderr: r.stderr ?? '',
      timedOut: r.error?.code === 'ETIMEDOUT',
      error: r.error ? r.error.code ?? r.error.message : 'supervisor: no result',
    };
  }
}
