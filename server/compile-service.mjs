// Compile service: turns Arduino sketches into real firmware with Arduino CLI (avr-gcc + the official Arduino AVR core).
// Nothing here interprets or simplifies the language — it is the same toolchain the Arduino IDE uses.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export class RequestError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

/** Boards the service will build for. The map is the extension point for Phase 6 (more MCU families). */
import { R4_COMPAT_H, R4_HEADER_NAME, r4Source } from '../src/core/r4-compat.js';
import { espCompatHeader, espSource, ESP_HEADER_NAME } from '../src/core/esp-boards.js';
import { compatHeader, columnsOf, UNOQ_HEADER_NAME, unoqSource } from '../src/core/unoq-compat.js';

export const BOARDS = {
  'arduino:avr:uno': { name: 'Arduino Uno', mcu: 'atmega328p', hexFile: 'ino.hex' },
  'arduino:avr:nano': { name: 'Arduino Nano', mcu: 'atmega328p', hexFile: 'ino.hex' },
  'arduino:avr:mega': { name: 'Arduino Mega 2560', mcu: 'atmega2560', hexFile: 'ino.hex' },
  // Arduino UNO R4: the sketch is converted (src/sim/r4-compat.js) and built for the Uno's ATmega328P, which is what the simulator runs.
  'cb:uno-r4': { name: 'Arduino UNO R4 (on the Uno emulation)', mcu: 'atmega328p', hexFile: 'ino.hex', real: 'arduino:avr:uno', compat: true },
  // Arduino UNO Q / VENTUNO Q: converted the same way (src/core/unoq-compat.js adds the LED matrix, Monitor and Bridge) and built for the ATmega328P.
  'cb:uno-q': { name: 'Arduino UNO Q (on the Uno emulation)', mcu: 'atmega328p', hexFile: 'ino.hex', real: 'arduino:avr:uno', compat: true, unoq: true },
  'cb:uno-r4-wifi': { name: 'Arduino UNO R4 WiFi (on the Uno emulation)', mcu: 'atmega328p', hexFile: 'ino.hex', real: 'arduino:avr:uno', compat: true, unoq: true },
  'cb:ventuno-q': { name: 'Arduino VENTUNO Q (on the Uno emulation)', mcu: 'atmega328p', hexFile: 'ino.hex', real: 'arduino:avr:uno', compat: true, unoq: true },
  // Seeed XIAO ESP32-S3: converted (src/core/esp-boards.js adds the XIAO pin names, 12-bit analogRead, ledc and ESP32Servo) and built for the ATmega328P.
  'cb:xiao-esp32s3': { name: 'Seeed XIAO ESP32-S3 (on the Uno emulation)', mcu: 'atmega328p', hexFile: 'ino.hex', real: 'arduino:avr:uno', compat: true, esp: true },
  // Raspberry Pi Pico: Earle Philhower's Arduino-Pico core + its own arm-none-eabi toolchain. The simulator loads the raw .bin at 0x10000000.
  'rp2040:rp2040:rpipico': { name: 'Raspberry Pi Pico', mcu: 'rp2040', bin: true },
};
export const DEFAULT_FQBN = 'arduino:avr:uno';

const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\.(ino|h|hpp|c|cpp)$/;
const LIMITS = { files: 24, totalBytes: 256 * 1024, outputChars: 60_000 };

/** Cheap guards so a sketch cannot make the compiler read or embed files from the host. (Run the service in a container too.) */
export function findForbidden(name, content) {
  const inc = /^\s*#\s*(?:include|include_next|import)\s*[<"]\s*([^>"\n]*)[>"]/gm;
  for (let m; (m = inc.exec(content));) {
    const p = m[1].trim();
    if (p.startsWith('/') || p.startsWith('\\') || /(^|[\\/])\.\.([\\/]|$)/.test(p) || /^[A-Za-z]:/.test(p)) return `${name}: #include paths must not be absolute or contain “..” (${p})`;
  }
  if (/\.(incbin|include)\b/.test(content)) return `${name}: inline-assembly file directives (.incbin / .include) are not allowed`;
  return null;
}

