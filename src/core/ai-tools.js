// Tools the AI can call instead of writing code by hand. The AI only picks a tool and fills in its arguments; the tool is ordinary,
// tested code, so what comes back is correct by construction and anything it cannot do is refused in plain words.
//
//   write_sketch    parts + a behaviour (blink, fade, sweep, beep, toggle) → a wired circuit and a sketch, from the hookup engine
//   read_circuit    what is on the bench right now (parts, board, pins in use)
//   compile_sketch  compile a sketch and return the compiler's errors, with a mechanical fix when one exists
//
// The protocol is plain JSON in the AI's reply, so it works with every provider and the on-device model:
//   {"tool": "write_sketch", "args": { ... }}      → the app runs it, then either shows the result or sends the error back
// Pure and DOM-free (the compiler is passed in as ctx.compile).
import { PART_DEFS } from './parts.js';
import { BOARD_SPECS } from './boards.js';
import { plan } from './hookup/plan.js';
import { recipeFor } from './hookup/recipes.js';
import { findParts } from './hookup/names.js';
import { autofixCompile } from './compile-autofix.js';

export const BEHAVIOURS = {
  blink:  { needs: ['led'], label: 'an LED that blinks', args: 'ms = time between flips (20-60000, default 500)' },
  fade:   { needs: ['led'], label: 'an LED that fades in and out (PWM pin when there is one)', args: 'none' },
  toggle: { needs: ['led', 'pushbutton'], label: 'a button that flips an LED on and off with each press', args: 'none' },
  sweep:  { needs: ['servo'], label: 'a servo that sweeps back and forth', args: 'from, to = angles 0-180 (default 0 and 180); ms = milliseconds per degree (1-200, default 15)' },
  beep:   { needs: ['buzzer'], label: 'a buzzer that beeps', args: 'ms = time between beeps (50-60000, default 1000); hz = pitch (50-5000, default 1000)' },
  follow: { needs: [], label: 'the default: each output follows its input (button → LED, knob → servo, sensor → screen)', args: 'none' },
};
const MAX_PARTS = 8;
const PASSIVE = new Set(['resistor', 'capacitor', 'breadboard', 'battery', 'diode']);          // wired by the recipes themselves, never a behaviour of their own
const num = (v, lo, hi, name) => {
  if (v === undefined || v === null) return { ok: true, v: undefined };
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) return { ok: false, error: `${name} must be a number from ${lo} to ${hi}.` };
  return { ok: true, v: Math.round(n) };
};
const fail = error => ({ ok: false, error });

/** Turn the model's part names into real part types, or say which one is unknown. */
function readPartList(parts) {
  if (!Array.isArray(parts)) return fail('"parts" must be a list such as ["led", "pushbutton"].');
  if (parts.length > MAX_PARTS) return fail(`At most ${MAX_PARTS} parts at once.`);
  const out = [];
  for (const raw of parts) {
    const name = typeof raw === 'string' ? raw : raw?.type, count = typeof raw === 'object' ? Number(raw.count) || 1 : 1;
    if (typeof name !== 'string' || !name.trim()) return fail('Each part needs a type, for example "led".');
    const type = PART_DEFS[name] ? name : findParts(name)[0]?.type;
    if (!type || !PART_DEFS[type]) return fail(`"${name}" is not a part I know. Use an id from the parts list.`);
    if (!recipeFor(type) && !BOARD_SPECS[type]) return fail(`There is no ready-made circuit for "${name}" yet, so write that sketch yourself.`);
    if (count < 1 || count > MAX_PARTS) return fail(`"${name}" count must be 1 to ${MAX_PARTS}.`);
    const seen = out.find(o => o.type === type);
    if (seen) seen.count += count; else out.push({ type, count });
  }
  return { ok: true, requests: out };
}

