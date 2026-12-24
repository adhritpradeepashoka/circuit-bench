import test from 'node:test';
import assert from 'node:assert/strict';
import { runTool, parseToolCall, describeTools, resolveToolCalls, readBehaviour } from '../src/core/ai-tools.js';
import { parseReply, buildPrompt } from '../src/core/ai-prompt.js';
import { routeToTool } from '../src/core/tool-router.js';
import { recipeEdit } from '../src/core/recipes.js';

const EMPTY = { parts: [], wires: [] };
const write = async (args, circuit = EMPTY) => runTool({ tool: 'write_sketch', args }, { circuit });

test('write_sketch writes each behaviour with the numbers it was given', async () => {
  const blink = await write({ parts: ['led'], behaviour: { kind: 'blink', ms: 250 } });
  assert.ok(blink.ok); assert.match(blink.result.code, /delay\(250\)/);
  const fade = await write({ parts: ['led'], behaviour: 'fade' });
  assert.match(fade.result.code, /analogWrite\((3|5|6|9|10|11), level\)/);
  const sweep = await write({ parts: ['servo'], behaviour: { kind: 'sweep', from: 30, to: 150, ms: 30 } });
  assert.match(sweep.result.code, /angle = 30/); assert.match(sweep.result.code, /angle >= 150/); assert.match(sweep.result.code, /delay\(30\)/);
  const beep = await write({ parts: ['buzzer'], behaviour: { kind: 'beep', ms: 2000, hz: 880 } });
  assert.match(beep.result.code, /tone\(\d+, 880, \d+\)/); assert.match(beep.result.code, /delay\(2000\)/);
  const toggle = await write({ parts: ['led', 'pushbutton'], behaviour: 'toggle' });
  assert.match(toggle.result.code, /ledOn1 = !ledOn1/); assert.match(toggle.result.code, /wasDown1 = pressed1/);
  assert.ok(toggle.result.actions.some(a => a.op === 'add_wire'), 'the parts are wired, not just coded');
});

test('write_sketch refuses what it cannot do, in words the AI can act on', async () => {
  for (const [args, re] of [
    [{ parts: ['led', 'servo'], behaviour: 'fade' }, /servo/],
    [{ parts: ['led'], behaviour: 'sweep' }, /must include: servo/],
    [{ parts: ['flux capacitor'] }, /not a part I know/],
    [{ parts: ['led'], behaviour: { kind: 'blink', ms: 5 } }, /20 to 60000/],
    [{ parts: ['servo'], behaviour: { kind: 'sweep', from: 120, to: 60 } }, /smaller/],
    [{ parts: ['led'], behaviour: 'dance' }, /must be one of/],
    [{ parts: [] }, /bench has none/],
    [{ parts: ['led', 'led', 'led'], behaviour: 'blink' }, /exactly one/],
  ]) { const r = await write(args); assert.equal(r.ok, false, JSON.stringify(args)); assert.match(r.error, re, JSON.stringify(args)); }
  const bad = await runTool({ tool: 'rm_rf', args: {} });
  assert.equal(bad.ok, false); assert.match(bad.error, /no tool called/);
});

test('with no parts named, write_sketch uses the parts already on the bench', async () => {
  const r0 = await write({ parts: ['led'] });
  const bench = { parts: [...r0.result.actions.filter(a => a.op === 'add_part').map(a => ({ id: a.id, type: a.type, x: 0, y: 0 }))], wires: [] };
  const r = await write({ behaviour: { kind: 'blink', ms: 100 } }, bench);
  assert.ok(r.ok); assert.match(r.result.code, /delay\(100\)/);
});

test('read_circuit and compile_sketch', async () => {
  const bench = { parts: [{ id: 'uno1', type: 'arduino-uno' }, { id: 'led1', type: 'led' }], wires: [] };
  const c = await runTool({ tool: 'read_circuit', args: {} }, { circuit: bench });
  assert.deepEqual(c.result, { board: 'arduino-uno', parts: bench.parts, wires: 0 });
  const ok = await runTool({ tool: 'compile_sketch', args: { code: 'void setup(){}\nvoid loop(){}' } }, { compile: async () => ({ ok: true }) });
  assert.deepEqual(ok.result, { compiles: true });
  const code = 'void setup() {\n  pinmode(13, OUTPUT)\n}\nvoid loop() {}\n';
  const bad = await runTool({ tool: 'compile_sketch', args: { code } }, { compile: async () => ({ ok: false, diagnostics: [{ severity: 'error', line: 2, message: "'pinmode' was not declared in this scope" }] }) });
  assert.equal(bad.result.compiles, false); assert.equal(bad.result.errors[0].line, 2);
  assert.ok(bad.result.autofix?.code.includes('pinMode'), 'a mechanical fix comes back with the errors');
  assert.equal((await runTool({ tool: 'compile_sketch', args: {} }, {})).ok, false);
  assert.equal((await runTool({ tool: 'compile_sketch', args: { code } }, { compile: async () => ({ unreachable: true }) })).ok, false);
});

