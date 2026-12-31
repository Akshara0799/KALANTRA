/**
 * The project every EditorPort check starts from. An adapter loads it into its
 * editor (any IDs it likes); checks find clips and tracks by label and name.
 */
import type { ProjectSnapshot } from "@kalantra/tantra-contracts";
import { buildSnapshot } from "@kalantra/tantra-evals/compact-project";

export const REFERENCE_FPS = 30;

export function referenceProject(): ProjectSnapshot {
  return buildSnapshot({
    name: "Conformance project",
    fps: "30",
    tracks: [
      {
        id: "track_v1",
        name: "V1",
        kind: "video",
        clips: [
          { id: "clip_intro", label: "Intro", asset: "a_intro", start: 0, duration: 8 },
          { id: "clip_demo", label: "Demo", asset: "a_demo", start: 8, duration: 15 },
        ],
      },
      {
        id: "track_a1",
        name: "A1",
        kind: "audio",
        clips: [{ id: "clip_bgm", label: "Background Music", asset: "a_music", start: 0, duration: 23 }],
      },
      {
        id: "track_a2",
        name: "A2",
        kind: "audio",
        locked: true,
        clips: [{ id: "clip_vo", label: "Voice-over", asset: "a_vo", start: 2, duration: 18 }],
      },
    ],
    assets: [
      { id: "a_intro", name: "intro.mp4", type: "video", duration: 12 },
      { id: "a_demo", name: "product-demo.mp4", type: "video", duration: 40 },
      { id: "a_music", name: "stock-music.wav", type: "audio", duration: 60 },
      { id: "a_vo", name: "voiceover.wav", type: "audio", duration: 18 },
    ],
  });
}
