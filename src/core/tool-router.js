// Plain-language asks for one of the behaviours write_sketch knows ("a servo that sweeps slowly", "a button that toggles an led",
// "a buzzer that beeps every 2 seconds") → the same tool the AI would call, run here with no AI at all. Strict on purpose: the parts and
// the behaviour must both be named, every number must be one the tool understands, and anything else in the sentence (a condition, a
// second behaviour, a question) sends it on to the other assistants.
import { readParts } from './hookup/names.js';
import { NOT_A_REQUEST } from './hookup/intent.js';
import { writeSketch } from './ai-tools.js';

const ASK = /\b(make|build|create|want|need|add|set ?up|wire|write|give me|code|sketch|program|circuit|i'd like|how about)\b|^an? \w+ (?:that|which|with)\b|^(?:the )?(?:servo|led|buzzer|button)\b/;
const OTHER = /\b(when|whenever|if|while|until|then|after|before|unless|only|and then|also|once|twice|random\w*|morse|song|melody|tune|pattern|sequence|temperature|distance|light level|sensor|display|screen|oled|lcd|serial|print\w*)\b/;
const SECONDS = /\bevery\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)\b/;

function interval(t) {
  const m = SECONDS.exec(t); if (!m) return { ms: undefined, rest: t };
  return { ms: Math.round(Number(m[1]) * (m[2].startsWith('m') ? 1 : 1000)), rest: t.replace(m[0], ' ') };
}

/** → { ok, actions, code, explanation, notes, checks, viaTool } for a request the tool covers, else null. */
export function routeToTool(instruction, circuit = { parts: [], wires: [] }) {
  let t = String(instruction || '').toLowerCase().replace(/[!.?]+$/, '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 140 || NOT_A_REQUEST.test(t) || !ASK.test(t)) return null;
  const { requests } = readParts(t);
  const types = requests.map(r => r.type).sort().join(',');
  const hz = /\b(\d{2,4})\s*hz\b/.exec(t); if (hz) t = t.replace(hz[0], ' ');
  const { ms, rest } = interval(t);
  t = rest;
  if (OTHER.test(t) || /\d/.test(t.replace(/\b(?:from|to)\s+\d+/g, ' ').replace(/\d+\s*(?:degrees?|°)/g, ' '))) { if (!/\bfrom\s+\d+\s*(?:degrees?|°)?\s*to\s+\d+/.test(t)) return null; }
  let args = null;
  if (types === 'servo' && /\bsweep\w*|back and forth|oscillat\w+/.test(t)) {
    const range = /\bfrom\s+(\d+)\s*(?:degrees?|°)?\s*to\s+(\d+)/.exec(t);
    const speed = /\b(slow\w*|gentl\w+)\b/.test(t) ? 40 : /\b(fast|quick\w*|rapid\w*)\b/.test(t) ? 4 : undefined;
    args = { parts: ['servo'], behaviour: { kind: 'sweep', ...(range ? { from: +range[1], to: +range[2] } : {}), ...(speed ? { ms: speed } : {}) } };
  } else if (types === 'buzzer' && /\b(beep\w*|buzz\w*)\b/.test(t)) {
    args = { parts: ['buzzer'], behaviour: { kind: 'beep', ...(ms ? { ms } : {}), ...(hz ? { hz: +hz[1] } : {}) } };
  } else if (types === 'led,pushbutton' && /\btoggl\w+|\bflips?\b|\bswitch\w* (?:it )?on and off\b|\beach press\b|\bevery press\b/.test(t)) {
    args = { parts: ['led', 'pushbutton'], behaviour: { kind: 'toggle' } };
  } else if (types === 'led' && /\bfad(?:e|es|ing)\b|\bbreath\w+|\bpuls(?:e|es|ing)\b/.test(t)) {
    args = { parts: ['led'], behaviour: { kind: 'fade' } };
  } else if (types === 'led' && /\bblink\w*|\bflash\w*/.test(t)) {
    args = { parts: ['led'], behaviour: { kind: 'blink', ...(ms ? { ms } : {}) } };
  }
  if (!args) return null;
  const r = writeSketch(args, { circuit });
  if (!r.ok) return null;
  return { ok: true, ...r.result, viaTool: 'write_sketch' };
}
