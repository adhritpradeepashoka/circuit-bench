// "Car check": what the parts on the plate add up to, in plain words. Reads only the 3D scene (gear motors, wheels, caster, battery holder) and the
// numbers each part already carries (mass, motor rpm and stall torque, wheel size, holder cells). Rules of thumb for a hobby car, not a simulation.
// Returns null when the scene has no gear motor, else { stats, lines: [{ level: 'ok' | 'warn' | 'bad', text }] }.
const G = 9.81;
const kit = (asm, k) => asm.instances.filter(i => i.part.kit?.kind === k);
const wheelOn = (asm, m) => { for (const x of asm.matesOf(m.id)) { const o = asm.get(x.a.inst === m.id ? x.b.inst : x.a.inst); if (o?.part.kit?.kind === 'wheel') return o; } return null; };

export function roverCheck(asm) {
  const motors = kit(asm, 'gearmotor'); if (!motors.length) return null;
  const wheels = kit(asm, 'wheel'), casters = kit(asm, 'caster'), holders = kit(asm, 'holder'), lines = [], say = (level, text) => lines.push({ level, text });
  const grams = Math.round(asm.instances.reduce((g, i) => g + (i.part.mass?.grams || 0), 0) + 25), driven = motors.map(m => ({ m, w: wheelOn(asm, m) })).filter(x => x.w);   // 25 g for the board, wires and driver, which have no 3D body yet
  const stats = { grams, motors: motors.length, driven: driven.length };
  if (!driven.length) { say('warn', `${motors.length} gear motor${motors.length > 1 ? 's' : ''} and no wheel on any of them yet. Join a wheel’s bore-in to a motor’s shaft.`); return { stats, lines }; }
  if (!holders.length) say('warn', 'No battery holder yet, so the motors have no power. Add one under the plate.');
  const cells = holders[0]?.part.kit?.cells || 0, volts = cells * 1.5, g0 = driven[0].m.part.kit.motor, w0 = driven[0].w.part.kit;
  if (volts) {
    const f = Math.min(1.3, volts / g0.volts); stats.volts = volts;
    if (f < 0.75) say('warn', `${cells}×AA gives ${volts} V but these motors are made for ${g0.volts} V, so they will run at about ${Math.round(f * 100)} % speed and pull less.`);
    else if (volts > g0.volts * 1.25) say('warn', `${volts} V is more than the ${g0.volts} V these motors are made for. They will run hot and wear out sooner.`);
    stats.speed = Math.round((g0.rpm * f * Math.PI * w0.dia / 60000) * 100) / 100;                                       // m/s: rpm × wheel circumference
    say(stats.speed < 0.15 ? 'warn' : 'ok', `${grams} g in all. Top speed about ${stats.speed} m/s (${Math.round(stats.speed * 3.6 * 10) / 10} km/h) on flat ground.`);
    const force = driven.length * (g0.stallTorque * 0.0981 * Math.min(1, f)) / (w0.dia / 2000), ratio = force / (grams / 1000 * G); stats.pull = Math.round(ratio * 100) / 100;
    say(ratio >= 0.5 ? 'ok' : ratio >= 0.25 ? 'warn' : 'bad', ratio >= 0.5 ? `The motors can push about ${stats.pull}× the car’s weight when stalled: plenty to get going and climb a small slope.` : ratio >= 0.25 ? `The motors can push only about ${stats.pull}× the car’s weight when stalled. It will struggle on carpet or a slope. Lighten it or use bigger motors.` : `The motors can push only about ${stats.pull}× the car’s weight when stalled. It will barely move. Lighten it or use bigger motors.`);
  } else say('ok', `${grams} g in all.`);
  if (driven.length === 1) say('warn', 'Only one wheel is driven. The car will go round in circles; give each side its own motor to steer by speed.');
  if (driven.length >= 2 && !casters.length && wheels.length <= 2) say('warn', 'Two wheels need a third point to rest on, or the car tips forward. Add a ball caster at the back.');
  if (!lines.some(l => l.level !== 'ok')) say('ok', 'The parts add up: motors, wheels, a caster and a battery.');
  return { stats, lines };
}
