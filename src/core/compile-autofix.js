// Deterministic fixes for the compile errors beginners hit most, so "Fix with AI" works with no key and no model.
// Pure: (source text, compiler diagnostics) → { code, fixes:[{line, what}] } or null when nothing here is safe to change.
// Only mechanical, behaviour-preserving edits are made: a missing semicolon, a curly quote pasted from a web page, a misspelt or wrongly capitalised
// Arduino word (digitalwrite → digitalWrite), a missing #include for a library the sketch uses, a missing closing brace at the end. Anything else is left to the AI.

const STATEMENT_END = /[;{}:,]\s*(\/\/.*)?$/;          // lines that legitimately end without a semicolon
const isBlankOrComment = s => !s.trim() || /^\s*(\/\/|\/\*|\*)/.test(s) || /^\s*#/.test(s);

/** Add ';' at the end of line `idx` (0-based), before any trailing // comment. */
function withSemicolon(text) {
  const m = /^(.*?)(\s*\/\/.*)?$/.exec(text);
  const body = (m?.[1] ?? text).replace(/\s+$/, '');
  return `${body};${m?.[2] || ''}`;
}

function semicolonFixes(lines, errs, fixes) {
  const done = new Set();
  for (const d of errs) {
    if (!/expected ';' (before|after)\b/.test(d.message || '')) continue;
    // GCC points at the token AFTER the gap (or the line the statement ended on); the missing ';' belongs on the last code line at or above it.
    let i = Math.min(Math.max((d.line || 1) - 1, 0), lines.length - 1);
    while (i >= 0 && isBlankOrComment(lines[i])) i--;
    if (i < 0 || done.has(i)) continue;
    const here = lines[i];
    if (/^\s*(\/\/|\/\*)/.test(here)) continue;
    if (STATEMENT_END.test(here)) {            // already ends in ; { } : , ) → the real gap is the line above
      let j = i - 1; while (j >= 0 && isBlankOrComment(lines[j])) j--;
      if (j < 0 || done.has(j) || STATEMENT_END.test(lines[j])) continue;
      i = j;
    }
    if (done.has(i)) continue;
    lines[i] = withSemicolon(lines[i]); done.add(i);
    fixes.push({ line: i + 1, what: "added a missing ';'" });
  }
}

/* ── the other mechanical slips ── */
const API = ('pinMode digitalWrite digitalRead analogRead analogWrite analogReference delay delayMicroseconds millis micros tone noTone pulseIn shiftOut shiftIn attachInterrupt detachInterrupt '
  + 'map constrain min max abs pow sqrt sin cos tan random randomSeed bitRead bitWrite bitSet bitClear lowByte highByte sizeof '
  + 'Serial begin end print println write read available flush parseInt parseFloat readString peek setup loop '
  + 'HIGH LOW INPUT OUTPUT INPUT_PULLUP LED_BUILTIN true false String int long float double bool boolean byte char unsigned void const static '
  + 'A0 A1 A2 A3 A4 A5 A6 A7 attach detach writeMicroseconds Servo Wire SPI EEPROM').split(' ');
const INCLUDE_FOR = { Servo: 'Servo.h', Wire: 'Wire.h', SPI: 'SPI.h', EEPROM: 'EEPROM.h', LiquidCrystal: 'LiquidCrystal.h', SoftwareSerial: 'SoftwareSerial.h', Stepper: 'Stepper.h', Adafruit_SSD1306: 'Adafruit_SSD1306.h', Adafruit_NeoPixel: 'Adafruit_NeoPixel.h', DHT: 'DHT.h' };
const CURLY = [[/[\u2018\u2019\u201B]/g, "'"], [/[\u201C\u201D\u201F]/g, '"'], [/[\u2013\u2014]/g, '-'], [/\u00A0/g, ' '], [/[\u200B-\u200D\uFEFF]/g, '']];

