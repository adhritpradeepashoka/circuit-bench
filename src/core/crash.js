// What a crash report is, and when to send one. Pure (no browser, no network) so it can be tested.
// A report is small and holds no project contents: what broke, where, which build, which browser. Reports of the same crash share a fingerprint, so the
// admin page can say "14 times" instead of listing it 14 times.

const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n);

/** The same crash gives the same fingerprint on every build and browser: file hashes, line numbers and ids are taken out. */
export function fingerprint(message, stack = '') {
  const norm = s => String(s || '').toLowerCase()
    .replace(/https?:\/\/[^\s)]+\/([\w.-]+?)(?:-[\w]{6,12})?\.js(?::\d+){0,2}/g, '$1.js')   // a file name without its build hash, line or column
    .replace(/'[^']{1,40}'|"[^"]{1,40}"/g, "'x'")                                                // a quoted name: a build renames variables
    .replace(/\b[0-9a-f]{8,}\b/g, '#').replace(/\d+/g, 'n').replace(/\s+/g, ' ').trim();
  const frames = String(stack || '').split('\n').slice(1, 4).map(norm).filter(Boolean).join('|');
  const text = `${norm(message)}|${frames}`; let h = 5381; for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Cut a raw error and its surroundings down to what the server stores. */
export function shapeReport({ error, message, stack, feature = '', build = '', page = '', ua = '' } = {}) {
  const msg = clip(message ?? error?.message ?? error ?? 'Unknown error', 300), stk = clip(stack ?? error?.stack ?? '', 1500);
  return { fingerprint: fingerprint(msg, stk), message: msg, stack: stk, feature: clip(feature, 40), build: clip(build, 40), page: clip(page, 60), ua: clip(ua, 160) };
}

/** Errors that are not ours to report: the browser's own noise, or a failed network request the app already shows. */
export function ignorable(message) {
  return /ResizeObserver loop|Script error\.?$|Non-Error promise rejection|NetworkError|Failed to fetch$|Load failed$|The operation was aborted|AbortError/i.test(String(message || ''));
}

/** Sends each crash once per tab, and at most `max` in all, so a crash in a loop cannot flood the server. */
export function createReporter({ send, max = 6 } = {}) {
  const seen = new Set(); let sent = 0;
  return report => {
    if (!report || ignorable(report.message) || seen.has(report.fingerprint) || sent >= max) return false;
    seen.add(report.fingerprint); sent++; try { send(report); } catch { /* reporting must never break the app */ } return true;
  };
}
