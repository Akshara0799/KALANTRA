import { z } from "zod";
import { defineTool, findAsset, type AssetId } from "@kalantra/tantra-contracts";
import { check, ref, verdict } from "../common";
import { ESTIMATED_COST_USD, jobChecks, requireAudioSource } from "./media-common";

const input = z.object({
  asset: ref("the audio or video asset"),
  language: z.string().optional().describe("BCP-47 hint such as en-US; omit to auto-detect."),
});

export const transcribe = defineTool({
  name: "speech.transcribe",
  version: "1.1.0",
  owner: "media",
  category: "speech",
  summary: "Transcribe speech in an asset; the transcript is attached to the asset with timings.",
  whenToUse:
    "Before finding spoken content ('where I talk about pricing') when the asset has no transcript yet.",
  whenNotToUse: "If the asset already has transcript=ready, use the transcript you were given.",
  // Runs as a paid job on the media service (audit SAF-05).
  actionClass: "paid_processing",
  input,
  refs: { asset: "asset" },
  outputNames: ["asset"],
  preconditions: (i, { snapshot }) => requireAudioSource(snapshot, i.asset),
  binding: {
    kind: "media_job",
    compile: (i) => ({
      kind: "speech.transcribe",
      params: {
        assetId: i.asset as AssetId,
        ...(i.language ? { language: i.language } : {}),
        // Word times let cuts land between words; the context shows them as short time ranges.
        wordTimestamps: true,
        diarize: false,
      },
    }),
  },
  outputs: ({ input: i }) => ({ asset: i.asset }),
  estimate: () => ({ costUsd: ESTIMATED_COST_USD.transcribe, durationMs: 20_000 }),
  describeEffect: (i, { snapshot }) => `Transcribe ${findAsset(snapshot, i.asset)?.name ?? i.asset}.`,
  verify({ input: i, job, after }) {
    const asset = findAsset(after, i.asset);
    return verdict([
      ...jobChecks(job, after),
      check(
        "transcript ready",
        asset?.transcript?.status === "ready",
        "ready",
        asset?.transcript?.status ?? "none",
      ),
    ]);
  },
  examples: [{ request: "Transcribe the interview.", input: { asset: "M2" } }],
});
