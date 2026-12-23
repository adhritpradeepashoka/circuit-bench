import test from 'node:test';
import assert from 'node:assert/strict';
import { recipeEdit } from '../src/core/recipes.js';
import { quickEdit } from '../src/core/quick-edits.js';
import { applyCircuitActions } from '../src/core/ai-actions.js';

const empty = { parts: [], wires: [] };
const step = (c, ins) => { const r = recipeEdit(ins, c, {}) || quickEdit(ins, c); assert.ok(r, `answered: ${ins}`); const o = applyCircuitActions(c, r.actions); return [{ parts: o.parts, wires: o.wires }, r]; };

// the sentences the app itself suggests must be answered by the built-in rules, not refused
test('"wire the OLED to the Uno" works with the OLED already on the bench, in any of its wordings', () => {
  let c = empty; [c] = step(c, 'add an arduino uno'); [c] = step(c, 'add an oled display');
  for (const ins of ['wire the OLED to the Uno', 'connect the oled to the arduino', 'wire the oled', 'wire it up', 'wire everything up']) {
    const r = recipeEdit(ins, c, {}); assert.ok(r?.actions.length, ins);
    assert.ok(r.actions.some(a => /wire|connect/i.test(a.op)), `${ins}: wires were added (${r.actions.map(a => a.op)})`);
  }
});

test('"Add a pushbutton on pin 2 that turns the LED on" puts the button on pin 2 and lights the LED from it', () => {
  const [, r] = step(empty, 'Add a pushbutton on pin 2 that turns the LED on');
  assert.match(r.explanation, /pushbutton on pin 2/);
  assert.match(r.code, /digitalRead\(2\)/);
});

test('a named pin is used, or the rules decline: another pin is never silently used', () => {
  const r = recipeEdit('add a pushbutton on pin 7 that turns the led on', empty, {});
  assert.ok(r, 'pin 7 is a plain digital pin'); assert.match(r.code, /digitalRead\(7\)/);
  assert.equal(recipeEdit('add a pushbutton on pin 99 that turns the led on', empty, {}), null);
  assert.equal(recipeEdit('add a pushbutton on pin 2 and an led on pin 3', empty, {}), null, 'two named pins are left to a real AI');
});
