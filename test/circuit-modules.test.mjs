import test from 'node:test';
import assert from 'node:assert/strict';
import { Assembly } from '../src/core/assembly-scene.js';
import { runAssemblyOps } from '../src/core/assembly-actions.js';
import { makeKitPart } from '../src/core/robot-kit.js';
import { makeDronePart } from '../src/core/drone-parts.js';
import { validateRobotPart } from '../src/core/robot-part.js';
import { planFromCircuit, linkReport, bodyForPart, partForBody } from '../src/core/circuit-bodies.js';
import { moduleSpec, moduleId, parseModuleId, moduleHoles, plateGrid } from '../src/core/module-parts.js';

const gen = id => { const raw = makeDronePart(id) || makeKitPart(id), v = raw && validateRobotPart(raw); return v?.ok ? { ...v.part, drone: raw.drone, kit: raw.kit } : null; };
const snap = asm => ({ instances: asm.instances.map(i => ({ id: i.id, part: i.part.id, name: i.part.name, kind: i.part.drone?.kind || i.part.kit?.kind || null, frames: i.part.frames.map(f => f.id), box: bbox(i) })), mates: asm.mates.map(m => ({ a: m.a, b: m.b })) });
// a box from the part's size and position (the 3D view gives real ones; this is enough for plates and bodies that sit flat)
const bbox = i => { const t = i.T.t, [L, W, H] = i.part.dims?.size || [10, 10, 10]; return { min: [t[0] - L / 2, t[1] - W / 2, t[2]], max: [t[0] + L / 2, t[1] + W / 2, t[2] + H] }; };
const apply = async (asm, actions) => runAssemblyOps(asm, actions, { anchorId: null, partById: gen, addPart: async p => asm.add(p) });
const modules = asm => asm.instances.filter(i => i.part.kit?.kind === 'module');
const footprint = i => { const t = i.T.t, [L, W] = i.part.dims.size; return { x0: t[0] - L / 2, x1: t[0] + L / 2, y0: t[1] - W / 2, y1: t[1] + W / 2 }; };
const apart = (a, b) => a.x1 <= b.x0 + 0.01 || b.x1 <= a.x0 + 0.01 || a.y1 <= b.y0 + 0.01 || b.y1 <= a.y0 + 0.01;

test('which circuit parts get a body, and how big', () => {
  const uno = moduleSpec('arduino-uno'); assert.equal(uno.look, 'board'); assert.ok(uno.L > 60 && uno.L < 75 && uno.W > 45 && uno.W < 58);
  assert.equal(moduleSpec('l298n').look, 'driver'); assert.equal(moduleSpec('breadboard').look, 'breadboard'); assert.equal(moduleSpec('ssd1306').look, 'display');
  for (const t of ['led', 'resistor', 'pushbutton', 'dc-motor', 'battery', 'servo', 'drone-motor']) assert.equal(moduleSpec(t), null, `${t} has its own 3D part or sits on a breadboard`);
  assert.equal(moduleSpec('no-such-part'), null);
});

test('a body id says it all, and its four holes sit on the plate grid', () => {
  const spec = moduleSpec('arduino-uno'), id = moduleId(spec, 15), m = parseModuleId(id); assert.equal(m.type, 'arduino-uno'); assert.equal(m.pitch, 15);
  const part = gen(id); assert.ok(part, 'the body is a valid part'); assert.equal(part.frames.length, 4);
  const { holes } = moduleHoles(m.L, m.W, 15); for (const [x, y] of holes) { assert.equal(Math.abs(x) % 7.5, 0); assert.equal(Math.abs(y) % 7.5, 0); }
  assert.equal(parseModuleId('plate-150x100'), null); assert.equal(plateGrid(150, 100).pitch, 15);
});

