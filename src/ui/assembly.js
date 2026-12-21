// The Robotics workspace's tabs — Circuit · Assembly · Test — and the Assembly tab: import a part's 3D model (STL, OBJ or glTF/GLB),
// click its holes, shafts and connectors to place named frames, give it its mass, and save it as a robot-part description (core/robot-part.js).
// There is no CAD here on purpose: geometry comes from the user's own CAD; this tab only ANNOTATES it. three.js loads the first time it opens.
import { PartDraft, formatOf, UNIT_MM } from '../core/assembly-draft.js';
import { FRAME_KINDS, THREADS, SOURCES, provenanceOf, validateRobotPart } from '../core/robot-part.js';
import { featureEdges, circleNear, slotNear, findHoles } from '../core/hole-finder.js';
import { Assembly, worldFrame, mateTransform, turn, bomCsv } from '../core/assembly-scene.js';
import { explainJoin, findProblems, attachmentOf } from '../core/assembly-check.js'
import { fasteningOf } from '../core/fastening.js';
import { roverCheck } from '../core/rover-check.js';
import { planFromCircuit, linkReport, circuitRoles, bodyForPart, partForBody, circuitHasBodiesAny } from '../core/circuit-bodies.js';
import { quickAssembly } from '../core/quick-assembly.js';
import { makeDronePart, parseDroneId, DRONE_PRESETS, PLANE_PRESETS, DRONE_ID_HELP, MOTOR_SIZE_LIST, motorId, defaultBore } from '../core/drone-parts.js';
import { MOTOR_SIZES, STACKS, makeMotor, makeProp, makeBattery, analyseQuad } from '../core/drone.js';
import { buildDroneMesh } from './drone-models.js';
import { buildKitMesh } from './kit-models.js';
import { makeKitPart, KIT_PRESETS, KIT_ID_HELP, SERVOS, SERVO_CLASSES, servoId, findKnownServo } from '../core/robot-kit.js';
import { getRobotType, showingAll, setShowAll, onRobotType } from '../core/robot-context.js';
import { robotType, parts3dFor, testFor } from '../core/robot-types.js';
import { initRobotTest } from './robot-test.js';
import { initDroneTest } from './drone-test.js';
import { droneWiring } from '../core/drone-wiring.js';
import { describeAssembly, runAssemblyOps } from '../core/assembly-actions.js';
import { offFeatures } from './features.js';
import { ask } from './ask.js';
import { createViewCube } from './viewcube.js';
import { buildRig, isMate, dragTo, setAngle, connected, pointOn, heldPart, movingSide } from '../core/assembly-pose.js';
import { activeWorkspace } from '../core/workspaces.js';
import { joinViews } from './view-groups.js';
import { parseGithubUrl, listModels, fetchModel } from '../core/github-models.js';

const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const LIB_KEY = 'circuitbench:robot-parts', DB = 'circuitbench-robot-meshes';
const MAX_MESH = 25_000_000;

/* ── the library: descriptions in localStorage, mesh bytes in IndexedDB (memory when blocked) ── */
const memMeshes = new Map();
const idb = () => new Promise((res, rej) => { try { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('m'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); } catch (e) { rej(e); } });
async function putMesh(key, buf) { try { const db = await idb(); await new Promise((res, rej) => { const t = db.transaction('m', 'readwrite'); t.objectStore('m').put(buf, key); t.oncomplete = res; t.onerror = () => rej(t.error); }); } catch { memMeshes.set(key, buf); } }
async function getMesh(key) { try { const db = await idb(); return await new Promise((res, rej) => { const q = db.transaction('m').objectStore('m').get(key); q.onsuccess = () => res(q.result || memMeshes.get(key) || null); q.onerror = () => rej(q.error); }); } catch { return memMeshes.get(key) || null; } }
async function delMesh(key) { memMeshes.delete(key); try { const db = await idb(); db.transaction('m', 'readwrite').objectStore('m').delete(key); } catch { /* nothing stored */ } }
let memLib = null;
export const libraryParts = () => {
  if (memLib) return memLib;
  try { const v = JSON.parse(localStorage.getItem(LIB_KEY) || '[]'); return (Array.isArray(v) ? v : []).map(p => validateRobotPart(p)).filter(r => r.ok).map(r => r.part); } catch { return []; }
};
const saveLibrary = list => { try { localStorage.setItem(LIB_KEY, JSON.stringify(list)); memLib = null; } catch { memLib = list; } };

