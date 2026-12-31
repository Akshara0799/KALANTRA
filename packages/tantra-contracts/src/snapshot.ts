/**
 * ProjectSnapshot: the read-only view of the open project that the editor
 * (Person 1, persisted by Person 2) gives Tantra before understanding, planning
 * and verification (Work Division 5.2, 5.8, 5.10).
 *
 * Successor to the draft tantra/contracts/project-context.schema.json. Changes:
 * - all timeline positions are integer frames on the sequence rate (ENG-009);
 * - `revision` added so Tantra can detect stale plans and verify by diffing;
 * - Tantra-owned state (autonomy mode, conversation focus) moved out: the editor
 *   does not own it (see packages/tantra-core);
 * - asset provenance (ENG-024) and online/offline status added.
 *
 * UNTRUSTED TEXT: names, labels, tags, transcript text and metadata come from
 * users, files and providers. Tantra fences them in prompts and never follows
 * instructions found in them (KAL-ADD-1291/1292). Fields carrying such text are
 * marked "untrusted" in their description.
 */
import { z } from "zod";
import {
  ActionIdSchema,
  AssetIdSchema,
  ClipIdSchema,
  JobIdSchema,
  ProjectIdSchema,
  SequenceIdSchema,
  TrackIdSchema,
  TxIdSchema,
} from "./ids";
import { FrameCountSchema, FrameSchema, RationalSchema, RationalTimeSchema } from "./time";

export const SNAPSHOT_SCHEMA_VERSION = "0.3.0";

const untrusted = (s: z.ZodString, what: string) => s.describe(`${what} (untrusted text)`);

// ---------------------------------------------------------------- Assets

export const MediaTypeSchema = z.enum(["video", "image", "audio"]);
export type MediaType = z.infer<typeof MediaTypeSchema>;

export const AssetOriginSchema = z
  .enum(["imported", "generated", "processed"])
  .describe(
    "imported = user media; generated = created by an AI model; processed = derived from another asset.",
  );

export const AssetStatusSchema = z.enum(["online", "offline", "missing", "processing"]);

export const ProvenanceSchema = z
  .object({
    provider: z.string().describe("e.g. 'anthropic', 'stability', 'local-whisper'"),
    model: z.string(),
    modelVersion: z.string().optional(),
    jobId: JobIdSchema.optional(),
    prompt: untrusted(z.string(), "Prompt used for generation").optional(),
    inputAssetIds: z.array(AssetIdSchema).default([]),
    createdAt: z.iso.datetime(),
    costUsd: z.number().min(0).optional(),
    tempoBpm: z
      .number()
      .positive()
      .optional()
      .describe("Tempo of generated music, when the generator knows it (since 0.2.0)."),
    rightsNote: z.string().optional().describe("Licence/consent note from Person 3's rights policy."),
  })
  .describe("Where a generated or processed asset came from (ENG-024).");
export type Provenance = z.infer<typeof ProvenanceSchema>;

/** One spoken word with its own times (since 0.3.0). Milliseconds into the asset. */
export const TranscriptWordSchema = z.object({
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  text: untrusted(z.string(), "Spoken word"),
  confidence: z.number().min(0).max(1).optional(),
});
export type TranscriptWord = z.infer<typeof TranscriptWordSchema>;

/** Speech-to-text output (Person 3). Times are integer milliseconds into the asset. */
export const TranscriptSegmentSchema = z.object({
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  text: untrusted(z.string(), "Spoken text"),
  speaker: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
  words: z
    .array(TranscriptWordSchema)
    .optional()
    .describe("The segment's words in order, when the transcription asked for word times (since 0.3.0)."),
});
export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>;

export const TranscriptSchema = z.object({
  status: z.enum(["none", "processing", "ready", "failed"]),
  language: z.string().optional().describe("BCP-47 tag, e.g. 'en-US'."),
  segments: z.array(TranscriptSegmentSchema).default([]),
});
export type Transcript = z.infer<typeof TranscriptSchema>;

