// Puts the boards and modules of ANY circuit (an Arduino, a driver, a sensor, a screen, a breadboard) into the 3D scene as bodies screwed to a base plate, so the
// circuit and the robot are one model whatever the project is: a car, an arm, a walker, a drone with extra boards, or something nobody has built before.
// Where they go: on a plate the scene already has when there is free room on it (it looks at what is already on the plate, so motors and servos are left alone),
// and otherwise on a new electronics tray plate beside the model. Each body is screwed down by four holes that match four holes of the plate's grid.
// Pure and DOM-free; it produces the same checked edits as the other planners (assembly-actions.js `runAssemblyOps`).
//
//   circuitModules(parts)                    : [{ part, spec }] the circuit parts that get a body
//   planModules(parts, scene, { host })      : { actions, made, left }
//   moduleRows(parts, scene)                 : the "Circuit ↔ frame" rows for modules
//   moduleBodyFor / modulePartFor            : which body is which circuit part, and back
// `scene` = { instances:[{ id, part, kind, frames, box?:{min,max} }], mates }. `host` = { id, part, reserve:[{ x0, x1, y0, y1 }] }: a plate this plan has just made or is using, and where on it
// other things go (plate coordinates, mm, from the plate's centre).
import { moduleSpec, moduleId, parseModuleId, moduleHoles, plateGrid } from './module-parts.js';

const TRAYS = [[150, 100], [200, 150], [250, 200], [300, 250]];
const GAP = 2.5;
const bare = type => String(type || '').replace(/^custom-/, '');
const plateDims = id => { const m = /^plate-(\d+)x(\d+)(?:-f(\d+))?$/.exec(String(id || '')); return m ? { w: Number(m[1]), l: Number(m[2]), feet: Number(m[3] || 0) } : null; };
const nextId = (scene, base, taken) => { const ids = new Set([...(scene.instances || []).map(i => i.id), ...taken]); let k = 1; while (ids.has(`${base}${k}`)) k++; return `${base}${k}`; };
const rectsTouch = (a, b) => a.x0 < b.x1 + GAP && b.x0 < a.x1 + GAP && a.y0 < b.y1 + GAP && b.y0 < a.y1 + GAP;

/** The circuit parts that get a 3D body. */
export const circuitModules = parts => (parts || []).map(part => ({ part, spec: moduleSpec(part.type) })).filter(x => x.spec);
/** The bodies of that kind already in the scene (instances whose part id is a module body). */
const bodiesOf = scene => (scene?.instances || []).map(i => ({ inst: i, m: parseModuleId(i.part) })).filter(x => x.m);

/**
 * Lay modules out on a plate: biggest first, left to right in rows from the back. `taken` = rectangles that are already used (plate coordinates).
 * Returns { placed: [{ item, i0, j0, rect }], rest: [item] }; an item is { spec }.
 */
function layOut(plate, grid, taken, items) {
  const placed = [], rest = [], used = [...taken], { pitch, nx: gx, ny: gy } = grid;
  for (const item of [...items].sort((a, b) => b.spec.L * b.spec.W - a.spec.L * a.spec.W)) {
    const { nx, ny } = moduleHoles(item.spec.L, item.spec.W, pitch); let spot = null;
    for (let j0 = 0; j0 + ny <= gy && !spot; j0++) for (let i0 = 0; i0 + nx <= gx && !spot; i0++) {
      const cx = -gx * pitch / 2 + i0 * pitch + nx * pitch / 2, cy = -gy * pitch / 2 + j0 * pitch + ny * pitch / 2, rect = { x0: cx - item.spec.L / 2, x1: cx + item.spec.L / 2, y0: cy - item.spec.W / 2, y1: cy + item.spec.W / 2 };
      if (rect.x0 < -plate.w / 2 + 1 || rect.x1 > plate.w / 2 - 1 || rect.y0 < -plate.l / 2 + 1 || rect.y1 > plate.l / 2 - 1) continue;
      if (used.some(u => rectsTouch(rect, u))) continue;
      spot = { item, i0, j0, rect };
    }
    if (spot) { placed.push(spot); used.push(spot.rect); } else rest.push(item);
  }
  return { placed, rest };
}

/** What is already on a plate, as rectangles in the plate's own coordinates: anything whose box overlaps the plate's top and rises above it. */
function takenOn(plateInst, scene) {
  const pb = plateInst?.box; if (!pb) return [];
  const cx = (pb.min[0] + pb.max[0]) / 2, cy = (pb.min[1] + pb.max[1]) / 2, top = pb.max[2], out = [];
  for (const i of scene.instances || []) {
    if (i.id === plateInst.id || !i.box) continue; const b = i.box;
    if (b.max[2] <= top + 0.5 || b.min[2] > top + 60 || b.max[0] < pb.min[0] || b.min[0] > pb.max[0] || b.max[1] < pb.min[1] || b.min[1] > pb.max[1]) continue;
    out.push({ x0: b.min[0] - cx, x1: b.max[0] - cx, y0: b.min[1] - cy, y1: b.max[1] - cy });
  }
  return out;
}

/** The smallest of `sizes` ([w, l] plates, small to big) that carries all of the circuit's modules while keeping out of `reserveOf(w, l)`; its part id, or null. */
export function plateFor(parts, sizes, reserveOf = () => []) {
  const items = circuitModules(parts).map(({ spec }) => ({ spec }));
  for (const [w, l] of sizes) if (layOut({ w, l }, plateGrid(w, l), reserveOf(w, l), items).rest.length === 0) return `plate-${w}x${l}`;
  return null;
}

