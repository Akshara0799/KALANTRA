import { z } from "zod";
import { defineTool, findAsset, type AssetId } from "@kalantra/tantra-contracts";
import { blocking, check, fmt, ref, verdict } from "../common";
import { ESTIMATED_COST_USD, assetSeconds, jobAssets, jobChecks } from "./media-common";

const input = z.object({
  prompt: z.string().min(3).max(2000).describe("Style, instruments and feel of the music."),
  durationSec: z
    .number()
    .min(5)
    .max(300)
    .describe("Usually the length of the sequence or of the section it is for."),
  mood: z
    .string()
    .max(100)
    .optional()
    .describe(
      'Mood words from the request, e.g. "suspenseful", "calm"; keep the earlier mood when varying a track.',
    ),
  genre: z.string().max(100).optional(),
  tempoBpm: z
    .number()
    .int()
    .min(40)
    .max(220)
    .optional()
    .describe(
      "Beats per minute. For 'slower' or 'faster' without a number, about 20% below or above the earlier track's tempo; about 70 for slower and 120 for faster when that tempo is unknown.",
    ),
  instrumentalOnly: z.boolean().default(true),
  basedOnAsset: ref("earlier generated music to vary")
    .optional()
    .describe("Set when the user asks to change a track you made."),
});

/** Generated length may differ from the request by at most this much. */
export const MUSIC_DURATION_TOLERANCE_SEC = 0.5;

export const generateMusic = defineTool({
  name: "media.generate_music",
  version: "1.0.0",
  owner: "media",
  category: "media.generate",
  summary: "Generate music into the media bin (not placed on the timeline).",
  whenToUse:
    "Background music, a mood bed, a variation of music you made ('make it slower': basedOnAsset and a lower tempoBpm).",
  whenNotToUse: "Changing the volume, length or fades of existing music: use timeline tools.",
  actionClass: "paid_generation",
  input,
  refs: { basedOnAsset: "asset" },
  outputNames: ["asset"],
  preconditions(i, { snapshot }) {
    if (!i.basedOnAsset) return [];
    const asset = findAsset(snapshot, i.basedOnAsset);
    if (!asset) return [blocking("ASSET_NOT_FOUND", `Asset ${i.basedOnAsset} does not exist.`)];
    if (asset.mediaType !== "audio") return [blocking("NOT_AUDIO", `${asset.name} is not audio.`)];
    return [];
  },
  binding: {
    kind: "media_job",
    compile: (i) => ({
      kind: "music.generate",
      params: {
        prompt: i.prompt,
        durationMs: Math.round(i.durationSec * 1000),
        ...(i.mood ? { mood: i.mood } : {}),
        ...(i.genre ? { genre: i.genre } : {}),
        ...(i.tempoBpm ? { tempoBpm: i.tempoBpm } : {}),
        instrumentalOnly: i.instrumentalOnly,
        ...(i.basedOnAsset ? { basedOnAssetId: i.basedOnAsset as AssetId } : {}),
      },
    }),
  },
  outputs: ({ job }) => ({ asset: job?.result?.assetIds[0] ?? "" }),
  estimate: (i) => ({
    costUsd: ESTIMATED_COST_USD.musicPer30s * Math.ceil(i.durationSec / 30),
    durationMs: 30_000,
  }),
  describeEffect: (i) =>
    `Generate ${fmt(i.durationSec)} of ${[i.mood, i.genre].filter(Boolean).join(" ") || "background"} music${i.tempoBpm ? ` at ${i.tempoBpm} BPM` : ""} into the media bin${i.basedOnAsset ? ", based on the earlier track" : ""}.`,
  verify({ input: i, job, after }) {
    const [asset] = jobAssets(job, after);
    const length = asset ? assetSeconds(asset) : 0;
    return verdict([
      ...jobChecks(job, after),
      check("is audio", asset?.mediaType === "audio", "audio", asset?.mediaType),
      check(
        "length",
        Math.abs(length - i.durationSec) <= MUSIC_DURATION_TOLERANCE_SEC,
        `${fmt(i.durationSec)} ± ${MUSIC_DURATION_TOLERANCE_SEC} s`,
        fmt(length),
      ),
    ]);
  },
  examples: [
    {
      request: "Generate emotional background music for this video.",
      input: { prompt: "Warm, emotional piano with soft strings", durationSec: 42, mood: "emotional" },
    },
  ],
});
