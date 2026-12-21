// The stage bar: the one way to move around. Instead of a tab per module and a choice of layouts, the student sees their goals in order
// (Build → Record → Train → Try it…) and one click puts exactly the views for that goal on screen. The stages come from the project (core/stages.js);
// the layout engine underneath is split-view.js (tiles) and the views are the tab groups registered in view-groups.js.
// "Free layout" gives the old tabs and layout buttons back for people who want to arrange things themselves.
import { resolveStages, matchStage, doneStages, nextStep } from '../core/stages.js';
import { mixContext } from '../core/mix-context.js';
import { activeWorkspace } from '../core/workspaces.js';
import { getMl, onMl } from '../core/ml-context.js';
import { groups } from './view-groups.js';
import { sidePanes } from './side-panes.js';
import { offFeatures } from './features.js';

const HINTS_KEY = 'circuitbench:stage-hints', FREE_KEY = 'circuitbench:free-layout';
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const load = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* not remembered */ } };

export function initStages({ editor, split }) {
  const toolbar = document.querySelector('.toolbar'), canvas = document.getElementById('canvas'); if (!toolbar || !canvas || !split) return null;
  const bar = el('nav', { className: 'stage-bar', ariaLabel: 'Steps', hidden: true }), sep = el('span', { className: 'sep stage-sep', hidden: true });
  const free = el('button', { type: 'button', className: 'stage-free', id: 'stageFree', textContent: 'Free layout', title: 'Arrange the views yourself: brings back the tabs and layout buttons', ariaPressed: 'false' });
  const hint = el('aside', { className: 'stage-hint', hidden: true, role: 'status' });
  toolbar.prepend(bar, sep); canvas.append(hint);
  let stages = [], sig = '', shownFor = '', seen = new Set(load(HINTS_KEY) || []), isFree = !!load(FREE_KEY);
  const narrow = globalThis.matchMedia?.('(max-width: 860px)');

  const ctxNow = () => mixContext(editor.state.parts, activeWorkspace());
  const wiringOn = () => { const w = activeWorkspace(); if (!w.robotics || w.mix) return true; try { return localStorage.getItem('circuitbench:robot-wiring') !== '0' && !offFeatures().includes('wiring'); } catch { return true; } };
  const avail = () => ({ ml: !!groups.get('ml')?.available(), robotics: !!groups.get('assembly')?.available(), viz: !!groups.get('viz')?.available(), wiring: wiringOn() });
  const progress = () => { const m = getMl(); return { samples: m.dataset?.samples.length || 0, model: !!m.model }; };
  const done = () => { const c = ctxNow(); return doneStages({ ...progress(), placed: c.hasBody && c.placed.length >= c.channels.length }); };

  let announced;
  const announce = id => { if (id === announced) return; announced = id; try { document.body.dataset.stage = id; } catch { /* no window (tests) */ } try { dispatchEvent(new CustomEvent('cb-stage', { detail: id })); } catch { /* no window (tests) */ } };       // the views adapt to the step (the person shows only what it needs)
  /** put a stage on screen */
  function activate(stage) {
    if (stage.locked) return explain(stage);
    const want = stage.panes; announce(isFree ? null : stage.id);
    if (narrow?.matches) {       // a phone-sized screen has room for one view: the stage's main one, or the circuit
      for (const [n, g] of groups) if (g.isOpen() && n !== want[0]?.[0]) g.close();
      if (want[0]) groups.get(want[0][0])?.open(want[0][1]); return paint();
    }
    split.layout({ circ: stage.circ, panes: want.map(p => p[0]), ratio: stage.ratio });
    for (const [n, g] of groups) if (g.isOpen() && !want.some(p => p[0] === n)) g.close();
    for (const [g, v] of want) groups.get(g)?.open(v);
    if (stage.compact && innerWidth < 1600) { try { sidePanes().close('parts'); } catch { /* the side column stays as it is */ } }       // two views side by side need the room: the Parts column is one click away on the rail
    paint(); showHint(stage);
  }

  /** a locked stage says why, and how to get there */
  function explain(stage) {
    const nx = nextStep(stages, done()), go = stages.find(x => x.id === (nx?.id || 'build')) || stages[0];
    hint.replaceChildren(el('p', {}, el('b', { textContent: `${stage.label} is not ready: ` }), stage.locked));
    const ok = el('button', { type: 'button', textContent: 'OK' }); ok.addEventListener('click', () => { hint.hidden = true; });
    hint.append(ok);
    if (go && go !== stage && !go.locked) { const b = el('button', { type: 'button', className: 'stage-hint-next', textContent: `Go to ${go.label} →` }); b.addEventListener('click', () => { hint.hidden = true; activate(go); }); hint.append(b); }
    hint.hidden = false; shownFor = '';
  }

  /** the first time a stage opens it says what to do there, once */
  function showHint(stage, force = false) {
    if (!force && (seen.has(stage.id) || !stage.hint)) { hint.hidden = true; return; }
    const i = stages.findIndex(x => x.id === stage.id), next = stages[i + 1];
    hint.replaceChildren(el('p', {}, el('b', { textContent: `${stage.label}: ` }), stage.hint));
    const close = el('button', { type: 'button', className: 'stage-hint-x', textContent: 'Got it', ariaLabel: 'Dismiss this tip' });
    close.addEventListener('click', () => { seen.add(stage.id); store(HINTS_KEY, [...seen]); hint.hidden = true; });
    hint.append(close); hint.hidden = false; shownFor = stage.id;
    if (next) { const go = el('button', { type: 'button', className: 'stage-hint-next', textContent: `Next: ${next.label} →` }); go.addEventListener('click', () => { close.click(); activate(next); }); hint.append(go); }
  }

  function paint() {
    const open = split.current(), cur = matchStage(stages, open), d = done(); announce(isFree ? null : cur?.id ?? null);
    bar.hidden = sep.hidden = stages.length < 2;
    document.body.classList.toggle('stages-on', stages.length >= 2); document.body.classList.toggle('free-layout', isFree);
    free.setAttribute('aria-pressed', String(isFree)); free.classList.toggle('on', isFree);
    const nx = nextStep(stages, d), key = JSON.stringify([stages.map(s => [s.id, !!s.locked]), cur?.id, [...d], isFree, nx?.id]); if (key === sig) return; sig = key;
    bar.replaceChildren(...stages.map((s, i) => {
      const b = el('button', { type: 'button', className: `stage-btn${s === cur ? ' on' : ''}${d.has(s.id) ? ' done' : ''}${s.locked ? ' locked' : ''}${nx?.id === s.id && s !== cur ? ' next' : ''}`, id: `stage-${s.id}` }, el('i', { textContent: d.has(s.id) ? '✓' : String(i + 1) }), el('span', { textContent: s.label }));
      b.setAttribute('aria-current', s === cur ? 'step' : 'false'); b.title = s.locked ? `${s.label}: ${s.locked}` : nx?.id === s.id ? `Next: ${nx.why}` : s.hint; if (s.locked) b.setAttribute('aria-disabled', 'true'); b.addEventListener('click', () => activate(s)); return b;
    }), free);
    if (!cur && !hint.hidden) hint.hidden = true;
  }

  function refresh() {
    const next = resolveStages(ctxNow(), avail(), progress()), s = next.map(x => x.id).join();
    if (s !== stages.map(x => x.id).join()) { stages = next; sig = ''; } else stages = next.map((x, i) => x);
    paint();
  }
  addEventListener('cb-wiring', () => {       // the Wiring switch: the circuit steps go away or come back, and a view that no longer exists is left
    const was = split.current(); refresh();
    if (!matchStage(stages, was) && stages.length) { const go = stages.find(x => !x.locked && x.id === 'assemble') || stages.find(x => !x.locked); if (go) activate(go); }
  });
  addEventListener('cb-goto-stage', e => { const s = stages.find(x => x.id === e.detail); if (s) activate(s); });
  free.addEventListener('click', () => { isFree = !isFree; store(FREE_KEY, isFree); sig = ''; paint(); });
  editor.on('change', refresh); editor.on('workspace', refresh); editor.on('catalog', refresh); onMl(() => refresh());
  new MutationObserver(() => paint()).observe(document.body, { attributes: true, attributeFilter: ['class'] });       // a view opened or closed (by a stage, by free layout, by the old tabs)
  // projects open on their first stage (Build) unless something else is already showing
  setTimeout(refresh, 0); refresh();
  return { refresh, activate, get stages() { return stages; }, get current() { return matchStage(stages, split.current()); }, get free() { return isFree; } };
}
