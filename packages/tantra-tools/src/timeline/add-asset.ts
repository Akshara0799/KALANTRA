import { z } from "zod";
import { defineTool, findAsset, findTrack, type AssetId, type TrackId } from "@kalantra/tantra-contracts";
import {
  blocking,
  check,
  clipIn,
  fmt,
  ref,
  requireEditableTrack,
  seconds,
  toFrames,
  verdict,
} from "../common";

const input = z.object({
  asset: ref("the media asset"),
  track: ref("the track to place it on"),
  startSec: seconds("Timeline start, in seconds."),
  durationSec: z
    .number()
    .positive()
    .max(86_400)
    .optional()
    .describe("Required for images; defaults to the full media."),
  sourceInSec: seconds("Start offset into the media.").default(0),
  onOverlap: z.enum(["reject", "insert", "overwrite"]).default("reject"),
});

export const addAsset = defineTool({
  name: "timeline.add_asset",
  version: "1.0.0",
  owner: "editor",
  category: "timeline.edit",
  summary: "Place a media asset (imported or generated) on a track.",
  whenToUse:
    "'Put the image at the start of V1 for 4 seconds', placing generated music on A1, assembling clips.",
  actionClass: "reversible_edit",
  input,
  refs: { asset: "asset", track: "track" },
  outputNames: ["clip"],
  preconditions(i, { snapshot }) {
    const track = requireEditableTrack(snapshot, i.track);
    if (!("track" in track)) return track.issues;
    const asset = findAsset(snapshot, i.asset);
    if (!asset) return [blocking("ASSET_NOT_FOUND", `Asset ${i.asset} does not exist.`)];
    if (asset.status !== "online") return [blocking("ASSET_OFFLINE", `${asset.name} is ${asset.status}.`)];
    const fits = asset.mediaType === "audio" ? track.track.kind === "audio" : track.track.kind === "video";
    if (!fits) {
      return [
        blocking(
          "WRONG_TRACK_KIND",
          `${asset.name} (${asset.mediaType}) cannot go on ${track.track.kind} track ${track.track.name}.`,
        ),
      ];
    }
    if (asset.mediaType === "image" && i.durationSec === undefined) {
      return [
        blocking("MISSING_PARAMETER", "Images need a duration.", {
          question: `How long should ${asset.name} stay on screen?`,
        }),
      ];
    }
    return [];
  },
  binding: {
    kind: "editor",
    compile: (i, { snapshot }) => [
      {
        type: "clip.insert",
        assetId: i.asset as AssetId,
        trackId: i.track as TrackId,
        startFrame: toFrames(snapshot, i.startSec),
        ...(i.durationSec !== undefined
          ? { durationFrames: Math.max(1, toFrames(snapshot, i.durationSec)) }
          : {}),
        sourceInFrame: toFrames(snapshot, i.sourceInSec),
        onOverlap: i.onOverlap,
      },
    ],
  },
  outputs: ({ input: i, before, after, changes }) => ({
    clip: placedClip(i, before, after, changes.clipsCreated) ?? "",
  }),
  describeEffect(i, { snapshot }) {
    const asset = findAsset(snapshot, i.asset);
    const track = findTrack(snapshot, i.track);
    const span = i.durationSec !== undefined ? ` for ${fmt(i.durationSec)}` : "";
    return `Place ${asset?.name ?? i.asset} on ${track?.name ?? i.track} at ${fmt(i.startSec)}${span}.`;
  },
  verify({ input: i, before, after, changes }) {
    const id = placedClip(i, before, after, changes.clipsCreated);
    const clip = id ? clipIn(after, id) : undefined;
    if (!clip) return verdict([check("clip created", false, "new clip", "none")]);
    const track = after.sequence.tracks.find((t) => t.clips.some((c) => c.id === id))?.id;
    const checks = [
      check("asset", clip.assetId === i.asset, i.asset, clip.assetId),
      check("track", track === i.track, String(i.track), String(track)),
      check(
        "start (frames)",
        clip.startFrame === toFrames(before, i.startSec),
        toFrames(before, i.startSec),
        clip.startFrame,
      ),
    ];
    if (i.durationSec !== undefined) {
      const expected = Math.max(1, toFrames(before, i.durationSec));
      checks.push(
        check("duration (frames)", clip.durationFrames === expected, expected, clip.durationFrames),
      );
    }
    return verdict(checks);
  },
  examples: [
    {
      request: "Put the logo at the start of V1 for 4 seconds.",
      input: { asset: "M2", track: "T1", startSec: 0, durationSec: 4 },
    },
  ],
});

/**
 * The clip this step placed, among those the commands created: the one of this
 * asset that starts where asked, not just the last one created (an insert can
 * also create the split-off half of the clip it lands in; audit COR-09).
 */
function placedClip(
  i: { asset: string; startSec: number },
  before: Parameters<typeof toFrames>[0],
  after: Parameters<typeof clipIn>[0],
  created: readonly string[],
): string | undefined {
  const start = toFrames(before, i.startSec);
  const ofAsset = created.filter((id) => clipIn(after, id)?.assetId === i.asset);
  return ofAsset.find((id) => clipIn(after, id)?.startFrame === start) ?? ofAsset.at(-1) ?? created.at(-1);
}
