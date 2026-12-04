// Helper of runMany (exec.js, #64): starts several commands at the same time, without a shell, and prints every
// answer. stdin: JSON [{ cmd, args, cwd }]. stdout: JSON [{ status, stdout, stderr } or { error }], same order.
// It decides nothing: the caller reads the answers exactly as it reads the answer of one command.
import { spawn } from 'node:child_process';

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
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('error', (e) => done({ error: String(e?.message ?? e) }));
  child.on('close', (code) => done({ status: code ?? -1, stdout, stderr }));
});

let text = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { text += chunk; });
process.stdin.on('end', async () => {
  let calls;
  try { calls = JSON.parse(text); } catch { process.exit(2); }
  if (!Array.isArray(calls)) process.exit(2);
  const results = await Promise.all(calls.map((c) => (c && typeof c.cmd === 'string' && Array.isArray(c.args) ? one(c) : { error: 'not a command' })));
  process.stdout.write(JSON.stringify(results));
});
