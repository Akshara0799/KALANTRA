import { z } from "zod";
import { AspectRatioSchema, defineTool, findAsset, type AssetId } from "@kalantra/tantra-contracts";
import { blocking, check, ref, verdict } from "../common";
import { ESTIMATED_COST_USD, jobAssets, jobChecks } from "./media-common";

const input = z.object({
  prompt: z
    .string()
    .min(3)
    .max(4000)
    .describe("A detailed visual description; expand short requests into a full prompt."),
  aspectRatio: AspectRatioSchema.default("16:9").describe(
    "Match the sequence shape unless the user asks otherwise.",
  ),
  style: z.string().max(200).optional(),
  referenceAsset: ref("an image to base it on").optional(),
});

export const generateImage = defineTool({
  name: "media.generate_image",
  version: "1.0.0",
  owner: "media",
  category: "media.generate",
  summary: "Generate a new image into the media bin (it is not placed on the timeline).",
  whenToUse: "'Create an image of ...', a background, a title card picture, a missing visual.",
  whenNotToUse:
    "Never to fix, trim or fade existing footage. To put it on the timeline, add timeline.add_asset with @<step>.asset.",
  actionClass: "paid_generation",
  input,
  refs: { referenceAsset: "asset" },
  outputNames: ["asset"],
  preconditions(i, { snapshot }) {
    if (!i.referenceAsset) return [];
    const asset = findAsset(snapshot, i.referenceAsset);
    if (!asset) return [blocking("ASSET_NOT_FOUND", `Asset ${i.referenceAsset} does not exist.`)];
    if (asset.mediaType !== "image") return [blocking("NOT_AN_IMAGE", `${asset.name} is not an image.`)];
    return [];
  },
  binding: {
    kind: "media_job",
    compile: (i) => ({
      kind: "image.generate",
      params: {
        prompt: i.prompt,
        aspectRatio: i.aspectRatio,
        ...(i.style ? { style: i.style } : {}),
        ...(i.referenceAsset ? { referenceAssetId: i.referenceAsset as AssetId } : {}),
        count: 1,
      },
    }),
  },
  outputs: ({ job }) => ({ asset: job?.result?.assetIds[0] ?? "" }),
  estimate: () => ({ costUsd: ESTIMATED_COST_USD.imagePerImage, durationMs: 15_000 }),
  describeEffect: (i) =>
    `Generate a ${i.aspectRatio} image into the media bin: "${i.prompt.slice(0, 80)}${i.prompt.length > 80 ? "..." : ""}".`,
  verify({ job, after }) {
    const assets = jobAssets(job, after);
    return verdict([
      ...jobChecks(job, after),
      check(
        "is an image",
        assets.length > 0 && assets.every((a) => a.mediaType === "image"),
        "image",
        assets.map((a) => a.mediaType).join(","),
      ),
      check(
        "marked as generated",
        assets.every((a) => a.origin === "generated" && !!a.provenance),
        "generated with provenance",
        assets.map((a) => a.origin).join(","),
      ),
    ]);
  },
  examples: [
    {
      request: "Create an image showing a futuristic city at night.",
      input: {
        prompt: "A futuristic city skyline at night, neon reflections on wet streets, cinematic wide shot",
        aspectRatio: "16:9",
      },
    },
  ],
});
