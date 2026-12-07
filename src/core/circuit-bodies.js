// The link between the circuit and the 3D robot: every electrical part on the bench that is a real thing on a drone (the battery, the flight
// controller / ESC / AIO board, the motors, the camera) gets a body on the frame, and the frame view can say which circuit parts are still not on it.
// Pure and DOM-free. It only ever produces the same checked edits the AI and the instant assistant send (assembly-actions.js `runAssemblyOps`),
// and it only joins holes it knows pair up (see DRONE_ID_HELP in drone-parts.js), so nothing here guesses where a part goes.
//
//   circuitRoles(parts)            : what the circuit holds, by role → { motor:[part], battery:[…], aio, fc, esc, camera, rx, vtx, cap }
//   planFromCircuit(parts, scene)  : { actions, explanation, made:[…], left:[…] } or null when the circuit has nothing a frame carries
//   linkReport(parts, scene)       : [{ role, name, state:'on'|'missing'|'extra'|'none', text }] for the "Circuit ↔ frame" list
// `parts` = the circuit's parts ([{ id, type }]); `scene` = { instances:[{ id, part, name, kind, frames, wheelbase }], mates:[{ a:{inst,frame}, b:{inst,frame} }] }.

import { circuitModules, planModules, moduleRows, moduleBodyFor, modulePartFor, plateFor } from './circuit-modules.js';
const plateDimsOf = id => { const m = /^plate-(\d+)x(\d+)/.exec(String(id)); return m ? { w: +m[1], l: +m[2] } : { w: 150, l: 100 }; };
const TIPS = ['fr', 'fl', 'bl', 'br'];
const ROLE_OF = type => {
  const t = String(type || '').replace(/^custom-/, '');
  if (/^drone-motor(-(fr|fl|bl|br))?$/.test(t) || /^bmotor-(cw|ccw)$/.test(t)) return 'motor';
  if (t === 'dc-motor') return 'wheelmotor'; if (t === 'battery') return 'cell';
                   // a car: its motors turn wheels, and the plain battery sits in a holder
  return { 'drone-battery': 'battery', 'drone-aio': 'aio', 'drone-fc': 'fc', 'drone-esc': 'esc', 'drone-camera': 'camera', 'drone-rx': 'rx', 'drone-vtx': 'vtx', 'drone-cap': 'cap' }[t] || null;
};
const NAMES = { wheelmotor: 'Wheel motor', cell: 'Battery holder', motor: 'Motor', battery: 'Battery', aio: 'AIO board', fc: 'Flight controller', esc: '4-in-1 ESC', camera: 'FPV camera', rx: 'Receiver', vtx: 'Video transmitter', cap: 'Battery capacitor' };
/** The roles that have a body on the frame today. A receiver, a video transmitter and a capacitor have no mounting holes on the frame yet, so they are listed as "not placed", never guessed. */
const PLACED = ['wheelmotor', 'cell', 'motor', 'battery', 'aio', 'fc', 'esc', 'camera'];

export function circuitRoles(parts) {
  const out = { wheelmotor: [], cell: [], motor: [], battery: [], aio: [], fc: [], esc: [], camera: [], rx: [], vtx: [], cap: [] };
  for (const p of parts || []) { const r = ROLE_OF(p.type); if (r) out[r].push(p); }
  if (!out.wheelmotor.length) out.cell = [];                                         // a plain battery only means a holder on a car; on a drone it is just a supply
  return out;
}

