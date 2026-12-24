// "Make a <any part> circuit": the instant, rule-based way into a ready-made circuit. The planner (core/hookup) scans the bench,
// adds the board and the part when they are missing, wires only what is not wired yet, and writes a matching sketch. DOM-free.
import { makeCircuit, codeFor } from './hookup/intent.js';
import { matchLearned, instantiate } from './learned.js';
import { behaviourEdit } from './hookup/behaviour.js';
import { routeToTool } from './tool-router.js';

/** → { actions, code, explanation } | null */
export function recipeEdit(instruction, circuit = { parts: [], wires: [] }, opts = {}) {
  let r = null;
  if (opts.learned?.length) {                       // a recipe the user's own AI taught this bench comes before the built-in guesses                // recipes the bigger AI taught us (see core/learned.js)
    const hit = matchLearned(instruction, opts.learned);
    if (hit) {
      r = instantiate(hit, circuit, {});
      if (!r.ok || !r.code) r = null;            // could not build it on this bench: carry on below
      else if (opts.sketchIsCustom) r.explanation += ' The sketch in the editor will be replaced by this one — undo brings it back.';
    }
  }
  if (!r) {          // "the buzzer shouldn't keep buzzing, it should only buzz when the MPU tilts": WHEN something happens. Honoured exactly or left to a real AI, never answered with a sketch that ignores it.
    const b = behaviourEdit(instruction, circuit, opts);
    if (b !== undefined) return b;
  }
  r ||= routeToTool(instruction, circuit) || makeCircuit(instruction, circuit, opts) || codeFor(instruction, circuit, opts);
  return r ? { actions: r.actions, code: r.code, explanation: r.explanation } : null;
}