/** edit distance, capped: enough to tell "digitalwrite" from "digitalWrite" and "dgitalWrite" from nothing */
function distance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** the names this sketch declares itself: variables, functions, #defines, constants */
function declared(text) {
  const out = new Set();
  for (const m of text.matchAll(/#define\s+(\w+)/g)) out.add(m[1]);
  for (const m of text.matchAll(/\b(?:int|long|float|double|bool|boolean|byte|char|word|short|String|Servo|void|const\s+\w+|unsigned\s+\w+|uint\d+_t|int\d+_t)\s*[*&]?\s+(\w+)\s*(?=[=;,(\[])/g)) out.add(m[1]);
  return out;
}
function closestName(word, names) {
  const w = word.toLowerCase(), same = names.filter(n => n.toLowerCase() === w && n !== word);
  if (same.length === 1) return same[0];
  if (same.length > 1 || word.length < 4) return null;
  const limit = word.length >= 8 ? 2 : 1;
  const near = names.filter(n => n !== word && distance(n.toLowerCase(), w) <= limit).sort((a, b) => distance(a.toLowerCase(), w) - distance(b.toLowerCase(), w));
  return near.length && (near.length === 1 || distance(near[0].toLowerCase(), w) < distance(near[1].toLowerCase(), w)) ? near[0] : null;
}

function otherFixes(source, errs, fixes) {
  let text = source;
  // 1. text pasted from a web page or a document: curly quotes, long dashes, hidden spaces
  if (errs.some(d => /stray '\\\d+' in program/.test(d.message || '')) || /[\u2018\u2019\u201C\u201D\u2013\u2014\u00A0\u200B-\u200D\uFEFF]/.test(text)) {
    const before = text; for (const [re, to] of CURLY) text = text.replace(re, to);
    if (text !== before) fixes.push({ line: 0, what: 'replaced curly quotes and special dashes (pasted from a web page) with plain ones' });
  }
  const lines = text.split('\n'), names = [...new Set([...API, ...declared(text)])];
  const added = new Set();
  for (const d of errs) {
    const msg = d.message || '', at = Math.min(Math.max((d.line || 1) - 1, 0), lines.length - 1);
    // 2. a library the sketch uses but never includes
    const lib = /'(\w+)' (?:was not declared in this scope|does not name a type)/.exec(msg)?.[1];
    if (lib && INCLUDE_FOR[lib] && !added.has(lib) && !new RegExp(`#include\\s*[<"]${INCLUDE_FOR[lib].replace('.', '\\.')}`).test(text)) {
      let top = 0; while (top < lines.length && /^\s*(\/\/|\/\*|\*|$)/.test(lines[top])) top++;
      lines.splice(top, 0, `#include <${INCLUDE_FOR[lib]}>`); added.add(lib); fixes.push({ line: top + 1, what: `added #include <${INCLUDE_FOR[lib]}>` });
      continue;
    }
    // 3. a word that is one letter off, or the wrong capitals, from an Arduino word or a name the sketch declares
    const bad = /'(\w+)' was not declared in this scope/.exec(msg)?.[1];
    if (bad && !INCLUDE_FOR[bad]) {
      const good = closestName(bad, names); if (!good) continue;
      const re = new RegExp(`\\b${bad}\\b`, 'g');
      if (re.test(lines[at])) { lines[at] = lines[at].replace(new RegExp(`\\b${bad}\\b`, 'g'), good); fixes.push({ line: at + 1, what: `${bad} → ${good}` }); }
    }
    // 4. a missing closing brace at the very end
    if (/expected '\}' at end of input/.test(msg) && !fixes.some(f => f.what === "added a missing '}' at the end")) { while (lines.length && !lines.at(-1).trim()) lines.pop(); lines.push('}'); fixes.push({ line: lines.length, what: "added a missing '}' at the end" }); }
    // 5. setup() or loop() missing altogether
    const miss = /undefined reference to `(setup|loop)'/.exec(msg)?.[1];
    if (miss && !fixes.some(f => f.what === `added an empty ${miss}()`)) { lines.push('', `void ${miss}() {`, '}'); fixes.push({ line: lines.length - 1, what: `added an empty ${miss}()` }); }
  }
  return lines.join('\n');
}

/** → { code, fixes: [{ line, what }] } or null when nothing here is safe to change */
export function autofixCompile(source, diagnostics) {
  const errs = (diagnostics || []).filter(d => d && d.severity === 'error'), fixes = [];
  if (!errs.length) return null;
  let text = String(source ?? '');
  text = otherFixes(text, errs, fixes);          // these can shift line numbers, so the semicolon pass runs on the original lines only when nothing moved
  const moved = text.split('\n').length !== String(source ?? '').split('\n').length;
  const lines = text.split('\n'); if (!moved) semicolonFixes(lines, errs, fixes);
  return fixes.length ? { code: lines.join('\n'), fixes } : null;
}