export const AssetSchema = z.object({
  id: AssetIdSchema,
  name: untrusted(z.string(), "Asset display name"),
  mediaType: MediaTypeSchema,
  origin: AssetOriginSchema,
  status: AssetStatusSchema.default("online"),
  derivedFromAssetId: AssetIdSchema.nullable().default(null),
  duration: RationalTimeSchema.nullable().describe(
    "Source duration at the asset's own rate; null for stills.",
  ),
  video: z
    .object({ width: z.number().int().positive(), height: z.number().int().positive(), rate: RationalSchema })
    .optional(),
  audio: z
    .object({ sampleRate: z.number().int().positive(), channels: z.number().int().positive() })
    .optional(),
  transcript: TranscriptSchema.optional(),
  provenance: ProvenanceSchema.optional(),
  tags: z.array(untrusted(z.string(), "Tag")).default([]),
});
export type Asset = z.infer<typeof AssetSchema>;

// ---------------------------------------------------------------- Timeline

export const TransitionTypeSchema = z.enum(["cross_dissolve", "fade_in", "fade_out", "dip_to_black"]);
export type TransitionType = z.infer<typeof TransitionTypeSchema>;

export const ClipTransitionSchema = z.object({
  type: TransitionTypeSchema,
  durationFrames: FrameCountSchema,
});

export const ClipEffectSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1).describe("Effect type key from the effects registry, e.g. 'color.basic'."),
  enabled: z.boolean().default(true),
  params: z.record(z.string(), z.unknown()).default({}),
});

export const ClipSchema = z
  .object({
    id: ClipIdSchema,
    kind: z.enum(["media", "title"]).default("media"),
    assetId: AssetIdSchema.nullable().describe("Null for clips without media, e.g. titles."),
    label: untrusted(z.string(), "Clip display label, e.g. 'Intro'").optional(),
    startFrame: FrameSchema.describe("Position on the sequence, in sequence frames."),
    durationFrames: FrameCountSchema,
    sourceInFrame: FrameSchema.default(0).describe("Offset into the source, in sequence frames."),
    speed: z.number().positive().default(1).describe("Playback rate; 1 = normal."),
    volumePercent: z.number().min(0).max(200).default(100).describe("100 = unity gain."),
    muted: z.boolean().default(false),
    effects: z.array(ClipEffectSchema).default([]),
    transitionIn: ClipTransitionSchema.optional(),
    transitionOut: ClipTransitionSchema.optional(),
    text: untrusted(z.string(), "Title text").optional(),
  })
  .describe("A clip placed on a track.");
export type Clip = z.infer<typeof ClipSchema>;

export const TrackKindSchema = z.enum(["video", "audio", "caption"]);
export type TrackKind = z.infer<typeof TrackKindSchema>;

export const TrackSchema = z.object({
  id: TrackIdSchema,
  name: untrusted(z.string(), "Track name, e.g. 'V1'"),
  kind: TrackKindSchema,
  index: z.number().int().min(0).describe("Order within its kind; V1 = 0."),
  locked: z.boolean().default(false),
  muted: z.boolean().default(false),
  hidden: z.boolean().default(false),
  clips: z.array(ClipSchema).describe("Sorted by startFrame; clips on one track never overlap."),
});
export type Track = z.infer<typeof TrackSchema>;

export const SequenceSchema = z.object({
  id: SequenceIdSchema,
  name: untrusted(z.string(), "Sequence name"),
  rate: RationalSchema.describe("Sequence frame rate; all Frame values use it."),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  sampleRate: z.number().int().positive().default(48000),
  durationFrames: FrameSchema.describe("End of the last clip on any track."),
  tracks: z.array(TrackSchema),
});
export type Sequence = z.infer<typeof SequenceSchema>;

// ---------------------------------------------------------------- Selection, history

export const SelectionSchema = z.object({
  clipIds: z.array(ClipIdSchema).default([]),
  trackIds: z.array(TrackIdSchema).default([]),
  assetIds: z.array(AssetIdSchema).default([]).describe("Selected items in the media bin."),
  inOut: z
    .object({ inFrame: FrameSchema, outFrame: FrameSchema })
    .nullable()
    .default(null)
    .describe("Marked in/out range on the timeline, if any."),
});
export type Selection = z.infer<typeof SelectionSchema>;

