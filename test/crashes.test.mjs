import test from 'node:test';
import assert from 'node:assert/strict';
import { fingerprint, shapeReport, ignorable, createReporter } from '../src/core/crash.js';
import { createCrashes, createMemoryCrashStore, CRASH_LIMITS } from '../server/crashes.mjs';

const accounts = { async me(t) { return t === 'admin' ? { email: 'boss@x.io', entitlements: { admin: true } } : t === 'kid' ? { email: 'kid@x.io', entitlements: {} } : null; } };

test('the same crash gets the same fingerprint across builds, lines and browsers', () => {
  const a = "ReferenceError: Cannot access 'wt' before initialization\n    at initAssembly (https://circuitbench.run.place/assets/main-CPZnwpLI.js:3438:33496)\n    at https://circuitbench.run.place/assets/main-CPZnwpLI.js:3440:57780";
  const b = "ReferenceError: Cannot access 'zq' before initialization\n    at initAssembly (https://circuitbench.run.place/assets/main-Qa9x2LmT.js:3511:1204)\n    at https://circuitbench.run.place/assets/main-Qa9x2LmT.js:3513:80";
  assert.equal(fingerprint(a.split('\n')[0], a), fingerprint(b.split('\n')[0], b), "a renamed variable and a new build hash are the same bug");
  assert.notEqual(fingerprint('TypeError: x is undefined', a), fingerprint(a.split('\n')[0], a));
});

test('a report is cut down and carries no project contents', () => {
  const r = shapeReport({ error: new Error('boom'), feature: 'assembly', build: 'abc123', page: 'robotics', ua: 'x'.repeat(500) });
  assert.equal(r.message, 'boom'); assert.equal(r.feature, 'assembly'); assert.equal(r.ua.length, 160); assert.ok(r.fingerprint);
  assert.deepEqual(Object.keys(r).sort(), ['build', 'feature', 'fingerprint', 'message', 'page', 'stack', 'ua']);
});

test('browser noise is not reported, and a loop of one crash is sent once', () => {
  assert.ok(ignorable('ResizeObserver loop completed with undelivered notifications.')); assert.ok(ignorable('Failed to fetch')); assert.ok(!ignorable('Cannot read properties of undefined'));
  const sent = []; const report = createReporter({ send: r => sent.push(r), max: 3 });
  const crash = n => shapeReport({ message: `TypeError ${n}`, stack: `TypeError\n    at f${n} (a.js:1:1)` });
  assert.ok(report(crash('a'))); assert.ok(!report(crash('a')), 'the same crash again is dropped'); assert.ok(!report(shapeReport({ message: 'ResizeObserver loop limit exceeded' })));
  assert.ok(report(crash('b'))); assert.ok(report(crash('c'))); assert.ok(!report(crash('d')), 'a cap stops a flood'); assert.equal(sent.length, 3);
  assert.doesNotThrow(() => createReporter({ send: () => { throw new Error('offline'); } })(crash('z')), 'a failing send never breaks the app');
});

test('the server groups reports by fingerprint and only admins can read them', async () => {
  let t = 0; const c = createCrashes({ store: createMemoryCrashStore(), accounts, now: () => ++t });
  assert.equal((await c.report({ fingerprint: 'k' })).status, 400, 'a report needs a message');
  assert.ok((await c.report({ message: 'No fingerprint sent', stack: 'x\n at f (a.js:1:1)' })).ok, 'the start-up guard sends none: the server makes one'); await c.remove('admin', (await c.list('admin')).crashes[0].fingerprint);
  const body = { fingerprint: 'k3x9', message: "Cannot access 'wt' before initialization", stack: 'at initAssembly', feature: 'assembly', build: 'b1', page: 'robotics', ua: 'Chrome' };
  for (let i = 0; i < 3; i++) assert.ok((await c.report(body)).ok);
  assert.ok((await c.report({ ...body, fingerprint: 'zz', message: 'x'.repeat(900) })).ok);
  assert.equal((await c.list('')).status, 403); assert.equal((await c.list('kid')).status, 403); assert.equal((await c.remove('kid', 'k3x9')).status, 403);
  const list = (await c.list('admin')).crashes; assert.equal(list.length, 2);
  const main = list.find(x => x.fingerprint === 'k3x9'); assert.equal(main.count, 3); assert.equal(main.feature, 'assembly'); assert.ok(main.lastSeen > main.firstSeen);
  assert.equal(list.find(x => x.fingerprint === 'zz').message.length, CRASH_LIMITS.message);
  assert.ok((await c.remove('admin', 'k3x9')).ok); assert.equal((await c.remove('admin', 'k3x9')).status, 404); assert.equal((await c.list('admin')).crashes.length, 1);
});
