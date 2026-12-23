// Helper of runMany (exec.js, #64): starts several commands at the same time, without a shell, and prints every
// answer. stdin: JSON [{ cmd, args, cwd }]. stdout: JSON [{ status, stdout, stderr } or { error }], same order.
// It decides nothing: the caller reads the answers exactly as it reads the answer of one command.
// Over REST one list can be hundreds of commands (#258): no more than LIMIT run at once, and one that hangs is stopped
// after TIMEOUT_MS and answers with an error. Tests pass both: run-many.js <limit> <timeout ms>.
import { spawn } from 'node:child_process';

const LIMIT = Number(process.argv[2]) || 16;
const TIMEOUT_MS = Number(process.argv[3]) || 60_000;

const one = ({ cmd, args, cwd }) => new Promise((done) => {
  let child;
  try {
    child = spawn(cmd, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    done({ error: String(e?.message ?? e) });
    return;
  }
  let stdout = '';
  let stderr = '';
  let late = false;
  const timer = setTimeout(() => { late = true; child.kill(); }, TIMEOUT_MS);
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('error', (e) => { clearTimeout(timer); done({ error: String(e?.message ?? e) }); });
  child.on('close', (code) => { clearTimeout(timer); done(late ? { error: `${cmd} did not answer in ${TIMEOUT_MS / 1000} s` } : { status: code ?? -1, stdout, stderr }); });
});

let text = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { text += chunk; });
process.stdin.on('end', async () => {
  let calls;
  try { calls = JSON.parse(text); } catch { process.exit(2); }
  if (!Array.isArray(calls)) process.exit(2);
  const results = new Array(calls.length);
  let next = 0;
  const worker = async () => {
    while (next < calls.length) {
      const i = next++;
      const c = calls[i];
      results[i] = c && typeof c.cmd === 'string' && Array.isArray(c.args) ? await one(c) : { error: 'not a command' };
    }
  };
  await Promise.all(Array.from({ length: Math.min(LIMIT, calls.length) }, worker));
  process.stdout.write(JSON.stringify(results));
});
