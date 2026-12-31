/**
 * Voice-only commands, handled at once without the AI. Approving, rejecting and
 * undoing or redoing are not here: they go to the session like typed text, whose pre-router
 * handles them the same way for both (ADR 0011).
 */
import type { AutonomyMode } from "@kalantra/tantra-contracts";

export type VoiceCommand = { type: "stop" } | { type: "repeat" } | { type: "mode"; mode: AutonomyMode };

const normalize = (text: string) =>
  String(text)
    .toLowerCase()
    .replace(/[.,!?]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const STOP = /^(stop|be quiet|quiet|shush|stop talking|pause)$/;
const REPEAT = /^(repeat|repeat that|say that again|what did you say|come again)$/;
const MODE =
  /^(?:switch to |go to |use |change to )?(assistant|copilot|co-pilot|co pilot|autopilot|auto pilot|auto-pilot)(?: mode)?$/;

/**
 * @param pendingPlan while a plan waits for approval, "stop" means "cancel the plan"
 *   and is left to the session.
 */
export function parseVoiceCommand(text: string, { pendingPlan = false } = {}): VoiceCommand | undefined {
  const t = normalize(text);
  if (STOP.test(t) && !(pendingPlan && t === "stop")) return { type: "stop" };
  if (REPEAT.test(t)) return { type: "repeat" };
  const mode = MODE.exec(t)?.[1]?.replace(/[- ]/g, "");
  if (mode === "assistant" || mode === "copilot" || mode === "autopilot") return { type: "mode", mode };
  return undefined;
}

const BARE_YES = /^(yes|yep|yeah|y|ok|okay|sure|alright|all right|fine|right)( please)?$/;
const CONFIRM = /^(yes|yeah|yep|confirm|confirmed|yes confirm|yes please|do it|switch|yes switch)( please)?$/;

/**
 * A lone "yes" or "okay": in hands-free mode this does not approve a plan,
 * because it may have been said to someone else in the room (audit v2 N-04).
 */
export function isBareYes(text: string): boolean {
  return BARE_YES.test(normalize(text));
}

/** The spoken "yes" that confirms a switch to Autopilot. */
export function isConfirmation(text: string): boolean {
  return CONFIRM.test(normalize(text));
}