/** The behaviour the arguments ask for, checked against the parts. */
export function readBehaviour(b, requests) {
  if (b === undefined || b === null) return { ok: true, behaviour: null };
  if (typeof b === 'string') b = { kind: b };
  if (typeof b !== 'object' || !BEHAVIOURS[b.kind]) return fail(`"behaviour.kind" must be one of: ${Object.keys(BEHAVIOURS).join(', ')}.`);
  const def = BEHAVIOURS[b.kind];
  const have = new Set(requests.map(r => r.type));
  const missing = def.needs.filter(t => !have.has(t));
  if (missing.length) return fail(`"${b.kind}" is for ${def.label}, so "parts" must include: ${missing.join(', ')}.`);
  const extras = requests.filter(r => !def.needs.includes(r.type) && !PASSIVE.has(r.type) && recipeFor(r.type));
  if (b.kind !== 'follow' && extras.length) return fail(`"${b.kind}" is for ${def.label}. With ${extras.map(r => r.type).join(', ')} in the circuit it would be ignored, so write that sketch yourself.`);
  if (requests.some(r => def.needs.includes(r.type) && r.count !== 1)) return fail(`"${b.kind}" works with exactly one of each part. For several, write the sketch yourself.`);
  if (b.kind === 'follow') return { ok: true, behaviour: null };
  if (b.kind === 'blink') { const ms = num(b.ms, 20, 60000, 'ms'); if (!ms.ok) return ms; return { ok: true, behaviour: { kind: 'blink', ms: ms.v ?? 500, label: `${ms.v ?? 500} ms`, explicit: ms.v !== undefined } }; }
  if (b.kind === 'fade' || b.kind === 'toggle') return { ok: true, behaviour: { kind: b.kind } };
  if (b.kind === 'sweep') {
    const from = num(b.from, 0, 180, 'from'), to = num(b.to, 0, 180, 'to'), ms = num(b.ms, 1, 200, 'ms');
    for (const r of [from, to, ms]) if (!r.ok) return r;
    if ((from.v ?? 0) >= (to.v ?? 180)) return fail('"from" must be smaller than "to".');
    return { ok: true, behaviour: { kind: 'sweep', from: from.v, to: to.v, ms: ms.v } };
  }
  const ms = num(b.ms, 50, 60000, 'ms'), hz = num(b.hz, 50, 5000, 'hz');
  for (const r of [ms, hz]) if (!r.ok) return r;
  return { ok: true, behaviour: { kind: 'beep', ms: ms.v, hz: hz.v } };
}

const benchParts = circuit => {
  const seen = new Map();
  for (const p of circuit?.parts || []) if (!BOARD_SPECS[p.type] && !PASSIVE.has(p.type) && PART_DEFS[p.type] && recipeFor(p.type)) seen.set(p.type, (seen.get(p.type) || 0) + 1);
  return [...seen].map(([type, count]) => ({ type, count }));
};

/** write_sketch, synchronously (the rules tier calls it directly). */
export function writeSketch(args, ctx) {
  if (!args || typeof args !== 'object') return fail('"args" must be an object.');
  let requests;
  if (Array.isArray(args.parts) && args.parts.length) { const r = readPartList(args.parts); if (!r.ok) return r; requests = r.requests; }
  else { requests = benchParts(ctx?.circuit); if (!requests.length) return fail('"parts" is empty and the bench has none, so say which parts to use.'); }
  const b = readBehaviour(args.behaviour, requests);
  if (!b.ok) return b;
  if (args.board !== undefined && !BOARD_SPECS[args.board]) return fail(`"board" must be one of: ${Object.keys(BOARD_SPECS).slice(0, 12).join(', ')}.`);
  const res = plan(requests, ctx?.circuit || { parts: [], wires: [] }, { ...(args.board ? { board: args.board } : {}), ...(b.behaviour ? { behaviour: b.behaviour } : {}) });
  if (!res.ok || !res.code) return fail(res.explanation || 'That circuit could not be planned.');
  return { ok: true, result: { actions: res.actions, code: res.code, explanation: res.explanation, notes: res.notes, checks: res.checks, noChange: res.noChange } };
}

export const TOOLS = {
  write_sketch: {
    summary: 'Wire the parts to the board and write the complete sketch for them. Verified, instant. Use it whenever a behaviour below fits.',
    args: '{ "parts": ["led", "pushbutton"], "behaviour": { "kind": "toggle" }, "board": "arduino-uno" (optional) }',
    async run(args, ctx) { return writeSketch(args, ctx); },
  },
  read_circuit: {
    summary: 'List what is on the bench: parts (id, type), the board, and how many wires there are.',
    args: '{}',
    async run(_args, ctx) {
      const parts = (ctx?.circuit?.parts || []).map(p => ({ id: p.id, type: p.type }));
      const board = parts.find(p => BOARD_SPECS[p.type])?.type || null;
      return { ok: true, result: { board, parts, wires: (ctx?.circuit?.wires || []).length } };
    },
  },
  compile_sketch: {
    summary: 'Compile a sketch and get the compiler errors back (with a mechanical fix when there is one). Give "code" as the complete sketch.',
    args: '{ "code": "<complete sketch.ino>" }',
    async run(args, ctx) {
      const code = args?.code;
      if (typeof code !== 'string' || !code.trim()) return fail('"code" must be the complete sketch as a string.');
      if (code.length > 20000) return fail('That sketch is too long to check.');
      if (typeof ctx?.compile !== 'function') return fail('There is no compiler available right now.');
      const v = await ctx.compile(code);
      if (v?.unreachable) return fail('The compiler could not be reached, so the sketch was not checked.');
      if (v?.ok) return { ok: true, result: { compiles: true } };
      const errors = (v?.diagnostics || []).filter(d => d.severity === 'error').slice(0, 8).map(d => ({ line: d.line, message: String(d.message || '').slice(0, 200) }));
      const fix = autofixCompile(code, v?.diagnostics || []);
      return { ok: true, result: { compiles: false, errors, ...(fix ? { autofix: { code: fix.code, fixes: fix.fixes.map(f => `line ${f.line}: ${f.what}`) } } : {}) } };
    },
  },
};

