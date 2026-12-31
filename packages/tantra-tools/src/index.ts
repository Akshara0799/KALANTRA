/**
 * @kalantra/tantra-tools
 *
 * Tantra's typed tool registry (ENG-026). Every tool has an LLM-facing input
 * (seconds, references), compiles deterministically to frame-based editor
 * commands, checks preconditions, and verifies its own result (Rule 5).
 */
export * from "./registry";
export * from "./common";
export { projectSummary, findClips } from "./read/project-read";
export { trimClip } from "./timeline/trim-clip";
export { splitClip } from "./timeline/split-clip";
export { moveClip } from "./timeline/move-clip";
export { deleteClips } from "./timeline/delete-clips";
export { setClipVolume } from "./timeline/set-clip-volume";
export { addAsset } from "./timeline/add-asset";
export { applyTransition } from "./timeline/apply-transition";
export { addTitle } from "./timeline/add-title";
export { undoTantraTransaction } from "./history/undo-transaction";
export { generateImage } from "./media/generate-image";
export { generateMusic, MUSIC_DURATION_TOLERANCE_SEC } from "./media/generate-music";
export { cleanupAudio } from "./media/cleanup-audio";
export { transcribe } from "./media/transcribe";
export { generateVideo, VIDEO_DURATION_TOLERANCE_SEC } from "./media/generate-video";
export * from "./media/media-common";
export * from "./editor/general";
export { ENGINE_COMMANDS, type CatalogCommand } from "./editor/catalog.generated";
export * from "./studio/studio";