const nextId = (scene, base, taken) => { const ids = new Set([...(scene.instances || []).map(i => i.id), ...taken]); let k = 1; while (ids.has(`${base}${k}`)) k++; return `${base}${k}`; };
const motorFor = (w, tiny) => (tiny && w < 100 ? 'motor-8520-12000' : w < 100 ? 'motor-0802-19000' : w < 180 ? 'motor-1404-3800' : w < 260 ? 'motor-2207-1900' : 'motor-2806-1300');
const propFor = w => (w < 100 ? 'prop-1.2x1.2x3-b1' : w < 180 ? 'prop-3x3x3-b2' : w < 260 ? 'prop-5x4.3x3-b5' : 'prop-7x4x3-b5');
const batteryFor = w => (w < 100 ? 'battery-1s-450-60' : w < 180 ? 'battery-3s-850-75' : w < 260 ? 'battery-4s-1500-75' : 'battery-6s-1300-100');
/** The board part that fits this frame's stack size. */
const BOARD = { aio: { 16: 'board-aio-16', 25.5: 'board-aio-25.5', 20: 'board-aio-16' }, fc: 'board-fc-30.5', esc: 'board-esc-30.5' };
const screwFor = stack => (Number(stack) >= 25 ? 'm3' : Number(stack) >= 20 ? 'm2' : 'm1_6');
const boardKind = part => (/^board-(aio|fc|esc)/.exec(part || '') || [])[1] || null;
const joined = (scene, inst, hole) => (scene.mates || []).some(m => (m.a.inst === inst && m.a.frame === hole) || (m.b.inst === inst && m.b.frame === hole));

/** What is already in the 3D scene, by role. */
export function sceneRoles(scene) {
  const out = { frame: [], plate: [], wheelmotor: [], cell: [], wheel: [], caster: [], motor: [], prop: [], battery: [], aio: [], fc: [], esc: [], camera: [], other: [] };
  for (const i of scene?.instances || []) {
    if (i.kind === 'board') out[boardKind(i.part) || 'other'].push(i);
    else { const k = { gearmotor: 'wheelmotor', holder: 'cell' }[i.kind] || i.kind; (out[k] || out.other).push(i); }
  }
  return out;
}