test('a project that is not a car: an arm with a base plate gets its electronics screwed down beside the servo', async () => {
  const asm = new Assembly(); await apply(asm, [{ op: 'add_part', id: 'p', part: 'plate-200x150' }, { op: 'add_part', id: 's', part: 'servo-x-micro' }]);
  const parts = [{ id: 'u', type: 'arduino-uno' }, { id: 's1', type: 'servo' }, { id: 'pot', type: 'potentiometer' }];
  const plan = planFromCircuit(parts, snap(asm)); assert.ok(plan, 'an arm circuit with a board has a plan'); assert.ok(plan.made.some(x => /Arduino/.test(x)));
  assert.ok(!plan.made.some(x => /tray/.test(x)), 'it fits on the plate that is there');
  await apply(asm, plan.actions); const m = modules(asm); assert.equal(m.length, 1); assert.equal(asm.matesOf(m[0].id).length, 4, 'all four holes screwed');
  assert.equal(asm.get(m[0].id) && asm.matesOf(m[0].id).every(x => [x.a.inst, x.b.inst].includes(asm.instances.find(i => i.part.id === 'plate-200x150').id)), true);
});

test('a scene with no plate gets an electronics tray, and nothing overlaps', async () => {
  const asm = new Assembly(), parts = [{ id: 'u', type: 'arduino-uno' }, { id: 'd', type: 'l298n' }, { id: 'b', type: 'breadboard' }, { id: 'h', type: 'ssd1306' }];
  const plan = planFromCircuit(parts, snap(asm)); assert.ok(plan.made.some(x => /tray/.test(x))); await apply(asm, plan.actions);
  const m = modules(asm); assert.equal(m.length, 4); for (const i of m) assert.equal(asm.matesOf(i.id).length, 4, `${i.part.name}: four holes`);
  for (let a = 0; a < m.length; a++) for (let b = a + 1; b < m.length; b++) assert.ok(apart(footprint(m[a]), footprint(m[b])), `${m[a].part.name} and ${m[b].part.name} do not overlap`);
  assert.equal(asm.instances.filter(i => i.part.kit?.kind === 'plate').length, 1);
});

test('running it twice adds nothing, and the link rows and picking agree', async () => {
  const asm = new Assembly(), parts = [{ id: 'u', type: 'arduino-uno' }, { id: 'h', type: 'ssd1306' }];
  await apply(asm, planFromCircuit(parts, snap(asm)).actions); const n = asm.instances.length;
  const again = planFromCircuit(parts, snap(asm)); assert.equal(again.actions.length, 0); assert.equal(asm.instances.length, n);
  assert.ok(linkReport(parts, snap(asm)).every(r => r.state === 'on'));
  const body = bodyForPart(parts, snap(asm), 'h'); assert.ok(body); assert.equal(partForBody(parts, snap(asm), body), 'h');
  const more = linkReport([...parts, { id: 'h2', type: 'ssd1306' }], snap(asm)); assert.ok(more.some(r => r.state === 'missing'));
});

test('a car still puts its electronics between the two rows of motors', async () => {
  const asm = new Assembly(), parts = [{ id: 'm1', type: 'dc-motor' }, { id: 'm2', type: 'dc-motor' }, { id: 'b', type: 'battery' }, { id: 'u', type: 'arduino-uno' }, { id: 'd', type: 'l298n' }, { id: 'bb', type: 'breadboard' }];
  const plan = planFromCircuit(parts, snap(asm)); await apply(asm, plan.actions);
  const plate = asm.instances.find(i => i.part.kit?.kind === 'plate'), m = modules(asm); assert.equal(m.length, 3, plan.made.join(' | '));
  const l = plate.part.dims.size[1], motors = asm.instances.filter(i => i.part.kit?.kind === 'gearmotor');
  for (const i of m) { const f = footprint(i); assert.ok(f.y1 < l / 2 - 22.5 && f.y0 > -(l / 2 - 22.5), `${i.part.name} stays out of the motor rows`); }
  assert.equal(motors.length, 2); assert.equal(asm.instances.filter(i => i.part.kit?.kind === 'plate').length, 1, 'no second plate');
});

test('a drone circuit with an extra sensor board puts the sensor on a tray', async () => {
  const asm = new Assembly(), parts = [{ id: 'f', type: 'drone-aio' }, { id: 'm', type: 'drone-motor' }, { id: 'x', type: 'mpu6050' }];
  const plan = planFromCircuit(parts, snap(asm)); await apply(asm, plan.actions);
  assert.equal(modules(asm).length, 1); assert.ok(plan.made.some(x => /tray/.test(x)));
});
