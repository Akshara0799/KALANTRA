import { z } from "zod";
import { TransitionTypeSchema, defineTool, type ClipId } from "@kalantra/tantra-contracts";
import {
  blocking,
  check,
  clipEnd,
  clipIn,
  clipName,
  fmt,
  ref,
  requireEditableClip,
  toFrames,
  trackOf,
  verdict,
} from "../common";

const input = z.object({
  clip: ref("the clip"),
  edge: z
    .enum(["in", "out", "between"])
    .describe("in = start of the clip, out = end, between = joint with adjacentClip."),
  adjacentClip: ref("the neighbouring clip").optional().describe("Required for edge 'between'."),
  type: TransitionTypeSchema.describe(
    "cross_dissolve/dip_to_black between clips; fade_in at 'in'; fade_out at 'out'.",
  ),
  durationSec: z.number().positive().max(10).default(1),
});

export const applyTransition = defineTool({
  name: "timeline.apply_transition",
  version: "1.0.0",
  owner: "editor",
  category: "timeline.edit",
  summary: "Add a fade or transition at a clip edge or between two adjacent clips.",
  whenToUse: "'Smooth the cut between intro and demo', 'fade out the ending', 'fade in from black'.",
  whenNotToUse: "Never generate new video to make a transition.",
  actionClass: "reversible_edit",
  input,
  refs: { clip: "clip", adjacentClip: "clip" },
  preconditions(i, { snapshot }) {
    const found = requireEditableClip(snapshot, i.clip);
    if (!("clip" in found)) return found.issues;
    const frames = toFrames(snapshot, i.durationSec);
    if (frames > found.clip.durationFrames) {
      return [
        blocking(
          "OUT_OF_RANGE",
          `A ${fmt(i.durationSec)} transition is longer than ${clipName(found.clip)}.`,
        ),
      ];
    }
    if (i.edge !== "between") return [];
    if (!i.adjacentClip) {
      return [
        blocking("MISSING_PARAMETER", "Say which neighbouring clip.", {
          question: "Between which two clips?",
        }),
      ];
    }
    const other = requireEditableClip(snapshot, i.adjacentClip);
    if (!("clip" in other)) return other.issues;
    const sameTrack = trackOf(snapshot, i.clip)?.id === trackOf(snapshot, i.adjacentClip)?.id;
    const touching =
      clipEnd(found.clip) === other.clip.startFrame || clipEnd(other.clip) === found.clip.startFrame;
    if (!sameTrack || !touching) {
      return [
        blocking(
          "NOT_ADJACENT",
          `${clipName(found.clip)} and ${clipName(other.clip)} are not next to each other.`,
        ),
      ];
    }
    return [];
  },
  binding: {
    kind: "editor",
    compile: (i, { snapshot }) => [
      {
        type: "transition.apply",
        clipId: i.clip as ClipId,
        edge: i.edge,
        ...(i.adjacentClip ? { adjacentClipId: i.adjacentClip as ClipId } : {}),
        transitionType: i.type,
        durationFrames: Math.max(1, toFrames(snapshot, i.durationSec)),
      },
    ],
  },
  describeEffect(i, { snapshot }) {
    const name = (id: string) => {
      const clip = clipIn(snapshot, id);
      return clip ? clipName(clip) : id;
    };
    const where =
      i.edge === "between"
        ? `between ${name(i.clip)} and ${name(i.adjacentClip ?? "?")}`
        : `at the ${i.edge === "in" ? "start" : "end"} of ${name(i.clip)}`;
    return `Add a ${fmt(i.durationSec)} ${i.type.replaceAll("_", " ")} ${where}.`;
  },
  verify({ input: i, before, after }) {
    const frames = Math.max(1, toFrames(before, i.durationSec));
    const expected = { type: i.type, durationFrames: frames };
    const same = (t: unknown) => JSON.stringify(t) === JSON.stringify(expected);
    const a = clipIn(after, i.clip);
    if (i.edge === "between") {
      const b = i.adjacentClip ? clipIn(after, i.adjacentClip) : undefined;
      const ok =
        !!a &&
        !!b &&
        ((same(a.transitionOut) && same(b.transitionIn)) || (same(a.transitionIn) && same(b.transitionOut)));
      return verdict([
        check(
          "transition between clips",
          ok,
          JSON.stringify(expected),
          JSON.stringify([a?.transitionOut, b?.transitionIn]),
        ),
      ]);
    }
    const actual = i.edge === "in" ? a?.transitionIn : a?.transitionOut;
    return verdict([
      check(`transition ${i.edge}`, same(actual), JSON.stringify(expected), JSON.stringify(actual)),
    ]);
  },
  examples: [
    {
      request: "Make the cut between the intro and demo smoother.",
      input: { clip: "C1", edge: "between", adjacentClip: "C2", type: "cross_dissolve" },
    },
    {
      request: "Fade out the last clip over 2 seconds.",
      input: { clip: "C3", edge: "out", type: "fade_out", durationSec: 2 },
    },
  ],
});
