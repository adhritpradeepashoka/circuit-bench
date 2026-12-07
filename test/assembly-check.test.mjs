import test from 'node:test';
import assert from 'node:assert/strict';
import { Assembly } from '../src/core/assembly-scene.js';
import { explainJoin, findProblems } from '../src/core/assembly-check.js';

const hole = (id, pos, dir = [0, 0, 1], d = 3) => ({ id, kind: 'hole', pos, dir, diameter: d, source: 'measured' });
const part = (id, frames, extra = {}) => ({ id, name: id, mass: { grams: 2, source: 'estimated' }, frames, ...extra });

test('one screw is a hinge, two are a rigid mount', () => {
  const as = new Assembly(), a = as.add(part('plate', [hole('h1', [0, 0, 0]), hole('h2', [10, 0, 0])])), b = as.add(part('link', [hole('h1', [0, 0, 0], [0, 0, -1]), hole('h2', [10, 0, 0], [0, 0, -1])]), [50, 50, 50]);
  as.mate(a.id, 'h1', b.id, 'h1'); assert.match(explainJoin(as, a.id, b.id), /hinge/);
  as.autoMatch(a.id, b.id); assert.match(explainJoin(as, a.id, b.id), /rigid mount/);
});

test('loose parts, an idle servo horn and parts through each other are found', () => {
  const as = new Assembly(), a = as.add(part('plate', [hole('h', [0, 0, 0])])), b = as.add(part('link', [hole('h', [0, 0, 0], [0, 0, -1])]), [50, 0, 0]), c = as.add(part('stray', []), [200, 0, 0]);
  as.mate(a.id, 'h', b.id, 'h');
  let p = findProblems(as, { anchorId: a.id }); assert.ok(p.some(x => x.inst === c.id && /not attached/.test(x.text))); assert.ok(!p.some(x => x.inst === b.id));
  const box = (x) => ({ min: [x, 0, 0], max: [x + 20, 20, 20] });
  p = findProblems(as, { anchorId: a.id, boxes: { [a.id]: box(0), [b.id]: box(0), [c.id]: box(10) } });
  assert.ok(p.some(x => /pass through/.test(x.text) && /stray/.test(x.text)), 'c overlaps the mated pair');
  assert.ok(!p.some(x => /pass through/.test(x.text) && /plate/.test(x.text) && /link/.test(x.text)), 'screwed parts may touch');
  const s = as.add(part('servo', [hole('ear', [0, 0, 0]), { id: 'horn-screw', kind: 'hole', pos: [5, 0, 0], dir: [0, 0, 1], diameter: 2, source: 'measured' }], { kit: { kind: 'servo' } }), [90, 90, 0]);
  as.mate(a.id, 'h', s.id, 'ear'); assert.ok(findProblems(as, { anchorId: a.id }).some(x => /horn/.test(x.text)));
});

test('attachmentOf says what a part is fixed to, in plain words', async () => {
  const { attachmentOf } = await import('../src/core/assembly-check.js');
  const as = new Assembly(), a = as.add(part('plate', [hole('h1', [0, 0, 0]), hole('h2', [10, 0, 0])])), b = as.add(part('link', [hole('h1', [0, 0, 0], [0, 0, -1]), hole('h2', [10, 0, 0], [0, 0, -1])]), [50, 50, 50]), c = as.add(part('stray', []), [200, 0, 0]);
  let r = attachmentOf(as, c.id); assert.equal(r.level, 'warn'); assert.match(r.text, /^Loose/); assert.deepEqual(r.to, []);
  as.mate(a.id, 'h1', b.id, 'h1'); r = attachmentOf(as, b.id, { anchorId: a.id });
  assert.equal(r.level, 'warn', 'one screw is a hinge'); assert.match(r.text, /“plate” \(1 screw: it can swing like a hinge\)/);
  as.autoMatch(a.id, b.id); r = attachmentOf(as, b.id, { anchorId: a.id });
  assert.equal(r.level, 'ok'); assert.match(r.text, /“plate” \(2 screws: held firmly\)/); assert.equal(r.to[0].screws, 2);
  assert.match(attachmentOf(as, c.id, { anchorId: a.id }).text, /^Loose/);
});

test('a part joined only to a side group says it is cut off from the main robot', () => {
  const as = new Assembly(), a = as.add(part('plate', [hole('h1', [0, 0, 0], [0, 0, 1]), hole('h2', [10, 0, 0])])), b = as.add(part('link', [hole('h1', [0, 0, 0], [0, 0, -1]), hole('h2', [10, 0, 0], [0, 0, -1])]), [50, 50, 50]);
  const c = as.add(part('x', [hole('h', [0, 0, 0])]), [300, 0, 0]), d = as.add(part('y', [hole('h', [0, 0, 0], [0, 0, -1])]), [300, 0, 0]);
  as.autoMatch(a.id, b.id); as.mate(c.id, 'h', d.id, 'h');
  return import('../src/core/assembly-check.js').then(({ attachmentOf }) => { const r = attachmentOf(as, c.id, { anchorId: a.id }); assert.match(r.text, /not joined to the main robot/); });
});

test('a wheel on a motor shaft is a press fit, not a one-screw hinge', async () => {
  const { makeKitPart } = await import('../src/core/robot-kit.js'), { validateRobotPart } = await import('../src/core/robot-part.js'), { Assembly } = await import('../src/core/assembly-scene.js'), { runAssemblyOps } = await import('../src/core/assembly-actions.js');
  const gen = id => { const raw = makeKitPart(id), v = raw && validateRobotPart(raw); return v?.ok ? { ...v.part, kit: raw.kit } : null; };
  const asm = new Assembly(); await runAssemblyOps(asm, [{ op: 'add_part', id: 'm', part: 'gearmotor-tt' }, { op: 'add_part', id: 'w', part: 'wheel-65' }, { op: 'join', a: { id: 'm', hole: 'shaft-left' }, b: { id: 'w', hole: 'bore-in' } }], { anchorId: null, partById: gen, addPart: async p => asm.add(p) });
  const { attachmentOf } = await import('../src/core/assembly-check.js'), wheel = asm.instances.find(i => i.part.kit?.kind === 'wheel'), a = attachmentOf(asm, wheel.id);
  assert.match(a.text, /on its shaft/); assert.doesNotMatch(a.text, /screw/); assert.equal(a.level, 'ok');
});
