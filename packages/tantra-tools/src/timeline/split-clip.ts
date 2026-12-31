import { z } from "zod";
import { defineTool, type ClipId } from "@kalantra/tantra-contracts";
import {
  blocking,
  check,
  clipEnd,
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

const input = z.object({
  clip: ref("the clip to split"),
  atSec: seconds("Split point in seconds on the TIMELINE (not relative to the clip start)."),
});

export const splitClip = defineTool({
  name: "timeline.split_clip",
  version: "1.0.0",
  owner: "editor",
  category: "timeline.edit",
  summary: "Cut one clip into two at a timeline time.",
  whenToUse:
    "Splitting a clip, or isolating a section (split at its start and end) before moving or deleting it.",
  actionClass: "reversible_edit",
  input,
  refs: { clip: "clip" },
  outputNames: ["left", "right"],
  preconditions(i, { snapshot }) {
    const found = requireEditableClip(snapshot, i.clip);
    if (!("clip" in found)) return found.issues;
    const at = toFrames(snapshot, i.atSec);
    if (at <= found.clip.startFrame || at >= clipEnd(found.clip)) {
      const range = `${fmtFrames(snapshot, found.clip.startFrame)}-${fmtFrames(snapshot, clipEnd(found.clip))}`;
      return [
        blocking("OUT_OF_RANGE", `${fmt(i.atSec)} is outside ${clipName(found.clip)} (${range}).`, {
          question: `${clipName(found.clip)} runs from ${range} on the timeline. Where should I split it?`,
        }),
      ];
    }
    return [];
  },
  binding: {
    kind: "editor",
    compile: (i, { snapshot }) => [
      { type: "clip.split", clipId: i.clip as ClipId, atFrame: toFrames(snapshot, i.atSec) },
    ],
  },
  outputs: ({ input: i, changes }) => ({ left: i.clip, right: changes.clipsCreated[0] ?? "" }),
  describeEffect(i, { snapshot }) {
    const clip = clipIn(snapshot, i.clip);
    return `Split ${clip ? clipName(clip) : i.clip} at ${fmt(i.atSec)}.`;
  },
  verify({ input: i, before, after, changes }) {
    const b = clipIn(before, i.clip);
    const left = clipIn(after, i.clip);
    const rightId = changes.clipsCreated[0];
    const right = rightId ? clipIn(after, rightId) : undefined;
    const at = toFrames(before, i.atSec);
    if (!b || !left || !right) {
      return verdict([
        check("two clips exist", false, "left and right", `${left ? "left" : ""} ${right ? "right" : ""}`),
      ]);
    }
    return verdict([
      check("left ends at split", clipEnd(left) === at, at, clipEnd(left)),
      check("right starts at split", right.startFrame === at, at, right.startFrame),
      check("right ends at original end", clipEnd(right) === clipEnd(b), clipEnd(b), clipEnd(right)),
    ]);
  },
  examples: [{ request: "Split this clip at 12.5 seconds.", input: { clip: "C1", atSec: 12.5 } }],
});
