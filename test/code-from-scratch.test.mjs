import test from 'node:test';
import assert from 'node:assert/strict';
import { recipeEdit } from '../src/core/recipes.js';
import { quickEdit } from '../src/core/quick-edits.js';
import { applyCircuitActions } from '../src/core/ai-actions.js';

const ask = (c, ins) => recipeEdit(ins, c, {}) || quickEdit(ins, c);
const bench = () => { let c = { parts: [], wires: [] }; for (const i of ['add an arduino uno', 'add an led']) { const o = applyCircuitActions(c, ask(c, i).actions); c = { parts: o.parts, wires: o.wires }; } return c; };

test('"write the code" asks are answered from what is on the bench, whatever the wording', () => {
  for (const q of ['write code to blink the led', 'generate the whole code', 'write the full code from scratch', 'write me a program for this circuit', 'code for my circuit']) {
    const r = ask(bench(), q); assert.ok(r?.code, q); assert.match(r.code, /void loop/, q);
  }
});

test('a blink interval is honoured in ms or in seconds', () => {
  assert.match(ask(bench(), 'write code that blinks the led every 250 ms').code, /delay\(250\)/);
  assert.match(ask(bench(), 'write code that blinks the led every 2 seconds').code, /delay\(2000\)/);
});

test('"fades" is a fade on a PWM pin, never a silent blink', () => {
  const r = ask(bench(), 'write a sketch that fades the led');
  assert.match(r.code, /analogWrite\((3|5|6|9|10|11), level\)/);
  assert.doesNotMatch(r.code, /!digitalRead/);
  assert.match(r.code, /^\/\/ LED on pin \d+: fades in and out/m);
});

test('an empty bench gets an answer that says what to ask for, not a refusal', () => {
  const r = ask({ parts: [], wires: [] }, 'generate the whole code');
  assert.ok(r && !r.code && /nothing on the bench/.test(r.explanation));
});

test('behaviour the rules cannot write is still left to a real AI', () => {
  assert.equal(ask(bench(), 'write code that plays the imperial march on the led'), null);
});
