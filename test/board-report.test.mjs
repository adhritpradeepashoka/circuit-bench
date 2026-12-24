import test from 'node:test';
import assert from 'node:assert/strict';
import { compileSketch } from '../src/sim/compile-client.js';

const live = fn => { const keep = globalThis.location; globalThis.location = { hostname: 'circuitbench.run.place', protocol: 'https:' }; return Promise.resolve(fn()).finally(() => { globalThis.location = keep; }); };
const reply = (status, body) => async () => ({ status, json: async () => { if (!body) throw new Error('not json'); return body; } });
const sketch = 'void setup(){}\nvoid loop(){}\n';

test('on the live site a failed compile service says what to do, not "npm run server"', () => live(async () => {
  for (const status of [502, 503]) {
    const r = await compileSketch(sketch, { endpoint: '/api/compile', prebuilt: {}, fetchImpl: reply(status) });
    assert.equal(r.unreachable, true); assert.match(r.output, new RegExp(`HTTP ${status}`)); assert.match(r.output, /restarting or busy/); assert.doesNotMatch(r.output, /npm run server|arduino-cli/);
  }
  const rate = await compileSketch(sketch, { endpoint: '/api/compile', prebuilt: {}, fetchImpl: reply(429) });
  assert.match(rate.output, /Too many compiles/); assert.match(rate.output, /about a minute/);
}));

test('run locally the developer help is still there', async () => {
  const keep = globalThis.location; globalThis.location = { hostname: 'localhost', protocol: 'http:' };
  try { const r = await compileSketch(sketch, { endpoint: '/api/compile', prebuilt: {}, fetchImpl: reply(502) }); assert.match(r.output, /arduino-cli core install/); } finally { globalThis.location = keep; }
});

test('a Wi-Fi sketch that cannot build says that Wi-Fi is not simulated', async () => {
  for (const out of ["sketch.ino:3:1: error: 'WiFi' was not declared in this scope", 'fatal error: WiFiS3.h: No such file or directory']) {
    const r = await compileSketch(sketch, { endpoint: '/api/compile', prebuilt: {}, fetchImpl: reply(200, { ok: false, output: out, diagnostics: [] }) });
    assert.match(r.output, /Wi-Fi and networking are not simulated/, out);
  }
  const other = await compileSketch(sketch, { endpoint: '/api/compile', prebuilt: {}, fetchImpl: reply(200, { ok: false, output: "error: 'foo' was not declared", diagnostics: [] }) });
  assert.doesNotMatch(other.output, /Wi-Fi/);
});
