import '@wokwi/elements';
import { watchStaleTab } from './ui/stale-tab.js';
import { guard } from './ui/resilience.js';
import './styles.css';
import './theme-forge.css';
import { Editor } from './ui/editor.js';
import { initSidebar } from './ui/sidebar.js';
import { Simulation } from './ui/simulation.js';
import { initBlocks } from './ui/blocks.js';
import { initFeatures } from './ui/features.js';
import { initClassroom } from './ui/classroom.js';
import { initCode } from './ui/code.js';
import { initResistorEditor } from './ui/resistor-editor.js';
import { initLedEditor } from './ui/led-editor.js';
import { initMatrixEditor } from './ui/matrix-editor.js';
import { initValueEditor } from './ui/value-editor.js';
import { initSettingsEditor } from './ui/settings-editor.js';
import { initPartCreator } from './ui/part-creator.js';
import './parts/elements.js';
import { initAiPanel } from './ui/ai-panel.js';
import { initProjects } from './ui/projects.js';
import { initRobotType } from './ui/robot-type.js';
import { createLocalStore } from './core/projects.js';
import { createSyncedStore } from './core/cloud-sync.js';
import { getToken, authed } from './sim/session.mjs';
import { initMpuInspector } from './ui/mpu-inspector.js';
import { initTour } from './ui/tour.js';
import { initSettings } from './ui/settings.js';
import { initCommunity } from './ui/community.js';
import { applyTheme } from './ui/theme.js';
applyTheme();
import { initAccount } from './ui/account.js';
import { importPcbFile } from './ui/pcb-import.js';
import { initWorkspaces } from './ui/workspaces.js';
import { initVisualizer } from './ui/visualizer.js';
import { initFeedback } from './ui/feedback.js';
import { initAssembly, exportRobotBundle, importRobotBundle } from './ui/assembly.js';
import { initMl } from './ui/ml.js';
import { initBodyDock } from './ui/body-dock.js';
import { initSplitView } from './ui/split-view.js';
import { tidyTabs } from './ui/view-groups.js';
import { initStages } from './ui/stages.js';
import { loadSavedWorkspaces, activeWorkspace } from './core/workspaces.js';
import { initVisitor } from './ui/visitor.js';
loadSavedWorkspaces();                  // your own and imported workspaces, and their parts, before any project opens
import { WOKWI_PINS } from './core/pins.generated.js';

const $ = id => document.getElementById(id);

// Wait until the web components are defined so their geometry can be sanity-checked and they render immediately.
await Promise.all(['wokwi-arduino-uno', 'wokwi-arduino-nano', 'wokwi-arduino-mega', 'wokwi-lcd1602', 'wokwi-dht22', 'cb-dc-motor', 'cb-l298n', 'cb-battery', 'cb-pi-pico', 'cb-uno-r4', 'cb-uno-r4-wifi', 'cb-uno-q', 'cb-ventuno-q', 'cb-custom-part', 'wokwi-led', 'wokwi-resistor', 'wokwi-pushbutton', 'wokwi-mpu6050', 'wokwi-ssd1306'].map(t => customElements.whenDefined(t)));

// Dev safety net: the generated pin tables must match what the installed library reports.
for (const [tag, pins] of Object.entries(WOKWI_PINS)) {
  const live = document.createElement(tag).pinInfo || [];
  const same = live.length === pins.length && live.every((p, i) => p.name === pins[i].name && Math.abs(p.x - pins[i].x) < 0.01 && Math.abs(p.y - pins[i].y) < 0.01);
  if (!same) console.warn(`[virtual-lab] ${tag} pin geometry differs from src/core/pins.generated.js — run "npm run extract-pins".`);
}

