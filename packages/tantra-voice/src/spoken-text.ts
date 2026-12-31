/**
 * Turns Tantra's on-screen text into something that sounds natural when spoken.
 * The chat panel keeps the full text; only the voice uses this.
 */

/** Cleans text for speech: no markdown, no internal handles, units and track names read out. */
export function toSpeech(text: string): string {
  return String(text)
    .replace(/```[\s\S]*?```/g, " ") // code blocks are never read aloud
    .replace(/\s*(?:->|→)\s*/g, " to ")
    .replace(/[*_`#>|]/g, "") // markdown symbols
    .replace(/^\s*[-•]\s+/gm, "") // bullet markers
    .replace(/\s*\((?:clip\s+|track\s+|asset\s+)?[CTMX]\d+\)/gi, "") // handles such as (C1) or (M3)
    .replace(/(\d+(?:\.\d+)?)\s?s\b/g, (_, n: string) => `${n} ${n === "1" ? "second" : "seconds"}`)
    .replace(/(\d+(?:\.\d+)?)\s?%/g, "$1 percent")
    .replace(/\b1080p\b/gi, "ten eighty p")
    .replace(/\b4k\b/gi, "four K")
    .replace(/\bfps\b/gi, "frames per second")
    .replace(/\bBPM\b/g, "beats per minute")
    .replace(/\bV(\d+)\b/g, "video track $1")
    .replace(/\bA(\d+)\b(?!\w)/g, "audio track $1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Splits into sentences, so the first one can start playing while the rest are prepared. */
export function sentences(text: string): string[] {
  return toSpeech(text)
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}
