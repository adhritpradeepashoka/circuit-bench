// "The buzzer shouldn't keep buzzing. It should only buzz when the MPU tilts." / "the servo keeps moving, it should only turn when something is
// closer than 20 cm, and the led should light up too": a request that changes WHEN something happens, said in one or several sentences.
// The sentences are read as one request: which parts the person means (a pronoun like "it" is the part already on the bench), and the single
// condition they want (tilt, motion, dark, distance, temperature, a press), with the number they gave. The planner then wires the sensor's
// yes/no into every actuator and rewrites the sketch around it. Anything this cannot honour exactly returns null, so the request goes on to
// a real AI: a sketch that quietly ignores the condition is worse than no answer. Pure and DOM-free.
import { readParts } from './names.js';
import { plan } from './plan.js';
import { recipeFor, ACTUATOR, SINK } from './recipes.js';
import { PART_DEFS } from '../parts.js';
import { BOARD_SPECS } from '../boards.js';

// words that say "not all the time / only sometimes": the request is about WHEN, not about adding something
const RESTRICT = /\bonly\b[^.]{0,60}\b(?:when|if|while|whenever)\b|\b(?:should(?:n'?t| not)|must(?:n'?t| not)|stop|keeps?|keep|stays?|always|constantly|continuously|all the time|non-?stop|forever)\b[^.]{0,80}\b(?:when|if|while|whenever)\b|\b(?:shouldn'?t|should not|stop|keeps?|stays?)\b.{0,40}\b(?:all the time|constantly|always|continuously|non-?stop|forever|on|buzzing|beeping|blinking|moving|running|spinning|sweeping|ringing)\b/;
const NUM = '(\\d+(?:\\.\\d+)?)';
const CM = (re, t) => { const m = re.exec(t); if (!m) return null; const v = Number(m[1]), u = m[2]; return /^(?:mm|millimet)/.test(u) ? v / 10 : /^(?:m|met)/.test(u) ? v * 100 : /^in/.test(u) ? v * 2.54 : v; };
const DIST_UNIT = '(cm|centimet(?:er|re)s?|mm|millimet(?:er|re)s?|m|met(?:er|re)s?|inch(?:es)?|in)\\b';

/** The one condition the sentences ask for: { kind, value } (value = the number they gave, in cm / degrees, or null), null when there is none, 'many' when there are several. */
export function readCondition(raw) {
  const t = ` ${String(raw || '').toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ')} `;
  if (t.length > 500 || !RESTRICT.test(t)) return null;
  const found = [];
  const tilt = /\b(?:tilt(?:s|ed|ing)?|lean(?:s|ed|ing)?|tip(?:s|ped)? over)\b/.test(t);
  if (tilt) { const m = new RegExp(`${NUM}\\s*(?:°|deg(?:rees?)?)`).exec(t); found.push({ kind: 'tilt', value: m ? Number(m[1]) : null }); }
  if (/\b(?:motion|someone (?:moves|walks|enters|is (?:there|near))|somebody|intruders?|pir)\b/.test(t)) found.push({ kind: 'motion', value: null });
  if (/\b(?:dark|darkness|night ?time)\b/.test(t)) found.push({ kind: 'dark', value: null });
  if (/\b(?:(?:it|room|light) (?:is |gets |becomes )?bright(?:er)?|daylight|sunlight|in the light)\b/.test(t)) found.push({ kind: 'bright', value: null });
  const nearNum = CM(new RegExp(`\\b(?:closer|nearer|within|less|under|below|inside|nearer|shorter)\\b[^.]{0,25}?${NUM}\\s*${DIST_UNIT}`), t);
  const farNum = CM(new RegExp(`\\b(?:farther|further|beyond|more|over|above|longer)\\b[^.]{0,25}?${NUM}\\s*${DIST_UNIT}`), t);
  if (nearNum != null) found.push({ kind: 'near', value: nearNum });
  else if (farNum != null) found.push({ kind: 'far', value: farNum });
  else if (/\b(?:too close|something (?:is |gets |comes )?(?:close|near|closer)|(?:comes?|gets?) (?:close|near|closer)|approach\w*|obstacle|hand (?:is )?(?:near|over))\b/.test(t)) found.push({ kind: 'near', value: null });
  if (!tilt) {
    const deg = new RegExp(`${NUM}\\s*(?:°\\s*c?|degrees?(?: c(?:elsius)?)?)`).exec(t);
    if (/\b(?:hot|hotter|too hot|warm|warmer|overheat\w*|temperature (?:is )?(?:high|rises?|over|above))\b/.test(t) || (deg && /\b(?:above|over|more than|higher|hotter)\b/.test(t))) found.push({ kind: 'hot', value: deg ? Number(deg[1]) : null });
    else if (/\b(?:cold|colder|freez\w*|too cold|cool)\b/.test(t) || (deg && /\b(?:below|under|less than|lower|colder)\b/.test(t))) found.push({ kind: 'cold', value: deg ? Number(deg[1]) : null });
  }
  if (/\b(?:(?:button|switch)(?: is)? (?:pressed|held|clicked|on)|(?:i |you )?press(?:es|ed|ing)? (?:the |a )?(?:button|switch))\b/.test(t)) found.push({ kind: 'pressed', value: null });
  const kinds = [...new Set(found.map(f => f.kind))];
  if (!kinds.length) return null;
  return kinds.length > 1 ? 'many' : found.find(f => f.value != null) || found[0];
}

// the sensor that notices each kind of condition, best first
const SENSOR_FOR = { tilt: ['mpu6050', 'tilt-switch'], motion: ['pir-sensor'], dark: ['ldr-module'], bright: ['ldr-module'], near: ['hc-sr04'], far: ['hc-sr04'], hot: ['dht', 'ntc-sensor'], cold: ['dht', 'ntc-sensor'], pressed: ['pushbutton'] };
const WORD_FOR = { tilt: 'the sensor is tilted', motion: 'it sees motion', dark: 'it is dark', bright: 'it is bright', near: 'something is close', far: 'something is far', hot: 'it is hot', cold: 'it is cold', pressed: 'the button is pressed' };
const isActuator = t => recipeFor(t)?.phase === ACTUATOR;

/** → undefined when the sentences are not a "only when …" request at all; null when they are but this cannot honour them exactly; else { actions, code, explanation }. */
export function behaviourEdit(instruction, circuit = { parts: [], wires: [] }, opts = {}) {
  const when = readCondition(instruction);
  if (!when) return undefined;
  if (when === 'many') return null;
  const t = String(instruction || '').toLowerCase();
  const named = readParts(t).requests.filter(r => PART_DEFS[r.type] && !BOARD_SPECS[r.type] && r.type !== 'breadboard');
  const benchTypes = [...new Set((circuit.parts || []).map(p => p.type).filter(x => PART_DEFS[x] && !BOARD_SPECS[x] && x !== 'breadboard' && recipeFor(x)))];
  let actuators = named.filter(r => isActuator(r.type)).map(r => r.type);
  if (!actuators.length && /\b(it|them|that|this)\b/.test(t)) actuators = benchTypes.filter(isActuator);          // "it should only buzz when…": the part already on the bench
  if (!actuators.length) return null;
  const wanted = SENSOR_FOR[when.kind];
  const sensor = benchTypes.find(x => wanted.includes(x)) || named.find(r => wanted.includes(r.type))?.type || wanted[0];          // the sensor already on the bench first: "tilt" alone is not a tilt switch
  const others = named.filter(r => recipeFor(r.type)?.phase === SINK);          // "show the tilt on the OLED" comes along
  const requests = [{ type: sensor, count: 1 }, ...others.map(r => ({ ...r, count: 1 })), ...[...new Set(actuators)].map(type => ({ type, count: 1 }))];
  const res = plan(requests, circuit, { when });
  if (!res.ok || !res.code || !res.conditionUsed) return null;          // the sketch would ignore what they asked for: leave it to a real AI
  const extra = opts.sketchIsCustom ? ['The sketch in the editor will be replaced by this one — undo brings it back.'] : [];
  const said = `It reacts only while ${WORD_FOR[when.kind]}${when.value != null ? ` (${when.kind === 'tilt' ? `more than ${when.value}°` : when.kind === 'near' ? `closer than ${when.value} cm` : when.kind === 'far' ? `farther than ${when.value} cm` : `${when.kind === 'cold' ? 'below' : 'above'} ${when.value}°C`})` : ''}, and is off otherwise.`;
  const already = /only while/.test(res.explanation) && when.value == null;          // the buzzer's own line already says it
  return { actions: res.actions, code: res.code, explanation: [res.explanation, already ? '' : said, ...extra].filter(Boolean).join(' ') };
}
