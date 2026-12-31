/**
 * Editor command API (Person 1), in frames.
 *
 * The UI and Tantra both change the project only through these commands
 * (Work Division 2.9). Tantra's tools compile LLM-facing arguments (seconds,
 * handles) into these commands; the editor never sees seconds or handles.
 *
 * Commands run inside a transaction (ENG-011). A Tantra plan is ONE transaction:
 * it commits as a single undo step, or rolls back entirely.
 */
import { z } from "zod";
import { AssetIdSchema, ClipIdSchema, TrackIdSchema, TxIdSchema } from "./ids";
import { TantraErrorSchema } from "./errors";
import { FrameCountSchema, FrameSchema } from "./time";
import { TransitionTypeSchema } from "./snapshot";

export const COMMAND_SCHEMA_VERSION = "0.2.0";

const TrimClipCommand = z
  .object({
    type: z.literal("clip.trim"),
    clipId: ClipIdSchema,
    trimStartFrames: FrameSchema.default(0).describe("Frames removed from the clip head."),
    trimEndFrames: FrameSchema.default(0).describe("Frames removed from the clip tail."),
    ripple: z.boolean().default(false).describe("Shift later clips on the same track to close the gap."),
  })
  .refine((c) => c.trimStartFrames > 0 || c.trimEndFrames > 0, "Trim must remove at least one frame.");

const SplitClipCommand = z.object({
  type: z.literal("clip.split"),
  clipId: ClipIdSchema,
  atFrame: FrameSchema.describe("Sequence frame strictly inside the clip."),
});

const MoveClipCommand = z.object({
  type: z.literal("clip.move"),
  clipId: ClipIdSchema,
  toStartFrame: FrameSchema,
  toTrackId: TrackIdSchema.optional().describe("Defaults to the clip's current track."),
  onOverlap: z.enum(["reject", "overwrite", "insert"]).default("reject"),
});

const DeleteClipsCommand = z.object({
  type: z.literal("clip.delete"),
  clipIds: z.array(ClipIdSchema).min(1),
  ripple: z.boolean().default(false),
});

const SetClipVolumeCommand = z.object({
  type: z.literal("clip.set_volume"),
  clipId: ClipIdSchema,
  volumePercent: z.number().min(0).max(200),
  muted: z.boolean().optional(),
});

const InsertClipCommand = z.object({
  type: z.literal("clip.insert"),
  assetId: AssetIdSchema,
  trackId: TrackIdSchema,
  startFrame: FrameSchema,
  durationFrames: FrameCountSchema.optional().describe("Required for stills; defaults to source length."),
  sourceInFrame: FrameSchema.default(0),
  onOverlap: z.enum(["reject", "overwrite", "insert"]).default("reject"),
});

const ApplyTransitionCommand = z.object({
  type: z.literal("transition.apply"),
  clipId: ClipIdSchema,
  edge: z.enum(["in", "out", "between"]),
  adjacentClipId: ClipIdSchema.optional().describe("Required when edge = 'between'."),
  transitionType: TransitionTypeSchema,
  durationFrames: FrameCountSchema,
});

const AddTitleCommand = z.object({
  type: z.literal("title.add"),
  trackId: TrackIdSchema,
  startFrame: FrameSchema,
  durationFrames: FrameCountSchema,
  text: z.string().min(1).max(500),
  style: z.string().optional().describe("Title template key; editor default when omitted."),
});

/**
 * Any engine command by its id (Kalantra's command bus, `kalantra-cli commands`), for the tools
 * that reach the whole editor (tantra-tools `editor.*`, `ui.*`). Which ids a tool may run, and
 * under which action class, comes from the command catalog; the editor rejects unknown ids.
 * The simulator cannot run these.
 */
const RunEngineCommand = z.object({
  type: z.literal("engine.run"),
  command: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[A-Za-z][A-Za-z0-9_.-]*$/)
    .describe("Engine command id, e.g. color.setLift."),
  params: z.record(z.string(), z.unknown()).default({}).describe("The command's parameters."),
});

export const EditorCommandSchema = z.discriminatedUnion("type", [
  TrimClipCommand,
  SplitClipCommand,
  MoveClipCommand,
  DeleteClipsCommand,
  SetClipVolumeCommand,
  InsertClipCommand,
  ApplyTransitionCommand,
  AddTitleCommand,
  RunEngineCommand,
]);
export type EditorCommand = z.infer<typeof EditorCommandSchema>;
export type EditorCommandType = EditorCommand["type"];

export const ChangeSetSchema = z.object({
  clipsCreated: z.array(ClipIdSchema).default([]),
  clipsModified: z.array(ClipIdSchema).default([]),
  clipsDeleted: z.array(ClipIdSchema).default([]),
  assetsCreated: z.array(AssetIdSchema).default([]),
});
export type ChangeSet = z.infer<typeof ChangeSetSchema>;

export const CommandResultSchema = z
  .object({
    status: z.enum(["success", "failed", "partial"]),
    revision: z.number().int().min(0).describe("Project revision after the command."),
    changes: ChangeSetSchema,
    error: TantraErrorSchema.optional().describe("Present when status is failed or partial."),
  })
  .describe("Result of one editor command (Work Division 2.9: success, failed, partially completed).");
export type CommandResult = z.infer<typeof CommandResultSchema>;

export const TransactionOriginSchema = z.enum(["user", "tantra"]);

export const TransactionInfoSchema = z.object({
  txId: TxIdSchema,
  label: z.string().describe("Shown in the editor's undo history, e.g. 'Tantra: Trim Intro'."),
  origin: TransactionOriginSchema,
  baseRevision: z.number().int().min(0).describe("Revision when the transaction began."),
});
export type TransactionInfo = z.infer<typeof TransactionInfoSchema>;

export const TransactionOutcomeSchema = z.object({
  txId: TxIdSchema,
  outcome: z.enum(["committed", "rolled_back"]),
  revision: z.number().int().min(0),
});
export type TransactionOutcome = z.infer<typeof TransactionOutcomeSchema>;