function planBodies(parts, scene) {
  const c = circuitRoles(parts), s = sceneRoles(scene), board = c.aio.length || c.fc.length || c.esc.length;
  if (c.wheelmotor.length && !c.motor.length && !board && !c.camera.length && !c.battery.length) return planRover(c, s, scene, parts);
  if (!c.motor.length && !c.battery.length && !board && !c.camera.length) return null;
  const actions = [], taken = [], made = [], left = [], sc = scene || { instances: [], mates: [] };
  // the frame: keep the one that is there, or choose by the kind of drone the circuit describes (an AIO board = a whoop, a stack = a 5-inch)
  const frame = s.frame[0], whoop = !!c.aio.length && !c.fc.length && !c.esc.length;
  const framePart = frame ? frame.part : whoop ? 'frame-quad-65-9-16' : 'frame-quad-220-16-30.5';
  const W = frame?.wheelbase || Number(/^frame-quad-(\d+)-/.exec(framePart)?.[1]) || 220, stack = /-([\d.]+)$/.exec(framePart)?.[1] || '30.5';
  const fid = frame ? frame.id : nextId(sc, 'frame', taken); if (!frame) { taken.push(fid); actions.push({ op: 'add_part', id: fid, part: framePart }); made.push('a frame'); }
  const free = TIPS.filter(n => !joined(sc, fid, `${n}-1-top`) && (!frame || frame.frames.includes(`${n}-1-top`)));

  // motors: as many as the circuit has (a frame carries four), each onto a free arm, each with a prop
  const wantMotors = Math.min(4, c.motor.length) - s.motor.length;
  const motorPart = s.motor[0]?.part || motorFor(W, c.motor.some(m => /bmotor/.test(m.type)));
  const motorIds = [];
  for (let k = 0; k < Math.min(wantMotors, free.length); k++) {
    const mid = nextId(sc, 'motor', taken); taken.push(mid); motorIds.push(mid);
    actions.push({ op: 'add_part', id: mid, part: motorPart }, { op: 'join', a: { id: fid, hole: `${free[k]}-1-top` }, b: { id: mid, hole: 'mount-1' } });
  }
  if (motorIds.length) made.push(`${motorIds.length} motor${motorIds.length > 1 ? 's' : ''}`);
  const bare = [...s.motor.filter(m => !joined(sc, m.id, 'shaft')).map(m => m.id), ...motorIds];
  const propPart = s.prop[0]?.part || propFor(W);
  for (const m of bare) { const pid = nextId(sc, 'prop', taken); taken.push(pid); actions.push({ op: 'add_part', id: pid, part: propPart }, { op: 'join', a: { id: m, hole: 'shaft' }, b: { id: pid, hole: 'bore-bottom' } }); }
  if (bare.length) made.push(`${bare.length} prop${bare.length > 1 ? 's' : ''}`);

  // the electronics: one board (AIO or ESC) on the frame's stack holes; a flight controller above it on four standoffs
  const stackBoard = (role, partId, onto) => {
    const bid = nextId(sc, 'board', taken); taken.push(bid);
    actions.push({ op: 'add_part', id: bid, part: partId }, { op: 'join', a: onto, b: { id: bid, hole: 'mount-1-bottom' } });
    made.push(NAMES[role].toLowerCase()); return bid;
  };
  let low = null;                                                                  // the board that sits on the frame
  if (c.aio.length && !s.aio.length) low = stackBoard('aio', BOARD.aio[stack] || 'board-aio-16', { id: fid, hole: 'stack-1-top' });
  else if (c.esc.length && !s.esc.length) low = stackBoard('esc', BOARD.esc, { id: fid, hole: 'stack-1-top' });
  else low = (s.esc[0] || s.aio[0])?.id || null;
  if (c.fc.length && !s.fc.length) {
    if (!low) low = null;
    if (low && !c.aio.length) {
      const sp = `standoff-${screwFor(stack)}-6`, ids = [1, 2, 3, 4].map(() => { const x = nextId(sc, 'standoff', taken); taken.push(x); return x; });
      ids.forEach((x, k) => actions.push({ op: 'add_part', id: x, part: sp }, { op: 'join', a: { id: low, hole: `mount-${k + 1}-top` }, b: { id: x, hole: 'bottom' } }));
      const fid2 = nextId(sc, 'board', taken); taken.push(fid2);
      actions.push({ op: 'add_part', id: fid2, part: BOARD.fc }, { op: 'join', a: { id: ids[0], hole: 'top' }, b: { id: fid2, hole: 'mount-1-bottom' } }); made.push('flight controller on standoffs');
    } else if (!low) { low = stackBoard('fc', BOARD.fc, { id: fid, hole: 'stack-1-top' }); }
  }
  // the battery under the frame, and the camera on the front plate
  if (c.battery.length && !s.battery.length) { const b = nextId(sc, 'battery', taken); taken.push(b); actions.push({ op: 'add_part', id: b, part: batteryFor(W) }, { op: 'join', a: { id: fid, hole: 'strap-1-bottom' }, b: { id: b, hole: 'strap-top-a' } }); made.push('battery'); }
  if (c.camera.length && !s.camera.length) { const k = nextId(sc, 'camera', taken); taken.push(k); actions.push({ op: 'add_part', id: k, part: W < 100 ? 'camera-nano' : 'camera-micro' }, { op: 'join', a: { id: fid, hole: 'camera-1-top' }, b: { id: k, hole: 'mount-1-bottom' } }); made.push('FPV camera'); }
  for (const r of ['rx', 'vtx', 'cap']) if (c[r].length) left.push(NAMES[r].toLowerCase());
  if (!actions.length) return { actions: [], explanation: 'Everything in the circuit that goes on a frame is already on the frame.', made: [], left };
  return { actions, made, left, explanation: `Putting your circuit on the frame: ${made.join(', ')}.${left.length ? ` The ${left.join(' and ')} in your circuit ${left.length > 1 ? 'have' : 'has'} no mounting holes on the frame yet, so I left ${left.length > 1 ? 'them' : 'it'} off.` : ''}` };
}

/** One row per thing, for the "Circuit ↔ frame" list: is it on the frame, still only in the circuit, or on the frame but not in the circuit? */
/**
 * Everything the circuit has that is a real thing on the robot, as 3D: first the parts of a drone or a car (frame, motors, props, wheels, battery), then every board and module
 * on a plate. Returns { actions, explanation, made, left }, or null when the circuit has nothing the 3D view can carry.
 */
