import { z } from "zod";
import { defineTool, findTrack, type Track, type TrackId } from "@kalantra/tantra-contracts";
import {
  blocking,
  check,
  clipEnd,
  clipIn,
  clipName,
  fmt,
  ref,
  requireEditableTrack,
  seconds,
  toFrames,
  verdict,
} from "../common";

const input = z.object({
  track: ref("a video track"),
  startSec: seconds("Timeline start, in seconds."),
  durationSec: z.number().positive().max(600),
  text: z.string().min(1).max(500),
});

export const addTitle = defineTool({
  name: "timeline.add_title",
  version: "1.0.0",
  owner: "editor",
  category: "timeline.edit",
  summary: "Add a text title on a video track.",
  whenToUse:
    "'Add a title saying ...', 'put the product name on screen at the start'. Put it on a video track that is empty at that time, usually one above the picture, so it shows over the video; a track with a clip there cannot take it.",
  actionClass: "reversible_edit",
  input,
  refs: { track: "track" },
  outputNames: ["clip"],
  preconditions(i, { snapshot }) {
    const found = requireEditableTrack(snapshot, i.track);
    if (!("track" in found)) return found.issues;
    if (found.track.kind === "audio") return [blocking("WRONG_TRACK_KIND", "Titles go on a video track.")];
    const start = toFrames(snapshot, i.startSec);
    const end = start + Math.max(1, toFrames(snapshot, i.durationSec));
    const busyAt = (t: Track) => t.clips.find((c) => c.startFrame < end && clipEnd(c) > start);
    const busy = busyAt(found.track);
    if (busy) {
      const free = snapshot.sequence.tracks.filter((t) => t.kind === "video" && !t.locked && !busyAt(t));
      const hint =
        free.length > 0 ? ` Use a video track that is free then: ${free.map((t) => t.name).join(", ")}.` : "";
      return [
        blocking(
          "OVERLAP_CONFLICT",
          `Track ${found.track.name} has "${clipName(busy)}" at that time, so the title cannot go there.${hint}`,
        ),
      ];
    }
    return [];
  },
  binding: {
    kind: "editor",
    compile: (i, { snapshot }) => [
      {
        type: "title.add",
        trackId: i.track as TrackId,
        startFrame: toFrames(snapshot, i.startSec),
        durationFrames: Math.max(1, toFrames(snapshot, i.durationSec)),
        text: i.text,
      },
    ],
  },
  outputs: ({ changes }) => ({ clip: changes.clipsCreated.at(-1) ?? "" }),
  describeEffect: (i, { snapshot }) =>
    `Add title "${i.text}" on ${findTrack(snapshot, i.track)?.name ?? i.track} at ${fmt(i.startSec)} for ${fmt(i.durationSec)}.`,
  verify({ input: i, changes, after }) {
    const id = changes.clipsCreated.at(-1);
    const clip = id ? clipIn(after, id) : undefined;
    return verdict([check("title text", clip?.text === i.text, i.text, clip?.text)]);
  },
  examples: [
    {
      request: "Add a title 'Kalantra' at the start for 3 seconds.",
      input: { track: "T2", startSec: 0, durationSec: 3, text: "Kalantra" },
    },
  ],
});
