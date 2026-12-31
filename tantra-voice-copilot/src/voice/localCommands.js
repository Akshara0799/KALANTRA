// Short commands handled instantly in the browser, without a round trip to the AI.
// This keeps "apply", "cancel", "stop" and "undo" snappy and predictable.

const norm = (t) => String(t).toLowerCase().replace(/[.,!?]/g, "").replace(/\s+/g, " ").trim();

const APPLY = /^(apply|yes|yeah|yep|sure|ok|okay|do it|go ahead|confirm|apply it|apply that|yes please|yes apply)$/;
const CANCEL = /^(cancel|no|nope|don't|do not|don't apply|never mind|nevermind|cancel that|no thanks)$/;
const STOP = /^(stop|be quiet|quiet|shush|stop talking|pause)$/;
const REPEAT = /^(repeat|repeat that|say that again|what did you say|come again)$/;
const UNDO = /^(undo|undo that|undo it|undo the last (edit|change))$/;
const REDO = /^(redo|redo that|redo it)$/;
const MODE = /^(?:switch to |go to |use |change to )?(assistant|copilot|co-pilot|co pilot|autopilot|auto pilot|auto-pilot)(?: mode)?$/;

/**
 * @param {string} text  what the user said or typed
 * @param {{pendingPlan: boolean}} ctx
 * @returns {null | {type: "apply"|"cancel"|"stop"|"repeat"|"undo"|"redo"} | {type: "mode", mode: string}}
 */
export function parseLocalCommand(text, { pendingPlan = false } = {}) {
  const t = norm(text);
  if (pendingPlan && APPLY.test(t)) return { type: "apply" };
  if (pendingPlan && (CANCEL.test(t) || t === "stop")) return { type: "cancel" };
  if (STOP.test(t)) return { type: "stop" };
  if (REPEAT.test(t)) return { type: "repeat" };
  if (UNDO.test(t)) return { type: "undo" };
  if (REDO.test(t)) return { type: "redo" };
  const m = t.match(MODE);
  if (m) return { type: "mode", mode: m[1].replace(/[- ]/g, "") };
  return null;
}
