// Secret detection shared by crew commit (staged changes) and crew-guard (the PR at merge, #18). Pure functions.

/** Files that are almost always secrets or dumps (by name). */
const SECRET_FILES = [
  [/(^|\/)\.env(\.[^/]*)?$/i, '.env file'],
  [/\.(pem|key|p12|pfx|jks|keystore)$/i, 'key/certificate'],
  [/(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, 'SSH key'],
  [/(^|\/)(credentials|service[-_]?account|secrets?)[^/]*\.(json|ya?ml|toml)$/i, 'credentials file'],
  [/\.(sqlite3?|db|dump)$/i, 'database / dump'],
];
const SECRET_FILE_OK = [/(^|\/)\.env\.(example|sample|template)$/i];

/** Lines that look like tokens and keys (in added diff lines). */
const SECRET_TEXT = [
  [/-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/, 'private key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/, 'GitHub token'],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/, 'Anthropic API key'],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/, 'OpenAI API key'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'Google API key'],
];

/** A secret-looking file name -> its reason, or null. Template names (.env.example) are fine. */
const fileReason = (path) => {
  const p = String(path).replace(/\\/g, '/');
  if (SECRET_FILE_OK.some((re) => re.test(p))) return null;
  return SECRET_FILES.find(([re]) => re.test(p))?.[1] ?? null;
};
/** A token-looking added line -> its reason, or null. */
export const textReason = (line) => SECRET_TEXT.find(([re]) => re.test(line))?.[1] ?? null;

/**
 * Simple index check before committing.
 * names — paths from `git diff --cached --name-only -z`; diff — `git diff --cached -U0`.
 * → [{ file, reason }]
 */
export function scanStaged(names = [], diff = '') {
  const hits = [];
  for (const f of names) {
    const reason = fileReason(f);
    if (reason) hits.push({ file: f.replace(/\\/g, '/'), reason });
  }
  let file = null;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+++ ')) file = line.replace(/^\+\+\+ (b\/)?/, '');
    // Template names are allowed, but their contents must still be scanned for credentials.
    else if (line.startsWith('+') && file) {
      const reason = textReason(line);
      if (reason && !hits.some((h) => h.file === file && h.reason === reason)) hits.push({ file, reason });
    }
  }
  return hits;
}

/**
 * The same check on a PR's files at merge (#18): files from the GitHub files API ({ filename, status, patch }).
 * Removed files and removed lines are fine; a file without a patch (GitHub leaves out very large ones) is checked
 * by name only. → [{ file, reason }]; the matched value is never returned.
 */
export function scanPrFiles(files = []) {
  const hits = [];
  for (const f of files) {
    if (f.status === 'removed') continue;
    const reason = fileReason(f.filename);
    if (reason) hits.push({ file: f.filename, reason });
    for (const line of String(f.patch ?? '').split(/\r?\n/)) {
      if (!line.startsWith('+')) continue; // a hunk header (@@), a context line or a removed line
      const r = textReason(line.slice(1));
      if (r && !hits.some((h) => h.file === f.filename && h.reason === r)) hits.push({ file: f.filename, reason: r });
    }
  }
  return hits;
}