/** Normalise a request into { files:[{name,content}] } with exactly one main .ino. */
export function normaliseRequest(body) {
  if (!body || typeof body !== 'object') throw new RequestError('Send a JSON body: { sketch } or { files: [{ name, content }] }.');
  let files = body.files;
  if (files === undefined && typeof body.sketch === 'string') files = [{ name: 'sketch.ino', content: body.sketch }];
  if (!Array.isArray(files) || !files.length) throw new RequestError('No source files.');
  if (files.length > LIMITS.files) throw new RequestError(`Too many files (max ${LIMITS.files}).`);
  let total = 0; const seen = new Set();
  for (const f of files) {
    if (!f || typeof f.name !== 'string' || typeof f.content !== 'string') throw new RequestError('Each file needs a string name and content.');
    if (!NAME_RE.test(f.name)) throw new RequestError(`Bad file name “${f.name}” (letters, digits, _ - . and an .ino/.h/.hpp/.c/.cpp extension).`);
    if (seen.has(f.name)) throw new RequestError(`Duplicate file “${f.name}”.`);
    seen.add(f.name); total += Buffer.byteLength(f.content);
    const bad = findForbidden(f.name, f.content);
    if (bad) throw new RequestError(bad);
  }
  if (total > LIMITS.totalBytes) throw new RequestError(`Sketch is too large (max ${LIMITS.totalBytes / 1024} KB).`, 413);
  const inos = files.filter(f => f.name.endsWith('.ino'));
  if (inos.length < 1) throw new RequestError('A sketch needs at least one .ino file.');
  const main = inos.find(f => f.name === 'sketch.ino') || inos[0];
  const fqbn = body.fqbn ?? DEFAULT_FQBN;
  if (!(fqbn in BOARDS)) throw new RequestError(`Unsupported board “${fqbn}”. Available: ${Object.keys(BOARDS).join(', ')}.`);
  return { files, main: main.name, fqbn };
}

/**
 * Split GCC output into diagnostics. Paths under the temp sketch folder become plain file names.
 * "sketch.ino:12:5: error: message" → { file, line, col, severity, message }
 */
