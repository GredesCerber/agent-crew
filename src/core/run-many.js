// Helper of runMany (exec.js, #64): starts several commands at the same time, without a shell, and prints every
// answer. stdin: JSON [{ cmd, args, cwd }]. stdout: JSON [{ status, stdout, stderr } or { error }], same order.
// It decides nothing: the caller reads the answers exactly as it reads the answer of one command.
// Over REST one list can be hundreds of commands (#258): no more than LIMIT run at once. run-many.js <timeout ms> <limit>:
// with a timeout a command that hangs is stopped and answers with an error; without one it may take as long as it needs.
import { spawn } from 'node:child_process';

const TIMEOUT_MS = Number(process.argv[2]) || 0;
const LIMIT = Number(process.argv[3]) || 16;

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
  // not left to 'close': a child of the stopped command may keep its pipes open
  const timer = TIMEOUT_MS ? setTimeout(() => {
    child.kill();
    child.stdout.destroy();
    child.stderr.destroy();
    done({ error: `${cmd} did not answer in ${TIMEOUT_MS / 1000} s` });
  }, TIMEOUT_MS) : null;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('error', (e) => { clearTimeout(timer); done({ error: String(e?.message ?? e) }); });
  child.on('close', (code) => { clearTimeout(timer); done({ status: code ?? -1, stdout, stderr }); });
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
  process.stdout.write(JSON.stringify(results), () => process.exit(0)); // a stopped command must not keep this process
});
