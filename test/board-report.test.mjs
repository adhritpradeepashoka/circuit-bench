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

test('HTTP: made-up addresses are 404, real files and the pages of the site are served', async () => {
  const { createServer } = await import('../server/server.mjs');
  const { mkdtemp, writeFile } = await import('node:fs/promises'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'cb-404-'));
  await writeFile(join(dir, 'index.html'), '<title>LAB</title>'); await writeFile(join(dir, 'landing.html'), '<title>HOME</title>'); await writeFile(join(dir, 'robots.txt'), 'User-agent: *\nAllow: /\n');
  const srv = createServer({ staticDir: dir });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const get = p => fetch(`http://127.0.0.1:${srv.address().port}${p}`);
  try {
    assert.equal((await get('/')).status, 200); assert.equal((await get('/app')).status, 200);
    const robots = await get('/robots.txt'); assert.equal(robots.status, 200); assert.match(await robots.text(), /User-agent/);
    for (const p of ['/sitemap.xml', '/no-such-page', '/nested/made/up', '/x.png']) assert.equal((await get(p)).status, 404, p);
    assert.match(await (await get('/no-such-page')).text(), /That page does not exist/);
  } finally { srv.close(); }
});
