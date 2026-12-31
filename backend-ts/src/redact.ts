/**
 * Keeps secrets out of the server's own logs: provider API keys (Google `AIza…`, OpenAI and
 * Anthropic `sk-…`, ElevenLabs `sk_…`), bearer tokens and session-like hex tokens are replaced
 * before anything is written. Installed once by `server.ts`; tests call `redactSecrets` directly.
 */
import { format } from "node:util";

const PATTERNS: Array<[RegExp, string]> = [
  [/\b(AIza)[0-9A-Za-z_-]{20,}/g, "$1[REDACTED]"],
  [/\b(sk-(?:ant-|proj-)?)[0-9A-Za-z_-]{16,}/g, "$1[REDACTED]"],
  [/\b(sk_)[0-9A-Za-z]{16,}/g, "$1[REDACTED]"],
  [/\b(Bearer\s+)[0-9A-Za-z._~+/=-]{8,}/gi, "$1[REDACTED]"],
  [/\b[0-9a-f]{48,}\b/gi, "[REDACTED]"],
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

/** Routes console output through `redactSecrets` (formatted first, as console would). */
export function installLogRedaction(target: Pick<Console, "log" | "info" | "warn" | "error" | "debug"> = console): void {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    const original = target[level].bind(target);
    target[level] = (...args: unknown[]) => original(redactSecrets(format(...args)));
  }
}
