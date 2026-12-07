// Every board and module in a circuit (an Arduino, a motor driver, a distance sensor, a screen, a breadboard …) can have a 3D body, whatever kind of project it is.
// A body is not stored: like every kit part it is an id that says all there is to know about it, `mod-<circuit part type>-<L>x<W>x<H>-p<pitch>`,
// so the same circuit part always gives the same body and a saved scene can rebuild it. The footprint comes from the circuit part (its drawing is about
// 3.95 px per mm), the height from what kind of part it is, and the four mounting holes sit on the hole grid of the plate it is screwed to (`pitch`).
// Pure and DOM-free. Parts too small to be screwed down (an LED, a resistor, a switch) and parts that already have a body of their own (motors, servos, batteries,
// drone parts) get none here.
import { PART_DEFS } from './parts.js';

export const PX_PER_MM = 3.95;
/** Circuit part types that are something else in 3D (they have their own 3D part, or only ever sit on a breadboard). */
const NOT_A_MODULE = /^(dc-motor|battery|servo|stepper|drone-|bmotor-|plane-|wire|led|rgb-led|resistor|capacitor|diode|pushbutton|slide-switch|potentiometer|slide-pot|buzzer|seven-segment)/;
const NOT_CATEGORY = new Set(['Basic', 'Input', 'Drone', 'Wires', 'Instruments']);
const HEIGHT = { Boards: 11, Displays: 7, Sensors: 9, Prototyping: 8.5, Motors: 14, Power: 12, Controllers: 10 };
const bare = type => String(type || '').replace(/^custom-/, '');
const r1 = v => Math.round(v * 2) / 2;

/** What the 3D body of a circuit part type looks like, or null when it gets none. `def` is the circuit part's definition ({ name, category, w, h }); by default it is looked up. */
export function moduleSpec(type, def = PART_DEFS[type] || PART_DEFS[bare(type)]) {
  const t = bare(type); if (!def || NOT_A_MODULE.test(t) || NOT_CATEGORY.has(def.category)) return null;
  const L = r1(Number(def.w) / PX_PER_MM), W = r1(Number(def.h) / PX_PER_MM);
  if (!(L > 0 && W > 0) || L * W < 150 || L > 200 || W > 200) return null;
  const look = t === 'breadboard' ? 'breadboard' : t === 'l298n' ? 'driver' : def.category === 'Boards' || def.category === 'Controllers' ? 'board' : def.category === 'Displays' ? 'display' : 'module';
  const H = t === 'l298n' ? 24 : HEIGHT[def.category] || 9;
  return { type, key: t, name: def.name || t, category: def.category || 'Parts', look, L, W, H };
}
export const hasModule = type => !!moduleSpec(type);

/** The body part id for a circuit part, made to be screwed to a plate whose holes are `pitch` mm apart. */
export const moduleId = (spec, pitch) => `mod-${spec.type}-${Math.round(spec.L)}x${Math.round(spec.W)}x${Math.round(spec.H)}-p${pitch}`;
/** A body part id → { type, L, W, H, pitch }, or null. */
export function parseModuleId(id) {
  const m = /^mod-(.+)-(\d+)x(\d+)x(\d+)-p(\d+)$/.exec(String(id || '')); if (!m) return null;
  const [L, W, H, pitch] = [m[2], m[3], m[4], m[5]].map(Number); return L > 0 && W > 0 && H > 0 && pitch >= 5 && pitch <= 40 ? { type: m[1], L, W, H, pitch } : null;
}
/** The four mounting holes of a body, from its centre: one hole spacing apart in whole grid steps, so they land on four holes of the plate. Order: (−,−) (+,−) (−,+) (+,+). */
export function moduleHoles(L, W, pitch) {
  const nx = Math.max(1, Math.floor((L - 2) / pitch)), ny = Math.max(1, Math.floor((W - 2) / pitch)), hx = nx * pitch / 2, hy = ny * pitch / 2;
  return { nx, ny, holes: [[-hx, -hy], [hx, -hy], [-hx, hy], [hx, hy]] };
}

/** The hole grid of a base plate `w` × `l` mm: the spacing, and the number of steps each way (holes are 0..n). The plate part and the planner both use this, so they agree. */
export function plateGrid(w, l) {
  let pitch = 10; while ((Math.floor((w - 12) / pitch) + 1) * (Math.floor((l - 12) / pitch) + 1) > 90) pitch += 5;
  return { pitch, nx: Math.floor((w - 12) / pitch), ny: Math.floor((l - 12) / pitch) };
}
