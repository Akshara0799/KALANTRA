// Turns Tantra's on-screen text into something that sounds natural when spoken.
// The chat panel keeps the full text; only the voice uses this.

export function toSpeech(text) {
  return String(text)
    .replace(/```[\s\S]*?```/g, " ")               // code blocks are never read aloud
    .replace(/\s*(?:->|→)\s*/g, " to ")
    .replace(/[*_`#>|]/g, "")                      // markdown symbols
    .replace(/^\s*[-•]\s+/gm, "")                  // bullet markers
    .replace(/\s*\((?:clip\s+)?[CA]\d+\)/gi, "")   // internal ids like (C1) or (A3)
    .replace(/(\d+(?:\.\d+)?)\s?s\b/g, (_, n) => `${n} ${n === "1" ? "second" : "seconds"}`)
    .replace(/\b1080p\b/gi, "ten eighty p")
    .replace(/\b4k\b/gi, "four K")
    .replace(/\bfps\b/gi, "frames per second")
    .replace(/\bV(\d)\b/g, "video track $1")
    .replace(/\bA(\d)\b(?!\w)/g, "audio track $1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Split into sentences so the first one can start playing while the rest queue. */
export function sentences(text) {
  return toSpeech(text)
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}