const editor = new Editor();
initSidebar(editor);
const code = initCode();
const sim = new Simulation(editor, code);
const blocks = initBlocks({ editor, code });
code.setBoard(() => {
  const c = editor.getCircuit(), id = code.viewBoardId;
  return (id && c.boards?.find(b => b.board?.id === id)?.spec?.fqbn) || c.uno.spec?.fqbn || null;      // the sketch on screen is compiled for ITS board
});
{
  let sig = '';
  const syncBoards = () => {
    const bs = editor.getCircuit().boards || [], list = bs.map((b, i) => ({ id: b.board?.id, label: `${b.spec?.name || 'Board'} ${i + 1}` }));
    const next = JSON.stringify(list); if (next === sig) return; sig = next;
    code.setBoards(bs.length > 1 ? list : []);
  };
  editor.on('change', syncBoards);
  editor.on('workspace', syncBoards);
  var syncBoardsNow = syncBoards;
}
initPartCreator(editor);                 // registers "My parts" before any saved circuit that uses them loads
editor.init();
syncBoardsNow();
initResistorEditor(editor);
initLedEditor(editor);
initMatrixEditor(editor);
initValueEditor(editor);
initSettingsEditor(editor);
guard('MPU-6050 inspector', () => initMpuInspector(editor));
const ai = guard('Ask AI', () => initAiPanel(editor, code, sim), () => ({ setScope() {}, askAi() {} }));
// Projects live in this browser; once you are signed in a copy follows you to every other browser and device (src/core/cloud-sync.js).
const cloud = async (path, method = 'GET', body) => { if (!getToken()) return null; try { const r = await authed(path, { method, body }); return r.status === 401 || r.status === 404 ? null : await r.json(); } catch { return null; } };
const sceneKey = id => `circuitbench:robot-scene:${id}`;
const syncedStore = createSyncedStore(createLocalStore(), {
  api: { list: () => cloud('/api/projects'), get: id => cloud(`/api/projects/${id}`), put: (id, p) => cloud(`/api/projects/${id}`, 'PUT', p), remove: id => cloud(`/api/projects/${id}`, 'DELETE') },
  scene: { read: id => { try { return JSON.parse(localStorage.getItem(sceneKey(id)) || 'null'); } catch { return null; } }, write: (id, v) => { try { v ? localStorage.setItem(sceneKey(id), JSON.stringify(v)) : localStorage.removeItem(sceneKey(id)); } catch { /* full or blocked */ } } },
  skip: () => projects?.current?.id, status: t => editor.status(t),
});
const projects = initProjects({ editor, code, sim, store: syncedStore });
{ let last = 0; const sync = () => { if (!getToken() || Date.now() - last < 30_000) return; last = Date.now(); syncedStore.sync(); };
  addEventListener('cb-session', () => { last = 0; sync(); }); addEventListener('focus', sync); document.addEventListener('visibilitychange', () => { document.hidden ? syncedStore.flush() : sync(); }); addEventListener('pagehide', () => syncedStore.flush());
  addEventListener('cb-scene-saved', e => syncedStore.scheduleScene(e.detail)); setTimeout(sync, 1500); }
const workspaces = initWorkspaces({ editor, code, projects });
guard('3D visualizer', () => initVisualizer({ editor }));
const assembly = guard('3D assembly', () => initAssembly({ editor, projects, circuitServos: () => sim.servoAngles(), circuitRunning: () => !!sim.running }), () => ({}));
guard('Machine learning', () => initMl({ editor, code, sim }));
guard('Body dock', () => initBodyDock({ editor, sim, ai }));
const split = guard('Split view', () => initSplitView({ editor }));
guard('Stage bar', () => split && initStages({ editor, split }));
guard('Tabs', () => tidyTabs(document.querySelector('.stage .toolbar') || document.querySelector('.toolbar')));      // a mixed project has several tab groups: one Circuit button, and they take turns
const robotPicker = guard('Robot picker', () => initRobotType({ editor, projects, onChosen: () => assembly.onRobotType?.() }), () => ({}));
projects.onSwitch(p => ai.setScope(p.id));
const account = initAccount({ status: t => editor.status(t) });
guard('Extra features', () => initFeatures({ blocks }));
guard('Visitor check', () => initVisitor({ page: () => activeWorkspace().id }));
const classroom = initClassroom({ editor, code, projects, account, status: t => editor.status(t), refreshAccount: () => account.refresh() });
const tour = guard('Tour', () => initTour({ editor, sim, code, projects }), () => ({ maybeAutoStart() {}, start() {} }));
guard('Community', () => initCommunity({ status: t => editor.status(t) }));
guard('Settings', () => initSettings({ tour, ai, status: t => editor.status(t) }));
Promise.all([projects.ready, classroom.entered]).then(() => tour.maybeAutoStart());       // the tour starts once someone has left the menu and is on the bench
$('simAskAi').addEventListener('click', e => { e.stopPropagation(); ai.askAi('Using the live readings, why is the circuit not doing what I expect? I expected: '); });

