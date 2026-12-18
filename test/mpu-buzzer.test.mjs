import test from 'node:test';
import assert from 'node:assert/strict';
import { recipeEdit } from '../src/core/recipes.js';
import { applyCircuitActions } from '../src/core/ai-actions.js';
import '../src/core/custom-parts.js';

const EMPTY = { parts: [], wires: [] };

test('an MPU, an OLED and a buzzer: the buzzer sounds only while the MPU is tilted, not a scale forever', () => {
  const made = recipeEdit('make an mpu, oled and buzzer circuit', EMPTY);
  assert.ok(made?.code);
  assert.match(made.code, /if \(mpuTilted1\(\)\) tone\(8, 880\); else noTone\(8\);/);
  assert.doesNotMatch(made.code, /NOTES/, 'no endless scale');
  assert.match(made.explanation, /sounds only while the MPU tilt is on/);
});

test('"the buzzer shouldn\'t keep buzzing, only when the MPU tilts" on that circuit rewrites the sketch the same way', () => {
  const bench = applyCircuitActions(EMPTY, recipeEdit('make an mpu, oled and buzzer circuit', EMPTY).actions);
  for (const q of ["The buzzer shouldn't keep buzzing. It should only buzz when the MPU tilts", 'make the buzzer only buzz when the mpu tilts', 'buzzer should only sound when the MPU is tilted']) {
    const r = recipeEdit(q, bench, { sketchIsCustom: true });
    assert.ok(r?.code, q);
    assert.equal(r.actions.length, 0, 'the wiring stays');
    assert.match(r.code, /mpuTilted1\(\)/, q);
    assert.doesNotMatch(r.code, /NOTES/, q);
  }
});

test('a plain MPU circuit is unchanged: no tilt helper, no LED added on its own', () => {
  const r = recipeEdit('make an mpu circuit', EMPTY);
  assert.doesNotMatch(r.code, /mpuTilted/);
  assert.ok(!r.actions.some(a => a.type === 'led'), 'no LED');
});

test('an MPU with an LED: the LED follows the tilt', () => {
  const r = recipeEdit('make an mpu and led circuit', EMPTY);
  assert.match(r.code, /mpuTilted1\(\)/);
});