export function planFromCircuit(parts, scene) {
  const base = planBodies(parts, scene), mods = planModules(parts, scene, { host: base?.host || null });
  if (!base && !mods.actions.length && !mods.left.length && !circuitModules(parts).length) return null;
  const made = [...(base?.made || []), ...mods.made], left = [...(base?.left || []), ...mods.left], actions = [...(base?.actions || []), ...mods.actions];
  if (!actions.length) return { actions: [], made: [], left, explanation: base?.explanation || 'Everything in the circuit that has a 3D body is already in the scene.' };
  const lead = /^[^:]{5,60}:/.exec(base?.explanation || '')?.[0].slice(0, -1) || 'Putting your circuit in 3D';
  return { actions, made, left, explanation: `${lead}: ${made.join(', ')}.${left.length ? ` Left off: ${left.join(', ')}.` : ''} The wires are not drawn in 3D yet.` };
}
/** Can the circuit give the 3D scene anything at all? (Decides whether the “Put my circuit on the frame” button shows.) */
export const circuitHasBodiesAny = parts => circuitModules(parts).length > 0;

export function linkReport(parts, scene) {
  const c = circuitRoles(parts), s = sceneRoles(scene), rows = [];
  const have = r => s[r] || [];
  for (const r of ['wheelmotor', 'cell', 'motor', 'battery', 'aio', 'esc', 'fc', 'camera', 'rx', 'vtx', 'cap']) {
    const inCircuit = c[r].length, onFrame = PLACED.includes(r) ? have(r).length : 0, nm = NAMES[r];
    if (!inCircuit && !onFrame) continue;
    if (inCircuit && !PLACED.includes(r)) rows.push({ role: r, name: nm, state: 'none', text: `${nm}${inCircuit > 1 ? ` (${inCircuit})` : ''}: in the circuit; there is no 3D part for it yet.` });
    else if (inCircuit > onFrame) rows.push({ role: r, name: nm, state: 'missing', text: `${nm}: ${inCircuit} in the circuit, ${onFrame} on the frame. Use “Put my circuit on the frame”.` });
    else if (onFrame > inCircuit) rows.push({ role: r, name: nm, state: 'extra', text: `${nm}: ${onFrame} on the frame but ${inCircuit} in the circuit. Add ${onFrame - inCircuit > 1 ? 'them' : 'it'} to the circuit so it gets wired.` });
    else rows.push({ role: r, name: nm, state: 'on', text: `${nm}${onFrame > 1 ? ` (${onFrame})` : ''}: in the circuit and on the frame.` });
  }
  return [...rows, ...moduleRows(parts, scene)];
}

/**
 * Which 3D body is the same thing as a circuit part: the 1st motor in the circuit is the 1st motor on the frame, and so on for each role.
 * The two lists are in the order the parts were added, which is the order "Put my circuit on the frame" makes them, so they line up.
 * Returns the instance id, or null when that part has no body (a receiver, a capacitor, or a part not on the frame yet).
 */
export function bodyForPart(parts, scene, partId) {
  const p = (parts || []).find(x => x.id === partId), role = p && ROLE_OF(p.type); if (!role || !PLACED.includes(role)) return moduleBodyFor(parts, scene, partId);
  const idx = circuitRoles(parts)[role].findIndex(x => x.id === partId);
  return sceneRoles(scene)[role]?.[idx]?.id || null;
}
/** The other way: which circuit part a 3D body stands for, or null (a frame, a prop, a standoff, or a body with no part in the circuit). */
export function partForBody(parts, scene, instId) {
  const s = sceneRoles(scene);
  for (const role of PLACED) { const idx = (s[role] || []).findIndex(i => i.id === instId); if (idx >= 0) return circuitRoles(parts)[role][idx]?.id || null; }
  return modulePartFor(parts, scene, instId);
}

