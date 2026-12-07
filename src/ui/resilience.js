// Graceful degradation. Every optional feature starts inside guard(): if one fails to start, the rest of the lab still opens, a small bar says which part is off
// (with a way to retry), and a report goes to the admin page. Safe mode (?safe=1 on the page address) starts with the optional features off, as a way back in
// when one of them keeps failing. Starting up itself is watched by public/boot-guard.js, which runs even when the app's own code cannot.
const failures = [];
const boot = () => globalThis.window?.__cbBoot;

export const safeMode = (loc = globalThis.location) => /[?&]safe=1\b/.test(loc?.search || '');

/** Run an optional feature's start-up. Returns its result, or `fallback` (a value, or a function that makes one) if it threw or safe mode is on. */
export function guard(name, start, fallback = null) {
  const fb = () => (typeof fallback === 'function' ? fallback() : fallback);
  if (safeMode()) { failures.push({ name, why: 'off in safe mode', safe: true }); paintBar(); return fb(); }
  try { return start(); }
  catch (err) {
    console.error(`[circuitbench] ${name} could not start`, err);
    failures.push({ name, why: String(err?.message || err).slice(0, 200) }); boot()?.report?.(err?.message || String(err), err?.stack, name); paintBar();
    return fb();
  }
}

export const failedFeatures = () => failures.map(f => ({ ...f }));

function paintBar() {
  const doc = globalThis.document; if (!doc?.body) { globalThis.addEventListener?.('DOMContentLoaded', paintBar, { once: true }); return; }
  let bar = doc.getElementById('cbFeatureBar');
  if (!bar) {
    bar = doc.createElement('div'); bar.id = 'cbFeatureBar'; bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:99998;max-width:min(560px,calc(100vw - 20px));background:#2b2410;color:#fbf3d6;border:1px solid #e8b93a;padding:9px 12px;border-radius:10px;font:13px/1.4 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.35);display:flex;gap:10px;align-items:center';
    doc.body.append(bar);
  }
  const safe = failures.every(f => f.safe), names = failures.map(f => f.name).join(', ');
  bar.replaceChildren();
  const msg = doc.createElement('span');
  msg.textContent = safe ? `Safe mode: these features are off — ${names}.` : `${failures.length === 1 ? 'One part' : 'Some parts'} of CircuitBench could not start (${names}). The rest works, and a report was sent.`;
  const go = doc.createElement('button'); go.type = 'button'; go.textContent = safe ? 'Back to normal' : 'Try again';
  go.style.cssText = 'background:#e8b93a;color:#1a1608;border:0;border-radius:8px;padding:5px 10px;font:inherit;cursor:pointer;white-space:nowrap';
  go.addEventListener('click', () => { const u = new URL(location.href); u.searchParams.delete('safe'); location.href = u.toString(); });
  const x = doc.createElement('button'); x.type = 'button'; x.textContent = '✕'; x.setAttribute('aria-label', 'Dismiss'); x.style.cssText = 'background:none;border:0;color:inherit;cursor:pointer;font:inherit'; x.addEventListener('click', () => bar.remove());
  bar.append(msg, go, x);
}
