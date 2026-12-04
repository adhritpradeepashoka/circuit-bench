import test from 'node:test';
import assert from 'node:assert/strict';
import { autofixCompile } from '../src/core/compile-autofix.js';

const err = (line, message) => ({ severity: 'error', line, message, file: 'sketch.ino', col: 1 });

test('adds the missing semicolon whether GCC points at the gap or at the next token', () => {
  const src = 'void setup(){\n  pinMode(13, OUTPUT)\n  Serial.begin(9600);\n}';
  for (const line of [2, 3]) {
    const r = autofixCompile(src, [err(line, "expected ';' before 'Serial'")]);
    assert.equal(r.code, 'void setup(){\n  pinMode(13, OUTPUT);\n  Serial.begin(9600);\n}');
    assert.deepEqual(r.fixes.map(f => f.line), [2]);
  }
});

test('puts the semicolon before a trailing comment and at the end of a global', () => {
  assert.equal(autofixCompile('void f(){\n  x()  // go\n}', [err(3, "expected ';' before '}' token")]).code, 'void f(){\n  x();  // go\n}');
  assert.equal(autofixCompile('int x = 5\nvoid setup(){}', [err(2, "expected ';' before 'void'")]).code, 'int x = 5;\nvoid setup(){}');
});

test('leaves everything it cannot fix mechanically to the AI', () => {
  assert.equal(autofixCompile('void loop(){ x }', [err(1, "'x' was not declared in this scope")]), null);
  assert.equal(autofixCompile('void loop(){}', []), null);
  assert.equal(autofixCompile('void loop(){}', [{ severity: 'warning', line: 1, message: "expected ';' before 'x'" }]), null);
});
