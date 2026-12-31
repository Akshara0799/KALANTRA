import { z } from "zod";
import {
  AudioCleanupOperationSchema,
  defineTool,
  findAsset,
  structuralFingerprint,
  type AssetId,
} from "@kalantra/tantra-contracts";
import { check, ref, verdict } from "../common";
import { ESTIMATED_COST_USD, jobAssets, jobChecks, requireAudioSource } from "./media-common";

const input = z.object({
  asset: ref("the audio or video asset to clean"),
  operations: z
    .array(AudioCleanupOperationSchema)
    .min(1)
    .describe(
      "noise_reduction for background noise, speech_enhancement for clarity, hum_removal, hiss_reduction, loudness_normalisation.",
    ),
  strength: z.enum(["light", "medium", "strong"]).default("medium"),
});

export const cleanupAudio = defineTool({
  name: "media.cleanup_audio",
  version: "1.0.0",
  owner: "media",
  category: "media.process",
  summary: "Clean up audio (noise, hum, hiss, clarity, loudness) into a new asset; the original is kept.",
  whenToUse:
    "'Remove the background noise', 'make the voice clearer', 'clean the hiss out of the narration'.",
  whenNotToUse:
    "Volume changes: timeline.set_clip_volume. Never describe cleaned audio in text instead of running this tool.",
  // Runs as a paid job on the media service (audit SAF-05).
  actionClass: "paid_processing",
  input,
  refs: { asset: "asset" },
  outputNames: ["asset"],
  preconditions: (i, { snapshot }) => requireAudioSource(snapshot, i.asset),
  binding: {
    kind: "media_job",
    compile: (i) => ({
      kind: "audio.cleanup",
      params: { assetId: i.asset as AssetId, operations: i.operations, strength: i.strength },
    }),
  },
  outputs: ({ job }) => ({ asset: job?.result?.assetIds[0] ?? "" }),
  estimate: () => ({ costUsd: ESTIMATED_COST_USD.cleanup, durationMs: 20_000 }),
  describeEffect(i, { snapshot }) {
    const name = findAsset(snapshot, i.asset)?.name ?? i.asset;
    return `Clean up ${name} (${i.operations.map((o) => o.replaceAll("_", " ")).join(", ")}) into a new asset.`;
  },
  verify({ input: i, job, before, after }) {
    const [asset] = jobAssets(job, after);
    const original = (s: typeof before) => {
      const a = findAsset(s, i.asset);
      return a
        ? structuralFingerprint({ ...s, sequence: { ...s.sequence, tracks: [] }, assets: [a] })
        : "missing";
    };
    return verdict([
      ...jobChecks(job, after),
      check(
        "derived from the source",
        asset?.derivedFromAssetId === i.asset,
        i.asset,
        asset?.derivedFromAssetId,
      ),
      check("marked as processed", asset?.origin === "processed", "processed", asset?.origin),
      check(
        "original unchanged",
        original(before) === original(after),
        "unchanged",
        original(before) === original(after) ? "unchanged" : "changed",
      ),
    ]);
  },
  examples: [
    {
      request: "Remove the background noise from this voice recording.",
      input: { asset: "M4", operations: ["noise_reduction", "speech_enhancement"] },
    },
  ],
});