test('a tool call is read from a json fence or a bare object, and a normal reply is not mistaken for one', () => {
  assert.deepEqual(parseToolCall('Sure!\n```json\n{"tool":"write_sketch","args":{"parts":["led"]}}\n```'), { tool: 'write_sketch', args: { parts: ['led'] } });
  assert.deepEqual(parseToolCall('{"tool":"read_circuit"}'), { tool: 'read_circuit', args: {} });
  assert.equal(parseToolCall('```json\n{"actions":[],"explanation":"hi"}\n```'), null);
  assert.equal(parseReply('```json\n{"tool":"write_sketch","args":{"parts":["led"]}}\n```').toolCall.tool, 'write_sketch');
  const withCode = parseReply('```json\n{"actions":[],"explanation":"done"}\n```\n```cpp\nvoid setup(){}\nvoid loop(){}\n```');
  assert.equal(withCode.toolCall, undefined); assert.match(withCode.code, /void setup/);
});

test('the tools block is only in the prompt when tools are on', () => {
  const base = { instruction: 'make it fade', circuit: EMPTY, code: '', compact: true };
  assert.match(buildPrompt({ ...base, tools: true }), /write_sketch behaviours:/);
  assert.doesNotMatch(buildPrompt(base), /write_sketch/);
  assert.match(describeTools(), /sweep/);
});

test('resolveToolCalls: a good call becomes the answer; a bad one goes back to the AI with the error', async () => {
  const notes = [];
  const first = { ok: true, toolCall: { tool: 'write_sketch', args: { parts: ['led', 'servo'], behaviour: 'fade' } }, meta: { provider: 'x' } };
  const again = async (note, { tools }) => { notes.push({ note, tools }); return { ok: true, toolCall: { tool: 'write_sketch', args: { parts: ['led'], behaviour: 'fade' } } }; };
  const { res, steps } = await resolveToolCalls(first, { ctx: { circuit: EMPTY }, again });
  assert.equal(res.viaTool, 'write_sketch'); assert.match(res.code, /analogWrite/);
  assert.equal(notes.length, 1); assert.match(notes[0].note, /^Tool error from write_sketch:/);
  assert.deepEqual(steps.map(s => s.ok), [false, true]);
});

test('resolveToolCalls: a model stuck on a bad call is asked once to write the sketch itself', async () => {
  const stuck = { ok: true, toolCall: { tool: 'write_sketch', args: { parts: ['nope'] } } };
  const asked = [];
  const again = async (note, { tools }) => { asked.push(tools); return tools ? stuck : { ok: true, actions: [], code: 'void setup(){}\nvoid loop(){}', explanation: 'By hand.' }; };
  const { res } = await resolveToolCalls(stuck, { ctx: { circuit: EMPTY }, again });
  assert.equal(res.explanation, 'By hand.'); assert.deepEqual(asked, [true, true, true, false]);
});

test('resolveToolCalls: a reply that is not a tool call passes straight through', async () => {
  const plain = { ok: true, code: 'x', actions: [], explanation: 'y' };
  const { res, steps } = await resolveToolCalls(plain, { ctx: {}, again: async () => { throw new Error('no'); } });
  assert.equal(res, plain); assert.equal(steps.length, 0);
});

test('plain words for a behaviour the tool covers are answered with no AI at all', () => {
  const code = q => recipeEdit(q, EMPTY, {})?.code || null;
  assert.match(code('a servo that sweeps slowly'), /40 ms per degree/);
  assert.match(code('make a servo sweep from 30 to 150 degrees'), /sweeps 30° – 150°/);
  assert.match(code('a button that toggles an led'), /ledOn1 = !ledOn1/);
  assert.match(code('a buzzer that beeps every 2 seconds'), /delay\(2000\)/);
  assert.match(code('make a buzzer beep at 880 hz'), /tone\(\d+, 880/);
  assert.match(code('an led that fades'), /analogWrite/);
  assert.match(code('make an led blink every 250 ms'), /delay\(250\)/);
});

test('anything else around the behaviour is left to a real AI, never quietly turned into something else', () => {
  for (const q of ['a servo that sweeps when the button is pressed', 'a servo that sweeps 3 times', 'why does the servo sweep', 'a buzzer that plays a song', 'a buzzer that beeps and an led that fades']) {
    assert.equal(routeToTool(q, EMPTY), null, q);
    assert.equal(recipeEdit(q, EMPTY, {}), null, q);
  }
});

test('readBehaviour checks the numbers and the parts together', () => {
  assert.equal(readBehaviour({ kind: 'beep', hz: 99999 }, [{ type: 'buzzer', count: 1 }]).ok, false);
  assert.deepEqual(readBehaviour({ kind: 'follow' }, [{ type: 'led', count: 1 }]), { ok: true, behaviour: null });
});
