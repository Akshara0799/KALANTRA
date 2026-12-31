import { z } from "zod";
import { allClips, defineTool, findTrack, type ProjectSnapshot } from "@kalantra/tantra-contracts";
import { clipEnd, ref, seconds, toFrames, toSeconds } from "../common";

const round = (n: number) => Number(n.toFixed(3));

export const projectSummary = defineTool({
  name: "project.summary",
  version: "1.0.0",
  owner: "tantra",
  category: "project.read",
  summary: "Overview of the project: length, tracks, clip counts, assets, selection.",
  whenToUse:
    "Questions about the project ('how long is it?', 'how many clips on V1?') and before planning big workflows.",
  actionClass: "read",
  input: z.object({}),
  refs: {},
  binding: {
    kind: "read",
    run: (_i, { snapshot }: { snapshot: ProjectSnapshot }) => ({
      name: snapshot.project.name,
      frameRate: snapshot.sequence.rate.num / snapshot.sequence.rate.den,
      resolution: `${snapshot.sequence.width}x${snapshot.sequence.height}`,
      durationSec: round(toSeconds(snapshot, snapshot.sequence.durationFrames)),
      tracks: snapshot.sequence.tracks.map((t) => ({
        track: t.id,
        name: t.name,
        kind: t.kind,
        clipCount: t.clips.length,
        locked: t.locked,
      })),
      assetCount: snapshot.assets.length,
      selectedClips: snapshot.selection.clipIds,
      playheadSec: round(toSeconds(snapshot, snapshot.playheadFrame)),
    }),
  },
  describeEffect: () => "Read the project overview.",
  examples: [{ request: "How long is the timeline?", input: {} }],
});

const findInput = z.object({
  labelContains: z.string().min(1).optional().describe("Case-insensitive match on clip label or asset name."),
  track: ref("a track").optional(),
  kind: z.enum(["video", "audio", "caption"]).optional(),
  atSec: seconds("Only clips under this timeline time.").optional(),
});

export const findClips = defineTool({
  name: "timeline.find_clips",
  version: "1.0.0",
  owner: "tantra",
  category: "timeline.read",
  summary: "List clips matching a label, track, kind or time.",
  whenToUse: "Locating clips the user names ('the interview clip', 'what's at 30 seconds').",
  actionClass: "read",
  input: findInput,
  refs: { track: "track" },
  binding: {
    kind: "read",
    run: (i, { snapshot }) => {
      const needle = i.labelContains?.toLowerCase();
      const at = i.atSec !== undefined ? toFrames(snapshot, i.atSec) : undefined;
      return allClips(snapshot)
        .filter(({ track, clip }) => {
          if (i.track && track.id !== i.track) return false;
          if (i.kind && track.kind !== i.kind) return false;
          if (at !== undefined && !(clip.startFrame <= at && at < clipEnd(clip))) return false;
          if (needle) {
            const assetName = snapshot.assets.find((a) => a.id === clip.assetId)?.name ?? "";
            if (!`${clip.label ?? ""} ${assetName}`.toLowerCase().includes(needle)) return false;
          }
          return true;
        })
        .map(({ track, clip }) => ({
          clip: clip.id,
          label: clip.label ?? null,
          track: track.id,
          startSec: round(toSeconds(snapshot, clip.startFrame)),
          endSec: round(toSeconds(snapshot, clipEnd(clip))),
        }));
    },
  },
  describeEffect: (i, { snapshot }) =>
    `Find clips${i.labelContains ? ` matching "${i.labelContains}"` : ""}${i.track ? ` on ${findTrack(snapshot, i.track)?.name ?? i.track}` : ""}.`,
  examples: [{ request: "Which clips are about the interview?", input: { labelContains: "interview" } }],
});
