import { z } from "zod";
import { defineTool, findTrack, type ClipId, type TrackId } from "@kalantra/tantra-contracts";
import {
  check,
  clipIn,
  clipName,
  fmt,
  ref,
  requireEditableClip,
  requireEditableTrack,
  seconds,
  toFrames,
  trackOf,
  verdict,
} from "../common";

const input = z.object({
  clip: ref("the clip to move"),
  toStartSec: seconds("New start time on the timeline, in seconds."),
  toTrack: ref("the destination track").optional().describe("Omit to stay on the same track."),
  onOverlap: z
    .enum(["reject", "insert", "overwrite"])
    .default("reject")
    .describe(
      "reject = fail if occupied; insert = push later clips right (use to put a clip BEFORE another); overwrite = replace what is there.",
    ),
});

export const moveClip = defineTool({
  name: "timeline.move_clip",
  version: "1.0.0",
  owner: "editor",
  category: "timeline.edit",
  summary: "Move a clip to another time and/or track.",
  whenToUse:
    "Reordering or repositioning: 'move the demo to 10 s', 'put this before the intro' (use onOverlap insert).",
  actionClass: "reversible_edit",
  input,
  refs: { clip: "clip", toTrack: "track" },
  preconditions(i, { snapshot }) {
    const found = requireEditableClip(snapshot, i.clip);
    if (!("clip" in found)) return found.issues;
    if (i.toTrack) {
      const target = requireEditableTrack(snapshot, i.toTrack);
      if (!("track" in target)) return target.issues;
    }
    return [];
  },
  binding: {
    kind: "editor",
    compile: (i, { snapshot }) => [
      {
        type: "clip.move",
        clipId: i.clip as ClipId,
        toStartFrame: toFrames(snapshot, i.toStartSec),
        ...(i.toTrack ? { toTrackId: i.toTrack as TrackId } : {}),
        onOverlap: i.onOverlap,
      },
    ],
  },
  describeEffect(i, { snapshot }) {
    const clip = clipIn(snapshot, i.clip);
    const track = i.toTrack ? findTrack(snapshot, i.toTrack) : undefined;
    const how =
      i.onOverlap === "insert"
        ? ", pushing later clips right"
        : i.onOverlap === "overwrite"
          ? ", replacing what is there"
          : "";
    return `Move ${clip ? clipName(clip) : i.clip} to ${fmt(i.toStartSec)}${track ? ` on ${track.name}` : ""}${how}.`;
  },
  verify({ input: i, before, after }) {
    const b = clipIn(before, i.clip);
    const a = clipIn(after, i.clip);
    if (!b || !a) return verdict([check("clip exists", false, "present", "missing")]);
    const expectedTrack = i.toTrack ?? trackOf(before, i.clip)?.id;
    return verdict([
      check(
        "start (frames)",
        a.startFrame === toFrames(before, i.toStartSec),
        toFrames(before, i.toStartSec),
        a.startFrame,
      ),
      check("track", trackOf(after, i.clip)?.id === expectedTrack, expectedTrack, trackOf(after, i.clip)?.id),
      check("duration unchanged", a.durationFrames === b.durationFrames, b.durationFrames, a.durationFrames),
    ]);
  },
  examples: [
    { request: "Move the demo clip to 10 seconds.", input: { clip: "C2", toStartSec: 10 } },
    { request: "Put the outro before the intro.", input: { clip: "C3", toStartSec: 0, onOverlap: "insert" } },
  ],
});
