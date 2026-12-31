import type { AnyTool, ToolRegistry } from "@kalantra/tantra-contracts";
import { undoTantraTransaction } from "./history/undo-transaction";
import { findClips, projectSummary } from "./read/project-read";
import { addAsset } from "./timeline/add-asset";
import { addTitle } from "./timeline/add-title";
import { applyTransition } from "./timeline/apply-transition";
import { deleteClips } from "./timeline/delete-clips";
import { moveClip } from "./timeline/move-clip";
import { setClipVolume } from "./timeline/set-clip-volume";
import { splitClip } from "./timeline/split-clip";
import { trimClip } from "./timeline/trim-clip";
import { cleanupAudio } from "./media/cleanup-audio";
import { generateImage } from "./media/generate-image";
import { generateMusic } from "./media/generate-music";
import { generateVideo } from "./media/generate-video";
import { transcribe } from "./media/transcribe";

/** Phase 1 tools: read, timeline editing, history. */
export const PHASE1_TOOLS: readonly AnyTool[] = [
  projectSummary,
  findClips,
  trimClip,
  splitClip,
  moveClip,
  deleteClips,
  setClipVolume,
  addAsset,
  applyTransition,
  addTitle,
  undoTantraTransaction,
];

/** Phase 3 media tools (Person 3 capabilities through Person 2's job service). */
export const MEDIA_TOOLS: readonly AnyTool[] = [generateImage, generateMusic, cleanupAudio, transcribe];

/**
 * Video generation: offered only where real media jobs run (the panel adds it when
 * the gateway has the media service on). Not in the default set, because each clip
 * is paid for (about $0.07 a second at 720p), and so that prompts recorded for evals stay the same.
 */
export const VIDEO_TOOLS: readonly AnyTool[] = [generateVideo];

/** Every alpha tool. */
export const ALPHA_TOOL_SET: readonly AnyTool[] = [...PHASE1_TOOLS, ...MEDIA_TOOLS];

/**
 * Builds a registry. Tools are kept sorted by name so that any subset rendered
 * into a prompt is byte-identical across turns (prompt caching, ADR 0007).
 */
export function createToolRegistry(tools: readonly AnyTool[] = ALPHA_TOOL_SET): ToolRegistry {
  const byName = new Map<string, AnyTool>();
  for (const tool of tools) {
    if (byName.has(tool.name)) throw new Error(`Duplicate tool name: ${tool.name}`);
    if (tool.actionClass !== "read" && tool.binding.kind !== "undo" && !tool.verify) {
      throw new Error(`Tool ${tool.name} changes the project but has no verify function (Rule 5).`);
    }
    byName.set(tool.name, tool);
  }
  const sorted = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    get: (name) => byName.get(name),
    list: () => sorted,
  };
}

export { toManifest } from "@kalantra/tantra-contracts";