export function parseDiagnostics(text, sketchDir = '') {
  const out = [], lines = text.split('\n');
  const re = /^(.*?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning|note):\s*(.*)$/;
  for (const raw of lines) {
    const line = sketchDir ? raw.split(`${sketchDir}/`).join('') : raw;
    const m = re.exec(line);
    if (!m) continue;
    if (sketchDir && m[1].includes('/')) continue;             // not under the sketch folder → a library / core file: raw output only
    const file = m[1].replace(/^.*\//, '');
    if (!NAME_RE.test(file)) continue;
    out.push({ file, line: Number(m[2]), col: m[3] ? Number(m[3]) : 1, severity: m[4] === 'fatal error' ? 'error' : m[4], message: m[5].trim() });
  }
  return out;
}

export function createCompiler(options = {}) {
  const env = options.env || process.env;
  const cfg = {
    cli: options.cli || env.ARDUINO_CLI || 'arduino-cli',
    timeoutMs: options.timeoutMs || 90_000,
    maxParallel: options.maxParallel || Number(env.VLAB_MAX_PARALLEL) || 1,        // one build at a time: two ARM/AVR toolchains at once do not fit a 512 MB instance
    cacheSize: options.cacheSize || 64,
    // Optional overrides for machines where the core/toolchain live in unusual places (see scripts/setup-toolchain.sh)
    compilerPath: options.compilerPath ?? env.AVR_GCC_DIR,          // directory containing avr-gcc, e.g. /usr/bin/
    ctagsPath: options.ctagsPath ?? env.ARDUINO_CTAGS_DIR,          // directory containing Arduino's ctags
    cacheDir: options.cacheDir || env.VLAB_BUILD_CACHE || join(tmpdir(), 'vlab-build-cache'),
  };
  const childEnv = { ...env, ARDUINO_UPDATER_ENABLE_NOTIFICATION: 'false' };
  const cache = new Map();          // sha256 → result (LRU by insertion order)
  const warm = new Set();           // boards that have built at least once: the first ARM build compiles the whole core (a minute or more on a small server), later ones reuse it
  let running = 0; const waiting = [];

  const slot = () => new Promise(resolve => { const go = () => { running++; resolve(() => { running--; waiting.shift()?.(); }); }; running < cfg.maxParallel ? go() : waiting.push(go); });

  function run(args, { cwd, timeout }) {
    return new Promise(resolve => {
      const child = spawn(cfg.cli, args, { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '', killed = false;
      const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, timeout);
      child.stdout.on('data', d => { if (stdout.length < 4e6) stdout += d; });
      child.stderr.on('data', d => { if (stderr.length < 4e6) stderr += d; });
      child.on('error', err => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: String(err.message), killed, spawnError: err }); });
      child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr, killed }); });
    });
  }

  async function version() {
    const r = await run(['version', '--format', 'json'], { timeout: 15_000 });
    try { return JSON.parse(r.stdout).VersionString || null; } catch { return null; }
  }

  /** @returns {Promise<{ok, hex?, output, diagnostics, size?, notes?, cached, ms}>} */
  async function compile(body) {
    const { files, main, fqbn } = normaliseRequest(body);
    const key = createHash('sha256').update(JSON.stringify([fqbn, main, files.map(f => [f.name, f.content]).sort()])).digest('hex');
    if (cache.has(key)) { const hit = cache.get(key); cache.delete(key); cache.set(key, hit); return { ...hit, cached: true, ms: 0 }; }

    const release = await slot();
    const started = Date.now();
    const root = await mkdtemp(join(tmpdir(), 'vlab-'));
    try {
      const sketchDir = join(root, 'sketch'), outDir = join(root, 'out');
      await mkdir(sketchDir); await mkdir(cfg.cacheDir, { recursive: true });
      // The Arduino builder needs <folder>/<folder>.ino
      for (const f of files) await writeFile(join(sketchDir, f.name === main ? 'sketch.ino' : f.name), BOARDS[fqbn].compat && f.name === main ? (BOARDS[fqbn].esp ? espSource(f.content) : BOARDS[fqbn].unoq ? unoqSource(f.content) : r4Source(f.content)) : f.content);
      if (BOARDS[fqbn].compat) await writeFile(join(sketchDir, R4_HEADER_NAME), R4_COMPAT_H);
      if (BOARDS[fqbn].esp) await writeFile(join(sketchDir, ESP_HEADER_NAME), espCompatHeader());
      if (BOARDS[fqbn].unoq) await writeFile(join(sketchDir, UNOQ_HEADER_NAME), compatHeader(columnsOf(fqbn)));
      const args = ['compile', '--fqbn', BOARDS[fqbn].real || fqbn, '--warnings', 'default', '--format', 'json', '--output-dir', outDir, '--build-cache-path', cfg.cacheDir];
      if (BOARDS[fqbn].bin) args.push('--jobs', '1');          // one compiler process at a time: the ARM toolchain in parallel is what runs a 512 MB instance out of memory
      if (cfg.compilerPath && !BOARDS[fqbn].bin) args.push('--build-property', `compiler.path=${cfg.compilerPath.replace(/\/?$/, '/')}`);
      if (cfg.ctagsPath) args.push('--build-property', `runtime.tools.ctags.path=${cfg.ctagsPath}`);
      args.push(sketchDir);
      const r = await run(args, { cwd: root, timeout: BOARDS[fqbn].bin && !warm.has(fqbn) ? Math.max(cfg.timeoutMs, 300_000) : cfg.timeoutMs });
      if (r.spawnError) throw new RequestError(`The Arduino CLI could not be started (${r.spawnError.code || r.spawnError.message}). Install it and make sure “${cfg.cli}” is on PATH.`, 503);
      if (r.killed) throw new RequestError('Compilation timed out.', 504);

      let json = null; try { json = JSON.parse(r.stdout); } catch { /* fall through to raw text */ }
      const clean = s => (s || '').split(`${sketchDir}/`).join('').split(root).join('').slice(0, LIMITS.outputChars);
      const text = json ? clean([json.compiler_out, json.compiler_err].filter(Boolean).join('')) : clean(r.stdout + r.stderr);
      const diagnostics = parseDiagnostics(json ? `${json.compiler_out || ''}\n${json.compiler_err || ''}` : r.stdout + r.stderr, sketchDir)
        .map(d => (d.file === 'sketch.ino' && main !== 'sketch.ino' ? { ...d, file: main } : d));
      const rename = s => (main === 'sketch.ino' ? s : s.split('sketch.ino').join(main));

      let result;
      if (json?.success) {
        const bin = BOARDS[fqbn].bin;      // ARM boards ship a binary image (base64); AVR boards an Intel HEX
        const fw = bin ? (await readFile(join(outDir, 'sketch.ino.bin'))).toString('base64') : await readFile(join(outDir, 'sketch.ino.hex'), 'utf8');
        const sec = Object.fromEntries((json.builder_result?.executable_sections_size || []).map(s => [s.name, s]));
        const size = { flash: sec.text?.size ?? null, flashMax: sec.text?.max_size ?? null, ram: sec.data?.size ?? null, ramMax: sec.data?.max_size ?? null };
        const notes = memoryNotes(files, size);
        result = { ok: true, ...(bin ? { firmware: fw, format: 'bin' } : { hex: fw }), output: rename(text) + notes.map(n => `\n${n}`).join(''), diagnostics, size, ...(notes.length ? { notes } : {}) };
      } else {
        const failText = rename(text) || clean(json?.error || r.stderr || 'Compilation failed.');
        result = { ok: false, output: failText, diagnostics, error: json?.error || 'Compilation failed.' };
      }
      result.fqbn = fqbn;
      if (result.ok) warm.add(fqbn);
      cache.set(key, result); if (cache.size > cfg.cacheSize) cache.delete(cache.keys().next().value);
      return { ...result, cached: false, ms: Date.now() - started };
    } finally {
      release();
      rm(root, { recursive: true, force: true }).catch(() => {});
    }
  }
  /** Build a trivial sketch for every non-AVR board in the background, so the first student to pick a Pico does not wait for the core to compile. */
  async function warmUp(log = () => {}) {
    for (const [fqbn, b] of Object.entries(BOARDS)) {
      if (!b.bin) continue;
      const t = Date.now();
      const r = await compile({ sketch: 'void setup() {}\nvoid loop() {}\n', fqbn }).catch(err => ({ ok: false, output: err.message }));
      log(r.ok ? `${b.name}: toolchain warmed up in ${((Date.now() - t) / 1000).toFixed(0)} s` : `${b.name}: not available — ${String(r.output).split('\n').find(Boolean) || 'compile failed'}`);
    }
  }
  return { compile, version, warmUp, config: cfg };
}

