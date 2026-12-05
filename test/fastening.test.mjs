import test from 'node:test';
import assert from 'node:assert/strict';
import { Assembly } from '../src/core/assembly-scene.js';
import { runAssemblyOps } from '../src/core/assembly-actions.js';
import { makeDronePart } from '../src/core/drone-parts.js';
import { validateRobotPart } from '../src/core/robot-part.js';
import { fastenVerdict, fasteningOf, fasteningProblems, FASTENERS } from '../src/core/fastening.js';

const genPart = id => { const raw = makeDronePart(id), v = raw && validateRobotPart(raw); return v?.ok ? { ...v.part, drone: raw.drone } : null; };
const build = async ops => { const asm = new Assembly(); await runAssemblyOps(asm, ops, { anchorId: null, partById: genPart, addPart: async p => asm.add(p) }); return asm; };
const lv = (fastener, role, grams, shaft) => fastenVerdict({ fastener, role, grams, shaft }).level;

test('verdicts follow what the part is and how heavy it is', () => {
  assert.equal(lv('screw', 'motor', 30), 'ok'); assert.equal(lv('velcro', 'battery', 150), 'ok'); assert.equal(lv('screw', 'battery', 150), 'warn');
  assert.equal(lv('zip', 'motor', 30), 'bad'); assert.equal(lv('tape', 'motor', 30), 'bad'); assert.equal(lv('glue', 'motor', 30), 'bad'); assert.equal(lv('velcro', 'motor', 30), 'bad');
  assert.equal(lv('tape', 'camera', 6), 'ok'); assert.equal(lv('tape', 'electronics', 14), 'warn'); assert.equal(lv('tape', 'electronics', 40), 'bad');
  assert.equal(lv('rest', 'electronics', 14), 'bad'); assert.equal(lv('press', 'prop', 3, true), 'ok'); assert.equal(lv('screw', 'prop', 3, true), 'bad'); assert.equal(lv('press', 'motor', 30), 'bad');
  for (const f of FASTENERS) assert.ok(fastenVerdict({ fastener: f.id, role: 'part', grams: 20 }).text !== undefined);
});

test('a joined motor and prop get their natural fasteners; a student can change them', async () => {
  const asm = await build([{ op: 'add_part', id: 'f', part: 'frame-quad-220-16-30.5' }, { op: 'add_part', id: 'm', part: 'motor-2207-1900' }, { op: 'join', a: { id: 'f', hole: 'fr-1-top' }, b: { id: 'm', hole: 'mount-1' } },
    { op: 'add_part', id: 'p', part: 'prop-5x4.3x3-b5' }, { op: 'join', a: { id: 'm', hole: 'shaft' }, b: { id: 'p', hole: 'bore-bottom' } }]);
  const motor = asm.instances.find(i => i.part.drone.kind === 'motor'), prop = asm.instances.find(i => i.part.drone.kind === 'prop');
  assert.equal(fasteningOf(asm, motor.id).fastener, 'screw'); assert.equal(fasteningOf(asm, prop.id).fastener, 'press'); assert.equal(fasteningOf(asm, prop.id).level, 'ok');
  assert.deepEqual(fasteningProblems(asm), []); assert.equal(fasteningOf(asm, asm.instances.find(i => i.part.drone.kind === 'frame').id), null, 'the frame is the base');
  for (const m of fasteningOf(asm, motor.id).mates) m.fasten = 'tape';
  const f = fasteningOf(asm, motor.id); assert.equal(f.fastener, 'tape'); assert.equal(f.level, 'bad'); assert.match(f.text, /motor/);
  assert.equal(fasteningProblems(asm)[0].inst, motor.id);
  assert.ok(!f.choices.some(c => c.id === 'press'), 'press fit is only offered on a shaft'); assert.deepEqual(fasteningOf(asm, prop.id).choices.map(c => c.id), ['press', 'rest']);
});

test('a loose part has no fastening to judge', async () => {
  const asm = await build([{ op: 'add_part', id: 'm', part: 'motor-2207-1900' }]); assert.equal(fasteningOf(asm, asm.instances[0].id), null);
});
