import test from 'node:test';
import assert from 'node:assert/strict';
import { recipeEdit } from '../src/core/recipes.js';
import { readCondition, behaviourEdit } from '../src/core/hookup/behaviour.js';
import { applyCircuitActions } from '../src/core/ai-actions.js';
import '../src/core/custom-parts.js';

const E = { parts: [], wires: [] };
const bench = q => applyCircuitActions(E, recipeEdit(q, E).actions);
const MPU = bench('make an mpu, oled and buzzer circuit'), LDR = bench('make an ldr and led circuit'), PIR = bench('make a pir and buzzer circuit'), HC = bench('make an hc-sr04, led and servo circuit');
const edit = (b, q) => recipeEdit(q, b, { sketchIsCustom: true });

test('readCondition: one condition, with the number they gave', () => {
  assert.deepEqual(readCondition("The buzzer shouldn't keep buzzing. It should only buzz when the MPU tilts"), { kind: 'tilt', value: null });
  assert.deepEqual(readCondition('only beep when it is tilted more than 30 degrees'), { kind: 'tilt', value: 30 });
  assert.deepEqual(readCondition('the servo should only turn when something is closer than 20 cm'), { kind: 'near', value: 20 });
  assert.deepEqual(readCondition('the led should only light when something is within 1 m'), { kind: 'near', value: 100 });
  assert.equal(readCondition('the led should only light when it is dark').kind, 'dark');
  assert.equal(readCondition('the fan should only run when it is above 28 degrees').value, 28);
  assert.equal(readCondition('make a pir and buzzer circuit'), null, 'no "only when": not a behaviour request');
  assert.equal(readCondition('the buzzer should only sound when it is dark and when it is tilted'), 'many');
});

test('the buzzer that "keeps buzzing" is made to follow the MPU tilt, in one sentence or two, with a number or without', () => {
  for (const q of ["The buzzer shouldn't keep buzzing. It should only buzz when the MPU tilts", 'the buzzer keeps buzzing, fix it so it only buzzes when tilted',
    'stop the buzzer from buzzing all the time and make it only sound when I tilt the mpu', 'The buzzer is annoying. Only make it beep when the board is tilted']) {
    const r = edit(MPU, q);
    assert.ok(r?.code, q); assert.equal(r.actions.length, 0, q);
    assert.match(r.code, /if \(mpuTilted1\(\)\) tone\(8, 880\); else noTone\(8\);/, q);
    assert.doesNotMatch(r.code, /NOTES/, q);
  }
  assert.match(edit(MPU, 'The buzzer is annoying. Only make it beep when the board is tilted more than 30 degrees').code, /fabs\(r\) > 30 \|\| fabs\(p\) > 30/);
});

test('other sensors and actuators: dark → LED, motion → buzzer, distance → servo and LED', () => {
  assert.match(edit(LDR, 'The led stays on all the time. It should only turn on when it gets dark').code, /digitalWrite\(11, \(\(1023 - analogRead\(A0\)\) < 300\) \? HIGH : LOW\);/);
  assert.match(edit(PIR, "The buzzer shouldn't beep constantly. Only when motion is detected").code, /if \(active1\) tone\(8, 880\); else noTone\(8\);/);
  const hc = edit(HC, 'The servo keeps moving. It should only turn when something is closer than 20 cm, and the led should light up too');
  assert.match(hc.code, /servo1\.write\(\(distanceNow1\(\) < 20\) \? 180 : 0\);/);
  assert.match(hc.code, /digitalWrite\(13, \(distanceNow1\(\) < 20\) \? HIGH : LOW\);/);
  assert.match(hc.explanation, /only while something is close \(closer than 20 cm\)/);
});

test('what it cannot honour exactly is left to a real AI, never answered with a sketch that ignores it', () => {
  assert.equal(edit(MPU, 'The buzzer should only sound when it is dark and when it is tilted'), null, 'two conditions');
  assert.equal(behaviourEdit('it should only turn on when it gets dark', E), null, 'nothing on the bench for "it" to be');
  assert.equal(behaviourEdit('make a pir and buzzer circuit', E), undefined, 'an ordinary request is not this module’s');
});
