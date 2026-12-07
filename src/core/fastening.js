// How a part is held on the robot, and whether that will really hold. A join in the 3D view says WHERE a part is fastened (which holes); this says WITH WHAT
// (screws, a strap, a zip tie, tape, glue, nothing) and gives a plain verdict from how heavy the part is and what it does, so a student learns that a
// motor needs screws and a battery needs a strap. Pure and DOM-free. The verdicts are rules of thumb for a hobby robot, not a strength calculation.
export const FASTENERS = [
  { id: 'screw', label: 'Screws', screw: true },
  { id: 'standoff', label: 'Standoffs and screws', screw: true },
  { id: 'press', label: 'Press fit on a shaft' },
  { id: 'velcro', label: 'Velcro strap' },
  { id: 'zip', label: 'Zip tie' },
  { id: 'tape', label: 'Double-sided foam tape' },
  { id: 'glue', label: 'Hot glue' },
  { id: 'rest', label: 'Nothing (just resting)' },
];
export const FASTENER = Object.fromEntries(FASTENERS.map(f => [f.id, f]));
export const isScrew = id => !!FASTENER[id]?.screw;

/** What a mate is fastened with unless the student chose something else. */
export const defaultFastener = ({ shaft = false } = {}) => (shaft ? 'press' : 'screw');

const ROLE = { motor: 'motor', battery: 'battery', board: 'electronics', fcwing: 'electronics', rx: 'electronics', camera: 'camera', prop: 'prop', standoff: 'frame part', frame: 'frame part', edf: 'motor', antenna: 'light part', gearmotor: 'motor', controller: 'electronics', driver: 'electronics', breadboard: 'light part', holder: 'battery', wheel: 'prop', caster: 'frame part', plate: 'frame part' };
/** Part kind (the drone part kind, or a kit kind such as 'servo') → the role the verdict talks about. */
export const roleOf = kind => ROLE[kind] || (kind === 'servo' ? 'motor' : 'part');

const G = g => `${Math.round(g)} g`;
/**
 * { level: 'ok' | 'warn' | 'bad', text } for one part held one way.
 * `shaft` = the join is a prop on a motor shaft. `grams` = the part's weight.
 */
export function fastenVerdict({ fastener = 'screw', role = 'part', grams = 10, shaft = false }) {
  const f = FASTENER[fastener]; if (!f) return { level: 'warn', text: 'Pick how this part is held.' };
  const heavy = grams > 60, mid = grams > 25;
  if (shaft) return fastener === 'press' ? { level: 'ok', text: 'A wheel or prop sits on its motor shaft with a press fit. That is how it is done.' } : { level: 'bad', text: `A wheel or prop on a motor shaft is a press fit (with a nut or a set screw). ${f.label} will not hold it.` };
  if (fastener === 'press') return { level: 'bad', text: 'A press fit only works on a shaft. Pick screws, a strap or tape for this part.' };
  if (fastener === 'rest') return role === 'frame part' ? { level: 'warn', text: 'It is just resting. Fine on the bench, but it will shift as soon as the robot moves.' } : { level: 'bad', text: `Nothing holds it: a ${G(grams)} part just resting will slide off the first time the robot moves or tips.` };
  if (f.screw) return role === 'battery' ? { level: 'warn', text: 'A LiPo pack is not drilled or screwed: use a strap so the cells are never pierced.' } : { level: 'ok', text: `${f.label}: the strongest way, and the right one for a ${role}.` };
  if (fastener === 'velcro') {
    if (role === 'battery') return { level: 'ok', text: 'A strap round the pack is the usual way to hold a battery, and it comes off for charging.' };
    if (role === 'motor') return { level: 'bad', text: `A motor shakes at high speed: velcro will not hold a ${G(grams)} motor. Screw it down.` };
    return heavy ? { level: 'bad', text: `Velcro peels under ${G(grams)}. Screw it down or use a strap.` } : { level: 'warn', text: 'Fine on the bench, but velcro can peel in a crash.' };
  }
  if (fastener === 'zip') {
    if (role === 'motor') return { level: 'bad', text: `A zip tie cannot stop a motor twisting. Screw the motor down.` };
    if (role === 'battery') return { level: 'warn', text: 'A zip tie holds a pack but it cuts the wrap and is slow to undo. A velcro strap is better.' };
    return heavy ? { level: 'warn', text: `A zip tie will hold ${G(grams)} if it is pulled tight round something, but it can slide.` } : { level: 'ok', text: 'A zip tie is enough for a light part.' };
  }
  if (fastener === 'tape') {
    if (role === 'motor') return { level: 'bad', text: 'Tape cannot hold a motor against its own vibration. Screw it down.' };
    if (grams <= 10) return { level: 'ok', text: `Foam tape is fine for a light part like this (${G(grams)}).` };
    return mid ? { level: 'bad', text: `Foam tape lets go of ${G(grams)} once it vibrates or gets warm. Use screws or a strap.` } : { level: 'warn', text: `Foam tape holds ${G(grams)} for a while, but it peels when it vibrates or warms up.` };
  }
  if (fastener === 'glue') {
    if (role === 'motor' || heavy) return { level: 'bad', text: `Hot glue lets go of a ${G(grams)} ${role === 'motor' ? 'motor' : 'part'} under vibration, and you cannot take it apart again.` };
    return { level: 'warn', text: 'Hot glue holds a light part, but you cannot take it apart again.' };
  }
  return { level: 'warn', text: '' };
}

