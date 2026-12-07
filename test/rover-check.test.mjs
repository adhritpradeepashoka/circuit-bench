import test from 'node:test';
import assert from 'node:assert/strict';
import { Assembly } from '../src/core/assembly-scene.js';
import { runAssemblyOps } from '../src/core/assembly-actions.js';
import { makeKitPart } from '../src/core/robot-kit.js';
import { validateRobotPart } from '../src/core/robot-part.js';
import { planFromCircuit } from '../src/core/circuit-bodies.js';
import { roverCheck } from '../src/core/rover-check.js';

const gen = id => { const raw = makeKitPart(id), v = raw && validateRobotPart(raw); return v?.ok ? { ...v.part, kit: raw.kit } : null; };
const car = async parts => { const asm = new Assembly(), plan = planFromCircuit(parts, { instances: [], mates: [] }); await runAssemblyOps(asm, plan.actions, { anchorId: null, partById: gen, addPart: async p => asm.add(p) }); return asm; };
const circuit = [{ id: 'm1', type: 'dc-motor' }, { id: 'm2', type: 'dc-motor' }, { id: 'b', type: 'battery' }];

test('a scene without a gear motor has no car check', async () => { assert.equal(roverCheck(new Assembly()), null); });

test('a whole car: speed, pull and a clean bill', async () => {
  const r = roverCheck(await car(circuit)); assert.equal(r.stats.driven, 2); assert.equal(r.stats.volts, 6);
  assert.ok(r.stats.speed > 0.5 && r.stats.speed < 0.9, `TT motors at 6 V on 65 mm wheels do about 0.7 m/s, got ${r.stats.speed}`);
  assert.ok(r.stats.pull > 0.3, 'two TT motors can move a ~300 g car'); assert.ok(r.lines.every(l => l.level !== 'bad'));
});

test('missing parts are said plainly', async () => {
  const asm = await car(circuit);
  for (const i of asm.instances.filter(i => i.part.kit?.kind === 'holder')) asm.remove(i.id); assert.ok(roverCheck(asm).lines.some(l => /No battery holder/.test(l.text)));
  const bare = await car([{ id: 'm1', type: 'dc-motor' }, { id: 'm2', type: 'dc-motor' }]);
  for (const i of bare.instances.filter(i => i.part.kit?.kind === 'caster')) bare.remove(i.id); assert.ok(roverCheck(bare).lines.some(l => /ball caster/.test(l.text)));
});

test('two AA cells starve 6 V motors', async () => {
  const asm = await car(circuit), h = asm.instances.find(i => i.part.kit?.kind === 'holder'); h.part = { ...h.part, kit: { ...h.part.kit, cells: 2 } };
  const r = roverCheck(asm); assert.ok(r.lines.some(l => l.level === 'warn' && /3 V/.test(l.text)));
});

test('the car\'s electronics are screwed to the plate as 3D bodies, every hole matched', async () => {
  const full = [...circuit, { id: 'u', type: 'arduino-uno' }, { id: 'd', type: 'l298n' }, { id: 'bb', type: 'breadboard' }];
  const asm = await car(full), by = k => asm.instances.filter(i => i.part.kit?.kind === k);
  assert.equal(by('controller').length, 1); assert.equal(by('driver').length, 1); assert.equal(by('breadboard').length, 1);
  assert.equal(asm.instances.find(i => i.part.kit?.kind === 'plate').part.id, 'plate-200x150', 'electronics need the bigger plate');
  for (const k of ['controller', 'driver', 'breadboard']) assert.equal(asm.matesOf(by(k)[0].id).length, 4, `${k}: all 4 holes screwed`);
  const box = i => { const t = i.T.t, [L, W] = i.part.dims.size; return [t[0] - L / 2, t[0] + L / 2, t[1] - W / 2, t[1] + W / 2]; };
  const bs = ['controller', 'driver', 'breadboard'].map(k => box(by(k)[0]));
  for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) assert.ok(bs[a][1] <= bs[b][0] + 0.01 || bs[b][1] <= bs[a][0] + 0.01, 'the three boards do not overlap');
});

test('a small plate that cannot carry the breadboard says so', async () => {
  const asm = new Assembly(); await runAssemblyOps(asm, [{ op: 'add_part', id: 'p', part: 'plate-150x100' }], { anchorId: null, partById: gen, addPart: async p => asm.add(p) });
  const scene = { instances: asm.instances.map(i => ({ id: i.id, part: i.part.id, name: i.part.name, kind: i.part.kit?.kind, frames: i.part.frames.map(f => f.id) })), mates: [] };
  const plan = planFromCircuit([...circuit, { id: 'u', type: 'arduino-uno' }, { id: 'bb', type: 'breadboard' }], scene);
  assert.ok(plan.made.includes('the Arduino board')); assert.ok(plan.left.some(l => /breadboard/.test(l)), plan.left.join('|'));
});
