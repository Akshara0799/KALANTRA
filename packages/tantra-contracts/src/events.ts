/**
 * Events pushed to Tantra by the editor and the job service. Tantra never
 * polls the editor in a loop; it subscribes. Job events may arrive out of order,
 * so consumers keep the status with the latest `updatedAt`.
 */
import { z } from "zod";
import { TxIdSchema } from "./ids";
import { MediaJobStatusSchema } from "./jobs";

export const EditorEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("project.changed"),
    revision: z.number().int().min(0),
    origin: z.enum(["user", "tantra", "system"]),
  }),
  z.object({
    type: z.literal("transaction.finished"),
    txId: TxIdSchema,
    outcome: z.enum(["committed", "rolled_back"]),
    revision: z.number().int().min(0),
  }),
  z.object({
    type: z.literal("selection.changed"),
    revision: z.number().int().min(0),
  }),
  z.object({
    type: z.literal("project.closed"),
  }),
]);
export type EditorEvent = z.infer<typeof EditorEventSchema>;

export const MediaJobEventSchema = z.object({
  type: z.literal("job.updated"),
  status: MediaJobStatusSchema,
});
export type MediaJobEvent = z.infer<typeof MediaJobEventSchema>;
