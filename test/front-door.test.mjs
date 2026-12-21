import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// a stand-in for localStorage, installed before session.mjs is used
const store = new Map();
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
const { setSession, clearSession, SIGNED_IN_BEFORE } = await import('../src/sim/session.mjs');

test('signing in leaves a marker that signing out does not take away', () => {
  assert.equal(store.get(SIGNED_IN_BEFORE), undefined, 'a new visitor has none');
  setSession('tok', { email: 'a@example.com' });
  assert.equal(store.get(SIGNED_IN_BEFORE), '1');
  clearSession();                                                   // signed out, or the session ran out
  assert.equal(store.get('circuitbench:session'), undefined);
  assert.equal(store.get(SIGNED_IN_BEFORE), '1', 'still remembered');
});

test('the front page sends anyone who has signed in before to the app, and shows everyone else the front page', () => {
  const head = readFileSync(new URL('../landing.html', import.meta.url), 'utf8').split('\n').slice(0, 14).join('\n');
  const script = /<script>(try\{if\(.*?)<\/script>/.exec(head)?.[1];
  assert.ok(script, 'the redirect script is in the head');
  const run = (keys, search = '') => {
    let went = null;
    const ls = { getItem: k => (keys.includes(k) ? '1' : null) };
    new Function('localStorage', 'location', script)(ls, { search, replace: u => { went = u; } });
    return went;
  };
  assert.equal(run([]), null, 'first visit: stays on the front page');
  assert.equal(run(['circuitbench:signed-in-before']), '/app', 'signed in before, signed out now: the app');
  assert.equal(run(['circuitbench:account']), '/app', 'signed in now: the app');
  assert.equal(run(['circuitbench:signed-in-before'], '?home'), null, '"← Home" in the app still opens the front page');
});
