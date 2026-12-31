/**
 * Engine errors reach the page as an `Error` with a message only (no code), so
 * the adapter maps the message text. The texts are the `Display` strings of
 * `EngineError` (crates/engine/src/lib.rs) and `EditError` (crates/edit/src/lib.rs).
 * The adapter checks the common cases itself before calling the engine, so this
 * mapping is the fallback. Typed codes would need a change in craft-web-api.
 */
import { tantraError, type ErrorCode, type TantraError } from "@kalantra/tantra-contracts";

const RULES: ReadonlyArray<[RegExp, ErrorCode]> = [
  [/track is locked/i, "TRACK_LOCKED"],
  [/no such track item/i, "CLIP_NOT_FOUND"],
  [/no such track\b/i, "TRACK_NOT_FOUND"],
  [/is not free here/i, "OVERLAP_CONFLICT"],
  [/not enough media|shorter than one frame|no room for a transition/i, "INVALID_TIME_RANGE"],
  [/would break sync|is not available right now|no active sequence|nothing to do/i, "PRECONDITION_FAILED"],
  [/^invalid parameters for/i, "INVALID_ARGUMENT"],
  [/^unknown command/i, "UNSUPPORTED_OPERATION"],
];

/** Errors of the bridge itself: the app is starting, or did not answer in time. */
const RETRYABLE = /not running yet|did not answer|timed? ?out|timeout/i;

export function engineErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return String(error);
}

export function mapEngineError(error: unknown, command?: string): TantraError {
  const message = engineErrorMessage(error);
  const details = { engineMessage: message, ...(command ? { engineCommand: command } : {}) };
  for (const [pattern, code] of RULES) {
    if (pattern.test(message)) return tantraError(code, message, details);
  }
  const base = tantraError("INTERNAL_ERROR", message, details);
  return RETRYABLE.test(message) ? { ...base, retryable: true } : base;
}