/** What a mate (a joint between two parts) is fastened with. */
export function fastenerOfMate(asm, m) {
  const A = asm.get(m.a.inst), B = asm.get(m.b.inst); const fa = A?.part.frames.find(f => f.id === m.a.frame), fb = B?.part.frames.find(f => f.id === m.b.frame);
  const shaft = fa?.kind === 'shaft' || fb?.kind === 'shaft';
  return { id: m.fasten || defaultFastener({ shaft }), shaft };
}

/**
 * What one part is fastened with, for the selected-part card: the choice, its verdict, and the mates it applies to.
 * A part joined to several neighbours takes the joins to the one it has the most screws with (its mount); returns null if it is joined to nothing.
 */
export function fasteningOf(asm, instId) {
  const me = asm.get(instId), mates = asm.matesOf(instId); if (!me || !mates.length) return null;
  const by = new Map(); for (const m of mates) { const o = m.a.inst === instId ? m.b.inst : m.a.inst; by.set(o, [...(by.get(o) || []), m]); }
  const [other, ms] = [...by].sort((x, y) => y[1].length - x[1].length)[0], first = fastenerOfMate(asm, ms[0]);
  const kind = me.part.drone?.kind || me.part.kit?.kind, grams = me.part.mass?.grams || 10;
  if (kind === 'frame' || kind === 'plate') return null;                                                    // the frame is the base everything else is fastened TO, so it has no fastening of its own to judge
  const v = fastenVerdict({ fastener: first.id, role: roleOf(kind), grams, shaft: first.shaft });
  return { fastener: first.id, label: FASTENER[first.id]?.label || first.id, shaft: first.shaft, with: other, mates: ms, ...v, choices: first.shaft ? FASTENERS.filter(f => ['press', 'rest'].includes(f.id)) : FASTENERS.filter(f => f.id !== 'press') };
}

/** Every part in the scene whose fastening will not hold: [{ inst, name, fastener, text }], worst first. */
export function fasteningProblems(asm) {
  const out = [], seen = new Set();
  for (const i of asm.instances) {
    const f = fasteningOf(asm, i.id); if (!f || f.level === 'ok') continue; if (seen.has(i.id)) continue; seen.add(i.id);
    out.push({ inst: i.id, name: i.part.name, fastener: f.fastener, level: f.level, text: f.text });
  }
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'bad' ? -1 : 1));
}