/** The block added to the AI's instructions when tools are on. */
export function describeTools() {
  const kinds = Object.entries(BEHAVIOURS).map(([k, d]) => `  - ${k}: ${d.label}. Needs: ${d.needs.join(' + ') || 'any parts'}. Optional: ${d.args}.`).join('\n');
  return `Tools. For a plain behaviour you do not have to write code: call a tool and the app does the work, checked and correct. Reply with ONE fenced json block, containing only {"tool": "<name>", "args": {...}}, and nothing else.
${Object.entries(TOOLS).map(([n, t]) => `- ${n}: ${t.summary} args: ${t.args}`).join('\n')}
write_sketch behaviours:
${kinds}
Use write_sketch when the student's request is one of those behaviours on the parts it names (or the parts already on the bench). If it is anything else (custom logic, several behaviours, sensors with maths, displays), do NOT call a tool: write the sketch yourself as described below. If a tool answers with an error, fix the arguments, or write the sketch yourself.`;
}

/** {tool, args} from a reply that is a tool call, else null. Accepts a ```json fence or a bare object. */
export function parseToolCall(text) {
  const t = String(text || '');
  const cands = [];
  const fence = /```(?:json)?\s*\n?([\s\S]*?)```/gi; let m;
  while ((m = fence.exec(t))) cands.push(m[1]);
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) cands.push(t.slice(a, b + 1));
  for (const c of cands) {
    try {
      const o = JSON.parse(c.trim());
      if (o && typeof o === 'object' && typeof o.tool === 'string') return { tool: o.tool, args: o.args && typeof o.args === 'object' ? o.args : {} };
    } catch { /* not this one */ }
  }
  return null;
}

/** Run one call. Never throws: an unknown tool or bad arguments come back as {ok:false, error} for the AI to read. */
export async function runTool(call, ctx = {}) {
  const tool = TOOLS[call?.tool];
  if (!tool) return fail(`There is no tool called "${call?.tool}". Tools: ${Object.keys(TOOLS).join(', ')}.`);
  try { return await tool.run(call.args || {}, ctx); } catch (e) { return fail(`The tool failed: ${String(e?.message || e).slice(0, 160)}`); }
}

const MAX_TOOL_ROUNDS = 3;
/**
 * The reply may be a tool call. Run it; a finished sketch (write_sketch) becomes the answer, any other result goes back to the AI
 * through `again(message, {tools})` for its next reply. After MAX_TOOL_ROUNDS the AI is asked once more with tools off, to write it itself.
 *   first        the AI's first reply (with .toolCall when it called a tool)
 *   again(text, { tools })  → the AI's next reply, given the tool result as text; tools:false means "answer without tools"
 * Returns { res, steps } where steps lists what was called, for the chat to show.
 */
export async function resolveToolCalls(first, { ctx, again, onStep } = {}) {
  let res = first; const steps = [];
  for (let round = 0; res?.toolCall && round < MAX_TOOL_ROUNDS; round++) {
    const call = res.toolCall, out = await runTool(call, ctx);
    steps.push({ tool: call.tool, ok: out.ok, error: out.error });
    onStep?.(call, out);
    if (out.ok && call.tool === 'write_sketch') {
      const r = out.result;
      return { res: { ok: true, actions: r.actions, code: r.code, explanation: r.explanation, viaTool: 'write_sketch', meta: first.meta }, steps };
    }
    const note = out.ok ? `Tool result for ${call.tool}: ${JSON.stringify(out.result).slice(0, 3000)}` : `Tool error from ${call.tool}: ${out.error}`;
    const next = await again(note, { tools: true });
    if (!next?.ok) return { res: next || res, steps };
    res = next;
  }
  if (res?.toolCall) {          // still calling tools after the limit: ask for the sketch itself
    const next = await again('No more tool calls. Write the sketch yourself now, as described.', { tools: false });
    res = next?.ok ? next : { ok: false, error: 'The AI kept calling tools without finishing.' };
  }
  return { res, steps };
}
