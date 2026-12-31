// The demo project from the Tantra playground ("Launch promo").
// Replace this with Kalantra's real project model when you wire the copilot into the editor.

export const ASSETS = [
  { id: "A1", file: "opening-wide.mp4", kind: "video", len: 30 },
  { id: "A2", file: "product-closeup.mp4", kind: "video", len: 25 },
  { id: "A3", file: "team-at-work.mp4", kind: "video", len: 18 },
  { id: "A4", file: "city-broll.mp4", kind: "video", len: 14 },
  { id: "A5", file: "voiceover-raw.wav", kind: "audio", len: 24 },
];

export const TRACKS = [
  { id: "V1", kind: "video" },
  { id: "A1", kind: "audio" },
  { id: "A2", kind: "audio" },
];

export const START_CLIPS = [
  { id: "C1", name: "Opening shot", asset: "A1", track: "V1", start: 0, dur: 20, in: 0 },
  { id: "C2", name: "Product close-up", asset: "A2", track: "V1", start: 20, dur: 12, in: 0 },
  { id: "C3", name: "Voice-over", asset: "A5", track: "A2", start: 2, dur: 24, in: 0 },
];

export const SEQUENCE = { resolution: "1920x1080", fps: 30 };