/** A car: a base plate, a gear motor on each side with a wheel on its shaft, a ball caster at the back and a battery holder under the plate. */
function planRover(c, s, scene, parts) {
  const sc = scene || { instances: [], mates: [] }, actions = [], taken = [], made = [], left = [];
  const motorPart = s.wheelmotor[0]?.part || 'gearmotor-tt', key = /^gearmotor-(\w+)$/.exec(motorPart)?.[1] || 'tt';
  const plate = s.plate[0], bandOf = l => l / 2 - (key === 'n20' ? 14 : 24.5), reserveOf = (w, l) => [{ x0: -1e4, x1: 1e4, y0: -1e4, y1: -bandOf(l) }, { x0: -1e4, x1: 1e4, y0: bandOf(l), y1: 1e4 }];       // the two rows the motors sit in
  const platePart = plate ? plate.part : plateFor(parts, [[150, 100], [200, 150], [250, 150], [300, 200]], reserveOf) || (key === 'n20' ? 'plate-100x80' : 'plate-150x100');
  const pid = plate ? plate.id : nextId(sc, 'plate', taken); if (!plate) { taken.push(pid); actions.push({ op: 'add_part', id: pid, part: platePart }); made.push('a base plate'); }
  const sides = ['l', 'r'].filter(sd => !joined(sc, pid, `gm-${key}-${sd}-1-top`) && (!plate || plate.frames.includes(`gm-${key}-${sd}-1-top`)));
  const want = Math.min(2, c.wheelmotor.length) - s.wheelmotor.length, motors = [];
  for (let k = 0; k < Math.min(want, sides.length); k++) {
    const sd = sides[k], mid = nextId(sc, 'motor', taken); taken.push(mid); motors.push({ id: mid, sd });
    actions.push({ op: 'add_part', id: mid, part: motorPart }, { op: 'join', a: { id: pid, hole: `gm-${key}-${sd}-1-top` }, b: { id: mid, hole: 'mount-1-bottom' } });
  }
  if (motors.length) made.push(`${motors.length} gear motor${motors.length > 1 ? 's' : ''}`);
  if (c.wheelmotor.length > 2) left.push(`${c.wheelmotor.length - 2} more wheel motor${c.wheelmotor.length > 3 ? 's' : ''} (a base plate carries two)`);
  const sideOf = id => motors.find(m => m.id === id)?.sd || (s.wheelmotor.find(m => m.id === id) && (joined(sc, pid, `gm-${key}-l-1-top`) ? 'l' : 'r'));
  const bare = [...s.wheelmotor.filter(m => !joined(sc, m.id, 'shaft-left') && !joined(sc, m.id, 'shaft-right')).map(m => ({ id: m.id, sd: sideOf(m.id) })), ...motors];
  const wheelPart = s.wheel[0]?.part || (key === 'n20' ? 'wheel-43' : 'wheel-65');
  for (const m of bare) { const wid = nextId(sc, 'wheel', taken); taken.push(wid); actions.push({ op: 'add_part', id: wid, part: wheelPart }, { op: 'join', a: { id: m.id, hole: m.sd === 'r' ? 'shaft-right' : 'shaft-left' }, b: { id: wid, hole: 'bore-in' } }); }
  if (bare.length) made.push(`${bare.length} wheel${bare.length > 1 ? 's' : ''}`);
  if (!s.caster.length && (plate ? plate.frames.includes('caster-1-bottom') : true)) { const k = nextId(sc, 'caster', taken); taken.push(k); actions.push({ op: 'add_part', id: k, part: 'caster-ball' }, { op: 'join', a: { id: pid, hole: 'caster-1-bottom' }, b: { id: k, hole: 'mount-1-top' } }); made.push('a ball caster'); }
  if (c.cell.length && !s.cell.length) { const cells = key === 'n20' ? 2 : 4, h = nextId(sc, 'holder', taken); taken.push(h); actions.push({ op: 'add_part', id: h, part: `holder-${cells}aa` }, { op: 'join', a: { id: pid, hole: `hold-${cells}aa-1-bottom` }, b: { id: h, hole: 'mount-1-top' } }); made.push(`a ${cells}×AA battery holder`); }
  const host = { id: pid, part: platePart, reserve: reserveOf(plateDimsOf(platePart).w, plateDimsOf(platePart).l) };
  if (!actions.length) return { actions: [], explanation: 'Everything in the circuit that goes on a car is already on it.', made: [], left, host };
  return { actions, made, left, host, explanation: `Putting your circuit on a car: ${made.join(', ')}.${left.length ? ` Left off: ${left.join(', ')}.` : ''}` };
}