// The compiler's RAM figure only counts global variables. Some libraries grab big buffers at run time —
// Adafruit_SSD1306 mallocs the whole screen in begin() — and on a 2 KB Uno that is the classic reason a
// sketch compiles fine and then shows a blank display or fails to find a sensor: the next allocation
// (often another library's) quietly fails. Say so up front, with the real numbers.
const intConstants = src => {
  const map = new Map();
  for (const m of src.matchAll(/#\s*define\s+(\w+)\s+\(?\s*(\d+)\s*\)?/g)) map.set(m[1], +m[2]);
  for (const m of src.matchAll(/\b(?:static\s+)?(?:const|constexpr)\s+(?:unsigned\s+)?(?:int|uint8_t|uint16_t|byte|long|short)\s+(\w+)\s*=\s*(\d+)\s*;/g)) map.set(m[1], +m[2]);
  return map;
};
export function memoryNotes(files, size) {
  if (!size?.ram || !size?.ramMax) return [];
  const src = files.map(f => f.content).join('\n'), k = intConstants(src);
  const val = t => (/^\d+$/.test(t) ? +t : k.get(t));
  let buffer = 0; const screens = [];
  for (const m of src.matchAll(/\bAdafruit_SSD1306\s+\w+\s*\(\s*(\w+)\s*,\s*(\w+)/g)) {
    const w = val(m[1]), h = val(m[2]);
    if (w && h) { buffer += w * Math.ceil(h / 8); screens.push(`${w}×${h}`); }
  }
  if (!buffer) return [];
  const total = size.ram + buffer, left = size.ramMax - total;
  const head = `Memory: ${size.ram} bytes of RAM for variables, plus ${buffer} bytes Adafruit_SSD1306 allocates for the ${screens.join(' + ')} screen when begin() runs — ${total} of ${size.ramMax} bytes.`;
  if (left >= 512) return [`${head} Plenty left.`];
  return [`${head} Only ~${Math.max(0, left)} bytes are left for the stack and anything else that allocates memory (Adafruit_MPU6050 and other sensor libraries do), so those allocations can fail on a real Uno: begin() returns false, a sensor "isn't found", or the display stays blank. Lighter options: read the sensor with Wire directly, use a 128×32 display (512 bytes), or show text only.`];
}
