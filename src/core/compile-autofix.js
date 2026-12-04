// Deterministic fixes for the compile errors beginners hit most, so "Fix with AI" works with no key and no model.
// Pure: (source text, compiler diagnostics) → { code, fixes:[{line, what}] } or null when nothing here is safe to change.
// Only mechanical, behaviour-preserving edits are made (a missing semicolon); anything else is left to the AI.

const STATEMENT_END = /[;{}:,]\s*(\/\/.*)?$/;          // lines that legitimately end without a semicolon
const isBlankOrComment = s => !s.trim() || /^\s*(\/\/|\/\*|\*)/.test(s) || /^\s*#/.test(s);

/** Add ';' at the end of line `idx` (0-based), before any trailing // comment. */
function withSemicolon(text) {
  const m = /^(.*?)(\s*\/\/.*)?$/.exec(text);
  const body = (m?.[1] ?? text).replace(/\s+$/, '');
  return `${body};${m?.[2] || ''}`;
}

export function autofixCompile(source, diagnostics) {
  const lines = String(source ?? '').split('\n');
  const errs = (diagnostics || []).filter(d => d && d.severity === 'error');
  const fixes = [], done = new Set();
  for (const d of errs) {
    if (!/expected ';' (before|after)\b/.test(d.message || '')) continue;
    // GCC points at the token AFTER the gap (or the line the statement ended on); the missing ';' belongs on the last code line at or above it.
    let i = Math.min(Math.max((d.line || 1) - 1, 0), lines.length - 1);
    while (i >= 0 && isBlankOrComment(lines[i])) i--;
    if (i < 0 || done.has(i)) continue;
    const here = lines[i];
    if (/^\s*(\/\/|\/\*)/.test(here)) continue;
    if (STATEMENT_END.test(here)) {            // already ends in ; { } : , ) → the real gap is the line above
      let j = i - 1; while (j >= 0 && isBlankOrComment(lines[j])) j--;
      if (j < 0 || done.has(j) || STATEMENT_END.test(lines[j])) continue;
      i = j;
    }
    if (done.has(i)) continue;
    lines[i] = withSemicolon(lines[i]); done.add(i);
    fixes.push({ line: i + 1, what: "added a missing ';'" });
  }
  return fixes.length ? { code: lines.join('\n'), fixes } : null;
}