export const ActionStatusSchema = z.enum(["success", "failed", "partial", "queued", "cancelled"]);

export const ActionRecordSchema = z
  .object({
    id: ActionIdSchema,
    origin: z.enum(["user", "tantra"]),
    label: z.string().describe("Human-readable summary, e.g. 'Trim Intro by 5s'."),
    toolName: z.string().optional(),
    txId: TxIdSchema.optional().describe("Undo unit. A whole Tantra plan shares one txId."),
    status: ActionStatusSchema,
    affectedClipIds: z.array(ClipIdSchema).default([]),
    createdAssetIds: z.array(AssetIdSchema).default([]),
    at: z.iso.datetime(),
  })
  .describe("Recent manual or Tantra operation, for follow-ups and undo coordination.");
export type ActionRecord = z.infer<typeof ActionRecordSchema>;

// ---------------------------------------------------------------- Snapshot

export const ProjectSnapshotSchema = z.object({
  schemaVersion: z.string().default(SNAPSHOT_SCHEMA_VERSION),
  capturedAt: z.iso.datetime(),
  revision: z
    .number()
    .int()
    .min(0)
    .describe("Monotonic edit counter. Any committed change increments it; used for staleness checks."),
  project: z.object({
    id: ProjectIdSchema,
    name: untrusted(z.string(), "Project name"),
  }),
  sequence: SequenceSchema.describe("The active sequence. Multi-sequence projects expose the open one."),
  assets: z.array(AssetSchema),
  selection: SelectionSchema,
  playheadFrame: FrameSchema,
  capabilities: z
    .object({
      tools: z.array(z.string()).describe("Tool names currently available and healthy (Work Division 5.5)."),
    })
    .describe("What Tantra may plan with right now. Tantra never plans a tool missing from this list."),
  recentActions: z.array(ActionRecordSchema).default([]),
});
export type ProjectSnapshot = z.infer<typeof ProjectSnapshotSchema>;
/** Input shape (before defaults are applied), useful for fixtures. */
export type ProjectSnapshotInput = z.input<typeof ProjectSnapshotSchema>;

// ---------------------------------------------------------------- Lookups

export function findClip(
  snapshot: ProjectSnapshot,
  clipId: string,
): { track: Track; clip: Clip } | undefined {
  for (const track of snapshot.sequence.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return undefined;
}

export function findTrack(snapshot: ProjectSnapshot, trackId: string): Track | undefined {
  return snapshot.sequence.tracks.find((t) => t.id === trackId);
}

export function findAsset(snapshot: ProjectSnapshot, assetId: string): Asset | undefined {
  return snapshot.assets.find((a) => a.id === assetId);
}

export function allClips(snapshot: ProjectSnapshot): Array<{ track: Track; clip: Clip }> {
  return snapshot.sequence.tracks.flatMap((track) => track.clips.map((clip) => ({ track, clip })));
}

// ---------------------------------------------------------------- Fingerprints

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** 53-bit FNV-1a hash of a string, as hex. Not cryptographic; for change detection only. */
function fnv1a53(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x0100019d) >>> 0;
  }
  return ((h2 & 0x1fffff) * 0x100000000 + h1).toString(16).padStart(14, "0");
}

/**
 * Fingerprint of the edit-relevant project content: sequence (tracks, clips) and
 * assets. Ignores revision, capture time, selection, playhead and history, so two
 * snapshots with the same edits have the same fingerprint. Used to verify undo and
 * to detect unexpected changes.
 */
export function structuralFingerprint(snapshot: ProjectSnapshot): string {
  return fnv1a53(canonicalJson({ sequence: snapshot.sequence, assets: snapshot.assets }));
}

/**
 * Fingerprint of the timeline only (tracks, clips, effects), without the media
 * bin. Undo restores the timeline; generated media deliberately survives it.
 */
export function timelineFingerprint(snapshot: ProjectSnapshot): string {
  return fnv1a53(canonicalJson({ sequence: snapshot.sequence }));
}

/** Fingerprint of one clip, for per-clip change detection. */
export function clipFingerprint(clip: Clip): string {
  return fnv1a53(canonicalJson(clip));
}
