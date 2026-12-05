import test from 'node:test';
import assert from 'node:assert/strict';
import { Assembly } from '../src/core/assembly-scene.js';
import { runAssemblyOps } from '../src/core/assembly-actions.js';
import { makeDronePart } from '../src/core/drone-parts.js';
import { validateRobotPart } from '../src/core/robot-part.js';
import { findProblems } from '../src/core/assembly-check.js';
import { circuitRoles, planFromCircuit, linkReport } from '../src/core/circuit-bodies.js';

const circuit = (...types) => types.map((t, i) => ({ id: `p${i + 1}`, type: `custom-${t}` }));
const genPart = id => { const raw = makeDronePart(id), v = raw && validateRobotPart(raw); return v?.ok ? { ...v.part, drone: raw.drone, generated: true } : null; };
const snap = asm => ({ instances: asm.instances.map(i => ({ id: i.id, part: i.part.id, name: i.part.name, kind: i.part.drone?.kind || null, frames: i.part.frames.map(f => f.id), wheelbase: i.part.drone?.wheelbase })), mates: asm.mates.map(m => ({ a: m.a, b: m.b })) });
const apply = async (asm, ops) => runAssemblyOps(asm, ops, { anchorId: null, partById: genPart, addPart: async part => asm.add(part), removePart: id => asm.remove(id) });

test('roles are read from the circuit part types', () => {
  const r = circuitRoles(circuit('drone-motor', 'drone-motor-fr', 'bmotor-cw', 'drone-aio', 'drone-battery', 'drone-camera', 'drone-rx', 'led'));
  assert.equal(r.motor.length, 3); assert.equal(r.aio.length, 1); assert.equal(r.battery.length, 1); assert.equal(r.camera.length, 1); assert.equal(r.rx.length, 1);
});

test('an empty or unrelated circuit gives no plan', () => {
  assert.equal(planFromCircuit(circuit('led', 'resistor'), { instances: [], mates: [] }), null);
});

test('a 5-inch stack circuit becomes a joined robot: frame, 4 motors, 4 props, ESC, FC on standoffs, battery, camera', async () => {
  const asm = new Assembly(), parts = circuit('drone-esc', 'drone-fc', 'drone-battery', 'drone-motor', 'drone-motor', 'drone-motor', 'drone-motor', 'drone-camera', 'drone-rx');
  const plan = planFromCircuit(parts, snap(asm)); assert.ok(plan.actions.length > 10); assert.deepEqual(plan.left, ['receiver']);
  const out = await apply(asm, plan.actions);
  assert.deepEqual(out.warnings, [], out.warnings.join(' | '));
  const kinds = k => asm.instances.filter(i => i.part.drone?.kind === k).length;
  assert.equal(kinds('frame'), 1); assert.equal(kinds('motor'), 4); assert.equal(kinds('prop'), 4); assert.equal(kinds('battery'), 1); assert.equal(kinds('camera'), 1); assert.equal(kinds('board'), 2); assert.equal(kinds('standoff'), 4);
  const loose = findProblems(asm).filter(p => /not attached|not joined/.test(p.text)); assert.deepEqual(loose, [], loose.map(p => p.text).join(' | '));
  assert.ok(linkReport(parts, snap(asm)).every(r => r.state === 'on' || r.state === 'none'));
});

test('an AIO circuit becomes a whoop: small frame, AIO board, coreless-size motors', async () => {
  const asm = new Assembly(), parts = circuit('drone-aio', 'drone-battery', 'drone-motor', 'drone-motor', 'drone-motor', 'drone-motor');
  const out = await apply(asm, planFromCircuit(parts, snap(asm)).actions); assert.deepEqual(out.warnings, [], out.warnings.join(' | '));
  assert.equal(asm.instances.filter(i => i.part.drone?.kind === 'frame')[0].part.drone.wheelbase, 65);
  assert.equal(asm.instances.filter(i => i.part.drone?.kind === 'motor').length, 4);
});

test('running the plan twice adds nothing; a missing part is only added to what is short', async () => {
  const asm = new Assembly(), parts = circuit('drone-esc', 'drone-battery', 'drone-motor', 'drone-motor');
  await apply(asm, planFromCircuit(parts, snap(asm)).actions); const n = asm.instances.length;
  const again = planFromCircuit(parts, snap(asm)); assert.equal(again.actions.length, 0, 'nothing more to add');
  assert.equal(asm.instances.length, n);
  const more = circuit('drone-esc', 'drone-battery', 'drone-motor', 'drone-motor', 'drone-motor', 'drone-motor');
  const plan = planFromCircuit(more, snap(asm)); await apply(asm, plan.actions); assert.equal(asm.instances.filter(i => i.part.drone?.kind === 'motor').length, 4);
});

test('the report says what is on the frame, what is only in the circuit and what is only on the frame', async () => {
  const asm = new Assembly(), parts = circuit('drone-esc', 'drone-battery', 'drone-motor', 'drone-motor', 'drone-rx');
  let rows = linkReport(parts, snap(asm)); assert.ok(rows.some(r => r.role === 'motor' && r.state === 'missing')); assert.ok(rows.some(r => r.role === 'rx' && r.state === 'none'));
  await apply(asm, planFromCircuit(parts, snap(asm)).actions);
  rows = linkReport(circuit('drone-esc', 'drone-motor'), snap(asm)); assert.ok(rows.some(r => r.role === 'battery' && r.state === 'extra'), 'a battery on the frame that is not in the circuit');
  assert.ok(rows.find(r => r.role === 'motor').state === 'extra');
});