export function planModules(parts, scene, { host = null } = {}) {
  const sc = scene || { instances: [], mates: [] }, actions = [], taken = [], made = [], left = [];
  // what is missing: per circuit part type, the circuit has n and the scene has m bodies
  const have = new Map(); for (const { m } of bodiesOf(sc)) have.set(bare(m.type), (have.get(bare(m.type)) || 0) + 1);
  const seen = new Map(), items = [];
  for (const { part, spec } of circuitModules(parts)) { const k = spec.key, n = (seen.get(k) || 0) + 1; seen.set(k, n); if (n > (have.get(k) || 0)) items.push({ part, spec }); }
  if (!items.length) return { actions, made, left };

  // the plates it can go on: the one this plan is using, else the plates in the scene (the one with the most room first)
  const sceneHosts = (sc.instances || []).filter(i => i.kind === 'plate' && plateDims(i.part)).map(i => ({ id: i.id, part: i.part, inst: i, frames: i.frames }));
  const hosts = host ? [{ ...host, inst: sceneHosts.find(h => h.id === host.id)?.inst || null }] : sceneHosts.sort((a, b) => { const da = plateDims(a.part), db = plateDims(b.part); return db.w * db.l - da.w * da.l; });
  let rest = items, placedAll = 0;
  const place = (h, list, isNew) => {
    const d = plateDims(h.part); if (!d || !list.length) return list;
    const grid = plateGrid(d.w, d.l), taken0 = [...(h.reserve || []), ...takenOn(h.inst, sc)];
    const { placed, rest: left2 } = layOut(d, grid, taken0, list);
    for (const p of placed) {
      const id = nextId(sc, 'mod', taken); taken.push(id);
      actions.push({ op: 'add_part', id, part: moduleId(p.item.spec, grid.pitch) }, { op: 'join', a: { id: h.id, hole: `h${p.i0 + 1}-${p.j0 + 1}-top` }, b: { id, hole: 'mount-1-bottom' } });
      made.push(p.item.spec.name); placedAll++;
    }
    return left2;
  };
  for (const h of hosts) rest = place(h, rest, false);

  // what did not fit goes on an electronics tray: the smallest plate that holds all of it, beside the model
  if (rest.length) {
    const fits = ([w, l]) => layOut({ w, l }, plateGrid(w, l), [], rest).rest.length === 0;
    const size = TRAYS.find(fits) || TRAYS[TRAYS.length - 1], [w, l] = size, part = `plate-${w}x${l}`, id = nextId(sc, 'tray', taken); taken.push(id);
    const boxes = (sc.instances || []).map(i => i.box).filter(Boolean), at = boxes.length ? { x: Math.max(...boxes.map(b => b.max[0])) + w / 2 + 25, y: (Math.min(...boxes.map(b => b.min[1])) + Math.max(...boxes.map(b => b.max[1]))) / 2 } : null;
    const hostsAdded = actions.length; actions.push({ op: 'add_part', id, part, ...(at ? { x: Math.round(at.x), y: Math.round(at.y) } : {}) });
    const before = made.length; rest = place({ id, part, reserve: [] }, rest, true);
    if (made.length === before) actions.splice(hostsAdded, 1);                                     // nothing fitted even on a tray: do not leave an empty plate behind
    else made.push(`an electronics tray (${w}×${l} mm plate) to carry ${made.length - before > 1 ? 'them' : 'it'}`);
  }
  for (const it of rest) left.push(`${it.spec.name} (too big for the biggest plate)`);
  return { actions, made, left };
}

/** One "Circuit ↔ frame" row per kind of module. */
export function moduleRows(parts, scene) {
  const rows = [], want = new Map(), have = new Map(), names = new Map();
  for (const { spec } of circuitModules(parts)) { want.set(spec.key, (want.get(spec.key) || 0) + 1); names.set(spec.key, spec.name); }
  for (const { m, inst } of bodiesOf(scene)) { const k = bare(m.type); have.set(k, (have.get(k) || 0) + 1); if (!names.has(k)) names.set(k, String(inst.name || m.type).replace(/ \(3D body\)$/, '')); }
  for (const k of new Set([...want.keys(), ...have.keys()])) {
    const a = want.get(k) || 0, b = have.get(k) || 0, nm = names.get(k);
    if (a > b) rows.push({ role: `module:${k}`, name: nm, state: 'missing', text: `${nm}: ${a} in the circuit, ${b} in 3D. Use “Put my circuit on the frame”.` });
    else if (b > a) rows.push({ role: `module:${k}`, name: nm, state: 'extra', text: `${nm}: ${b} in 3D but ${a} in the circuit. Add ${b - a > 1 ? 'them' : 'it'} to the circuit so it gets wired.` });
    else rows.push({ role: `module:${k}`, name: nm, state: 'on', text: `${nm}${a > 1 ? ` (${a})` : ''}: in the circuit and in 3D.` });
  }
  return rows;
}

/** The 3D body of a circuit part (the nth of its type in the circuit is the nth body of that type), or null. */
export function moduleBodyFor(parts, scene, partId) {
  const p = (parts || []).find(x => x.id === partId); if (!p || !moduleSpec(p.type)) return null;
  const k = bare(p.type), idx = (parts || []).filter(x => bare(x.type) === k).findIndex(x => x.id === partId);
  return bodiesOf(scene).filter(x => bare(x.m.type) === k)[idx]?.inst.id || null;
}
/** The circuit part a 3D body stands for, or null. */
export function modulePartFor(parts, scene, instId) {
  const b = bodiesOf(scene).find(x => x.inst.id === instId); if (!b) return null;
  const k = bare(b.m.type), idx = bodiesOf(scene).filter(x => bare(x.m.type) === k).findIndex(x => x.inst.id === instId);
  return (parts || []).filter(x => bare(x.type) === k)[idx]?.id || null;
}