// The code dock starts on the lightweight editor; Monaco (a few hundred KB, loaded on demand) takes over the first time it's opened —
// unless you chose the simple editor, or Monaco fails to show your code (then we fall back automatically and remember that).
const EDITOR_KEY = 'virtual-lab:editor';
const pref = () => { try { return localStorage.getItem(EDITOR_KEY); } catch { return null; } };
const setPref = v => { try { localStorage.setItem(EDITOR_KEY, v); } catch { /* ignore */ } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function monacoShowsCode() {                       // did Monaco actually paint the project's main file?
  await sleep(350);
  const host = document.getElementById('codeMonaco');
  if (document.getElementById('codeDock').classList.contains('collapsed') || !code.source.trim()) return true;    // nothing to check
  return host.offsetHeight > 20 && (host.querySelector('.view-lines')?.textContent || '').trim().length > 0;
}
async function useMonaco() {
  try {
    const { createMonacoEditor } = await import('./ui/editors/monaco-editor.js');
    if (!code.setEditor(createMonacoEditor({ onRun: () => sim.toggle() }))) throw new Error('Monaco could not take over');
    if (!(await monacoShowsCode())) throw new Error('Monaco rendered nothing');
    setPref('monaco');
  } catch (err) {
    console.warn('[virtual-lab] Monaco is not usable here — using the simple editor. (Use the “Monaco editor” button to retry.)', err);
    code.useSimpleEditor(); setPref('simple');
  }
}
code.onFirstOpen(() => { if (pref() !== 'simple') useMonaco(); });
code.onEditorToggle(() => { if (code.editor.kind === 'monaco') { code.useSimpleEditor(); setPref('simple'); } else useMonaco(); });

// toolbar
$('selectTool').onclick = () => editor.setTool('select');
$('wireTool').onclick = () => editor.setTool('wire');
$('rotateTool').onclick = () => editor.rotateSelected();
$('deleteTool').onclick = () => editor.deleteSelected();
$('dupTool').onclick = () => { if (editor.copySelection(true)) editor.paste(); };
$('undoTool').onclick = () => editor.undo();
$('redoTool').onclick = () => editor.redo();
$('zoomIn').onclick = () => editor.zoomBy(1.25);
$('zoomOut').onclick = () => editor.zoomBy(0.8);
$('zoomFit').onclick = () => editor.fit();

// project menu
const menu = $('exportMenu');
const setMenu = open => { menu.hidden = !open; $('exportBtn').setAttribute('aria-expanded', String(open)); };
$('exportBtn').onclick = e => { e.stopPropagation(); setMenu(menu.hidden); };
document.addEventListener('click', e => { if (!e.target.closest('.project-menu')) setMenu(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') setMenu(false); });
guard('Feedback', () => initFeedback({ status: t => editor.status(t) }));
const wholeProject = async () => { const f = projects.exportFile(), b = projects.current ? await exportRobotBundle(projects.current.id).catch(() => null) : null; return JSON.stringify({ ...f, ...(b ? { assembly: b } : {}) }, null, 2); };
$('exportJson').onclick = async () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([await wholeProject()], { type: 'application/json' }));
  a.download = `${(projects.current?.name || 'circuitbench-project').replace(/[^\w\- ]+/g, '').trim() || 'circuitbench-project'}.json`; a.click(); URL.revokeObjectURL(a.href);
  setMenu(false); editor.status('Project downloaded');
};
$('copyJson').onclick = async () => {
  try { await navigator.clipboard.writeText(JSON.stringify(projects.exportFile(), null, 2)); editor.status('Project JSON copied to clipboard'); }
  catch { editor.status('Clipboard is not available in this browser context'); }
  setMenu(false);
};
$('importJson').onclick = () => { setMenu(false); $('importFile').click(); };
$('importFile').onchange = async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try { const data = JSON.parse(await file.text()); await projects.importFile(data, file.name.replace(/\.json$/i, ''), { before: id => importRobotBundle(id, data.assembly) }); }
  catch (err) { editor.status(`Could not open that file: ${err.message}`); }
};
$('importPcb').onclick = () => { setMenu(false); $('importPcbFile').click(); };
$('importPcbFile').onchange = async e => { const file = e.target.files[0]; e.target.value = ''; if (file) await importPcbFile(editor, file); };
$('newProject').onclick = () => { setMenu(false); projects.openModal({ focusNew: true }); };
$('openProjects').onclick = () => { setMenu(false); projects.openModal(); };

watchStaleTab();
window.__cbBoot?.booted();                    // the lab started: the start-up guard can stand down
window.__vlab = { robotPicker, editor, sim, code, projects, workspaces, tour, account, assembly };
if (/[?&]diag=1/.test(location.search)) import('./ui/diag.js').then(m => m.startDiag(editor));   // handy in the browser console
