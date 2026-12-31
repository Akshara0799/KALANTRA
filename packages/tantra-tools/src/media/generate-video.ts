import { z } from "zod";
import { defineTool } from "@kalantra/tantra-contracts";
import { check, fmt, verdict } from "../common";
import { ESTIMATED_COST_USD, assetSeconds, jobAssets, jobChecks } from "./media-common";

/** Clip lengths the media engine makes (Gemini Omni: 3 to 15 seconds). */
export const VIDEO_MIN_SEC = 3;
export const VIDEO_MAX_SEC = 15;

const input = z.object({
  prompt: z
    .string()
    .min(3)
    .max(4000)
    .describe("What the shot shows and how the camera moves; expand short requests into a full prompt."),
  durationSec: z
    .number()
    .int()
    .min(VIDEO_MIN_SEC)
    .max(VIDEO_MAX_SEC)
    .default(5)
    .describe("Length of the clip: 3 to 15 whole seconds. Use 5 unless the user asks for a length."),
  aspectRatio: z
    .enum(["16:9", "9:16"])
    .default("16:9")
    .describe("Match the sequence shape: 9:16 for a portrait sequence, else 16:9."),
});

/** A generated clip's length may differ from the request by at most this much. */
export const VIDEO_DURATION_TOLERANCE_SEC = 0.5;

/**
 * Generates a short video clip (Person 3's engine: Google Gemini Omni, else Veo).
 * Not in the default tool set: it is offered only where real media jobs run
 * (VIDEO_TOOLS in registry.ts), because each clip is costly.
 */
export const generateVideo = defineTool({
  name: "media.generate_video",
  version: "1.1.0",
  owner: "media",
  category: "media.generate",
  summary: "Generate a short video clip (3 to 15 seconds) into the media bin (not placed on the timeline).",
  whenToUse:
    "'Make a shot of ...', b-roll, an establishing shot, a missing visual that should move. For a still picture use media.generate_image, which costs far less.",
  whenNotToUse:
    "Clips longer than 15 seconds (make several shots instead), or changing existing footage. To put it on the timeline, add timeline.add_asset with @<step>.asset on a video track.",
  actionClass: "paid_generation",
  input,
  refs: {},
  outputNames: ["asset"],
  preconditions: () => [],
  binding: {
    kind: "media_job",
    compile: (i) => ({
      kind: "video.generate",
      params: { prompt: i.prompt, aspectRatio: i.aspectRatio, durationSeconds: i.durationSec },
    }),
  },
  outputs: ({ job }) => ({ asset: job?.result?.assetIds[0] ?? "" }),
  estimate: (i) => ({ costUsd: ESTIMATED_COST_USD.videoPerSecond * i.durationSec, durationMs: 90_000 }),
  describeEffect: (i) =>
    `Generate a ${fmt(i.durationSec)} ${i.aspectRatio} video clip into the media bin: "${i.prompt.slice(0, 80)}${i.prompt.length > 80 ? "..." : ""}".`,
  verify({ input: i, job, after }) {
    const [asset] = jobAssets(job, after);
    const length = asset ? assetSeconds(asset) : 0;
    return verdict([
      ...jobChecks(job, after),
      check("is video", asset?.mediaType === "video", "video", asset?.mediaType),
      check(
        "length",
        Math.abs(length - i.durationSec) <= VIDEO_DURATION_TOLERANCE_SEC,
        `${fmt(i.durationSec)} ± ${VIDEO_DURATION_TOLERANCE_SEC} s`,
        fmt(length),
      ),
      check(
        "marked as generated",
        asset?.origin === "generated" && !!asset.provenance,
        "generated with provenance",
        asset?.origin,
      ),
    ]);
  },
  examples: [
    {
      request: "Make a five-second shot of waves at sunset.",
      input: {
        prompt:
          "Slow aerial shot of ocean waves rolling onto a beach at sunset, warm golden light, cinematic",
        durationSec: 5,
        aspectRatio: "16:9",
      },
    },
  ],
});
