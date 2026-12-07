import test from 'node:test';
import assert from 'node:assert/strict';
import { guard, failedFeatures, safeMode } from '../src/ui/resilience.js';

test('a feature that throws while starting gives its fallback and the rest carries on', () => {
  const log = []; const orig = console.error; console.error = () => {};
  try {
    assert.equal(guard('good', () => 42), 42);
    assert.deepEqual(guard('bad', () => { throw new Error('Cannot access wt before initialization'); }, () => ({ stub: true })), { stub: true }, 'the fallback is made when it fails');
    assert.equal(guard('bad2', () => { throw new Error('x'); }), null, 'no fallback means null');
    assert.equal(guard('after', () => { log.push('ran'); return 1; }), 1); assert.deepEqual(log, ['ran'], 'a later feature still starts');
  } finally { console.error = orig; }
  assert.deepEqual(failedFeatures().map(f => f.name), ['bad', 'bad2']); assert.match(failedFeatures()[0].why, /wt before initialization/);
});

test('safe mode starts with the optional features off', () => {
  const before = failedFeatures().length;
  assert.equal(safeMode({ search: '?safe=1' }), true); assert.equal(safeMode({ search: '?x=1&safe=1' }), true); assert.equal(safeMode({ search: '?safe=10' }), false); assert.equal(safeMode({ search: '' }), false);
  globalThis.location = { search: '?safe=1' };
  try { let ran = false; assert.equal(guard('optional', () => { ran = true; return 1; }, 'off'), 'off'); assert.equal(ran, false, 'it is not started at all'); assert.ok(failedFeatures().slice(before).every(f => f.safe)); }
  finally { delete globalThis.location; }
});
