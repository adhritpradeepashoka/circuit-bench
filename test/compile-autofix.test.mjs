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

test('fixes a wrongly capitalised or misspelt Arduino word, and one of the sketch\'s own names', () => {
  const src = 'int ledPin = 13;\nvoid setup(){\n  pinmode(ledPin, OUTPUT);\n}\nvoid loop(){\n  digitalWrite(ledpin, HIGH);\n  delay(500);\n}';
  const r = autofixCompile(src, [err(3, "'pinmode' was not declared in this scope"), err(6, "'ledpin' was not declared in this scope")]);
  assert.match(r.code, /pinMode\(ledPin, OUTPUT\)/);
  assert.match(r.code, /digitalWrite\(ledPin, HIGH\)/);
  assert.deepEqual(r.fixes.map(f => f.what), ['pinmode → pinMode', 'ledpin → ledPin']);
  assert.equal(autofixCompile('void loop(){ qzxv(); }', [err(1, "'qzxv' was not declared in this scope")]), null, 'no close match: left to the AI');
});

test('adds the #include for a library the sketch uses, after the leading comment', () => {
  const r = autofixCompile('// sweep\nServo s;\nvoid setup(){ s.attach(9); }', [err(2, "'Servo' does not name a type")]);
  assert.equal(r.code.split('\n')[1], '#include <Servo.h>');
  assert.equal(autofixCompile('#include <Servo.h>\nServo s;', [err(2, "'Servo' does not name a type")]), null, 'already included: not the cause');
});

test('replaces curly quotes pasted from a web page, and closes a missing final brace', () => {
  const r = autofixCompile('void setup(){ Serial.println(\u201Chi\u201D); }\nvoid loop(){\n  delay(1);', [err(1, "stray '\\342' in program"), err(3, "expected '}' at end of input")]);
  assert.match(r.code, /println\("hi"\)/);
  assert.ok(r.code.trim().endsWith('}'));
  assert.equal(r.code.trim().split('\n').at(-2).trim(), 'delay(1);');
});
