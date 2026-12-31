/** Scenario setup shared by golden-plan tests and the eval runner. */
import type { EditorCommand, MediaJobKind } from "@kalantra/tantra-contracts";
import type { EditorSim } from "@kalantra/tantra-editor-sim";
import type { MediaSim } from "@kalantra/tantra-media-sim";
import type { Scenario } from "./scenario";

/** Makes the scenario's past transactions undoable in the simulator, oldest first. */
export function seedHistory(sim: EditorSim, scenario: Scenario): void {
  for (const h of scenario.setup.history) {
    if (h.txId && h.status === "success") sim.seedTransaction(h.txId, h.label, h.origin);
  }
}

const COMMAND_FOR_TOOL: Record<string, EditorCommand["type"]> = {
  "timeline.trim_clip": "clip.trim",
  "timeline.split_clip": "clip.split",
  "timeline.move_clip": "clip.move",
  "timeline.delete_clips": "clip.delete",
  "timeline.set_clip_volume": "clip.set_volume",
  "timeline.add_asset": "clip.insert",
  "timeline.apply_transition": "transition.apply",
  "timeline.add_title": "title.add",
};

const JOB_FOR_TOOL: Record<string, MediaJobKind> = {
  "media.generate_image": "image.generate",
  "media.generate_music": "music.generate",
  "media.cleanup_audio": "audio.cleanup",
  "speech.transcribe": "speech.transcribe",
};

/** Applies the scenario's injected failures and fixed asset ids. */
export function applyInjections(scenario: Scenario, sim: EditorSim, media: MediaSim): void {
  for (const [tool, injection] of Object.entries(scenario.inject ?? {})) {
    if ("createAssetId" in injection) {
      media.useNextAssetId(injection.createAssetId);
      continue;
    }
    const error = { code: injection.fail, ...(injection.message ? { message: injection.message } : {}) };
    const times = injection.times ?? 1;
    const commandType = COMMAND_FOR_TOOL[tool];
    if (commandType) sim.injectFailure({ commandType, error: { ...error, retryable: false }, times });
    const kind = JOB_FOR_TOOL[tool];
    if (kind) media.injectFailure({ kind, error, times });
  }
}