/* ── a project file carries its 3D build: the scene, the imported parts it uses and their model files ── */
const SCENE_OF = id => `circuitbench:robot-scene:${id}`, BUNDLE_MAX = 80 * 1024 * 1024;
const toB64 = buf => { const u = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = str => { const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; };
export async function exportRobotBundle(projectId) {
  let scene = null; try { scene = JSON.parse(localStorage.getItem(SCENE_OF(projectId)) || 'null'); } catch { /* none */ }
  if (!scene?.parts?.length) return null;
  const used = new Set(scene.parts.map(p => p.part)), parts = libraryParts().filter(p => used.has(p.id)), meshes = {};
  for (const p of parts) { if (!p.model?.file) continue; const k = `${p.id}/${p.model.file}`, buf = await getMesh(k); if (buf) meshes[k] = toB64(buf); }
  return { scene, parts, meshes };
}
/** Puts a bundle from a project file under a (new) project: parts you do not already have join your library, with their models. Data only, validated. */
export async function importRobotBundle(projectId, b) {
  if (!b || typeof b !== 'object' || !Array.isArray(b.scene?.parts)) return false;
  const have = libraryParts(), ids = new Set(have.map(p => p.id)), add = []; let bytes = 0;
  for (const raw of Array.isArray(b.parts) ? b.parts.slice(0, 200) : []) {
    const v = validateRobotPart(raw); if (!v.ok || ids.has(v.part.id)) continue;
    const k = v.part.model?.file ? `${v.part.id}/${v.part.model.file}` : null, m = k && typeof b.meshes?.[k] === 'string' ? b.meshes[k] : null;
    if (k && !m) continue; if (m) { bytes += m.length * 0.75; if (bytes > BUNDLE_MAX) break; try { await putMesh(k, fromB64(m)); } catch { continue; } }
    add.push(v.part); ids.add(v.part.id);
  }
  if (add.length) saveLibrary([...have, ...add]);
  try { localStorage.setItem(SCENE_OF(projectId), JSON.stringify(b.scene)); return true; } catch { return false; }
}

export function initAssembly({ editor, projects = null, circuitServos = null, circuitRunning = null }) {
  const canvas = document.getElementById('canvas'), toolbar = document.querySelector('.toolbar');
  const tabs = el('div', { className: 'view-toggle robot-tabs', role: 'group', ariaLabel: 'Robot views', hidden: true });
  const tabBtn = {};
  for (const [id, label] of [['circuit', 'Circuit'], ['assembly', 'Assembly'], ['test', 'Test']]) { tabBtn[id] = el('button', { type: 'button', textContent: label, id: `tab-${id}` }); if (id === 'circuit') tabBtn[id].dataset.circuitTab = '1'; tabs.append(tabBtn[id]); }
  const sepAfter = el('span', { className: 'sep', hidden: true });
  toolbar.prepend(tabs, sepAfter);
  // Robotics has the circuit on by default. The switch at the top right turns wiring off (just Assembly and Test, no circuit steps); a teacher can take the switch away.
  const WIRING_KEY = 'circuitbench:robot-wiring';
  const wiringStored = () => { try { return localStorage.getItem(WIRING_KEY) !== '0'; } catch { return true; } };       // on unless someone turned it off
  const wiringOn = () => (activeWorkspace().mix || wiringStored()) && !offFeatures().includes('wiring');           // a mixed project is about the circuit as much as the robot
  const wiringBtn = el('button', { type: 'button', id: 'robWiringToggle', className: 'wiring-toggle', hidden: true, title: 'Wiring: build the electronics (an Arduino, a breadboard and wires) for this robot. Off = only the 3D build and the physics test, with no circuit to set up.' });
  toolbar.append(wiringBtn);
  const paintWiring = () => { const on = wiringOn(); wiringBtn.hidden = !activeWorkspace().robotics || !!activeWorkspace().mix; wiringBtn.textContent = `Wiring: ${on ? 'on' : 'off'}`; wiringBtn.setAttribute('aria-pressed', String(on)); wiringBtn.classList.toggle('on', on); tabBtn.circuit.hidden = !on; };
  wiringBtn.addEventListener('click', () => {
    try { localStorage.setItem(WIRING_KEY, wiringOn() ? '0' : '1'); } catch { /* ignore */ }
    paintWiring(); if (!wiringOn() && view === 'circuit') show('assembly');
    try { dispatchEvent(new CustomEvent('cb-wiring', { detail: wiringOn() })); } catch { /* no window (tests) */ }       // the stage bar drops or brings back the circuit steps
  });

  const draft = new PartDraft(); let mode = 'build';
  const pane = el('div', { className: 'asm-pane', hidden: true });
  const stage = el('div', { className: 'asm-stage' });
  const hint = el('div', { className: 'asm-hint', textContent: '', hidden: true });
  stage.append(hint);
  const side = el('div', { className: 'asm-side' });
  const testPane = el('div', { className: 'asm-pane test-pane', hidden: true }, el('div', { className: 'asm-hint', textContent: 'Opening the flight test…' }));
  const robotPane = el('div', { className: 'asm-pane test-pane', hidden: true }, el('div', { className: 'asm-hint', textContent: 'Opening the physics test…' }));
  canvas.append(pane, testPane, robotPane);
  for (const t of ['pointerdown', 'mousedown']) for (const el0 of [pane, testPane, robotPane]) el0.addEventListener(t, e => e.stopPropagation());      // the circuit canvas starts a pan on press and cancels it, which closed every dropdown here
  for (const t of ['wheel', 'touchmove']) { side.addEventListener(t, e => e.stopPropagation(), { passive: true }); testPane.addEventListener(t, e => e.stopPropagation(), { passive: true }); robotPane.addEventListener(t, e => e.stopPropagation(), { passive: true }); }      // the circuit canvas zooms on wheel; the side panel must just scroll
  pane.append(stage, side);
  const sizeClass = () => { const w = pane.clientWidth; if (!w) return; pane.classList.toggle('asm-narrow', w < 820); pane.classList.toggle('asm-tiny', w < 480); };
  try { new ResizeObserver(sizeClass).observe(pane); } catch { /* old browser: the wide layout stays */ }

  // ── side panel ────────────────────────────────────────────────
  const fileIn = el('input', { type: 'file', accept: '.stl,.obj,.glb,.gltf', multiple: true, hidden: true, id: 'asmFile' });
  const importBtn = el('button', { type: 'button', className: 'asm-btn primary', textContent: 'Import models…', id: 'asmImport', title: 'STL, OBJ, GLB or glTF. Pick several files at once to add them all.' });
  const ghBtn = el('button', { type: 'button', className: 'asm-btn', textContent: 'From GitHub…', id: 'asmGithub', title: 'Pick models from a public GitHub repository' });
  const nameIn = el('input', { type: 'text', placeholder: 'Part name', maxLength: 60, id: 'asmName', ariaLabel: 'Part name' });
  const unitsSel = el('select', { id: 'asmUnits', ariaLabel: 'Model units' }, ...Object.keys(UNIT_MM).map(u => el('option', { value: u, textContent: u })));
  const upSel = el('select', { id: 'asmUp', ariaLabel: 'Which way is up in the model' }, el('option', { value: 'z', textContent: 'Z up' }), el('option', { value: 'y', textContent: 'Y up' }));
  const massIn = el('input', { type: 'number', min: 0, step: 'any', placeholder: 'grams', id: 'asmMass', ariaLabel: 'Mass in grams' });
  const sourceSel = (id, label) => el('select', { id, ariaLabel: label }, ...SOURCES.map(s => el('option', { value: s, textContent: s })));
  const massSrc = sourceSel('asmMassSrc', 'Where the mass came from');
  const dimsEl = el('p', { className: 'asm-note', id: 'asmDims' });
  const framesEl = el('div', { className: 'asm-frames', id: 'asmFrames' });
  const kindSel = el('select', { id: 'asmKind', ariaLabel: 'What the next click marks' }, ...FRAME_KINDS.map(k => el('option', { value: k, textContent: k })));
  const msg = el('p', { className: 'asm-msg', id: 'asmMsg', role: 'status' });
  const saveBtn = el('button', { type: 'button', className: 'asm-btn primary', textContent: 'Save part', id: 'asmSave' });
  const exportBtn = el('button', { type: 'button', className: 'asm-btn', textContent: 'Download description', id: 'asmExport' });
  const libEl = el('div', { className: 'asm-lib', id: 'asmLib' });
  const DEV = (() => { try { return localStorage.getItem('circuitbench:parts-dev') === '1' || /[?&]partsdev\b/.test(location.search); } catch { return false; } })();      // marking holes on your own models is a maker's tool, kept out of the way
  const partBox = el('div', { className: 'asm-box', hidden: true }), buildBox = el('div', { className: 'asm-box' });
  const modeBar = el('div', { className: 'view-toggle asm-mode', role: 'group', ariaLabel: 'Import a part or build' });
  const modeBtn = { part: el('button', { type: 'button', id: 'asmModePart', textContent: 'Import a part' }), build: el('button', { type: 'button', id: 'asmModeBuild', textContent: 'Build' }) };
  modeBar.append(modeBtn.part, modeBtn.build); modeBtn.build.classList.add('on'); side.append(modeBar, partBox, buildBox);
  const holesBtn = el('button', { type: 'button', className: 'asm-btn', textContent: 'Find all holes', id: 'asmFindHoles', title: 'Mark every round hole in the model' });
  partBox.append(
    el('div', { className: 'asm-row' }, importBtn, ghBtn, fileIn),
    el('label', { className: 'asm-field' }, el('span', { textContent: 'Name' }), nameIn),
    el('div', { className: 'asm-row' }, el('label', { className: 'asm-field' }, el('span', { textContent: 'Units' }), unitsSel), el('label', { className: 'asm-field' }, el('span', { textContent: 'Up' }), upSel)),
    el('div', { className: 'asm-row' }, el('label', { className: 'asm-field' }, el('span', { textContent: 'Mass (g)' }), massIn), el('label', { className: 'asm-field' }, el('span', { textContent: 'from' }), massSrc)),
    dimsEl,
    el('h4', { textContent: 'Connection points' }),
    el('label', { className: 'asm-field' }, el('span', { textContent: 'Next click marks a' }), kindSel),
    el('p', { className: 'asm-note', textContent: 'Click the model to place a frame. Drag to orbit, scroll to zoom. A frame points out of the part (the arrow).' }),
    el('div', { className: 'asm-row' }, holesBtn), framesEl, msg, el('div', { className: 'asm-row' }, saveBtn, exportBtn),
    el('h4', { textContent: 'Your parts' }), libEl,
  );

  // ── the 3D viewer ─────────────────────────────────────────────
  let three = null, loading = null;
  async function load3d() {
    if (three) return three;
    if (!loading) loading = (async () => {
      const THREE = await import('three');
      const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 20000); camera.up.set(0, 0, 1); camera.position.set(120, -160, 100);
      scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.1));
      const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(150, -200, 300); scene.add(sun);
      const grid = new THREE.GridHelper(400, 40, 0x7f8f88, 0xb9c4bf); grid.rotation.x = Math.PI / 2; scene.add(grid);
      const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = false; controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };   // right-drag always looks around, so a plain drag can draw a selection box
      const root = new THREE.Group(), gizmos = new THREE.Group(), sceneRoot = new THREE.Group(), sceneGizmos = new THREE.Group(); sceneRoot.visible = sceneGizmos.visible = false; scene.add(root, gizmos, sceneRoot, sceneGizmos);
      const ray = new THREE.Raycaster();
      let model = null, scale = 1;

      const size = () => { const r = stage.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return; renderer.setSize(r.width, r.height, false); camera.aspect = r.width / r.height; camera.updateProjectionMatrix(); draw(); };
      const draw = () => renderer.render(scene, camera);
      controls.addEventListener('change', draw);

      /** Put a parsed object into the scene: scaled to mm, turned Z-up, resting on the grid, centred on the origin. */
      function setModel(obj) {
        if (model) { root.remove(model); model.traverse(o => { o.geometry?.dispose(); }); }
        model = new THREE.Group(); model.add(obj); root.add(model);
        model.traverse(o => { if (o.isMesh) o.material = new THREE.MeshStandardMaterial({ color: 0xb8c4cc, metalness: 0.15, roughness: 0.6, side: THREE.DoubleSide }); });
        applyUnits(true);
      }
      function applyUnits(refit) {
        if (!model) return;
        model.rotation.set(draft.model.up === 'y' ? Math.PI / 2 : 0, 0, 0); model.scale.setScalar(1); model.position.set(0, 0, 0); model.updateMatrixWorld(true);
        const raw = new THREE.Box3().setFromObject(model), rs = raw.getSize(new THREE.Vector3());
        draft.rawSize = [rs.x, rs.y, rs.z]; draft.refreshSize();
        scale = UNIT_MM[draft.model.units]; model.scale.setScalar(scale); model.updateMatrixWorld(true);
        const b = new THREE.Box3().setFromObject(model), c = b.getCenter(new THREE.Vector3());
        model.position.set(-c.x, -c.y, -b.min.z); model.updateMatrixWorld(true);       // centred in X/Y, sitting on the grid
        if (refit) fit();
        drawGizmos(); draw();
      }
      function fit() {
        const b = new THREE.Box3().setFromObject(model), s = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3()), d = Math.max(s.x, s.y, s.z, 1) * 2.4;
        controls.target.copy(c); camera.position.set(c.x + d * 0.7, c.y - d, c.z + d * 0.6); camera.near = d / 100; camera.far = d * 100; camera.updateProjectionMatrix(); controls.update();
      }
      const unit = () => Math.max(...(draft.sizeMm || [20])) / 40;       // gizmo scale follows the part's size
      function drawGizmos() {
        gizmos.clear();
        if (!model) return;
        const u = unit();
        for (const f of draft.frames) {
          const sel = f.id === draft.selected, col = sel ? 0xe0562a : 0x1f7a8c, g = new THREE.Group();
          const ringR = Math.max(f.diameter ? f.diameter / 2 : 0, u * 0.6);
          g.add(new THREE.Mesh(new THREE.TorusGeometry(ringR, u * 0.12, 8, 28), new THREE.MeshBasicMaterial({ color: col, depthTest: false })));
          const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), u * 4, col, u * 1.4, u * 0.9); arrow.line.material.depthTest = false; arrow.cone.material.depthTest = false; g.add(arrow);
          g.position.fromArray(f.pos); g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...f.dir).normalize());
          g.renderOrder = 10; g.traverse(o => { o.renderOrder = 10; o.userData.frame = f.id; });
          gizmos.add(g);
        }
      }
      /** The model's triangles in mm, in the part's frame (what the hole finder works on). Rebuilt when units or up-axis change. */
      let fe = null, feKey = '';
      function edges() {
        const key = `${draft.model.units}|${draft.model.up}|${model.uuid}`;
        if (fe && key === feKey) return fe;
        const out = []; model.updateMatrixWorld(true); const v = new THREE.Vector3();
        model.traverse(o => { if (!o.isMesh) return; const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry, a = g.attributes.position;
          for (let i = 0; i < a.count; i++) { v.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld); out.push(v.x, v.y, v.z); } });
        feKey = key; return (fe = featureEdges(Float32Array.from(out)));
      }
      /** A click on the canvas: a gizmo selects its frame; the model places a new one. → { hit:'frame'|'model'|null } */
      function pick(clientX, clientY) {
        const r = renderer.domElement.getBoundingClientRect();
        ray.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -(((clientY - r.top) / r.height) * 2 - 1)), camera);
        const g = ray.intersectObjects(gizmos.children, true)[0];
        if (g) return { hit: 'frame', id: g.object.userData.frame };
        if (!model) return { hit: null };
        const h = ray.intersectObject(model, true)[0];
        if (!h || !h.face) return { hit: null };
        const n = h.face.normal.clone().transformDirection(h.object.matrixWorld).normalize();
        if (n.dot(ray.ray.direction) > 0) n.negate();                              // the face we see points at us
        const P = [h.point.x, h.point.y, h.point.z], N = [n.x, n.y, n.z];
        let snap = null; try { snap = model.children.length ? (circleNear(edges(), P, N) || slotNear(edges(), P, N)) : null; } catch { /* snapping is a convenience */ }
        return snap ? { hit: 'model', pos: snap.center, dir: N, diameter: snap.radius * 2 } : { hit: 'model', pos: P, dir: N };
      }
      const el3 = renderer.domElement; stage.prepend(el3); hint.hidden = !!model;
      let down = null;
      el3.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY }; });
      el3.addEventListener('pointerup', e => {
        if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) { down = null; return; }
        down = null; if (mode !== 'part') return;
        const p = pick(e.clientX, e.clientY);
        if (p.hit === 'frame') { draft.selected = p.id; renderFrames(); drawGizmos(); draw(); }
        else if (p.hit === 'model') { draft.addFrame({ pos: p.pos, dir: p.dir, kind: kindSel.value, diameter: p.diameter }); renderFrames(); drawGizmos(); draw(); }
      });
      addEventListener('resize', size);
      /** The model's volume in mm³ (from its triangles; a mesh with holes in it is approximate), used to guess how much a 3D-printed part weighs. */
      function volumeMm3() {
        if (!model) return 0; model.updateMatrixWorld(true); let vol = 0; const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
        model.traverse(o => { if (!o.isMesh) return; const g = o.geometry, pos = g.attributes.position, idx = g.index, n = idx ? idx.count : pos.count;
          for (let i = 0; i + 2 < n; i += 3) { const i0 = idx ? idx.getX(i) : i, i1 = idx ? idx.getX(i + 1) : i + 1, i2 = idx ? idx.getX(i + 2) : i + 2; a.fromBufferAttribute(pos, i0).applyMatrix4(o.matrixWorld); b.fromBufferAttribute(pos, i1).applyMatrix4(o.matrixWorld); c.fromBufferAttribute(pos, i2).applyMatrix4(o.matrixWorld); vol += a.dot(b.cross(c)) / 6; } });
        if (Math.abs(vol) < 1) { const s = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3()); return s.x * s.y * s.z * 0.15; } return Math.abs(vol);
      }
      three = { volumeMm3, edges, THREE, root, gizmos, sceneRoot, sceneGizmos, controls, ray, setModel, applyUnits, drawGizmos, draw, size, pick, hasModel: () => !!model, camera, renderer, scene, fit: () => model && (fit(), draw()) };
      size(); return three;
    })();
    return loading;
  }

  // ── importing ─────────────────────────────────────────────────
  async function parseModel(THREE, file, buf) {
    const fmt = formatOf(file.name);
    if (fmt === 'stl') { const { STLLoader } = await import('three/addons/loaders/STLLoader.js'); const g = new STLLoader().parse(buf); g.computeVertexNormals?.(); return new THREE.Mesh(g, new THREE.MeshStandardMaterial()); }
    if (fmt === 'obj') { const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js'); return new OBJLoader().parse(new TextDecoder().decode(buf)); }
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    return (await new GLTFLoader().parseAsync(buf, '')).scene;
  }
  async function importFile(file) {
    const fmt = formatOf(file?.name);
    if (!fmt) return say('That file type is not supported yet. Use STL, OBJ, GLB or glTF (export STEP from your CAD as one of these).', true), false;
    if (file.size > MAX_MESH) return say(`That model is ${(file.size / 1e6).toFixed(1)} MB; the limit is ${MAX_MESH / 1e6} MB. Decimate or simplify it in your CAD tool first.`, true), false;
    say('Loading the model…');
    try {
      const buf = await file.arrayBuffer(), t = await load3d();
      const obj = await parseModel(t.THREE, file, buf);
      draft.reset(); draft.model.format = fmt;
      draft.setMesh({ file: file.name, format: fmt, bytes: file.size, rawSize: null });
      draft.model.units = unitsSel.value; draft.model.up = upSel.value;
      t.setModel(obj); hint.hidden = true; stagedMesh = buf;
      draft.name = draft.name || file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 60); massTouched = false; estimateMass(t);
      syncForm(); renderFrames(); const n = await autoHoles(); const s = draft.sizeMm;
      say(`Loaded ${file.name}${s ? ` (${s.map(v => +v.toFixed(1)).join(' × ')} mm)` : ''}. ${n ? `Marked ${n} round hole${n > 1 ? 's' : ''} for you. ` : 'No round holes found; click the model to mark connection points by hand. '}Check the size and units, then Save part.`);
      return true;
    } catch (e) { say(`Could not read that model: ${e?.message || e}`, true); return false; }
  }
  let stagedMesh = null, massTouched = false;
  /** A guess at a printed part's weight: its volume as PLA (1.24 g/cm³) at about a third solid. Labelled "estimated" until you weigh it. */
  function estimateMass(t) { if (massTouched || !t?.hasModel()) return; const g = t.volumeMm3() * 0.00124 * 0.33; if (g > 0) { draft.massGrams = Math.max(0.1, Math.round(g * 10) / 10); draft.massSource = 'estimated'; } }
  async function autoHoles() {
    const t = await load3d(); if (!t.hasModel()) return 0; let found; try { found = findHoles(t.edges()); } catch { found = []; } let added = 0;
    for (const h of found) { if (draft.frames.some(f => f.kind === 'hole' && Math.hypot(f.pos[0] - h.center[0], f.pos[1] - h.center[1], f.pos[2] - h.center[2]) < 0.3)) continue; draft.addFrame({ pos: h.center, dir: h.axis, kind: 'hole', diameter: h.radius * 2 }); added++; }
    renderFrames(); t.drawGizmos(); t.draw(); return added;
  }
  /** Bring in a file from anywhere (the list, a drop on the 3D view): go to the import screen first. */
  async function startImport(file) { if (!file) return; if (view !== 'assembly') await show('assembly'); if (mode !== 'part') await setMode('part'); await importFile(file); }
  /** Several files at once: each becomes a saved part (holes found, the Units / Up choices below applied to all); a single file opens for checking as before. */
  async function startImportMany(files) {
    files = [...files || []].filter(Boolean); if (files.length < 2) return startImport(files[0]);
    if (view !== 'assembly') await show('assembly'); if (mode !== 'part') await setMode('part');
    let ok = 0; const bad = [];
    for (let i = 0; i < files.length; i++) {
      say(`Importing ${i + 1} of ${files.length}: ${files[i].name}…`);
      if (await importFile(files[i]) && await savePart({ add: false, quiet: true })) ok++; else bad.push(files[i].name);
    }
    syncForm();
    say(`Saved ${ok} of ${files.length} models to your 3D parts list.${bad.length ? ` Skipped: ${bad.slice(0, 4).join(', ')}${bad.length > 4 ? '…' : ''}.` : ''} Check each one's size and mass in the list.`, !ok);
  }
  importBtn.addEventListener('click', () => fileIn.click());
  fileIn.addEventListener('change', () => { const fs = [...fileIn.files]; fileIn.value = ''; if (fs.length) startImportMany(fs); });
  ghBtn.addEventListener('click', () => githubPicker());
  /** A small window: paste a repository / folder / file link, tick the models, import. */
  function githubPicker() {
    const back = el('div', { className: 'asm-gh-back' }), box = el('div', { className: 'asm-gh', role: 'dialog', ariaLabel: 'Import models from GitHub' });
    const url = el('input', { type: 'text', placeholder: 'github.com/owner/repo  (or a folder or file link)', ariaLabel: 'GitHub link', id: 'asmGhUrl' }), find = el('button', { type: 'button', className: 'asm-btn primary', textContent: 'Find models', id: 'asmGhFind' });
    const info = el('div', { className: 'asm-gh-info', textContent: 'Public repositories only. Paste a link to a repository, a folder inside it, or one file.' }), list = el('div', { className: 'asm-gh-list' });
    const all = el('button', { type: 'button', className: 'asm-btn', textContent: 'Select all', hidden: true }), go = el('button', { type: 'button', className: 'asm-btn primary', textContent: 'Import selected', hidden: true, id: 'asmGhGo' }), close = el('button', { type: 'button', className: 'asm-btn', textContent: 'Close' });
    box.append(el('h3', { textContent: 'Import from GitHub' }), el('div', { className: 'asm-row' }, url, find), info, list, el('div', { className: 'asm-row' }, all, go, close)); back.append(box); document.body.append(back);
    const shut = () => back.remove(); close.addEventListener('click', shut); back.addEventListener('mousedown', e => { if (e.target === back) shut(); }); url.focus();
    let target = null, found = null;
    const boxes = () => [...list.querySelectorAll('input[type=checkbox]')];
    const count = () => { const n = boxes().filter(b => b.checked).length; go.textContent = n ? `Import ${n} selected` : 'Import selected'; go.disabled = !n; };
    const search = async () => {
      target = parseGithubUrl(url.value); list.textContent = ''; all.hidden = go.hidden = true;
      if (!target) { info.textContent = 'That does not look like a GitHub link. Try github.com/owner/repo.'; info.classList.add('bad'); return; }
      info.classList.remove('bad'); info.textContent = 'Looking…';
      try {
        found = await listModels(target);
        info.textContent = found.files.length ? `${found.files.length} model${found.files.length > 1 ? 's' : ''} found${found.truncated ? ' (the repository is very large, so this list may be incomplete)' : ''}. Tick the ones you want.` : 'No STL, OBJ, GLB or glTF files found there.';
        for (const f of found.files) { const cb = el('input', { type: 'checkbox' }); cb.dataset.path = f.path; cb.addEventListener('change', count); list.append(el('label', { className: 'asm-gh-row' }, cb, el('span', { textContent: f.path }), el('em', { textContent: f.size ? `${(f.size / 1e6).toFixed(1)} MB` : '' }))); }
        all.hidden = go.hidden = !found.files.length; if (found.files.length === 1) boxes()[0].checked = true; count();
      } catch (e) { info.textContent = e?.message || String(e); info.classList.add('bad'); }
    };
    find.addEventListener('click', search); url.addEventListener('keydown', e => { if (e.key === 'Enter') search(); });
    all.addEventListener('click', () => { const on = boxes().some(b => !b.checked); boxes().forEach(b => { b.checked = on; }); all.textContent = on ? 'Clear' : 'Select all'; count(); });
    go.addEventListener('click', async () => {
      const picks = found.files.filter(f => boxes().some(b => b.checked && b.dataset.path === f.path)), files = [];
      go.disabled = true; for (let i = 0; i < picks.length; i++) { info.textContent = `Downloading ${i + 1} of ${picks.length}: ${picks[i].name}…`; try { files.push(await fetchModel(target, found.ref, picks[i])); } catch (e) { info.textContent = e?.message || String(e); info.classList.add('bad'); } }
      shut(); if (files.length) startImportMany(files);
    });
  }
  // dropping a file onto the stage works too
  stage.addEventListener('dragover', e => e.preventDefault());
  stage.addEventListener('drop', e => { e.preventDefault(); const fs = [...(e.dataTransfer?.files || [])]; if (fs.length) startImportMany(fs); });

  // ── forms ─────────────────────────────────────────────────────
  function say(text, bad = false) { msg.textContent = text; msg.classList.toggle('bad', !!bad); }
  function syncForm() {
    nameIn.value = draft.name; unitsSel.value = draft.model.units; upSel.value = draft.model.up; massIn.value = draft.massGrams; massSrc.value = draft.massSource;
    const s = draft.sizeMm; dimsEl.textContent = s ? `Size from the model: ${s.map(v => +v.toFixed(2)).join(' × ')} mm (check this against the real part).` : 'No model yet.';
  }
  nameIn.addEventListener('input', () => { draft.name = nameIn.value; });
  massIn.addEventListener('input', () => { draft.massGrams = massIn.value; massTouched = true; if (massSrc.value === 'estimated' && massIn.value !== '') { draft.massSource = 'measured'; massSrc.value = 'measured'; } });
  massSrc.addEventListener('change', () => { draft.massSource = massSrc.value; });
  unitsSel.addEventListener('change', () => { draft.setUnits(unitsSel.value); three?.applyUnits(true); estimateMass(three); syncForm(); });
  upSel.addEventListener('change', () => { draft.model.up = upSel.value; three?.applyUnits(true); estimateMass(three); syncForm(); });

  function numField(label, value, onChange, { step = 'any', min = 0 } = {}) {
    const i = el('input', { type: 'number', step, min, value: value ?? '' }); i.addEventListener('change', () => onChange(i.value === '' ? '' : Number(i.value)));
    return el('label', { className: 'asm-mini' }, el('span', { textContent: label }), i);
  }
  function renderFrames() {
    framesEl.replaceChildren();
    if (!draft.frames.length) framesEl.append(el('p', { className: 'asm-note', textContent: 'No connection points yet.' }));
    for (const f of draft.frames) {
      const card = el('div', { className: `asm-frame${f.id === draft.selected ? ' sel' : ''}`, tabIndex: 0 });
      card.dataset.frame = f.id;
      card.addEventListener('click', e => { if (e.target.closest('input,select,button')) return; draft.selected = f.id; renderFrames(); three?.drawGizmos(); three?.draw(); });
      const idIn = el('input', { type: 'text', value: f.id, className: 'asm-frame-id', ariaLabel: 'Frame name' });
      idIn.addEventListener('change', () => { draft.updateFrame(f.id, { id: idIn.value }); renderFrames(); three?.drawGizmos(); three?.draw(); });
      const kind = el('select', { ariaLabel: 'Kind' }, ...FRAME_KINDS.map(k => el('option', { value: k, textContent: k, selected: k === f.kind })));
      kind.addEventListener('change', () => { draft.updateFrame(f.id, { kind: kind.value }); renderFrames(); three?.drawGizmos(); three?.draw(); });
      const del = el('button', { type: 'button', className: 'asm-x', textContent: '✕', title: 'Remove this frame', ariaLabel: `Remove ${f.id}` });
      del.addEventListener('click', () => { draft.removeFrame(f.id); renderFrames(); three?.drawGizmos(); three?.draw(); });
      card.append(el('div', { className: 'asm-row' }, idIn, kind, del));
      const fields = el('div', { className: 'asm-row wrap' });
      const redraw = () => { three?.drawGizmos(); three?.draw(); };
      if (['hole', 'shaft', 'horn'].includes(f.kind)) fields.append(numField('⌀ mm', f.diameter, v => { draft.updateFrame(f.id, { diameter: v }); redraw(); }, { min: 0 }));
      if (f.kind === 'hole') {
        const th = el('select', { ariaLabel: 'Thread' }, el('option', { value: '', textContent: 'no thread' }), ...Object.keys(THREADS).map(t => el('option', { value: t, textContent: t.replace('_', '.'), selected: t === f.thread })));
        th.addEventListener('change', () => { const c = PartDraft.clearanceFor(th.value); draft.updateFrame(f.id, { thread: th.value }); if (c && !f.diameter) draft.updateFrame(f.id, { diameter: c }); renderFrames(); redraw(); });
        fields.append(el('label', { className: 'asm-mini' }, el('span', { textContent: 'thread' }), th));
      }
      const src = el('select', { ariaLabel: 'Where this came from' }, ...SOURCES.map(s => el('option', { value: s, textContent: s, selected: s === f.source })));
      src.addEventListener('change', () => draft.updateFrame(f.id, { source: src.value }));
      fields.append(el('label', { className: 'asm-mini' }, el('span', { textContent: 'from' }), src));
      card.append(fields, el('div', { className: 'asm-pos', textContent: `at ${f.pos.map(v => +v.toFixed(1)).join(', ')} mm` }));
      framesEl.append(card);
    }
  }

  // ── saving ────────────────────────────────────────────────────
  async function savePart({ add = true, quiet = false } = {}) {
    const v = draft.validate();
    if (!v.ok) return say(`Not saved: ${v.errors.slice(0, 3).join(' ')}`, true), false;
    if (!stagedMesh && !(await getMesh(`${v.part.id}/${v.part.model.file}`))) return say('Import a model first.', true), false;
    const list = libraryParts().filter(p => p.id !== v.part.id); list.unshift(v.part); saveLibrary(list.slice(0, 80));
    if (stagedMesh) await putMesh(`${v.part.id}/${v.part.model.file}`, stagedMesh);
    renderLibrary(); const pv = provenanceOf(v.part); if (!add) return true;
    say(`Saved “${v.part.name}”.${pv.verified ? '' : ` Still estimated: ${pv.estimated.slice(0, 4).join(', ')}${pv.estimated.length > 4 ? '…' : ''} — measure and mark them when you can.`}`);
    const made = findPart(v.part.id); if (made) { await setMode('build'); await addToScene(made); bsay(`“${v.part.name}” is saved in your 3D parts list and added to the scene.`); }
    return true;
  }
  saveBtn.addEventListener('click', () => savePart());
  exportBtn.addEventListener('click', () => {
    const v = draft.validate(); if (!v.ok) return say(`Cannot export yet: ${v.errors.slice(0, 3).join(' ')}`, true);
    const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(v.part, null, 1)], { type: 'application/json' })), download: `${v.part.id}.circuitbench-part.json` }); a.click(); URL.revokeObjectURL(a.href);
  });
  async function openPart(part) {
    let buf = await getMesh(`${part.id}/${part.model.file}`);
    if (!buf) return say('The model file for this part is not stored in this browser (re-import it, then save again).', true);
    const t = await load3d();
    const obj = await parseModel(t.THREE, { name: part.model.file }, buf);
    draft.load(part); t.setModel(obj); hint.hidden = true; stagedMesh = buf;
    draft.rawSize = null; t.applyUnits(true); draft.sizeMm = part.dims?.size || draft.sizeMm;
    syncForm(); renderFrames(); t.drawGizmos(); t.draw(); say(`Opened “${part.name}”.`);
  }
  function renderLibrary() {
    const list = libraryParts(); libEl.replaceChildren();
    if (!list.length) libEl.append(el('p', { className: 'asm-note', textContent: 'Parts you save appear here.' }));
    for (const p of list) {
      const open = el('button', { type: 'button', className: 'asm-lib-open', textContent: p.name, title: `${p.frames.length} frames · ${p.mass.grams} g` });
      open.addEventListener('click', () => openPart(p));
      const pv = provenanceOf(p), del = el('button', { type: 'button', className: 'asm-x', textContent: '✕', title: 'Delete this part', ariaLabel: `Delete ${p.name}` });
      del.addEventListener('click', async () => { saveLibrary(libraryParts().filter(q => q.id !== p.id)); await delMesh(`${p.id}/${p.model.file}`); renderLibrary(); });
      libEl.append(el('div', { className: 'asm-lib-row' }, open, el('span', { className: `asm-badge${pv.verified ? ' ok' : ''}`, textContent: pv.verified ? 'verified' : 'estimated', title: pv.verified ? '' : pv.estimated.join(', ') }), del));
    }
  }

  // ── building: move parts with handles or the mouse; join holes by dragging them together or with the Join tool ─────
  const asm = new Assembly(), objCache = new Map(), LEGACY_SCENE_KEY = 'circuitbench:robot-scene';
  // Each project keeps its own 3D scene. (It used to be one scene shared by every project, so opening a new project showed the last project's parts, and deleting them here deleted them there.)
  const legacyBox = el('div', { className: 'asm-note', id: 'asmLegacy', hidden: true });
  let sceneFor = null, restoreToken = 0; const sceneKey = () => `${LEGACY_SCENE_KEY}:${sceneFor || 'none'}`;
  const PALETTE = [0xb8c4cc, 0x7fb3d5, 0xe8b26a, 0x9ccc9c, 0xd59fb8, 0xb7a3d8, 0xd9d27a, 0x8fd0c8], hex = n => `#${n.toString(16).padStart(6, '0')}`;
  const colourOf = inst => PALETTE[(parseInt(String(inst.id).split('#')[1], 10) - 1 + PALETTE.length) % PALETTE.length];
  const group = new Set(), groupBoxes = []; let boxMode = true;
  let anchorId = null, selected = null, drag = null, snapShow = null, attached = false, history = [], future = [], thumbs = new Map(), tip = null, xray = false, checkOn = false, joinMode = false, joinFirst = null, hoverInst = null, spotMode = false;
  const linkEl = el('div', { className: 'asm-link', id: 'asmLink', hidden: true });
  const cards = el('div', { className: 'asm-cards', id: 'asmCards' }), selBox = el('div', { className: 'asm-sel', id: 'asmSel', hidden: true }), instList = el('div', { className: 'asm-insts', id: 'asmInst' }), mateList = el('div', { className: 'asm-lib', id: 'asmMates' }), bomEl = el('div', { className: 'asm-note', id: 'asmBom' }), bomBtn = el('button', { type: 'button', className: 'asm-btn', id: 'asmBomExport', textContent: 'Export parts list (CSV)', hidden: true }), droneEl = el('div', { className: 'asm-drone', id: 'asmDrone', hidden: true });
  const bnote = el('p', { className: 'asm-msg', id: 'asmBuildMsg', role: 'status' }), probEl = el('div', { className: 'asm-problems', id: 'asmProblems', hidden: true });
  buildBox.append(
    el('p', { className: 'asm-note', textContent: 'Click a part to add it, or drag it into the scene. Drag a part by its body or its arrows; near a hole on another part it snaps on. Or press “Join holes” and click two holes. Have your own STL, OBJ or glTF file? Drop it on the 3D view or use “Import your own 3D part”.' }), bnote, probEl, selBox,
    legacyBox, linkEl, droneEl, el('h4', { textContent: 'In the scene' }), instList, el('h4', { textContent: 'Joints' }), mateList, bomEl, bomBtn);
  const bsay = (t, bad) => { bnote.textContent = t; bnote.classList.toggle('bad', !!bad); };
  const dyn = new Map();                                                   // drone parts, made from their ids on demand
  const genPart = id => { if (dyn.has(id)) return dyn.get(id); const raw = makeDronePart(id) || makeKitPart(id), v = raw && validateRobotPart(raw); if (!v?.ok) return null; const p = { ...v.part, drone: raw.drone, kit: raw.kit, generated: true }; dyn.set(id, p); return p; };
  const everyPart = () => [...libraryParts(), ...DRONE_PRESETS.map(([, id]) => genPart(id)).filter(Boolean), ...PLANE_PRESETS.filter(([, id]) => !DRONE_PRESETS.some(d => d[1] === id)).map(([, id]) => genPart(id)).filter(Boolean), ...KIT_PRESETS.map(([, id]) => genPart(id)).filter(Boolean)];
  const findPart = id => everyPart().find(p => p.id === id) || genPart(id);
  // the floating bar over the 3D view
  const mkBtn = (label, title, fn, id) => { const b = el('button', { type: 'button', className: 'asm-tool', textContent: label, title, ariaLabel: title, id }); b.addEventListener('click', fn); return b; };
  const spotBtn = mkBtn('Add spots', 'Mark connection spots on a part\'s surface, where there is no hole. Click a part to add one, click a spot to remove it. Then use Join holes to fasten two spots together.', () => setSpot(!spotMode), 'asmSpot');
  const joinBtn = mkBtn('Join holes', 'Click a hole on one part, then a hole on another (J)', () => setJoin(!joinMode), 'asmJoin'), xrayBtn = mkBtn('X-ray', 'See through the parts', () => { xray = !xray; xrayBtn.classList.toggle('on', xray); render(); }, 'asmXray');
  const checkBtn = mkBtn('Check my build', 'List what looks wrong: loose parts, parts through each other, joints that came apart', () => { checkOn = !checkOn; checkBtn.classList.toggle('on', checkOn); render(); }, 'asmCheck');
  const boxBtn = mkBtn('Box select', 'On: drag on empty space to draw a box round parts and select them, and right-drag to look around. Off: drag on empty space to look around.', () => { boxMode = !boxMode; boxBtn.classList.toggle('on', boxMode); boxBtn.setAttribute('aria-pressed', String(boxMode)); render(); }, 'asmBoxSelect'); boxBtn.classList.add('on'); boxBtn.setAttribute('aria-pressed', 'true');
  const toolbarEl = el('div', { className: 'asm-floating', hidden: true },
    mkBtn('Fit', 'Fit the whole build in view (the cube in the corner turns the view)', () => fitScene(), 'asmFit'),
    el('span', { className: 'asm-tsep' }), mkBtn('Select all', 'Select the whole build to move or turn it (Ctrl+A). Or hold Shift and drag a box round some parts.', () => selectAll(), 'asmSelectAll'), boxBtn, spotBtn, joinBtn, checkBtn, xrayBtn, mkBtn('Drop all', 'Lower the whole model until its lowest point rests on the floor (everything stays where it is relative to everything else)', () => dropAll(), 'asmDropAll'));
  const helpEl = el('div', { className: 'asm-help', hidden: true });
  // the circuit ↔ frame link: put the circuit's battery, board, motors and camera on the frame as 3D parts, and say what is still missing either way
  const circuitParts = () => editor.state?.parts || [];
  const circuitHasBodies = () => { const r = circuitRoles(circuitParts()); return circuitHasBodiesAny(circuitParts()) || !!(r.wheelmotor.length || r.motor.length || r.battery.length || r.aio.length || r.fc.length || r.esc.length || r.camera.length); };
  const sceneFacts = () => { let boxes = null; try { boxes = worldBoxes(); } catch { /* the 3D view is not ready: the plan then does not know what is already on a plate */ } return ({ instances: asm.instances.map(i => ({ id: i.id, box: boxes?.[i.id] || null, part: i.part.id, name: i.part.name, kind: i.part.drone?.kind || i.part.kit?.kind || null, frames: i.part.frames.map(f => f.id), wheelbase: i.part.drone?.wheelbase })), mates: asm.mates.map(m => ({ a: m.a, b: m.b }))  }); };
  const fromCircuitBtn = mkBtn('Put my circuit on the frame', 'Adds a 3D part for each drone part in your circuit (battery, flight controller, ESC, motors, camera) and fastens it to a frame, so the circuit and the robot are the same thing.', async () => {
    const plan = planFromCircuit(circuitParts(), sceneFacts());
    if (!plan) return bsay('Your circuit has no battery, motors, flight controller, ESC or camera yet. Add them in the Build step first.', true);
    if (!plan.actions.length) return bsay(plan.explanation);
    const out = await ai.run(plan.actions); bsay(`${plan.explanation}${out.warnings.length ? ` ${out.warnings[0]}` : ''}`, !out.done); renderLink();
  }, 'asmFromCircuit'); fromCircuitBtn.classList.add('asm-tool-main');
  function renderLink() {
    const has = circuitHasBodies(); fromCircuitBtn.hidden = !has; const rows = linkReport(circuitParts(), sceneFacts());
    linkEl.hidden = !rows.length; linkEl.replaceChildren(); if (!rows.length) return;
    linkEl.append(el('h4', { textContent: 'Circuit ↔ frame' }));
    for (const r of rows) linkEl.append(el('div', { className: 'asm-link-row' }, el('span', { className: `asm-dot ${r.state === 'on' ? 'ok' : r.state === 'none' ? '' : 'warn'}` }), el('span', { textContent: r.text })));
  }
  toolbarEl.prepend(fromCircuitBtn, el('span', { className: 'asm-tsep' }));
  // Circuit + 3D (the side-by-side step): the 3D half is a picture of the robot first. Only "Put my circuit on the frame" and "Fit" stay on view; the other tools sit behind "More", and the
  // panel with the checks and the selected part slides in over the picture from "Details" (and by itself when a part is picked). Every other step keeps the full toolbar and the column.
  const moreWrap = el('div', { className: 'asm-more' });
  for (const n of [...toolbarEl.children]) if (!['asmFromCircuit', 'asmFit'].includes(n.id) && !n.classList.contains('asm-tsep')) moreWrap.append(n);
  const moreBtn = mkBtn('More', 'Selecting, joining and checking tools', () => { moreBtn.classList.toggle('on', pane.classList.toggle('more-open')); }, 'asmMore');
  const detailsBtn = mkBtn('Details', 'The checks, the parts in the scene and the selected part', () => { detailsBtn.classList.toggle('on', pane.classList.toggle('side-open')); }, 'asmDetails');
  toolbarEl.append(moreBtn, detailsBtn, moreWrap);
  stage.addEventListener('pointerdown', () => { pane.classList.remove('more-open'); moreBtn.classList.remove('on'); });
  addEventListener('cb-stage', () => { pane.classList.remove('more-open', 'side-open'); moreBtn.classList.remove('on'); detailsBtn.classList.remove('on'); });
  let lastPicked = null;
  // opening Circuit + 3D with an empty 3D scene builds the whole model from the circuit, so the circuit and the robot start out as one thing
  let autoBusy = false;
  addEventListener('cb-stage', e => {
    if (e.detail !== 'together' || autoBusy) return; autoBusy = true;
    (async () => {
      try {
        for (let k = 0; k < 40 && restoredFor !== sceneKey(); k++) await new Promise(r => setTimeout(r, 250));                 // wait for the saved scene to load: only an empty scene is built
        if (restoredFor !== sceneKey() || asm.instances.length || !circuitHasBodies()) return;
        const plan = planFromCircuit(circuitParts(), sceneFacts()); if (!plan?.actions.length) return;
        const out = await ai.run(plan.actions); bsay(plan.explanation, !out.done); renderLink(); fitScene();
      } catch { /* the button does the same by hand */ } finally { autoBusy = false; }
    })();
  });
  editor.on?.('change', () => { renderLink(); paintEmpty(); });
  // pick a part in the circuit and its body lights up here; pick a body here and its part is picked in the circuit (the two views of one robot)
  let linking = false;
  editor.on?.('select', sel => {
    if (linking || !sel || sel.kind !== 'part') return; const id = bodyForPart(circuitParts(), sceneFacts(), sel.id); if (!id || id === selected) return;
    linking = true; try { select(id); } finally { linking = false; }
  });
  const pickInCircuit = instId => {
    if (linking || !instId) return; const pid = partForBody(circuitParts(), sceneFacts(), instId); if (!pid || (editor.sel?.kind === 'part' && editor.sel.id === pid)) return;
    linking = true; try { editor.select({ kind: 'part', id: pid }); } finally { linking = false; }
  };
  // the 3D parts list lives in the same right-hand Parts panel as the electronics list (it shows only in Assembly and Test)
  const robotDock = el('div', { id: 'robotParts', role: 'region', ariaLabel: '3D parts' }), dockSearch = el('input', { type: 'search', placeholder: 'Search 3D parts', ariaLabel: 'Search 3D parts', className: 'asm-dock-search', id: 'robotPartsSearch', autocomplete: 'off' });
  robotDock.append(dockSearch, cards); document.getElementById('partsPanel')?.append(robotDock);
  const dockImport = el('button', { type: 'button', className: 'asm-btn primary asm-dock-import', id: 'asmDockImport', textContent: 'Import your own 3D parts…', title: 'STL, OBJ, GLB or glTF. Pick or drop several at once.' });
  dockImport.addEventListener('click', () => fileIn.click()); const dockGh = el('button', { type: 'button', className: 'asm-btn asm-dock-import', id: 'asmDockGithub', textContent: 'Import from GitHub…' }); dockGh.addEventListener('click', () => githubPicker()); robotDock.insertBefore(dockImport, dockSearch); robotDock.insertBefore(dockGh, dockSearch); robotDock.append(fileIn);
  dockSearch.addEventListener('input', () => renderCards());
  // "Make a drone part": a few numbers in, a real part (with its holes and weight) out. Nothing is stored; the numbers live in the part's name.
  const bField = (label, input, id) => { input.id = id; return el('label', { className: 'asm-field' }, el('span', { textContent: label }), input); };
  const bNum = (v, o = {}) => el('input', { type: 'number', value: v ?? '', ...o }), bSel = (opts, v) => { const x = el('select', {}, ...opts.map(o => el('option', { value: o, textContent: o, selected: String(o) === String(v) }))); return x; };
  const bld = el('details', { className: 'asm-builder', id: 'asmBuilder' }, el('summary', { textContent: 'Make a servo or drone part…' })), bBody = el('div', { className: 'asm-builder-body' }), dKind = bSel(['Servo', 'Motor', 'Prop', 'Battery', 'Frame', 'Standoff'], 'Servo');
  dKind.id = 'asmBKind'; dKind.ariaLabel = 'What to make'; bld.append(el('label', { className: 'asm-field' }, el('span', { textContent: 'Part' }), dKind), bBody); robotDock.insertBefore(bld, cards);
  const bMsg = el('p', { className: 'asm-note', id: 'asmBMsg', role: 'status' });
  function paintBuilder() {
    const k = dKind.value; bBody.replaceChildren(); let make = null;
    if (k === 'Servo') {
      // pick a size class (the ear and screw pattern come with it), type the model if you know it, measure the case only if it is a different size
      const clsIds = Object.keys(SERVO_CLASSES), cls = el('select', { id: 'asmSvClass', ariaLabel: 'Servo size' }, ...clsIds.map(c => el('option', { value: c, textContent: SERVO_CLASSES[c].label }))), blurb = el('p', { className: 'asm-note', id: 'asmSvBlurb' });
      const model = el('input', { type: 'text', placeholder: 'e.g. MG995 or DS3225 (optional)', id: 'asmSvModel', autocomplete: 'off' }), found = el('p', { className: 'asm-note', id: 'asmSvFound', role: 'status' });
      const L = bNum('', { step: 0.1, min: 12 }), W = bNum('', { step: 0.1, min: 6 }), H = bNum('', { step: 0.1, min: 10 }), T = bNum('', { step: 0.5, min: 0.1 }), S = bNum('', { step: 0.01, min: 0.02 }), V = bNum('', { step: 0.1, min: 3 });
      const base = () => SERVOS[SERVO_CLASSES[cls.value].base], paint = known => {
        const b = base(); blurb.textContent = SERVO_CLASSES[cls.value].blurb; L.placeholder = `${b.L} (typical)`; W.placeholder = `${b.W} (typical)`; H.placeholder = `${b.H} (typical)`;
        T.placeholder = `${known?.torque ?? +(b.torque / 0.0980665).toFixed(1)} (typical)`; S.placeholder = `${known?.speed ?? +(60 / b.speed).toFixed(2)} (typical)`; V.placeholder = `${known?.volts ?? b.volts} (typical)`;
      };
      let known = null; cls.addEventListener('change', () => paint(known = null));
      model.addEventListener('input', () => { const f = findKnownServo(model.value); known = f?.over || null; if (f) { cls.value = f.cls; found.textContent = `Found ${f.name}: using the ${SERVO_CLASSES[f.cls].label.split(' (')[0]} size.`; } else found.textContent = model.value.trim() ? 'I do not know that model yet. Pick the closest size, then measure the case below.' : ''; paint(known); });
      paint(null);
      const pic = el('div', { className: 'asm-svpic', innerHTML: '<svg viewBox="0 0 220 90" width="220" height="90" role="img" aria-label="Measure A along the case, B across it, C its height"><rect x="40" y="26" width="110" height="46" rx="3" fill="#cfd8dc" stroke="#455a64"/><rect x="18" y="40" width="154" height="8" fill="#b0bec5" stroke="#455a64"/><circle cx="138" cy="22" r="6" fill="#eceff1" stroke="#455a64"/><g stroke="#c0392b" fill="#c0392b" font-size="11" font-family="sans-serif"><path d="M40 82H150" fill="none"/><text x="92" y="89">A length</text><path d="M158 26V72" fill="none"/><text x="162" y="52">C</text></g></svg><div>A: case length, not counting the ears (the two flaps). B: case width. C: from the bottom to the top of the case, not counting the shaft.</div>' });
      const adv = el('details', { className: 'asm-adv' }, el('summary', { textContent: 'My servo is a different size / has different numbers' }), pic, bField('A · case length, mm', L, 'asmSvL'), bField('B · case width, mm', W, 'asmSvW'), bField('C · case height, mm', H, 'asmSvH'), bField('Strength on the label, kg·cm', T, 'asmSvT'), bField('Speed on the label, seconds per 60°', S, 'asmSvS'), bField('Voltage, V', V, 'asmSvV'));
      bBody.append(bField('Size', cls, 'asmSvClass'), blurb, bField('Model (optional)', model, 'asmSvModel'), found, adv);
      make = () => { const n = x => (Number(x.value) > 0 ? Number(x.value) : undefined); return servoId(cls.value, { L: n(L), W: n(W), H: n(H), torque: n(T) ?? known?.torque, speed: n(S) ?? known?.speed, volts: n(V) ?? known?.volts }); };
    } else if (k === 'Motor') {
      const size = bSel(MOTOR_SIZE_LIST, '2207'), kv = bNum(MOTOR_SIZES['2207'].kvRef, { step: 50, min: 100 }), R = bNum('', { step: 1, min: 1 }), I0 = bNum('', { step: 0.05, min: 0.05 }), M = bNum('', { step: 0.1, min: 0.1 }), A = bNum('', { step: 1, min: 1 }), info = el('p', { className: 'asm-note' });
      const typical = () => { const m = makeMotor({ size: size.value, kv: Number(kv.value) }); R.placeholder = `${Math.round(m.resistance * 1000)} (typical)`; I0.placeholder = `${m.noLoadAmps.toFixed(2)} (typical)`; M.placeholder = `${m.massGrams} (typical)`; A.placeholder = `${m.maxAmps} (typical)`; const s = MOTOR_SIZES[size.value]; info.textContent = `Stator ${s.stator[0]} × ${s.stator[1]} mm · mounts ${s.mount.pattern.join('×')} mm with ${s.mount.screw.replace('_', '.')} · usually ${s.cells[0] === s.cells[1] ? s.cells[0] : s.cells.join('–')}S`; };
      size.addEventListener('change', () => { kv.value = MOTOR_SIZES[size.value].kvRef; typical(); }); kv.addEventListener('input', typical); typical();
      const adv = el('details', { className: 'asm-adv' }, el('summary', { textContent: 'Advanced (your own motor data)' }), bField('Winding resistance, mΩ', R, 'asmBR'), bField('No-load current, A', I0, 'asmBI'), bField('Mass, g', M, 'asmBM'), bField('Max current, A', A, 'asmBA'));
      bBody.append(bField('Size (stator, mm)', size, 'asmBSize'), bField('Kv (rpm per volt)', kv, 'asmBKv'), info, adv);
      make = () => { const over = {}; if (Number(R.value) > 0) over.resistance = Number(R.value) / 1000; if (Number(I0.value) > 0) over.noLoadAmps = Number(I0.value); if (Number(M.value) > 0) over.massGrams = Number(M.value); if (Number(A.value) > 0) over.maxAmps = Number(A.value); return motorId({ size: size.value, kv: Number(kv.value), over }); };
    } else if (k === 'Prop') {
      const dia = bNum(5, { step: 0.1, min: 0.8, max: 12 }), pitch = bNum(4.3, { step: 0.1, min: 0.5, max: 10 }), bl = bSel([2, 3, 4, 5, 6], 3), bore = bNum('', { step: 0.5, min: 0.8 }); dia.addEventListener('input', () => { bore.placeholder = `${defaultBore(Number(dia.value))} (typical)`; }); bore.placeholder = `${defaultBore(5)} (typical)`;
      bBody.append(bField('Diameter, in', dia, 'asmBPD'), bField('Pitch, in', pitch, 'asmBPP'), bField('Blades', bl, 'asmBPB'), bField('Bore, mm (must match the shaft)', bore, 'asmBPBore'));
      make = () => `prop-${Number(dia.value)}x${Number(pitch.value)}x${bl.value}-b${Number(bore.value) > 0 ? Number(bore.value) : defaultBore(Number(dia.value))}`;
    } else if (k === 'Battery') {
      const cells = bSel([1, 2, 3, 4, 5, 6], 4), mah = bNum(1500, { step: 50, min: 100 }), c = bNum(75, { step: 5, min: 10 });
      const bl = bNum('', { step: 0.5, min: 10 }), bw = bNum('', { step: 0.5, min: 5 }), bh = bNum('', { step: 0.5, min: 3 }), sizeNote = el('p', { className: 'asm-note', id: 'asmBBNote' });
      const typ = () => { const b = makeBattery({ cells: Number(cells.value), mAh: Number(mah.value) || 1500, c: Number(c.value) || 75 }); [bl.placeholder, bw.placeholder, bh.placeholder] = b.sizeMm.map(v => `${v} (estimated)`); sizeNote.textContent = `Without your numbers the size is a guess from the capacity (about ${b.sizeMm.join(' × ')} mm, ${Math.round(b.massGrams)} g). Measure the pack and type its size below if yours differs.`; };
      for (const x of [cells, mah, c]) x.addEventListener('input', typ); typ();
      bBody.append(bField('Cells (S)', cells, 'asmBBS'), bField('Capacity, mAh', mah, 'asmBBM'), bField('Discharge rating, C', c, 'asmBBC'), sizeNote, el('details', { className: 'asm-adv' }, el('summary', { textContent: 'My pack is a different size' }), bField('Length, mm', bl, 'asmBBL'), bField('Width, mm', bw, 'asmBBW'), bField('Height, mm', bh, 'asmBBH')));
      make = () => `battery-${cells.value}s-${Math.round(Number(mah.value))}-${Math.round(Number(c.value))}${[bl, bw, bh].every(x => Number(x.value) > 0) ? `-${Number(bl.value)}x${Number(bw.value)}x${Number(bh.value)}` : ''}`;
    } else if (k === 'EDF') {
      const dia = bNum(50, { step: 1, min: 25, max: 120 }), g = bNum('', { step: 1, min: 5 }), note = el('p', { className: 'asm-note' });
      const typ = () => { g.placeholder = `${Math.round(70 * (Number(dia.value) / 50) ** 3)} (estimated)`; note.textContent = 'Fan diameter is the size on the box (a "50 mm" EDF is 50). The duct length and weight are guesses: weigh yours and type it below.'; }; dia.addEventListener('input', typ); typ();
      bBody.append(bField('Fan diameter, mm', dia, 'asmBED'), note, bField('Weight with motor, g (optional)', g, 'asmBEM')); make = () => `edf-${Number(dia.value)}${Number(g.value) > 0 ? `-m${Number(g.value)}` : ''}`;
    } else if (k === 'Flight controller') {
      const L = bNum(36, { step: 0.5, min: 12, max: 90 }), W = bNum(36, { step: 0.5, min: 12, max: 90 }), px = bNum(30.5, { step: 0.5, min: 6 }), py = bNum(30.5, { step: 0.5, min: 6 }), g = bNum('', { step: 0.5, min: 0.5 });
      bBody.append(el('p', { className: 'asm-note', textContent: 'Type the size of your board from its datasheet or a ruler. Hole spacing is centre to centre.' }), bField('Board length, mm', L, 'asmBFL'), bField('Board width, mm', W, 'asmBFWd'), bField('Hole spacing across, mm', px, 'asmBFPX'), bField('Hole spacing along, mm', py, 'asmBFPY'), bField('Weight, g (optional)', g, 'asmBFG'));
      make = () => `fcwing-${Number(L.value)}x${Number(W.value)}-${Number(px.value)}x${Number(py.value)}${Number(g.value) > 0 ? `-m${Number(g.value)}` : ''}`;
    } else if (k === 'Receiver') {
      const L = bNum(20, { step: 0.5, min: 8 }), W = bNum(12, { step: 0.5, min: 6 }), H = bNum(6, { step: 0.5, min: 2 });
      bBody.append(bField('Length, mm', L, 'asmBRL'), bField('Width, mm', W, 'asmBRW'), bField('Height, mm', H, 'asmBRH')); make = () => `rx-${Number(L.value)}x${Number(W.value)}x${Number(H.value)}`;
    } else if (k === 'Antenna') {
      const len = bNum(90, { step: 5, min: 15, max: 400 }); bBody.append(bField('Length, mm', len, 'asmBAL')); make = () => `antenna-${Number(len.value)}`;
    } else if (k === 'Frame') {
      const wb = bNum(220, { step: 5, min: 40 }), mp = bSel([9, 12, 16, 19, 't6.6'], 16), st = bSel(Object.keys(STACKS), '30.5');
      bBody.append(bField('Wheelbase (motor to motor), mm', wb, 'asmBFW'), bField('Motor mount, mm (t6.6 = 3-prong whoop)', mp, 'asmBFM'), bField('Stack, mm', st, 'asmBFS')); make = () => `frame-quad-${Math.round(Number(wb.value))}-${mp.value}-${st.value}`;
    } else {
      const sc = bSel(['M2', 'M3', 'M1_6'], 'M3'), h = bNum(6, { step: 1, min: 2, max: 40 }); bBody.append(bField('Screw', sc, 'asmBSS'), bField('Height, mm', h, 'asmBSH')); make = () => `standoff-${sc.value.toLowerCase()}-${Number(h.value)}`;
    }
    const go = el('button', { type: 'button', className: 'asm-btn primary', textContent: 'Add to the scene', id: 'asmBAdd' });
    go.addEventListener('click', async () => { const id = make(), p = genPart(id); if (!p) { bMsg.textContent = 'Those numbers do not make a part.'; return; } bMsg.textContent = ''; await addToScene(p); });
    bBody.append(go, bMsg);
  }
  dKind.addEventListener('change', paintBuilder); paintBuilder();
  stage.append(toolbarEl, helpEl);

  async function meshOf(part) { return getMesh(`${part.id}/${part.model.file}`); }
  /** A part's mesh in the space its holes were marked in: mm, Z up, centred in X/Y, resting on z = 0. */
  async function partObject(t, part) {          // (drone parts are drawn from their numbers instead of loaded)
    if (!objCache.has(part.id) && part.generated) { const holder = new t.THREE.Group(); holder.add(part.kit ? buildKitMesh(t.THREE, part) : buildDroneMesh(t.THREE, part)); objCache.set(part.id, holder); }
    if (!objCache.has(part.id)) {
      const buf = await meshOf(part); if (!buf) throw new Error(`The model for “${part.name}” could not be loaded.`);
      const raw = await parseModel(t.THREE, { name: part.model.file }, buf), g = new t.THREE.Group(); g.add(raw);
      g.rotation.set(part.model.up === 'y' ? Math.PI / 2 : 0, 0, 0); g.scale.setScalar(UNIT_MM[part.model.units] || 1); g.updateMatrixWorld(true);
      const b = new t.THREE.Box3().setFromObject(g), c = b.getCenter(new t.THREE.Vector3()); g.position.set(-c.x, -c.y, -b.min.z);
      const holder = new t.THREE.Group(); holder.add(g); objCache.set(part.id, holder);
    }
    const o = objCache.get(part.id).clone(true);
    o.traverse(m => { if (m.isMesh) m.material = m.userData.fixed ? m.material.clone() : new t.THREE.MeshStandardMaterial({ color: 0xb8c4cc, metalness: 0.1, roughness: 0.55, side: t.THREE.DoubleSide, emissive: 0x000000 }); });      // drone parts keep their own colours (one material each, so selecting one does not light them all)
    return o;
  }
  /** A small picture of each part for its card, drawn once with a throwaway renderer. */
  async function makeThumbs() {
    const t = await load3d(), parts = everyPart().filter(p => !thumbs.has(p.id)); if (!parts.length) return;
    const { THREE } = t; let r; try { r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); } catch { return; }
    r.setSize(120, 90); const sc = new THREE.Scene(), cam = new THREE.PerspectiveCamera(30, 120 / 90, 0.1, 5000);
    sc.add(new THREE.HemisphereLight(0xffffff, 0x667788, 1.5)); const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(100, -150, 200); sc.add(sun);
    for (const p of parts) {
      try {
        const o = await partObject(t, p); o.traverse(m => { if (m.isMesh) { if (m.userData.fixed) m.material.color.offsetHSL(0, 0, 0.22); else m.material.color.set(0x9fb0ba); } }); sc.add(o); o.updateMatrixWorld(true);
        const b = new THREE.Box3().setFromObject(o), c = b.getCenter(new THREE.Vector3()), d = Math.max(...b.getSize(new THREE.Vector3()).toArray()) * 2.6;
        cam.up.set(0, 0, 1); cam.position.set(c.x + d * 0.6, c.y - d * 0.8, c.z + d * 0.55); cam.lookAt(c); r.render(sc, cam); thumbs.set(p.id, r.domElement.toDataURL('image/png')); sc.remove(o);
      } catch { /* a part without a picture still has its name */ }
    }
    r.dispose(); r.forceContextLoss?.(); renderCards();
  }
  function renderCards() {
    cards.replaceChildren(); const q = dockSearch.value.trim().toLowerCase(); let group = null;
    // a robot that knows what it is leads with the 3D parts for it; everything else is one click away, and search always looks through all of them
    const rt = !q ? robotType(getRobotType()) : null, want = rt && !showingAll() ? parts3dFor(rt.id) : null;
    if (rt) {
      const bar = el('div', { className: 'robot-focus' }, el('span', {}, el('b', { textContent: `${rt.icon ? rt.icon + " " : ""}${rt.name}` }), document.createTextNode(want ? ' — showing the parts for it' : ' — showing every part')));
      const sw = el('button', { type: 'button', className: 'link-btn', textContent: want ? 'Show all parts' : 'Only my robot\'s parts' }); sw.addEventListener('click', () => setShowAll(!!want));
      const ch = el('button', { type: 'button', className: 'link-btn', textContent: 'Change robot' }); ch.addEventListener('click', () => editor.emit('pick-robot-type'));
      bar.append(sw, ch); cards.append(bar);
    }
    let list = everyPart().filter(p => !q || `${p.name} ${p.category || ''} ${p.id}`.toLowerCase().includes(q));
    if (want) { const at = p => { const i = want.indexOf(p.id); return i < 0 ? (p.generated ? 999 : 500) : i; }; list = list.filter(p => at(p) !== 999).sort((a, b) => at(a) - at(b)); const seen = [...new Set(list.map(p => p.category))]; list.sort((a, b) => seen.indexOf(a.category) - seen.indexOf(b.category)); }      // (the person's own saved parts stay at the top)
    for (const p of list) {
      if (p.category !== group) { group = p.category; cards.append(el('div', { className: 'group-title asm-group', textContent: group || 'Parts' })); }
      const img = thumbs.get(p.id) ? el('img', { src: thumbs.get(p.id), alt: '', draggable: false }) : el('div', { className: 'asm-thumb-empty' });
      const c = el('button', { type: 'button', className: 'asm-card', draggable: true, title: p.id === 'motor-2207-1900' ? 'Adds a motor sized for your frame and fits it onto the next free arm. You can change its size and Kv in the panel' : `${p.name} · ${p.frames.length} holes` }, img, el('span', { textContent: p.id === 'motor-2207-1900' ? 'Drone motor' : p.name }));
      c.dataset.part = p.id; c.addEventListener('click', () => addCard(p)); c.addEventListener('dragstart', e => { e.dataTransfer.setData('text/plain', `circuitbench-part:${p.id}`); e.dataTransfer.effectAllowed = 'copy'; });
      cards.append(c);
    }
  }

  /** Clicking a drone motor or prop card does what a person means: with a frame in the scene the motor is sized for that frame and fitted onto the next free arm
   *  (a prop onto the next bare motor), instead of dropping a loose 2207 beside it. With nothing to fit it to, it is simply added. */
  async function addCard(p) {
    const k = p.drone?.kind;
    if ((k === 'motor' || k === 'prop') && asm.instances.length) {
      try {
        const q = quickAssembly(k === 'motor' ? 'put 1 motor on the frame' : 'put 1 prop on a motor', await ai.snapshot());
        if (q && !q.actions.length && asm.instances.some(i => i.part.drone?.kind === 'frame') && k === 'motor') { bsay(q.explanation); return; }        // every arm already has its motor: say so instead of dropping a loose one
        if (q?.actions.length) { await ai.run(q.actions); bsay(k === 'motor' ? 'Motor sized for this frame and fitted onto the next free arm.' : 'Prop fitted onto a motor.'); return; }
      } catch { /* fall back to adding it loose */ }
    }
    return addToScene(p);
  }

  // — history, saving
  let batch = false;
  const keep = () => { if (batch) return; history.push(asm.snapshot()); if (history.length > 60) history.shift(); future = []; refreshTools(); };
  // The top bar is the one place for undo, redo and delete. In Circuit it drives the circuit (editor.js keeps it current);
  // in Assembly it drives the 3D scene; the tools that make no sense in the current tab are greyed out.
  const $t = id => document.getElementById(id);
  const refreshTools = () => syncTop();
  function syncTop() {
    if (view === 'circuit') { editor.afterStructureChange?.(); for (const id of ['selectTool', 'wireTool', 'rotateTool', 'deleteTool', 'dupTool', 'zoomOut', 'zoomFit', 'zoomIn']) { const b = $t(id); if (b) b.disabled = false; } return; }
    const build = view === 'assembly' && mode === 'build', set = (id, off, why) => { const b = $t(id); if (!b) return; b.disabled = off; if (!b.dataset.t) b.dataset.t = b.title; b.title = off && why ? `${b.dataset.t} (${why})` : b.dataset.t; };
    const none = view === 'test' ? 'not used in the Test tab' : 'circuit tool';
    set('selectTool', true, 'circuit tool'); set('wireTool', true, 'circuit tool'); set('rotateTool', true, 'circuit tool'); set('zoomOut', true, 'use the mouse wheel in 3D'); set('zoomIn', true, 'use the mouse wheel in 3D'); set('zoomFit', true, 'use Fit in the 3D view');
    set('undoTool', !build || !history.length, build ? 'nothing to undo' : none); set('redoTool', !build || !future.length, build ? 'nothing to redo' : none);
    set('deleteTool', !build || !(selected || group.size || asm.instances.length), build ? 'nothing to delete' : none); { const bin = $t('deleteTool'); if (bin && build && !bin.disabled) bin.title = selected || group.size > 1 ? 'Delete the selected part (Delete)' : 'Nothing is selected, so this clears the whole build (you can undo it)'; } set('dupTool', !build || !selected, build ? 'select a part first' : none);
  }
  function applyScene() {
    const t = three; if (!t) return;
    for (const c of [...t.sceneRoot.children]) if (!asm.instances.some(i => i.obj === c)) t.sceneRoot.remove(c);
    for (const i of asm.instances) if (i.obj && !i.obj.parent) t.sceneRoot.add(i.obj);
    if (selected && !asm.get(selected)) selected = null; joinFirst = null; render();
  }
  function undo() { if (!history.length) return; future.push(asm.snapshot()); asm.restore(history.pop()); applyScene(); }
  function redo() { if (!future.length) return; history.push(asm.snapshot()); asm.restore(future.pop()); applyScene(); }
  function save() { try { localStorage.setItem(sceneKey(), JSON.stringify({ parts: asm.instances.map(i => ({ part: i.part.id, T: i.T, ...(i.noSnap ? { noSnap: true } : {}), ...(i.part.frames.some(f => f.custom) ? { spots: i.part.frames.filter(f => f.custom).map(f => ({ id: f.id, pos: f.pos, dir: f.dir, custom: true })) } : {}) })), mates: asm.mates.map(m => ({ a: asm.instances.findIndex(i => i.id === m.a.inst), af: m.a.frame, b: asm.instances.findIndex(i => i.id === m.b.inst), bf: m.b.frame, screw: m.screw, angle: m.angle, min: m.min, max: m.max, fixed: m.fixed, ...(m.fasten ? { fasten: m.fasten } : {}) })), anchor: anchorId && asm.instances.findIndex(i => i.id === anchorId) })); try { dispatchEvent(new CustomEvent('cb-scene-saved', { detail: sceneKey().split(':').pop() })); } catch { /* no window (tests) */ } } catch { /* unsaved is fine */ } }
  /** A saved scene that cannot be opened is set aside (kept, never deleted) and the project opens empty, instead of failing every time it is opened. */
  let restoredFor = null;                                                      // the project whose saved 3D scene has been loaded, so nothing is built before that and doubled up
  async function restoreSaved() {
    const key = sceneKey();
    try { await restoreSavedRaw(); restoredFor = key; }
    catch (err) {
      restoredFor = key;
      let raw = null; try { raw = localStorage.getItem(key); } catch { /* blocked */ }
      if (raw) { try { localStorage.setItem(`circuitbench:quarantine:${Date.now()}:${key}`, raw); localStorage.removeItem(key); } catch { /* full */ } }
      window.__cbBoot?.report?.(err?.message || String(err), err?.stack, 'scene restore');
      asm.instances = []; asm.mates = []; selected = null; anchorId = null;
      bsay('This project’s 3D scene could not be opened, so it was set aside (not deleted) and the project starts empty.', true);
    }
  }
  async function restoreSavedRaw() {
    if (asm.instances.length) return; const tok = ++restoreToken; let j = null; try { j = JSON.parse(localStorage.getItem(sceneKey()) || 'null'); } catch { /* none */ }
    if (!j?.parts?.length) { legacyOffer(); return; } legacyBox.hidden = true; const t = await load3d(), ids = [];
    for (const rec of j.parts) {
      const p = findPart(rec.part); if (!p) { ids.push(null); continue; }
      try { const obj = await partObject(t, p); if (tok !== restoreToken) return; const inst = asm.add(p); inst.T = rec.T; if (rec.noSnap) inst.noSnap = true; if (rec.spots?.length) inst.part = { ...p, frames: [...p.frames, ...rec.spots] }; inst.obj = obj; inst.obj.userData.inst = inst.id; tint(inst); ids.push(inst.id); } catch { ids.push(null); }       // (a project switch mid-way drops the rest)
    }
    if (tok !== restoreToken) return;
    for (const m of j.mates || []) if (ids[m.a] && ids[m.b]) asm.mates.push({ a: { inst: ids[m.a], frame: m.af }, b: { inst: ids[m.b], frame: m.bf }, screw: m.screw || null, angle: m.angle || 0, min: m.min, max: m.max, fixed: !!m.fixed, ...(m.fasten ? { fasten: m.fasten } : {}) });
    if (j.anchor >= 0 && ids[j.anchor]) anchorId = ids[j.anchor];
    applyScene(); fitScene();
  }
  /** A scene saved before projects had their own: offered once to whichever project is open, never forced on one. */
  function legacyOffer() {
    let j = null; try { j = JSON.parse(localStorage.getItem(LEGACY_SCENE_KEY) || 'null'); } catch { /* none */ }
    if (!j?.parts?.length) { legacyBox.hidden = true; return; }
    const use = el('button', { type: 'button', className: 'asm-btn', id: 'asmLegacyUse', textContent: 'Bring it into this project' }), skip = el('button', { type: 'button', className: 'asm-btn', textContent: 'Not now' });
    use.addEventListener('click', async () => { try { localStorage.setItem(sceneKey(), localStorage.getItem(LEGACY_SCENE_KEY)); localStorage.removeItem(LEGACY_SCENE_KEY); } catch { /* keep it where it is */ } legacyBox.hidden = true; await restoreSaved(); });
    skip.addEventListener('click', () => { legacyBox.hidden = true; });
    legacyBox.replaceChildren(`An earlier 3D scene (${j.parts.length} part${j.parts.length > 1 ? 's' : ''}) was saved before each project kept its own. It is not in this project unless you bring it in. `, use, ' ', skip); legacyBox.hidden = false;
  }
  /** The open project changed: put away its scene, show the new project's own. */
  async function switchScene(id) {
    if (id === sceneFor) return; if (sceneFor && asm.instances.length) save();
    sceneFor = id; restoreToken++; for (const i of asm.instances) three?.sceneRoot.remove(i.obj);
    asm.instances = []; asm.mates = []; selected = null; anchorId = null; history = []; future = []; joinFirst = null; legacyBox.hidden = true;
    if (three && view !== 'circuit') { await restoreSaved(); render(); }
    three?.draw();
  }
  const tint = inst => inst.obj.traverse(m => { if (m.isMesh && !m.userData.fixed) m.material.color.setHex(colourOf(inst)); });

  // — adding and removing
  async function addToScene(part, at = null) {
    const t = await load3d();
    try {
      const obj = await partObject(t, part); keep(); const inst = asm.add(part);
      inst.obj = obj; obj.userData.inst = inst.id; tint(inst); t.sceneRoot.add(obj);
      const sz = new t.THREE.Box3().setFromObject(obj).getSize(new t.THREE.Vector3());
      if (at) inst.T.t = [at[0], at[1], 0];
      else { const others = asm.instances.filter(i => i !== inst); let x = 0; if (others.length) { const bb = new t.THREE.Box3(); others.forEach(o => bb.expandByObject(o.obj)); x = bb.max.x + 14 + sz.x / 2; } inst.T.t = [x, 0, 0]; }
      selected = inst.id; applyScene(); if (!at) fitScene(); bsay('');
      if (!part.frames.length) bsay(`“${part.name}” has no marked holes, so it cannot snap to anything.`, true);
      return inst;
    } catch (e) { bsay(e.message, true); return null; }
  }
  /** A ready 5-inch quad (frame, four motors with props, a battery under it, an ESC and flight-controller board, an FPV camera), joined the way a person would join it, as one undo step. */
  async function buildExampleQuad() {
    const t = await load3d(); keep(); batch = true;
    try {
      for (const i of asm.instances) t.sceneRoot.remove(i.obj); asm.instances = []; asm.mates = []; selected = null;
      const add = (id, at = [0, 0]) => addToScene(genPart(id), at), fail = (r, what) => { if (!r.ok) throw new Error(`${what}: ${r.error}`); };
      const frame = await add('frame-quad-220-16-30.5'); let k = 0;
      for (const n of ['fr', 'fl', 'bl', 'br']) {
        const m = await add('motor-2207-1900', [300 + 70 * k, 0]); fail(asm.mateAll(frame.id, `${n}-1-top`, m.id, 'mount-1'), 'motor');
        const p = await add('prop-5x4.3x3-b5', [300 + 70 * k, 200]); fail(asm.mateAll(m.id, 'shaft', p.id, 'bore-bottom'), 'prop'); k++;
      }
      const bat = await add('battery-4s-1500-75', [0, 400]); fail(asm.mateAll(frame.id, 'strap-1-bottom', bat.id, 'strap-top-a'), 'battery');
      for (let q = 0; q < 4 && !asm.autoMatch(frame.id, bat.id); q++) turn(bat, [0, 0, 1], worldFrame(frame, frame.part.frames.find(f => f.id === 'strap-1-bottom')).pos, 90);      // swing it round until its second strap hole meets the frame's
      const esc = await add('board-esc-30.5', [0, -300]); fail(asm.mateAll(frame.id, 'stack-1-top', esc.id, 'mount-1-bottom'), 'ESC');
      const fcb = await add('board-fc-30.5', [0, -400]); fail(asm.mateAll(esc.id, 'mount-1-top', fcb.id, 'mount-1-bottom'), 'flight controller');
      const cam = await add('camera-micro', [0, 500]); fail(asm.mateAll(frame.id, 'camera-1-top', cam.id, 'mount-1-bottom'), 'camera');
      anchorId = frame.id; selected = null;
    } finally { batch = false; }
    applyScene(); render2(); fitScene(); bsay('Built a 5-inch quad. Open Test to fly it.');
  }
  function removeInst(id) { keep(); const i = asm.get(id); if (i) three?.sceneRoot.remove(i.obj); asm.remove(id); if (selected === id) selected = null; applyScene(); }
  function clearAll() { if (!asm.instances.length) return; keep(); for (const i of asm.instances) three?.sceneRoot.remove(i.obj); asm.instances = []; asm.mates = []; selected = null; applyScene(); }
  const select = id => { selected = id; if (id) group.clear(); render(); paintGroup(); pickInCircuit(id); };
  // — many parts at once: Select all, a box dragged round them (Shift + drag, or the Box select button), Shift + click to add one; then move them together or turn them about their middle
  const groupInsts = () => [...group].map(id => asm.get(id)).filter(Boolean);
  const groupCentre = () => { const cs = groupInsts().map(centreOf); return cs.length ? [0, 1, 2].map(k => cs.reduce((a, c) => a + c[k], 0) / cs.length) : [0, 0, 0]; };
  function setGroup(ids) { group.clear(); for (const id of ids) if (asm.get(id)) group.add(id); selected = group.size === 1 ? [...group][0] : null; if (group.size === 1) group.clear(); render(); paintGroup(); }
  function selectAll() { if (!asm.instances.length) return bsay('Nothing to select yet.'); setGroup(asm.instances.map(i => i.id)); bsay(`Selected the whole build (${group.size} parts). Drag any part to move them all, or use the turn buttons at the bottom.`); }
  const stepSel = el('select', { ariaLabel: 'Turn in steps of', className: 'asm-mini-sel', id: 'asmGroupStep' }, ...[15, 45, 90].map(n => el('option', { value: n, textContent: `${n}°` })));
  const groupLabel = el('span', { className: 'asm-lbl', id: 'asmGroupLabel' });
  const turnGroup = (axis, sign) => {
    const ms = groupInsts(); if (!ms.length) return; keep(); const pivot = groupCentre(), deg = sign * Number(stepSel.value);
    for (const i of ms) turn(i, axis, pivot, deg);
    render(); three?.drawGizmos?.(); three?.draw?.(); bsay(group.size === asm.instances.length ? 'Turned the whole build.' : 'Turned the selected parts. Joints to parts you did not select may have come apart: use Check my build.');
  };
  const groupBar = el('div', { className: 'asm-groupbar', id: 'asmGroupBar', hidden: true }, groupLabel,
    ...[['Spin', [0, 0, 1], 'about the up axis, like a turntable'], ['Roll', [0, 1, 0], 'about the front-to-back axis, tipping it sideways'], ['Tilt', [1, 0, 0], 'about the left-to-right axis, tipping it forward or back']].flatMap(([n, ax, tip]) => [
      mkBtn(`⟲ ${n}`, `${n}: turn ${tip} (anticlockwise)`, () => turnGroup(ax, 1), `asmTurn-${n}-l`), mkBtn(`${n} ⟳`, `${n}: turn ${tip} (clockwise)`, () => turnGroup(ax, -1), `asmTurn-${n}-r`)]),
    el('span', { className: 'asm-lbl', textContent: 'Step' }), stepSel, mkBtn('Done', 'Let go of the selection (Esc)', () => setGroup([]), 'asmGroupDone'));
  stage.append(groupBar);
  // — Tinkercad's keys: arrows nudge what is selected along the floor (Shift = 10 mm steps), Ctrl+↑/↓ or PageUp/PageDown lift and lower it, D drops it to the floor, F zooms to it
  const targets = () => (group.size > 1 ? groupInsts() : selected && asm.get(selected) ? [asm.get(selected)] : []);
  function nudge(key, big, lift) {
    const ts = targets(), t = three; if (!ts.length || !t) return false;
    const step = big ? 10 : 1, cam = t.camera, right = new t.THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion), fwd = new t.THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    const axisOf = v => (Math.abs(v.x) >= Math.abs(v.y) ? [Math.sign(v.x) || 1, 0, 0] : [0, Math.sign(v.y) || 1, 0]);
    let d = [0, 0, 0];
    if (lift) d = [0, 0, key === 'ArrowUp' || key === 'PageUp' ? step : -step];
    else if (key === 'ArrowLeft' || key === 'ArrowRight') { const a = axisOf(right), g = key === 'ArrowRight' ? 1 : -1; d = a.map(v => v * g * step); }
    else { const a = axisOf(fwd), g = key === 'ArrowUp' ? 1 : -1; d = a.map(v => v * g * step); }
    keep(); if (ts.length === 1) detach(ts[0]); for (const i of ts) i.T = { q: i.T.q, t: [i.T.t[0] + d[0], i.T.t[1] + d[1], i.T.t[2] + d[2]] };
    render(); return true;
  }
  function dropSelected() {
    const ts = targets(), t = three; if (!ts.length || !t) return false; keep(); let lo = Infinity;
    for (const i of ts) lo = Math.min(lo, new t.THREE.Box3().setFromObject(i.obj).min.z);
    for (const i of ts) i.T = { q: i.T.q, t: [i.T.t[0], i.T.t[1], i.T.t[2] - lo] }; render(); bsay('Dropped to the floor.'); return true;
  }
  /** The bin in the top bar: deletes what is selected; with nothing selected it clears the whole build (after asking). */
  async function binAct() {
    if (group.size > 1) { keep(); for (const id of [...group]) { const i = asm.get(id); if (i) three?.sceneRoot.remove(i.obj); asm.remove(id); } group.clear(); selected = null; applyScene(); paintGroup(); return; }
    if (selected) return removeInst(selected);
    if (!asm.instances.length) return;
    if (await ask({ title: 'Clear the whole build?', body: `This removes all ${asm.instances.length} parts. You can undo it with Ctrl+Z.`, yes: 'Clear everything', danger: true })) clearAll();
  }
  function zoomToSelected() { const ts = targets(); viewTo('iso', ts.length === 1 ? ts[0] : null); }
  function paintGroup() { groupBar.hidden = group.size < 1; groupLabel.textContent = group.size === asm.instances.length ? `Whole build (${group.size} parts)` : `${group.size} parts selected`; }
  const centreOf = inst => { const b = new three.THREE.Box3().setFromObject(inst.obj), c = b.getCenter(new three.THREE.Vector3()); return [c.x, c.y, c.z]; };
  const detach = inst => { const n = asm.mates.length; asm.mates = asm.mates.filter(m => m.a.inst !== inst.id && m.b.inst !== inst.id); if (asm.mates.length < n) bsay('Unjoined from the parts it was attached to, so it can move freely. Ctrl+Z undoes this.'); };

  // — copy, paste and duplicate: a copy is a new instance of the same part, placed beside the others and not yet joined to anything
  let partClip = null;
  function copyInst(id) { const i = asm.get(id); if (!i) return; partClip = i.part; bsay(`Copied “${i.part.name}”. Ctrl+V pastes it.`); }
  async function pasteInst() { if (!partClip) return bsay('Nothing copied yet: select a part and press Ctrl+C.', true); await addToScene(partClip); }
  async function dupInst(id) { const i = asm.get(id); if (!i) return; await addToScene(i.part); bsay(`Duplicated “${i.part.name}”: the copy is beside the others, not joined to anything yet.`); }

  // — the camera
  function fitScene() {
    const t = three, b = new t.THREE.Box3().setFromObject(t.sceneRoot); if (b.isEmpty()) return;
    const s = b.getSize(new t.THREE.Vector3()), c = b.getCenter(new t.THREE.Vector3()), d = Math.max(s.x, s.y, s.z, 40) * 2.2;
    t.controls.target.copy(c); t.camera.position.set(c.x + d * 0.5, c.y - d, c.z + d * 0.6); t.camera.near = d / 100; t.camera.far = d * 100; t.camera.updateProjectionMatrix(); t.controls.update(); t.draw();
  }
  function viewTo(name, focusInst = null) {
    const t = three; if (!t) return; const b = new t.THREE.Box3(); if (focusInst) b.setFromObject(focusInst.obj); else b.setFromObject(t.sceneRoot); if (b.isEmpty()) return;
    const s = b.getSize(new t.THREE.Vector3()), c = b.getCenter(new t.THREE.Vector3()), d = Math.max(s.x, s.y, s.z, 30) * (focusInst ? 2.6 : 2.2);
    const dir = Array.isArray(name) ? (Math.abs(name[2]) > 0.99 ? [0, -0.001, name[2]] : [name[0], name[1], name[2] + 0.001]) : { front: [0, -1, 0.001], top: [0, -0.001, 1], side: [1, 0, 0.001], iso: [0.5, -1, 0.6] }[name] || [0.5, -1, 0.6], L = Math.hypot(...dir);
    t.controls.target.copy(c); t.camera.position.set(c.x + dir[0] / L * d, c.y + dir[1] / L * d, c.z + dir[2] / L * d); t.camera.near = d / 100; t.camera.far = d * 100; t.camera.updateProjectionMatrix(); t.controls.update(); t.draw();
  }

  // — drawing the scene
  function overlays() {
    const t = three, { THREE } = t; t.sceneGizmos.clear();
    const size = new THREE.Box3().setFromObject(t.sceneRoot).getSize(new THREE.Vector3()), U = Math.max(Math.max(size.x, size.y, size.z) * 0.035, 2.5);
    for (const inst of asm.instances) for (const f of inst.part.frames) {
      const w = worldFrame(inst, f), mated = asm.isMated(inst.id, f.id), r0 = Math.max((f.diameter || 3) / 2, joinMode ? 2.6 : 2.0) + 0.3;
      const hot = snapShow && ((snapShow.a === inst.id && snapShow.aFrame === f.id) || (snapShow.b === inst.id && snapShow.bFrame === f.id)), first = joinFirst && joinFirst.inst === inst.id && joinFirst.frame === f.id;
      const sp = !!f.custom, col = first ? 0xe0562a : hot ? 0x1fae5a : mated ? 0x6f8f7b : sp ? 0xe8a317 : 0x1f7a8c, r = hot || first ? r0 * 1.4 : sp ? Math.max(U * 0.55, 3) : r0;
      const g = new THREE.Mesh(new THREE.CircleGeometry(r, 24), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: hot || first ? 0.85 : mated ? 0.3 : joinMode || spotMode ? 0.75 : sp ? 0.7 : 0.55, depthTest: false, side: THREE.DoubleSide }));
      g.position.fromArray(w.pos).addScaledVector(new THREE.Vector3(...w.dir), 0.05); g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...w.dir));
      const edge = new THREE.Mesh(new THREE.RingGeometry(r * 0.88, r, 28), new THREE.MeshBasicMaterial({ color: col, depthTest: false, side: THREE.DoubleSide })); edge.renderOrder = 10; g.add(edge);
      g.renderOrder = 10; g.userData = { hole: true, spot: sp, label: sp ? `Connection spot ${f.id.replace('spot-', '#')}${mated ? ' (joined)' : ''} on ${inst.part.name}${spotMode ? ' · click to remove' : ''}` : `${f.diameter ? f.diameter.toFixed(1) + ' mm ' : ''}hole ${f.id.replace('hole-', '#')}${mated ? ' (joined)' : ''} on ${inst.part.name}`, inst: inst.id, frame: f.id }; t.sceneGizmos.add(g);
    }
    if (snapShow) {                                                                              // a line from the dragged hole to the one it will join
      const A = asm.get(snapShow.a), B = asm.get(drag?.id), fa = A?.part.frames.find(f => f.id === snapShow.aFrame);
      if (A && fa) { const p = worldFrame(A, fa).pos, ln = new THREE.Mesh(new THREE.SphereGeometry(U * 0.4, 12, 8), new THREE.MeshBasicMaterial({ color: 0x1fae5a, depthTest: false })); ln.position.fromArray(p); ln.renderOrder = 11; t.sceneGizmos.add(ln); }
    }
    const sel = selected && asm.get(selected);                                                   // move handles on the selected part
    if (sel && !joinMode && !spotMode) {
      const c = new THREE.Vector3(...centreOf(sel)), L = U * 5;
      for (const [axis, col, dir] of [['x', 0xd9453b, [1, 0, 0]], ['y', 0x3aa24f, [0, 1, 0]], ['z', 0x2f6fd6, [0, 0, 1]]]) {
        const grp = new THREE.Group(), mat = new THREE.MeshBasicMaterial({ color: col, depthTest: false });
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(U * 0.18, U * 0.18, L, 10), mat), tip0 = new THREE.Mesh(new THREE.ConeGeometry(U * 0.55, U * 1.6, 14), mat);
        shaft.position.y = L / 2; tip0.position.y = L + U * 0.8; grp.add(shaft, tip0); grp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...dir)); grp.position.copy(c);
        grp.traverse(m => { m.renderOrder = 12; m.userData = { axis, dir }; }); t.sceneGizmos.add(grp);
        const bb = new THREE.Box3().setFromObject(sel.obj).getSize(new THREE.Vector3()), R = Math.max(L * 0.75, bb.length() * 0.42), ring = new THREE.Mesh(new THREE.TorusGeometry(R, U * 0.14, 8, 64), new THREE.MeshBasicMaterial({ color: col, depthTest: false, transparent: true, opacity: 0.8 }));
        ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...dir)); ring.position.copy(c); ring.renderOrder = 12; ring.userData = { ring: axis, dir }; t.sceneGizmos.add(ring);
      }
    }
  }
  function refreshProblems() {
    probEl.hidden = !checkOn; if (!checkOn) return; probEl.replaceChildren();
    const boxes = {}; for (const i of asm.instances) { const b = new three.THREE.Box3().setFromObject(i.obj); if (!b.isEmpty()) boxes[i.id] = { min: b.min.toArray(), max: b.max.toArray() }; }
    const list = findProblems(asm, { anchorId, boxes });
    if (!asm.instances.length) probEl.append(el('p', { className: 'asm-prob ok', textContent: 'Nothing to check yet. Add a part.' }));
    else if (!list.length) probEl.append(el('p', { className: 'asm-prob ok', textContent: '✓ Nothing looks wrong. Every part is joined to the robot and nothing passes through anything else.' }));
    for (const q of list) { const row = el('button', { type: 'button', className: `asm-prob ${q.level}`, textContent: q.text }); row.addEventListener('click', () => { if (asm.get(q.inst)) { selected = q.inst; render(); } }); probEl.append(row); }
  }
  function render() {
    if (view !== 'circuit') syncTop();
    if (selected !== lastPicked) { lastPicked = selected; if (selected && document.body.dataset.stage === 'together') { pane.classList.add('side-open'); detailsBtn.classList.add('on'); } }
    const t = three; if (!t) return;
    for (const inst of asm.instances) {
      inst.obj.position.fromArray(inst.T.t); inst.obj.quaternion.set(...inst.T.q); inst.obj.updateMatrixWorld(true);
      const glow = inst.id === selected || group.has(inst.id) ? 0x1d4e75 : snapShow && (snapShow.a === inst.id || snapShow.b === inst.id) ? 0x14602f : inst.id === hoverInst ? 0x2a3a44 : 0x000000;
      inst.obj.traverse(m => { if (m.isMesh) { m.material.emissive.setHex(glow); m.material.transparent = xray; m.material.opacity = xray ? 0.38 : 1; m.material.depthWrite = !xray; } });
    }
    overlays();
    for (const bx of groupBoxes.splice(0)) { t.sceneGizmos.remove(bx); bx.geometry.dispose(); bx.material.dispose(); }
    if (group.size > 1) for (const inst of groupInsts()) { const bx = new t.THREE.Box3Helper(new t.THREE.Box3().setFromObject(inst.obj), 0x2f9bff); bx.material.depthTest = false; bx.renderOrder = 10; t.sceneGizmos.add(bx); groupBoxes.push(bx); }   // a bright box round every selected part, so you can see what is selected
    t.draw(); renderPanel(); refreshTools(); refreshProblems(); save();
    helpEl.hidden = false;
    helpEl.textContent = drag?.mode === 'pose' && drag.moved ? 'Pulling the robot. It only bends where its joints allow.' : !asm.instances.length ? 'Pick a part on the right to start.' : spotMode ? 'Click a part to add a connection spot · click a spot to remove it · Esc to finish' : joinMode ? (joinFirst ? 'Now click a hole on a different part. It will move onto the first one.' : 'Click a hole on the part that stays put.') : drag?.moved ? (snapShow ? 'Let go to snap it on.' : 'Move it next to a hole on another part.') : selected ? 'Drag the part, its arrows to slide, its rings to turn · right-drag or drag the cube to look around · scroll to zoom' : (boxMode ? 'Click a part to select it · drag on empty space to select a box of parts · right-drag to look around' : 'Click a part to select it · drag the background to look around, or drag the cube');
  }
  const render2 = () => { for (const inst of asm.instances) { inst.obj.position.fromArray(inst.T.t); inst.obj.quaternion.set(...inst.T.q); inst.obj.updateMatrixWorld(true); } overlays(); three.draw(); save(); };
  /** One motor part for every size: pick the size and Kv here and this motor is rebuilt in place (same spot, same joints). */
  function motorRow(inst) {
    const d = parseDroneId(inst.part.id), size = el('select', { id: 'asmMotorSize', ariaLabel: 'Motor size', className: 'asm-mini-sel', title: 'Stator size: the first two digits are the width, the last two the height, in mm' }, ...MOTOR_SIZE_LIST.map(k => el('option', { value: k, textContent: k, selected: k === d.size })));
    const kv = el('input', { type: 'number', id: 'asmMotorKv', step: 50, min: 100, value: d.kv, ariaLabel: 'Motor Kv (rpm per volt)' });
    size.addEventListener('change', () => { const ref = MOTOR_SIZES[size.value]?.kvRef; if (ref) kv.value = ref; swapMotor(inst, size.value, Number(kv.value)); });
    kv.addEventListener('change', () => { const v = Number(kv.value); if (v >= 100) swapMotor(inst, size.value, v); });
    return el('div', { className: 'asm-row wrap' }, el('label', { className: 'asm-field' }, el('span', { textContent: 'Motor size' }), size), el('label', { className: 'asm-field' }, el('span', { textContent: 'Kv' }), kv));
  }
  async function swapMotor(inst, size, kv) {
    const t = await load3d(), np = genPart(motorId({ size, kv })), old = parseDroneId(inst.part.id); if (!np) return bsay('That motor size is not available.', true);
    keep(); const keepSpots = inst.part.frames.filter(f => f.custom);
    const links = asm.matesOf(inst.id).map(m => (m.a.inst === inst.id ? { mine: m.a.frame, other: m.b.inst, of: m.b.frame, isA: true } : { mine: m.b.frame, other: m.a.inst, of: m.a.frame, isA: false }));
    const resized = old.size !== size; if (resized) asm.mates = asm.mates.filter(m => m.a.inst !== inst.id && m.b.inst !== inst.id);
    const obj = await partObject(t, np); t.sceneRoot.remove(inst.obj); inst.part = keepSpots.length && !resized ? { ...np, frames: [...np.frames, ...keepSpots] } : np; inst.obj = obj; obj.userData.inst = inst.id; tint(inst); t.sceneRoot.add(obj);
    let note = '';
    if (resized) {                                                                              // the motor moves onto what it was fastened to; whatever hung on its shaft is moved back onto the new shaft
      const mounts = links.filter(x => x.mine !== 'shaft'); let extra = 0;
      mounts.forEach((l, k) => { const r = k === 0 ? asm.mateAll(l.other, l.of, inst.id, l.mine) : { ok: false }; if (r.ok) extra = r.extra || 0; });
      for (const l of links.filter(x => x.mine === 'shaft')) asm.mate(inst.id, l.mine, l.other, l.of);       // (the prop moves, the motor stays)
      if (mounts.length > 1 && extra + 1 < mounts.length) note = ' Its screw holes are a different spacing from the frame\'s, so only one screw joins it. Use a frame made for this motor size.';
    }
    applyScene(); bsay(`Now ${np.name}.${note}`, !!note);
  }
  function setJoin(on) { joinMode = on; joinFirst = null; if (on) { spotMode = false; spotBtn.classList.remove('on'); } joinBtn.classList.toggle('on', on); render(); }
  /** Lower the whole model, joined or not, until its lowest point rests on the floor. Nothing moves relative to anything else. */
  function dropAll() {
    if (!asm.instances.length || !three) return;
    let levelled = 0;                                                                           // a drone that is tilted is stood level first (motors pointing up), then dropped
    const ms = asm.instances.filter(i => i.part.drone?.kind === 'motor' && i.part.frames.some(f => f.id === 'shaft'));
    if (ms.length) {
      const avg = ms.reduce((a, m) => { const d = worldFrame(m, m.part.frames.find(f => f.id === 'shaft')).dir; return [a[0] + d[0], a[1] + d[1], a[2] + d[2]]; }, [0, 0, 0]), l = Math.hypot(...avg);
      if (l > 1e-6) { const u = avg.map(v => v / l), tilt = Math.acos(Math.max(-1, Math.min(1, u[2]))) * 180 / Math.PI;
        if (tilt > 0.3) { const ax = [u[1], -u[0], 0], al = Math.hypot(ax[0], ax[1]) || 1, c = asm.instances.reduce((a, i) => [a[0] + i.T.t[0] / asm.instances.length, a[1] + i.T.t[1] / asm.instances.length, a[2] + i.T.t[2] / asm.instances.length], [0, 0, 0]);
          keep(); for (const i of asm.instances) turn(i, tilt > 179.7 ? [1, 0, 0] : [ax[0] / al, ax[1] / al, 0], c, tilt); levelled = tilt; applyScene(); } }
    }
    const B = new three.THREE.Box3(); for (const i of asm.instances) { i.obj.updateMatrixWorld(true); B.expandByObject(i.obj); }
    const dz = -B.min.z; if (Math.abs(dz) < 0.01) return bsay(levelled ? `Stood the model level (it was tilted ${levelled.toFixed(0)}°); it is on the floor.` : 'The whole model is already on the floor.');
    if (!levelled) keep(); for (const i of asm.instances) i.T.t[2] += dz; applyScene(); bsay(`${levelled ? `Stood level (was tilted ${levelled.toFixed(0)}°) and dropped` : 'Dropped'} the whole model ${dz > 0 ? 'down' : 'up'} ${Math.abs(dz).toFixed(1)} mm onto the floor.`);
  }
  function setSpot(on) { spotMode = on; if (on) { joinMode = false; joinFirst = null; joinBtn.classList.remove('on'); } spotBtn.classList.toggle('on', on); if (on) bsay('Click anywhere on a part to add a connection spot there (it faces away from the surface you click). Click a spot to remove it. Then press Join holes and click two spots to fasten the parts.'); render(); }
  /** Add (or take away) a connection spot where the surface was clicked: a joinable point with no hole, so parts can be fastened with glue, tape or a clip. */
  function spotAt(e, t, ndcOf) {
    t.ray.setFromCamera(ndcOf(e), t.camera); const hit = t.ray.intersectObjects(t.sceneRoot.children, true).find(h => h.face); if (!hit) return false;
    let o = hit.object; while (o && !o.userData.inst) o = o.parent; const inst = o && asm.get(o.userData.inst); if (!inst) return false;
    const { THREE } = t, n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize(); if (n.dot(t.ray.ray.direction) > 0) n.negate();
    let wp = hit.point.clone(), snappedTo = null;                                              // close to a free hole or spot on another part, facing this surface: sit exactly on it, so the pair lines up
    for (const other of asm.instances) if (other !== inst) for (const f of other.part.frames) {
      if (asm.isMated(other.id, f.id)) continue; const w = worldFrame(other, f), d = Math.hypot(w.pos[0] - wp.x, w.pos[1] - wp.y, w.pos[2] - wp.z);
      if (d <= 6 && n.x * w.dir[0] + n.y * w.dir[1] + n.z * w.dir[2] < -0.6 && (!snappedTo || d < snappedTo.d)) snappedTo = { d, w, part: other.part.name, spot: !!f.custom };
    }
    if (snappedTo) { wp = new THREE.Vector3(...snappedTo.w.pos); n.set(-snappedTo.w.dir[0], -snappedTo.w.dir[1], -snappedTo.w.dir[2]); }
    const lp = inst.obj.worldToLocal(wp.clone()), ln = n.applyQuaternion(inst.obj.quaternion.clone().invert()).normalize();
    keep(); const k = 1 + Math.max(0, ...inst.part.frames.filter(f => f.custom).map(f => Number(String(f.id).replace('spot-', '')) || 0));
    inst.part = { ...inst.part, frames: [...inst.part.frames, { id: `spot-${k}`, pos: [lp.x, lp.y, lp.z], dir: [ln.x, ln.y, ln.z], custom: true }] };
    selected = inst.id; bsay(`Spot ${k} added to “${inst.part.name}”${snappedTo ? `, lined up exactly with the ${snappedTo.spot ? 'spot' : 'hole'} on “${snappedTo.part}”` : ''}. Add another, or press Join holes and click two spots.`); render(); return true;
  }
  function dropSpot(instId, frameId) {
    const inst = asm.get(instId); if (!inst) return; keep();
    inst.part = { ...inst.part, frames: inst.part.frames.filter(f => f.id !== frameId) }; asm.mates = asm.mates.filter(m => !((m.a.inst === instId && m.a.frame === frameId) || (m.b.inst === instId && m.b.frame === frameId)));
    bsay('Spot removed.'); render();
  }

  /** Until a part is in the scene (and while not importing one) the side column has nothing to show: the 3D view takes the whole width instead. */
  const paintEmpty = () => pane.classList.toggle('asm-empty', mode === 'build' && !asm.instances.length && !circuitHasBodies());
  function renderPanel() {
    paintEmpty(); renderLink(); selBox.replaceChildren(); const inst = selected && asm.get(selected); selBox.hidden = !inst;
    instList.replaceChildren();
    for (const i of asm.instances) {
      const row = el('button', { type: 'button', className: `asm-inst${i.id === selected ? ' on' : ''}` }, el('span', { className: 'asm-swatch', style: `background:${hex(colourOf(i))}` }), el('span', { className: 'asm-lib-name', textContent: i.part.name }), el('span', { className: 'asm-badge', textContent: connected(asm, i.id).length > 1 && heldPart(asm, anchorId, i.id) === i.id ? 'held' : `${i.part.frames.filter(f => !f.custom).length} holes${i.part.frames.some(f => f.custom) ? ` · ${i.part.frames.filter(f => f.custom).length} spots` : ''}` }));
      row.addEventListener('click', () => select(i.id)); row.addEventListener('dblclick', () => viewTo('iso', i)); row.addEventListener('mouseenter', () => { hoverInst = i.id; render2h(); }); row.addEventListener('mouseleave', () => { hoverInst = null; render2h(); });
      instList.append(row);
    }
    if (!asm.instances.length) instList.append(el('p', { className: 'asm-note', textContent: 'Nothing here yet.' }));
    if (inst) {
      const act = (label, title, fn) => { const b = el('button', { type: 'button', className: 'asm-btn', textContent: label, title, ariaLabel: title }); b.addEventListener('click', fn); return b; };
      const c = centreOf(inst), num = (label, k) => { const inp = el('input', { type: 'number', step: 1, value: +c[k].toFixed(1), ariaLabel: `${label} position in mm`, id: `asmPos-${label.toLowerCase()}` }); inp.addEventListener('change', () => { const v = Number(inp.value); if (!Number.isFinite(v)) return; keep(); const cur = centreOf(inst); inst.T.t[k] += v - cur[k]; detach(inst); render(); }); return el('label', { className: 'asm-field' }, el('span', { textContent: label }), inp); };
      selBox.append(
        el('div', { className: 'asm-sel-name' }, el('span', { className: 'asm-swatch', style: `background:${hex(colourOf(inst))}` }), inst.part.name),
        (() => { const at = attachmentOf(asm, inst.id, { anchorId }); return el('div', { className: `asm-attach ${at.level}`, id: 'asmAttach', role: 'status' }, el('span', { className: `asm-dot ${at.level}` }), el('span', { textContent: at.text })); })(),
        (() => {                                                                                     // "Fastened with": how it is held, and an honest verdict on whether that will hold
          const fa = fasteningOf(asm, inst.id); if (!fa) return '';
          const sel = el('select', { ariaLabel: 'Fastened with', id: 'asmFasten', className: 'asm-mini-sel' }, ...fa.choices.map(c => el('option', { value: c.id, textContent: c.label, selected: c.id === fa.fastener })));
          sel.addEventListener('change', () => { keep(); for (const m of fa.mates) m.fasten = sel.value; render(); });
          return el('div', { className: `asm-fasten ${fa.level}` }, el('label', { className: 'asm-fasten-row' }, el('span', { textContent: 'Fastened with' }), sel), el('div', { className: 'asm-fasten-say', role: 'status', textContent: fa.text }));
        })(),
        el('div', { className: 'asm-row' }, num('X', 0), num('Y', 1), num('Z', 2)),
        (() => { const cb = el('input', { type: 'checkbox', id: 'asmSnapOn', checked: !inst.noSnap }); cb.addEventListener('change', () => { keep(); if (cb.checked) delete inst.noSnap; else inst.noSnap = true; save(); bsay(cb.checked ? `“${inst.part.name}” snaps to holes again.` : `“${inst.part.name}” will not snap to holes or join extra ones. Use Join to fasten it yourself.`); }); return el('label', { className: 'asm-row', title: 'Turn off to move this part freely: it will not jump onto holes, and nothing will jump onto it' }, cb, ' Snap to holes'); })(),
        ...(parseDroneId(inst.part.id)?.kind === 'motor' ? [motorRow(inst)] : []),
        ...(inst.part.frames.some(f => f.custom) ? [el('div', { className: 'asm-row wrap' }, act('Clear spots', 'Remove every connection spot on this part', () => { keep(); const gone = new Set(inst.part.frames.filter(f => f.custom).map(f => f.id)); inst.part = { ...inst.part, frames: inst.part.frames.filter(f => !f.custom) }; asm.mates = asm.mates.filter(m => !((m.a.inst === inst.id && gone.has(m.a.frame)) || (m.b.inst === inst.id && gone.has(m.b.frame)))); render(); }))] : []),
        el('div', { className: 'asm-row wrap' }, act('Drop to floor', 'Lower it until it rests on the floor', () => { keep(); const b = new three.THREE.Box3().setFromObject(inst.obj); inst.T.t[2] -= b.min.z; detach(inst); render(); }), act(anchorId === inst.id ? 'Held still ✓' : 'Hold still', 'Keep this part in place while you pull the rest of the robot around', () => { anchorId = anchorId === inst.id ? null : inst.id; render(); }), act('Join holes…', 'Pick two holes to join this part to another', () => setJoin(true)), act('Remove', 'Remove this part', () => removeInst(inst.id))));
    }
    mateList.replaceChildren();
    if (!asm.mates.length) mateList.append(el('p', { className: 'asm-note', textContent: 'Nothing joined yet.' }));
    asm.mates.forEach((m, i) => {
      const ck = asm.check(m), A = asm.get(m.a.inst), B = asm.get(m.b.inst); if (!A || !B) return;
      const scr = el('select', { ariaLabel: 'Screw', className: 'asm-mini-sel' }, el('option', { value: '', textContent: 'auto' }), ...Object.keys(THREADS).map(k => el('option', { value: k, textContent: k.replace('_', '.'), selected: k === m.screw })));
      scr.addEventListener('change', () => { m.screw = scr.value || null; render(); });
      const un = el('button', { type: 'button', className: 'asm-x', textContent: '✕', title: 'Unjoin (the parts stay where they are)', ariaLabel: 'Unjoin' });
      un.addEventListener('click', () => { keep(); asm.mates.splice(i, 1); render(); });
      const nm = x => x.part.name;
      const hinge = buildRig(asm).joints.some(j => isMate(j.mate, m)), fx = el('select', { ariaLabel: 'Joint type', className: 'asm-mini-sel' }, el('option', { value: 'hinge', textContent: 'Hinge', selected: !m.fixed }), el('option', { value: 'fixed', textContent: 'Fixed', selected: !!m.fixed }));
      fx.addEventListener('change', () => { keep(); m.fixed = fx.value === 'fixed'; if (m.fixed && m.angle) { setAngle(asm, anchorId, m, 0); } render(); });
      const jbox = el('div', { className: 'asm-joint' }, el('span', { className: 'asm-lbl', textContent: 'Joint' }), fx);
      if (hinge && !m.fixed) {
        const mv = movingSide(asm, anchorId, m), swap = el('button', { type: 'button', className: 'asm-btn', textContent: '⇄ Swap', title: mv ? `Now ${asm.get(mv)?.part.name} swings. Click to hold it still and let the other side swing instead.` : 'Swap which side moves', ariaLabel: 'Swap which side of this joint moves' });
        swap.addEventListener('click', () => { if (!mv) return; anchorId = mv; render(); }); jbox.append(swap);
      }
      if (hinge && !m.fixed) {
        const lo = m.min ?? -90, hi = m.max ?? 90, sl = el('input', { type: 'range', min: lo, max: hi, step: 1, value: m.angle || 0, ariaLabel: 'Joint angle', className: 'asm-jslider' }), val = el('span', { className: 'asm-lbl', textContent: `${Math.round(m.angle || 0)}°` });
        const lim = (k, v0) => { const inp = el('input', { type: 'number', value: v0, step: 5, ariaLabel: k === 'min' ? 'Lowest angle' : 'Highest angle', className: 'asm-limit' }); inp.addEventListener('change', () => { const v = Number(inp.value); if (!Number.isFinite(v)) return; keep(); m[k] = v; if (k === 'min' && (m.angle || 0) < v) setAngle(asm, anchorId, m, v); if (k === 'max' && (m.angle || 0) > v) setAngle(asm, anchorId, m, v); render(); }); return inp; };
        sl.addEventListener('pointerdown', () => keep()); sl.addEventListener('input', () => { setAngle(asm, anchorId, m, Number(sl.value)); val.textContent = `${Math.round(m.angle || 0)}°`; render2(); });
        jbox.append(lim('min', lo), sl, lim('max', hi), val);
      } else if (!hinge && !m.fixed) jbox.append(el('span', { className: 'asm-note', textContent: 'Held by two or more screws, so it is rigid.' }));
      mateList.append(el('div', { className: 'asm-mate' }, el('div', { className: 'asm-lib-row' }, el('span', { className: `asm-dot ${ck.level}` }), el('span', { className: 'asm-lib-name', textContent: `${nm(A)} ⇄ ${nm(B)}` }), scr, un), jbox, el('div', { className: 'asm-note', textContent: ck.notes.join(' ') })));
    });
    renderDrone();
    const bom = asm.bom(); bomBtn.hidden = !asm.instances.length;
    bomEl.textContent = asm.instances.length ? `${bom.parts.map(p => `${p.count} × ${p.name}`).join(', ')}${bom.screws.length ? ' · screws: ' + bom.screws.map(s => `${s.count} × ${s.thread.replace('_', '.')}`).join(', ') : ''} · about ${bom.grams} g` : '';
  }
  bomBtn.addEventListener('click', () => { const a = el('a', { href: URL.createObjectURL(new Blob([bomCsv(asm)], { type: 'text/csv' })), download: 'parts-list.csv' }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); bsay?.('Saved parts-list.csv'); });
  /** A drone in the scene: what it weighs, whether it lifts, how long it hovers (typical values; see core/drone.js). */
  /** The car check: weight, speed, pull, power and a third point to rest on, from the gear motors, wheels, caster and holder in the scene. */
  function renderRover() {
    const rc = roverCheck(asm); droneEl.hidden = !rc; if (!rc) return; droneEl.replaceChildren(el('h4', { textContent: 'Car check' }));
    for (const l of rc.lines) droneEl.append(el('div', { className: `asm-note ${l.level === 'ok' ? '' : l.level}`, textContent: l.text }));
    droneEl.append(el('div', { className: 'asm-note', textContent: 'Estimates from typical motor and wheel numbers. Open the Test tab to drive it.' }));
  }
  function renderDrone() {
    const ds = asm.instances.filter(i => i.part.drone), of = k => ds.filter(i => i.part.drone.kind === k), motors = of('motor'), props = of('prop'), bats = of('battery');
    if (!motors.length) return renderRover(); droneEl.hidden = false; droneEl.replaceChildren();
    const line = (t, cls = '') => droneEl.append(el('div', { className: `asm-note ${cls}`, textContent: t })); droneEl.append(el('h4', { textContent: 'Drone check' }));
    const withProp = motors.filter(m => asm.matesOf(m.id).some(x => props.some(p => p.id === (x.a.inst === m.id ? x.b.inst : x.a.inst)))).length;
    if (!props.length) return line('Put a prop on each motor (join the prop’s bore-bottom to the motor’s shaft) to see thrust.');
    if (!bats.length) return line('Add a battery to see flight time.');
    const m0 = motors[0].part.drone, p0 = props[0].part.drone, b0 = bats[0].part.drone, motor = makeMotor({ size: m0.size, kv: m0.kv, over: m0.over }), prop = makeProp({ diameterIn: p0.dia, pitchIn: p0.pitch, blades: p0.blades }), battery = makeBattery({ cells: b0.cells, mAh: b0.mAh, c: b0.c });
    const other = asm.instances.filter(i => !i.part.drone || !['motor', 'prop', 'battery'].includes(i.part.drone.kind)).reduce((g, i) => g + (i.part.mass?.grams || 0), 0) + 5, r = analyseQuad({ motor, prop, battery, extraGrams: other, motors: motors.length });
    line(`${motors.length} motors (${withProp} with a prop) · ${r.massGrams} g · thrust-to-weight ${r.twr}:1${r.hoverThrottle ? ` · hovers at ${Math.round(r.hoverThrottle * 100)} % throttle, about ${r.hoverAmps} A, about ${r.flightMinutes} min` : ''}`);
    if (withProp < motors.length) line(`${motors.length - withProp} motor${motors.length - withProp > 1 ? 's have' : ' has'} no prop yet.`, 'bad');
    for (const n of r.notes) line(n, 'bad'); line('Estimates from typical values. Open “Advanced” when you make a motor to enter your own numbers. Open the Test tab to fly it.');
  }
  const render2h = () => { for (const inst of asm.instances) inst.obj.traverse(m => { if (m.isMesh) m.material.emissive.setHex(inst.id === selected || group.has(inst.id) ? 0x1d4e75 : inst.id === hoverInst ? 0x2a3a44 : 0x000000); }); three?.draw(); };
  /** The point on the line p + s·a that is closest to a ray, as the parameter s. */
  function axisParam(ray, p, a) {
    const d = ray.direction, w = [p.x - ray.origin.x, p.y - ray.origin.y, p.z - ray.origin.z], B = a[0] * d.x + a[1] * d.y + a[2] * d.z, D = a[0] * w[0] + a[1] * w[1] + a[2] * w[2], E = d.x * w[0] + d.y * w[1] + d.z * w[2], den = 1 - B * B;
    return Math.abs(den) < 1e-6 ? null : (B * E - D) / den;
  }

  // — the mouse: grab a part or an arrow to move it, drag the background to look around
  function attach(t) {
    if (attached) return; attached = true; const dom = t.renderer.domElement, { THREE } = t, plane = new THREE.Plane(), hitPt = new THREE.Vector3(); const cube = createViewCube({ THREE, camera: t.camera, controls: t.controls, onFace: dir => viewTo(dir), onHome: () => viewTo('iso'), redraw: () => t.draw() }); stage.append(cube.el); t.controls.addEventListener('change', cube.update); let marq = null; const marqEl = el('div', { className: 'asm-marquee', hidden: true }); stage.append(marqEl);
    const ndc = e => { const r = dom.getBoundingClientRect(); return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1)); };
    const ownerOf = o => { while (o && !o.userData.inst && !o.userData.axis) o = o.parent; return o; };
    const instAt = e => { t.ray.setFromCamera(ndc(e), t.camera); const h = t.ray.intersectObjects(t.sceneRoot.children, true)[0]; if (!h) return null; let o = h.object; while (o && !o.userData.inst) o = o.parent; return o ? { id: o.userData.inst, point: h.point } : null; };
    const gizmoAt = e => { t.ray.setFromCamera(ndc(e), t.camera); const hs = t.ray.intersectObjects(t.sceneGizmos.children, true); return hs.map(h => ({ data: h.object.userData, point: h.point })).find(x => x.data.axis || x.data.hole || x.data.ring) || null; };
    const snapAndPlace = inst => {
      const r0 = dom.getBoundingClientRect(), px = p => { const v = new THREE.Vector3(...p).project(t.camera); return [(v.x + 1) / 2 * r0.width, (1 - v.y) / 2 * r0.height]; };
      const s = asm.snapFor(inst.id, { reach: 30, maxSizeGap: 1.5, measure: (a, b) => { const A = px(a), B = px(b); return Math.hypot(A[0] - B[0], A[1] - B[1]); } }); snapShow = s;      // close ON SCREEN counts, so you needn't judge depth
      if (s) { const A = asm.get(s.a); inst.T = mateTransform(A, A.part.frames.find(f => f.id === s.aFrame), inst, inst.part.frames.find(f => f.id === s.bFrame)); }
    };
    dom.addEventListener('pointerdown', e => {
      if (mode !== 'build' || e.button !== 0) return;
      const g = gizmoAt(e);
      if (spotMode) { if (g?.data.spot) dropSpot(g.data.inst, g.data.frame); else spotAt(e, t, ndc); return; }
      if (joinMode) { if (g?.data.hole) joinPick(g.data.inst, g.data.frame); else if (joinFirst) { joinFirst = null; render(); } return; }
      if (g?.data.ring && selected && asm.get(selected)) {                                    // a ring: turn about that axis, 15° steps (Shift = free)
        const inst = asm.get(selected), c = new THREE.Vector3(...centreOf(inst)), a = new THREE.Vector3(...g.data.dir), ref = Math.abs(a.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0), u = ref.clone().sub(a.clone().multiplyScalar(ref.dot(a))).normalize(), v = a.clone().cross(u);
        const ang = ev => { t.ray.setFromCamera(ndc(ev), t.camera); const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(a, c), q = new THREE.Vector3(); if (!t.ray.ray.intersectPlane(pl, q)) return null; q.sub(c); return Math.atan2(q.dot(v), q.dot(u)) * 180 / Math.PI; };
        const a0 = ang(e); if (a0 == null) return; t.controls.enabled = false; dom.setPointerCapture(e.pointerId);
        drag = { id: inst.id, mode: 'ring', ang, a0, applied: 0, axis: g.data.dir, c: [c.x, c.y, c.z], start: { x: e.clientX, y: e.clientY }, moved: false, pending: asm.snapshot() }; return;
      }
      if (g?.data.axis && selected && asm.get(selected)) {                                    // an arrow: slide along that axis
        const inst = asm.get(selected), a = g.data.dir, c = new THREE.Vector3(...centreOf(inst)); t.ray.setFromCamera(ndc(e), t.camera);
        const s0 = axisParam(t.ray.ray, c, a); if (s0 == null) return; t.controls.enabled = false; dom.setPointerCapture(e.pointerId);
        drag = { id: inst.id, mode: 'axis', a, c, s0, start: { x: e.clientX, y: e.clientY }, t0: [...inst.T.t], moved: false, pending: asm.snapshot() }; return;
      }
      const h = instAt(e);
      if (!h && e.button === 0 && (boxMode || e.shiftKey)) { t.controls.enabled = false; dom.setPointerCapture(e.pointerId); const r0 = dom.getBoundingClientRect(); marq = { x0: e.clientX, y0: e.clientY, add: e.shiftKey && group.size > 0, base: new Set(group) }; marqEl.style.cssText = `left:${e.clientX - r0.left}px;top:${e.clientY - r0.top}px;width:0;height:0`; marqEl.hidden = false; return; }
      if (!h) { if (selected || group.size) { group.clear(); select(null); } return; }
      if (e.shiftKey) { const ids = new Set(group); if (selected) ids.add(selected); ids.has(h.id) ? ids.delete(h.id) : ids.add(h.id); setGroup([...ids]); return; }
      if (group.size > 1 && group.has(h.id)) {                                                   // many parts selected: pull one and they all move
        t.controls.enabled = false; dom.setPointerCapture(e.pointerId); plane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 0, 1), h.point);
        drag = { id: h.id, mode: 'group', start: { x: e.clientX, y: e.clientY }, t0s: new Map(groupInsts().map(i => [i.id, [...i.T.t]])), grab: h.point.clone(), moved: false, pending: asm.snapshot() }; return;
      }
      if (group.size) { group.clear(); paintGroup(); }
      t.controls.enabled = false; dom.setPointerCapture(e.pointerId); selected = h.id;
      const inst = asm.get(h.id);
      if (connected(asm, h.id).length > 1 && !e.altKey) {                                      // part of a robot: pull it and the rest follows, within the hinges
        const dirV = new THREE.Vector3(); t.camera.getWorldDirection(dirV); plane.setFromNormalAndCoplanarPoint(dirV, h.point); const lp = inst.obj.worldToLocal(h.point.clone());
        drag = { id: h.id, mode: 'pose', local: [lp.x, lp.y, lp.z], grab: h.point.clone(), start: { x: e.clientX, y: e.clientY }, moved: false, pending: asm.snapshot() }; render(); return;
      }
      plane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 0, 1), h.point);
      drag = { id: h.id, mode: 'plane', start: { x: e.clientX, y: e.clientY }, t0: [...inst.T.t], grab: h.point.clone(), moved: false, pending: asm.snapshot() }; render();
    }, true);
    dom.addEventListener('pointermove', e => {
      if (mode !== 'build') return;
      if (marq) { const r0 = dom.getBoundingClientRect(), x = Math.min(e.clientX, marq.x0) - r0.left, y = Math.min(e.clientY, marq.y0) - r0.top; marqEl.style.cssText = `left:${x}px;top:${y}px;width:${Math.abs(e.clientX - marq.x0)}px;height:${Math.abs(e.clientY - marq.y0)}px`; return; }
      if (!drag) {                                                                             // hovering: say what a hole is
        const g = gizmoAt(e), over = instAt(e); dom.style.cursor = g?.data.axis || g?.data.ring ? 'grab' : joinMode && g?.data.hole ? 'pointer' : over ? 'grab' : '';
        const lab = g?.data.hole ? g.data.label : g?.data.axis ? `Drag to move along ${g.data.axis.toUpperCase()}` : g?.data.ring ? `Drag to turn about ${g.data.ring.toUpperCase()} (Shift for free)` : '';
        if (tip) { tip.hidden = !lab; if (lab) { tip.textContent = lab; tip.style.left = `${e.clientX - dom.getBoundingClientRect().left + 12}px`; tip.style.top = `${e.clientY - dom.getBoundingClientRect().top + 12}px`; } }
        const nh = over?.id || null; if (nh !== hoverInst) { hoverInst = nh; render2h(); }
        return;
      }
      if (!drag.moved && Math.hypot(e.clientX - drag.start.x, e.clientY - drag.start.y) < 4) return;
      const inst = asm.get(drag.id); if (!inst) return;
      if (drag.mode === 'group') {
        if (!drag.moved) { drag.moved = true; history.push(drag.pending); future = []; dom.style.cursor = 'grabbing'; }
        t.ray.setFromCamera(ndc(e), t.camera); if (!t.ray.ray.intersectPlane(plane, hitPt)) return;
        for (const [id, t0] of drag.t0s) { const m = asm.get(id); if (m) m.T = { q: m.T.q, t: [t0[0] + hitPt.x - drag.grab.x, t0[1] + hitPt.y - drag.grab.y, t0[2] + hitPt.z - drag.grab.z] }; }
        render(); return;
      }
      if (!drag.moved) { drag.moved = true; history.push(drag.pending); future = []; if (drag.mode !== 'pose') detach(inst); dom.style.cursor = 'grabbing'; }
      if (drag.mode === 'ring') { const cur = drag.ang(e); if (cur == null) return; let d = cur - drag.a0; d = ((d + 540) % 360) - 180; if (!e.shiftKey) d = Math.round(d / 15) * 15; if (d !== drag.applied) { turn(inst, drag.axis, drag.c, d - drag.applied); drag.applied = d; bsay(`Turned ${d}°`); render(); } return; }
      t.ray.setFromCamera(ndc(e), t.camera);
      if (drag.mode === 'pose') { if (!t.ray.ray.intersectPlane(plane, hitPt)) return; const r = dragTo(asm, anchorId, drag.id, drag.local, [hitPt.x, hitPt.y, hitPt.z]); bsay(r.mode === 'move' ? '' : r.miss > 2 ? 'The joints will not bend any further that way.' : ''); render2(); return; }
      if (drag.mode === 'axis') { const s = axisParam(t.ray.ray, drag.c, drag.a); if (s == null) return; const d = s - drag.s0; inst.T = { q: inst.T.q, t: [drag.t0[0] + drag.a[0] * d, drag.t0[1] + drag.a[1] * d, drag.t0[2] + drag.a[2] * d] }; }
      else { if (!t.ray.ray.intersectPlane(plane, hitPt)) return; inst.T = { q: inst.T.q, t: [drag.t0[0] + hitPt.x - drag.grab.x, drag.t0[1] + hitPt.y - drag.grab.y, drag.t0[2] + hitPt.z - drag.grab.z] }; }
      snapAndPlace(inst); render();
    });
    const end = e => {
      if (marq) {
        const m = marq; marq = null; marqEl.hidden = true; t.controls.enabled = true; try { dom.releasePointerCapture(e.pointerId); } catch { /* already released */ }
        const r0 = dom.getBoundingClientRect(), x0 = Math.min(e.clientX, m.x0), x1 = Math.max(e.clientX, m.x0), y0 = Math.min(e.clientY, m.y0), y1 = Math.max(e.clientY, m.y0);
        if (x1 - x0 < 4 && y1 - y0 < 4) { if (!m.add) setGroup([]); return; }
        const inside = asm.instances.filter(i => {                                                  // any part whose outline touches the box
          const b = new THREE.Box3().setFromObject(i.obj); let ax = Infinity, bx = -Infinity, ay = Infinity, by = -Infinity, vis = false;
          for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) { const v = new THREE.Vector3(x, y, z).project(t.camera), sx = r0.left + (v.x * 0.5 + 0.5) * r0.width, sy = r0.top + (-v.y * 0.5 + 0.5) * r0.height; if (v.z < 1) vis = true; ax = Math.min(ax, sx); bx = Math.max(bx, sx); ay = Math.min(ay, sy); by = Math.max(by, sy); }
          return vis && bx >= x0 && ax <= x1 && by >= y0 && ay <= y1;
        }).map(i => i.id);
        setGroup([...(m.add ? m.base : []), ...inside]); if (group.size > 1) bsay(`Selected ${group.size} parts. Drag one to move them all, or use the turn buttons at the bottom.`);
        return;
      }
      if (!drag) return; const d = drag; drag = null; t.controls.enabled = true; dom.style.cursor = ''; try { dom.releasePointerCapture(e.pointerId); } catch { /* already released */ }
      if (d.moved && snapShow && d.mode !== 'ring') { const s = snapShow, r = asm.mateAll(s.a, s.aFrame, d.id, s.bFrame); if (r.ok) bsay(`Joined${r.extra ? ` (and ${r.extra} more matching hole${r.extra > 1 ? 's' : ''})` : ''}. ${r.check.notes[0] || ''} ${explainJoin(asm, s.a, d.id)}`, r.check.level === 'bad'); }
      else if (d.moved) bsay('');
      snapShow = null; render();
    };
    dom.addEventListener('pointerup', end); dom.addEventListener('pointercancel', end);
    dom.addEventListener('dblclick', e => { if (mode !== 'build') return; const h = instAt(e); if (h) { select(h.id); viewTo('iso', asm.get(h.id)); } });
    dom.addEventListener('dragover', e => { if (mode === 'build') e.preventDefault(); });
    dom.addEventListener('drop', e => {
      const m = /^circuitbench-part:(.+)$/.exec(e.dataTransfer?.getData('text/plain') || ''); if (!m || mode !== 'build') return; e.preventDefault();
      const p = findPart(m[1]); if (!p) return; t.ray.setFromCamera(ndc(e), t.camera); const g0 = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), at = new THREE.Vector3();
      addToScene(p, t.ray.ray.intersectPlane(g0, at) ? [at.x, at.y] : null);
    });
    tip = el('div', { className: 'asm-tip', hidden: true }); stage.append(tip);
    addEventListener('keydown', e => {
      if (mode !== 'build' || pane.hidden || /input|select|textarea/i.test(document.activeElement?.tagName || '')) return;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && k === 'z') { e.preventDefault(); undo(); }
      else if ((e.ctrlKey || e.metaKey) && (k === 'y' || (e.shiftKey && k === 'z'))) { e.preventDefault(); redo(); }
      else if ((e.ctrlKey || e.metaKey) && k === 'a') { e.preventDefault(); selectAll(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && group.size > 1) { e.preventDefault(); keep(); for (const id of [...group]) { const i = asm.get(id); if (i) three?.sceneRoot.remove(i.obj); asm.remove(id); } group.clear(); selected = null; applyScene(); paintGroup(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) { e.preventDefault(); removeInst(selected); }
      else if ((e.ctrlKey || e.metaKey) && k === 'c' && selected) { e.preventDefault(); copyInst(selected); }
      else if ((e.ctrlKey || e.metaKey) && k === 'v') { e.preventDefault(); pasteInst(); }
      else if ((e.ctrlKey || e.metaKey) && k === 'd' && selected) { e.preventDefault(); dupInst(selected); }
      else if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'pageup', 'pagedown'].includes(k) && !e.altKey && (selected || group.size > 1)) { if (nudge(e.key, e.shiftKey, e.ctrlKey || e.metaKey || k.startsWith('page'))) e.preventDefault(); }
      else if (k === 'd' && !e.ctrlKey && !e.metaKey && (selected || group.size > 1)) { if (dropSelected()) e.preventDefault(); }
      else if (k === 'f' && !e.ctrlKey && !e.metaKey) { zoomToSelected(); e.preventDefault(); }
      else if (k === 'j') setJoin(!joinMode);
      else if (e.key === 'Escape') { if (spotMode) setSpot(false); else if (joinMode) setJoin(false); else if (group.size) setGroup([]); else if (selected) select(null); }
      else if (k === 'f') fitScene();
    });
  }
  /** The Join tool: the first hole stays put, the part with the second hole moves onto it. */
  function joinPick(instId, frameId) {
    if (!joinFirst) { joinFirst = { inst: instId, frame: frameId }; return render(); }
    if (joinFirst.inst === instId) { joinFirst = { inst: instId, frame: frameId }; bsay('Pick the second hole on a different part.'); return render(); }
    const a = joinFirst, carried = asm.component(instId).length - 1; keep(); const r = asm.mateAll(a.inst, a.frame, instId, frameId); joinFirst = null;
    if (!r.ok) { history.pop(); bsay(r.error, true); } else { bsay(`Joined${r.extra ? ` (and ${r.extra} more matching hole${r.extra > 1 ? 's' : ''})` : ''}${carried > 0 ? ` (brought ${carried} connected part${carried > 1 ? 's' : ''} along)` : ''}. ${r.check.notes[0] || ''} ${explainJoin(asm, a.inst, instId)}`, r.check.level === 'bad'); selected = instId; }
    joinMode = false; joinBtn.classList.remove('on'); render();
  }
  async function setMode(m) {
    mode = m; paintEmpty(); syncTop(); for (const [k, b] of Object.entries(modeBtn)) { b.classList.toggle('on', k === m); b.setAttribute('aria-pressed', String(k === m)); }
    partBox.hidden = m !== 'part'; buildBox.hidden = m !== 'build';
    const t = await load3d();
    t.root.visible = t.gizmos.visible = m === 'part'; t.sceneRoot.visible = t.sceneGizmos.visible = m === 'build'; toolbarEl.hidden = m !== 'build'; helpEl.hidden = m !== 'build';
    if (m === 'build') { attach(t); renderCards(); makeThumbs(); await restoreSaved(); hint.hidden = true; render(); if (asm.instances.length) fitScene(); }
    else { hint.textContent = 'Import a 3D model of a part (STL, OBJ or glTF) to start marking where it connects.'; hint.hidden = t.hasModel(); t.drawGizmos(); t.draw(); }
  }
  for (const [k, b] of Object.entries(modeBtn)) b.addEventListener('click', () => setMode(k));
  holesBtn.addEventListener('click', async () => {
    const t = await load3d(); if (!t.hasModel()) return say('Import or open a model first.', true);
    const n = await autoHoles(); say(n ? `Marked ${n} hole${n === 1 ? '' : 's'}. Check each one, then save the part.` : 'No new round holes found. Click the model to mark them by hand.', !n);
  });

  // ── tabs ──────────────────────────────────────────────────────
  let view = 'circuit', droneTest = null, robotTest = null, testChoice = null;
  /** A drone has motors (and props); anything else that is built is tested as a robot with physics. The person can switch either way. */
  const autoKind = () => {
    if (asm.instances.some(i => i.part.drone?.kind === 'motor')) return 'fly';
    const want = testFor(getRobotType());                       // the robot type chosen at the start decides what an empty or ambiguous scene opens in: an arm in the robot (MuJoCo) test, a drone in the drone test
    if (!asm.instances.length) return want === 'robot' ? 'robot' : 'fly';
    return 'robot';
  };
  /** Every vertex of a part in the world (mm, flat x,y,z), for the physics shape. */
  function hullPoints(inst) {
    const out = [], t = three; if (!t || !inst.obj) return out; inst.obj.position.fromArray(inst.T.t); inst.obj.quaternion.set(...inst.T.q); inst.obj.updateMatrixWorld(true); const v = new t.THREE.Vector3();
    inst.obj.traverse(o => { const pos = o.isMesh && o.geometry?.attributes?.position; if (!pos) return; for (let i = 0; i < pos.count && out.length < 1_500_000; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld); out.push(v.x, v.y, v.z); } });
    return out;
  }
  /** the part's triangles in the world (mm), for collision boxes that follow its real shape */
  function meshTriangles(inst) {
    const t = three; if (!t || !inst.obj) return null; inst.obj.position.fromArray(inst.T.t); inst.obj.quaternion.set(...inst.T.q); inst.obj.updateMatrixWorld(true); const v = new t.THREE.Vector3(), pos = [], index = [];
    inst.obj.traverse(o => { const a = o.isMesh && o.geometry?.attributes?.position; if (!a) return; const base = pos.length / 3; for (let i = 0; i < a.count && pos.length < 6_000_000; i++) { v.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld); pos.push(v.x, v.y, v.z); }
      const ix = o.geometry.index; if (ix) for (let i = 0; i < ix.count; i++) index.push(base + ix.getX(i)); else for (let i = 0; i < a.count; i++) index.push(base + i); });
    return pos.length >= 9 ? { pos, index } : null;
  }
  const claim = joinViews('assembly', () => view, () => show('circuit'), { label: 'Assembly', open: v => show(v || (view !== 'circuit' ? view : 'assembly')), available: () => !!activeWorkspace().robotics });
  async function show(v) {
    if (v !== 'circuit' && !activeWorkspace().robotics) v = 'circuit';
    claim();       // an AI / plain project has no Assembly or Test: never leave a robot pane open on it
    view = v;
    for (const [id, b] of Object.entries(tabBtn)) { b.classList.toggle('on', id === v); b.setAttribute('aria-pressed', String(id === v)); }
    document.querySelector('#partsPanel .parts-title').textContent = v === 'circuit' ? 'Parts' : '3D parts';
    let kind = 'fly'; if (v === 'test') { await load3d(); await restoreSaved(); kind = testChoice || autoKind(); }
    pane.hidden = v !== 'assembly'; testPane.hidden = !(v === 'test' && kind === 'fly'); robotPane.hidden = !(v === 'test' && kind === 'robot'); document.body.classList.toggle('robot-asm', v !== 'circuit');
    if (!(v === 'test' && kind === 'fly')) droneTest?.leave(); if (!(v === 'test' && kind === 'robot')) robotTest?.leave();
    const switchTo = k => { testChoice = k; show('test'); }, prepare = async () => { await load3d(); await restoreSaved(); };
    if (v === 'test' && kind === 'fly') { droneTest ||= initDroneTest({ host: testPane, getAsm: () => asm, getWiring: () => droneWiring(editor.state), prepare, buildExample: buildExampleQuad, goAssembly: () => show('assembly'), switchTo }); await droneTest.enter(); }
    if (v === 'test' && kind === 'robot') { robotTest ||= initRobotTest({ host: robotPane, circuitServos: activeWorkspace().mix ? circuitServos : null, circuitRunning, getAsm: () => asm, getAnchor: () => anchorId, getHull: hullPoints, getMesh: meshTriangles, prepare, goAssembly: () => show('assembly'), switchTo }); await robotTest.enter(); }
    if (v === 'assembly') { if (mode === 'build') await setMode('build'); syncForm(); renderFrames(); renderLibrary(); const t = await load3d(); t.size(); t.drawGizmos(); t.draw(); }
    editor.emit?.('robot-view', v); syncTop();
  }
  for (const [id, b] of Object.entries(tabBtn)) b.addEventListener('click', () => show(id));
  const sync = () => {
    const on = !!activeWorkspace().robotics;
    tabs.hidden = !on; sepAfter.hidden = !on; wiringBtn.hidden = !on; paintWiring();
    if (!on && view !== 'circuit') show('circuit');
    else if (on && !wiringOn() && view === 'circuit') show('assembly');
    if (on && !tabBtn.circuit.classList.contains('on') && !tabBtn.assembly.classList.contains('on') && !tabBtn.test.classList.contains('on')) tabBtn.circuit.classList.add('on');
  };
  editor.on('catalog', sync); globalThis.addEventListener?.('cb-session', sync); sync();
  // the top bar's undo / redo / delete act on the 3D scene while Assembly is showing (captured before the circuit handlers see the click)
  document.querySelector('.stage .toolbar')?.addEventListener('click', e => {
    if (view === 'circuit') return; const b = e.target.closest?.('button'); if (!b) return;
    const act = { undoTool: undo, redoTool: redo, deleteTool: () => binAct(), dupTool: () => selected && dupInst?.(selected) }[b.id]; if (!act) return;   // (the tab buttons share this bar)
    e.stopImmediatePropagation(); e.preventDefault(); if (!b.disabled && view === 'assembly' && mode === 'build') act();
  }, true);
  /** Each placed part's box in the world (mm), read from its current pose in the 3D view, for the AI's spatial sense. */
  function worldBoxes() {
    const t = three; if (!t?.THREE) return null; const boxes = {};
    for (const i of asm.instances) { if (!i.obj) continue; i.obj.position.fromArray(i.T.t); i.obj.quaternion.set(...i.T.q); i.obj.updateMatrixWorld(true); const b = new t.THREE.Box3().setFromObject(i.obj); if (!b.isEmpty()) boxes[i.id] = { min: b.min.toArray(), max: b.max.toArray() }; }
    return boxes;
  }
  /** For the AI chat: read the scene, and carry out the edits it proposes (as one undo step). */
  const ai = {
    active: () => view === 'assembly',
    async describe() { if (!three && asm.instances.length) { try { attach(await load3d()); } catch { /* no 3D here: the prompt just has no sizes */ } }
      const d = describeAssembly(asm, everyPart().filter(p => !p.generated), anchorId, worldBoxes()); const presets = [...DRONE_PRESETS, ...PLANE_PRESETS.filter(([, id]) => !DRONE_PRESETS.some(d => d[1] === id))].map(([name, id]) => { const p = genPart(id); return p ? `- ${id} — ${name} (Drone), ${p.mass?.grams ?? '?'} g. Holes: ${p.frames.map(f => f.id).join(', ')}` : null; }).filter(Boolean);
      const kit = KIT_PRESETS.map(([name, id]) => { const p = genPart(id); return p ? `- ${id} — ${name} (${p.category}), ${p.mass?.grams ?? '?'} g. Holes: ${p.frames.map(f => f.id).slice(0, 14).join(', ')}${p.frames.length > 14 ? ', …' : ''}` : null; }).filter(Boolean);
      d.parts += `\n${presets.join('\n')}\n${kit.join('\n')}\n${DRONE_ID_HELP}\n${KIT_ID_HELP}`; return d; },
    /** What the instant 3D assistant needs: placed parts (with their kind, hole ids and frame size), the joints, and the parts list. */
    async snapshot() {
      
      return {
        instances: asm.instances.map(i => ({ id: i.id, part: i.part.id, name: i.part.name, kind: i.part.drone?.kind || i.part.kit?.kind || null, frames: i.part.frames.map(f => f.id), wheelbase: i.part.drone?.wheelbase })),
        mates: asm.mates.map(m => ({ a: { inst: m.a.inst, frame: m.a.frame }, b: { inst: m.b.inst, frame: m.b.frame } })),
        catalog: everyPart().map(p => ({ id: p.id, name: p.name, category: p.category })),
      };
    },
    async run(ops) {
      const t = await load3d(); attach(t); const before = asm.snapshot(), ctx = { anchorId, boxOf: id => worldBoxes()?.[id] || null, addPart: (p, at) => addToScene(p, at), partById: findPart, removePart: id => { const i = asm.get(id); if (i) t.sceneRoot.remove(i.obj); asm.remove(id); if (selected === id) selected = null; } };
      batch = true; let out; try { out = await runAssemblyOps(asm, ops, ctx); } finally { batch = false; }
      anchorId = ctx.anchorId; if (out.done) { history.push(before); if (history.length > 60) history.shift(); future = []; }
      applyScene(); if (out.done) fitScene(); return out;
    },
  };
  projects?.onSwitch(p => { switchScene(p.id); });
  /** The robot type changed: lists and the Test tab's default follow it. */
  const KINDS_DRONE = ['Servo', 'Motor', 'Prop', 'Battery', 'Frame', 'Standoff'], KINDS_PLANE = ['Battery', 'EDF', 'Motor', 'Prop', 'Flight controller', 'Receiver', 'Antenna', 'Servo', 'Standoff'];
  function paintKinds() { const plane = getRobotType() === 'plane', list = plane ? KINDS_PLANE : KINDS_DRONE; if ([...dKind.options].map(o => o.value).join() === list.join()) return; dKind.replaceChildren(...list.map(o => el('option', { value: o, textContent: o }))); bld.querySelector('summary').textContent = plane ? 'Make a battery, EDF, flight controller…' : 'Make a servo or drone part…'; paintBuilder(); }
  function typeChanged() { testChoice = null; bld.hidden = !!getRobotType() && !['drone', 'plane'].includes(getRobotType()); paintKinds(); renderCards(); if (view === 'test') show('test'); }
  onRobotType(typeChanged); typeChanged();
  return { ai, show, sync, onRobotType: typeChanged, scene: asm, draft, importFile, pick: (x, y) => three?.pick(x, y), get three() { return three; }, get view() { return view; } };
}
