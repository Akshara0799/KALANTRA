/**
 * Media jobs: generation and processing run by Person 3's capabilities through
 * Person 2's job service. Jobs are asynchronous: submit, then follow events
 * until a terminal state. A successful job registers its outputs as project
 * assets and returns their IDs (Work Division 4.8: "not complete until the
 * resulting asset can be accessed and used").
 */
import { z } from "zod";
import { AssetIdSchema, JobIdSchema, ProjectIdSchema } from "./ids";
import { TantraErrorSchema } from "./errors";
import { ProvenanceSchema } from "./snapshot";

export const JOBS_SCHEMA_VERSION = "0.4.0";

export const AspectRatioSchema = z.enum(["16:9", "9:16", "1:1", "4:3", "21:9"]);

export const GenerateImageParamsSchema = z.object({
  prompt: z.string().min(3).max(4000),
  aspectRatio: AspectRatioSchema.default("16:9"),
  style: z.string().max(200).optional(),
  referenceAssetId: AssetIdSchema.optional(),
  count: z.number().int().min(1).max(4).default(1),
});

/** Since 0.3.0: short generated clips (Person 3: Gemini Omni, else Veo). 3 to 15 seconds since 0.4.0. */
export const GenerateVideoParamsSchema = z.object({
  prompt: z.string().min(3).max(4000),
  aspectRatio: z.enum(["16:9", "9:16"]).default("16:9"),
  durationSeconds: z
    .number()
    .int()
    .min(3)
    .max(15)
    .default(5)
    .describe("Whole seconds, 3 to 15 (Gemini Omni). The Veo fallback makes only 5 to 8."),
  referenceAssetId: AssetIdSchema.optional(),
});

export const GenerateMusicParamsSchema = z.object({
  prompt: z.string().min(3).max(2000),
  durationMs: z.number().int().min(5_000).max(300_000),
  mood: z.string().max(100).optional(),
  genre: z.string().max(100).optional(),
  tempoBpm: z.number().int().min(40).max(220).optional(),
  instrumentalOnly: z.boolean().default(true),
  /** Set when iterating on a previous track ("make it slower"). */
  basedOnAssetId: AssetIdSchema.optional(),
});

export const AudioCleanupOperationSchema = z.enum([
  "noise_reduction",
  "speech_enhancement",
  "loudness_normalisation",
  "hum_removal",
  "hiss_reduction",
]);

export const CleanupAudioParamsSchema = z.object({
  assetId: AssetIdSchema,
  operations: z.array(AudioCleanupOperationSchema).min(1),
  strength: z.enum(["light", "medium", "strong"]).default("medium"),
});

export const TranscribeParamsSchema = z.object({
  assetId: AssetIdSchema,
  language: z.string().optional().describe("BCP-47 hint; auto-detect when omitted."),
  /** Since 0.4.0 honoured: each segment then carries `words` with their own times. */
  wordTimestamps: z.boolean().default(false),
  diarize: z.boolean().default(false),
});

export const MediaJobRequestSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("image.generate"), params: GenerateImageParamsSchema }),
    z.object({ kind: z.literal("video.generate"), params: GenerateVideoParamsSchema }),
    z.object({ kind: z.literal("music.generate"), params: GenerateMusicParamsSchema }),
    z.object({ kind: z.literal("audio.cleanup"), params: CleanupAudioParamsSchema }),
    z.object({ kind: z.literal("speech.transcribe"), params: TranscribeParamsSchema }),
  ])
  .and(
    z.object({
      projectId: ProjectIdSchema,
      idempotencyKey: z
        .string()
        .min(8)
        .describe("Same key = same job. Re-submitting after a crash must not create a second paid job."),
      maxCostUsd: z
        .number()
        .min(0)
        .optional()
        .describe("Hard cap; the job service rejects jobs estimated above it."),
    }),
  );
export type MediaJobRequest = z.infer<typeof MediaJobRequestSchema>;
export type MediaJobKind = MediaJobRequest["kind"];

export const MediaJobStateSchema = z.enum(["queued", "running", "succeeded", "failed", "cancelled"]);
export type MediaJobState = z.infer<typeof MediaJobStateSchema>;

export const MediaJobStatusSchema = z
  .object({
    jobId: JobIdSchema,
    kind: z.enum([
      "image.generate",
      "video.generate",
      "music.generate",
      "audio.cleanup",
      "speech.transcribe",
    ]),
    state: MediaJobStateSchema,
    progress: z.number().min(0).max(1).nullable().default(null),
    estimatedCostUsd: z.number().min(0).optional(),
    result: z
      .object({
        assetIds: z.array(AssetIdSchema).describe("Registered project assets produced by the job."),
        provenance: ProvenanceSchema,
      })
      .optional()
      .describe("Present when state = succeeded."),
    error: TantraErrorSchema.optional().describe("Present when state = failed."),
    updatedAt: z.iso.datetime(),
  })
  // Since 0.2.0 the "present when" rules are checked (audit CON-01).
  .superRefine((status, ctx) => {
    if (status.state === "succeeded" && !status.result)
      ctx.addIssue({ code: "custom", path: ["result"], message: "A succeeded job must have a result." });
    if (status.state === "failed" && !status.error)
      ctx.addIssue({ code: "custom", path: ["error"], message: "A failed job must have an error." });
  });
export type MediaJobStatus = z.infer<typeof MediaJobStatusSchema>;

export function isTerminalJobState(state: MediaJobState): boolean {
  return state === "succeeded" || state === "failed" || state === "cancelled";
}
