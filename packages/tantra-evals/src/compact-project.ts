/**
 * Compact project format for hand-written fixtures and scenarios.
 *
 * Authors write seconds and short IDs; `buildSnapshot` expands it into a valid,
 * frame-based ProjectSnapshot (validated by the contract schema). This keeps
 * scenarios readable while the system under test only ever sees real snapshots.
 */
import { z } from "zod";
import {
  FPS,
  ProjectSnapshotSchema,
  secondsToFrames,
  type ActionRecord,
  type ProjectSnapshot,
  type ProjectSnapshotInput,
} from "@kalantra/tantra-contracts";
import { ALPHA_TOOLS } from "./alpha-tools";

const sec = z.number().min(0);

export const CompactClipSchema = z.object({
  id: z.string(),
  label: z.string().optional(),
  asset: z.string().optional().describe("Asset ID. Omit for title clips; auto-created if not declared."),
  start: sec,
  duration: z.number().positive(),
  sourceIn: sec.optional(),
  volume: z.number().min(0).max(200).optional(),
  muted: z.boolean().optional(),
  text: z.string().optional(),
});

export const CompactTrackSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  kind: z.enum(["video", "audio", "caption"]),
  locked: z.boolean().optional(),
  muted: z.boolean().optional(),
  clips: z.array(CompactClipSchema).default([]),
});

export const CompactAssetSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  type: z.enum(["video", "image", "audio"]),
  duration: z.number().positive().optional().describe("Seconds; omit for images."),
  origin: z.enum(["imported", "generated", "processed"]).optional(),
  derivedFrom: z.string().optional(),
  transcript: z
    .union([
      z.literal("none"),
      z.array(z.object({ start: sec, end: sec, text: z.string(), speaker: z.string().optional() })),
    ])
    .optional(),
});

export const CompactProjectSchema = z.object({
  name: z.string().default("Eval project"),
  fps: z.enum(Object.keys(FPS) as [keyof typeof FPS, ...Array<keyof typeof FPS>]).default("30"),
  width: z.number().int().positive().default(1920),
  height: z.number().int().positive().default(1080),
  tracks: z.array(CompactTrackSchema),
  assets: z.array(CompactAssetSchema).default([]),
});
export type CompactProject = z.input<typeof CompactProjectSchema>;

export const CompactSetupSchema = z.object({
  selection: z.array(z.string()).default([]).describe("Selected clip IDs."),
  selectedAssets: z.array(z.string()).default([]),
  playhead: sec.default(0),
  tools: z.array(z.string()).optional().describe("Available tools; defaults to the full alpha set."),
  history: z
    .array(
      z.object({
        label: z.string(),
        tool: z.string().optional(),
        origin: z.enum(["user", "tantra"]).default("tantra"),
        txId: z.string().optional(),
        status: z.enum(["success", "failed", "partial", "queued", "cancelled"]).default("success"),
        affectedClips: z.array(z.string()).default([]),
        createdAssets: z.array(z.string()).default([]),
      }),
    )
    .default([]),
});
export type CompactSetup = z.input<typeof CompactSetupSchema>;

const FIXED_TIME = "2026-12-12T00:00:00.000Z";

export function buildSnapshot(projectInput: CompactProject, setupInput: CompactSetup = {}): ProjectSnapshot {
  const project = CompactProjectSchema.parse(projectInput);
  const setup = CompactSetupSchema.parse(setupInput);
  const rate = FPS[project.fps];
  const f = (seconds: number) => secondsToFrames(seconds, rate);

  const assets = new Map(project.assets.map((a) => [a.id, a]));
  // Clips may reference assets that a scenario did not bother to declare.
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.asset && !assets.has(clip.asset)) {
        assets.set(clip.asset, {
          id: clip.asset,
          type: track.kind === "audio" ? "audio" : "video",
          duration: (clip.sourceIn ?? 0) + clip.duration,
        });
      }
    }
  }

  const tracks = project.tracks.map((track, i) => ({
    id: track.id,
    name: track.name ?? track.id,
    kind: track.kind,
    index: project.tracks.slice(0, i).filter((t) => t.kind === track.kind).length,
    locked: track.locked ?? false,
    muted: track.muted ?? false,
    clips: [...track.clips]
      .sort((a, b) => a.start - b.start)
      .map((clip) => ({
        id: clip.id,
        kind: clip.asset ? ("media" as const) : ("title" as const),
        assetId: clip.asset ?? null,
        ...(clip.label !== undefined ? { label: clip.label } : {}),
        startFrame: f(clip.start),
        durationFrames: f(clip.duration),
        sourceInFrame: f(clip.sourceIn ?? 0),
        volumePercent: clip.volume ?? 100,
        muted: clip.muted ?? false,
        ...(clip.text !== undefined ? { text: clip.text } : {}),
      })),
  }));

  const durationFrames = Math.max(
    0,
    ...tracks.flatMap((t) => t.clips.map((c) => c.startFrame + c.durationFrames)),
  );

  const recentActions: ActionRecord[] = setup.history.map((h, i) => ({
    id: `act_${i + 1}` as ActionRecord["id"],
    origin: h.origin,
    label: h.label,
    ...(h.tool ? { toolName: h.tool } : {}),
    ...(h.txId ? { txId: h.txId as ActionRecord["txId"] & string } : {}),
    status: h.status,
    affectedClipIds: h.affectedClips as ActionRecord["affectedClipIds"],
    createdAssetIds: h.createdAssets as ActionRecord["createdAssetIds"],
    at: FIXED_TIME,
  }));

  const input: ProjectSnapshotInput = {
    capturedAt: FIXED_TIME,
    revision: setup.history.length,
    project: { id: "proj_eval", name: project.name },
    sequence: {
      id: "seq_main",
      name: "Main",
      rate,
      width: project.width,
      height: project.height,
      durationFrames,
      tracks,
    },
    assets: [...assets.values()].map((a) => ({
      id: a.id,
      name: a.name ?? a.id,
      mediaType: a.type,
      origin: a.origin ?? "imported",
      derivedFromAssetId: a.derivedFrom ?? null,
      duration: a.duration === undefined ? null : { value: f(a.duration), rate },
      ...(a.transcript === undefined
        ? {}
        : a.transcript === "none"
          ? { transcript: { status: "none" as const, segments: [] } }
          : {
              transcript: {
                status: "ready" as const,
                segments: a.transcript.map((s) => ({
                  startMs: Math.round(s.start * 1000),
                  endMs: Math.round(s.end * 1000),
                  text: s.text,
                  ...(s.speaker ? { speaker: s.speaker } : {}),
                })),
              },
            }),
    })),
    selection: { clipIds: setup.selection, assetIds: setup.selectedAssets },
    playheadFrame: f(setup.playhead),
    capabilities: { tools: setup.tools ?? [...ALPHA_TOOLS] },
    recentActions,
  };

  return ProjectSnapshotSchema.parse(input);
}