test('a prop on a motor shaft is a press fit: not a bad joint, and not counted as a screw in the parts list', async () => {
  const asm = new Assembly(), parts = circuit('drone-aio', 'drone-motor');
  await apply(asm, planFromCircuit(parts, snap(asm)).actions);
  for (const m of asm.mates) assert.notEqual(asm.check(m).level, 'bad');
  const bom = asm.bom(), props = asm.instances.filter(i => i.part.drone?.kind === 'prop').length;
  assert.ok(props >= 1); assert.ok(!bom.screws.some(s => s.count >= asm.mates.length), 'press fits are not screws');
});

test('a circuit part and its 3D body are found from each other', async () => {
  const { bodyForPart, partForBody } = await import('../src/core/circuit-bodies.js');
  const parts = [{ id: 'm1', type: 'custom-drone-motor-fr' }, { id: 'm2', type: 'custom-drone-motor-fl' }, { id: 'b', type: 'custom-drone-battery' }, { id: 'r', type: 'custom-drone-rx' }, { id: 'x', type: 'resistor' }];
  const scene = { instances: [{ id: 'f#1', kind: 'frame' }, { id: 'ma#2', kind: 'motor' }, { id: 'mb#3', kind: 'motor' }, { id: 'p#4', kind: 'prop' }, { id: 'bt#5', kind: 'battery' }], mates: [] };
  assert.equal(bodyForPart(parts, scene, 'm1'), 'ma#2'); assert.equal(bodyForPart(parts, scene, 'm2'), 'mb#3'); assert.equal(bodyForPart(parts, scene, 'b'), 'bt#5');
  assert.equal(bodyForPart(parts, scene, 'r'), null, 'a receiver has no body yet'); assert.equal(bodyForPart(parts, scene, 'x'), null); assert.equal(bodyForPart(parts, scene, 'nope'), null);
  assert.equal(partForBody(parts, scene, 'mb#3'), 'm2'); assert.equal(partForBody(parts, scene, 'bt#5'), 'b'); assert.equal(partForBody(parts, scene, 'p#4'), null); assert.equal(partForBody(parts, scene, 'f#1'), null);
});

test('a car circuit becomes a joined car: plate, two gear motors with wheels, a caster and a battery holder', async () => {
  const { makeKitPart } = await import('../src/core/robot-kit.js');
  const gen = id => { const raw = makeDronePart(id) || makeKitPart(id), v = raw && validateRobotPart(raw); return v?.ok ? { ...v.part, drone: raw.drone, kit: raw.kit } : null; };
  const facts = asm => ({ instances: asm.instances.map(i => ({ id: i.id, part: i.part.id, name: i.part.name, kind: i.part.drone?.kind || i.part.kit?.kind || null, frames: i.part.frames.map(f => f.id) })), mates: asm.mates.map(m => ({ a: m.a, b: m.b })) });
  const parts = [{ id: 'a', type: 'arduino-uno' }, { id: 'd', type: 'tb6612' }, { id: 'm1', type: 'dc-motor' }, { id: 'm2', type: 'dc-motor' }, { id: 'b', type: 'battery' }, { id: 'u', type: 'hc-sr04' }];
  const asm = new Assembly(), plan = planFromCircuit(parts, facts(asm));
  assert.ok(plan, 'a car circuit has a plan'); assert.match(plan.explanation, /car/);
  const out = await runAssemblyOps(asm, plan.actions, { anchorId: null, partById: gen, addPart: async p => asm.add(p) });
  assert.deepEqual(out.warnings || [], [], 'no op failed');
  const kinds = k => asm.instances.filter(i => i.part.kit?.kind === k).length;
  assert.equal(kinds('plate'), 1); assert.equal(kinds('gearmotor'), 2); assert.equal(kinds('wheel'), 2); assert.equal(kinds('caster'), 1); assert.equal(kinds('holder'), 1);
  const loose = findProblems(asm, { anchorId: asm.instances.find(i => i.part.kit?.kind === 'plate').id }).filter(p => /loose|not joined/i.test(p.text || ''));
  assert.deepEqual(loose, [], 'every part is joined to the plate');
  for (const i of asm.instances.filter(i => i.part.kit?.kind === 'gearmotor')) assert.ok(asm.matesOf(i.id).filter(m => asm.get(m.a.inst === i.id ? m.b.inst : m.a.inst).part.kit?.kind === 'plate').length >= 2, 'a motor is held by both mount holes, so it is rigid');
  const again = planFromCircuit(parts, facts(asm)); assert.deepEqual(again.actions, [], 'planning again adds nothing');
  const rows = linkReport(parts, facts(asm)); assert.ok(rows.find(r => r.role === 'wheelmotor' && r.state === 'on')); assert.ok(rows.find(r => r.role === 'cell' && r.state === 'on'));
  assert.equal(planFromCircuit([{ id: 'b', type: 'battery' }, { id: 'l', type: 'led' }], facts(new Assembly())), null, 'a plain battery alone is not a car');
});
