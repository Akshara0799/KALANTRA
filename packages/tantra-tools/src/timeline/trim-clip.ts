import { z } from "zod";
import { defineTool, type ClipId } from "@kalantra/tantra-contracts";
import {
  blocking,
  check,
  clipIn,
  clipName,
  fmt,
  fmtFrames,
  ref,
  requireEditableClip,
  seconds,
  toFrames,
  verdict,
} from "../common";

const input = z
  .object({
    clip: ref("the clip to trim"),
    trimStartSec: seconds("Seconds removed from the start of the clip.").default(0),
    trimEndSec: seconds("Seconds removed from the end of the clip.").default(0),
    ripple: z
      .boolean()
      .default(false)
      .describe("true = later clips on the track move left to close the gap."),
  })
  .refine((i) => i.trimStartSec > 0 || i.trimEndSec > 0, "Give trimStartSec and/or trimEndSec.");

export const trimClip = defineTool({
  name: "timeline.trim_clip",
  version: "1.0.0",
  owner: "editor",
  category: "timeline.edit",
  summary: "Remove time from the start and/or end of one clip.",
  whenToUse:
    "Shortening a clip: 'remove the first 5 seconds', 'cut the last 2 seconds', 'cut off the pause at the end'.",
  whenNotToUse:
    "Removing a middle section: split twice and delete. Removing whole clips: timeline.delete_clips.",
  actionClass: "reversible_edit",
  input,
  refs: { clip: "clip" },
  preconditions(i, { snapshot }) {
    const found = requireEditableClip(snapshot, i.clip);
    if (!("clip" in found)) return found.issues;
    const removed = toFrames(snapshot, i.trimStartSec) + toFrames(snapshot, i.trimEndSec);
    if (removed >= found.clip.durationFrames) {
      const length = fmtFrames(snapshot, found.clip.durationFrames);
      return [
        blocking("OUT_OF_RANGE", `${clipName(found.clip)} is only ${length} long.`, {
          question: `${clipName(found.clip)} is only ${length} long. Do you want to delete it, or trim less than ${length}?`,
        }),
      ];
    }
    return [];
  },
  binding: {
    kind: "editor",
    compile: (i, { snapshot }) => [
      {
        type: "clip.trim",
        clipId: i.clip as ClipId,
        trimStartFrames: toFrames(snapshot, i.trimStartSec),
        trimEndFrames: toFrames(snapshot, i.trimEndSec),
        ripple: i.ripple,
      },
    ],
  },
  describeEffect(i, { snapshot }) {
    const clip = clipIn(snapshot, i.clip);
    const name = clip ? clipName(clip) : i.clip;
    const parts = [
      i.trimStartSec > 0 ? `${fmt(i.trimStartSec)} from the start` : "",
      i.trimEndSec > 0 ? `${fmt(i.trimEndSec)} from the end` : "",
    ].filter(Boolean);
    const length = clip
      ? ` (${fmtFrames(snapshot, clip.durationFrames)} -> ${fmtFrames(
          snapshot,
          clip.durationFrames - toFrames(snapshot, i.trimStartSec) - toFrames(snapshot, i.trimEndSec),
        )})`
      : "";
    return `Trim ${parts.join(" and ")} of ${name}${length}${i.ripple ? ", closing the gap" : ""}.`;
  },
  verify({ input: i, before, after }) {
    const b = clipIn(before, i.clip);
    const a = clipIn(after, i.clip);
    if (!b || !a) return verdict([check("clip exists", false, "present", a ? "present" : "missing")]);
    const head = toFrames(before, i.trimStartSec);
    const tail = toFrames(before, i.trimEndSec);
    return verdict([
      check(
        "duration (frames)",
        a.durationFrames === b.durationFrames - head - tail,
        b.durationFrames - head - tail,
        a.durationFrames,
      ),
      check(
        "source in (frames)",
        a.sourceInFrame === b.sourceInFrame + Math.round(head * b.speed),
        b.sourceInFrame + Math.round(head * b.speed),
        a.sourceInFrame,
      ),
      check(
        "start (frames)",
        a.startFrame === (i.ripple ? b.startFrame : b.startFrame + head),
        i.ripple ? b.startFrame : b.startFrame + head,
        a.startFrame,
      ),
    ]);
  },
  examples: [
    { request: "Remove the first 5 seconds from the selected clip.", input: { clip: "C1", trimStartSec: 5 } },
    {
      request: "Cut 2 seconds off the end of the intro and close the gap.",
      input: { clip: "C2", trimEndSec: 2, ripple: true },
    },
  ],
});
