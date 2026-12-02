// What counts as a source file, in one place: crew check's uncovered-code report (#13), the discovery drift advisory
// (#14) and crew-guard's test advisories (#16, #17) must agree, or one rule sees a change another ignores.

/** Executable source by extension (C/C++ included). Config and data (json, yaml, css, md) are not source. */
const SOURCE_RE = /\.(m?[jt]sx?|c[jt]s|py|go|rs|java|kts?|rb|php|cs|swift|vue|svelte|sh|c|cc|cpp|h|hpp)$/i;

/** Is this path executable source? Anything under docs/ is documentation, whatever its extension. */
export const isSource = (path) => {
  const p = String(path ?? '').replace(/\\/g, '/');
  return SOURCE_RE.test(p) && !/^docs\//i.test(p);
};
