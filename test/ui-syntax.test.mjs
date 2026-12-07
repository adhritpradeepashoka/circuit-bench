// The UI modules need a browser to run, so nothing else in the suite would notice if one of them stopped parsing (a comment that swallowed the rest of a line, a missing bracket).
// This parses every one of them. It cannot catch a variable used before it is made; the live check in the browser does that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../src/ui/', import.meta.url));
test('every UI module parses', () => {
  const bad = [];
  for (const f of readdirSync(dir).filter(f => f.endsWith('.js'))) { const r = spawnSync(process.execPath, ['--check', dir + f], { encoding: 'utf8' }); if (r.status !== 0) bad.push(`${f}: ${r.stderr.split('\n').find(l => /Error/.test(l)) || 'does not parse'}`); }
  assert.deepEqual(bad, []);
});
