/**
 * Stable identifiers (ENG-004).
 *
 * IDs are opaque strings created by their owning system (the editor creates
 * clip/track/asset IDs, the job service creates job IDs, Tantra creates plan/step IDs).
 * They must survive save/reopen, rename, relink and proxy swaps. Branding keeps a
 * ClipId from being passed where an AssetId is expected, at compile time only:
 * on the wire they are plain strings.
 *
 * The LLM never sees these values. Tantra maps them to short per-turn handles
 * (C1, T2, M3) and maps back; see docs/tantra/adr/0006-short-handles.md.
 */
import { z } from "zod";

const id = <B extends string>(brand: B, description: string) =>
  z.string().min(1).max(128).describe(description).brand<B>();

export const ProjectIdSchema = id("ProjectId", "Stable project identifier (editor).");
export const SequenceIdSchema = id("SequenceId", "Stable sequence/timeline identifier (editor).");
export const TrackIdSchema = id("TrackId", "Stable track identifier (editor).");
export const ClipIdSchema = id("ClipId", "Stable timeline clip identifier (editor).");
export const AssetIdSchema = id("AssetId", "Stable media asset identifier (editor / asset service).");
export const TxIdSchema = id("TxId", "Edit transaction identifier (editor).");
export const JobIdSchema = id("JobId", "Media job identifier (job service).");
export const ActionIdSchema = id("ActionId", "Action/ledger entry identifier.");
export const PlanIdSchema = id("PlanId", "Tantra plan identifier.");
export const StepIdSchema = id("StepId", "Tantra plan step identifier.");
export const ThreadIdSchema = id("ThreadId", "Tantra conversation thread identifier.");

export type ProjectId = z.infer<typeof ProjectIdSchema>;
export type SequenceId = z.infer<typeof SequenceIdSchema>;
export type TrackId = z.infer<typeof TrackIdSchema>;
export type ClipId = z.infer<typeof ClipIdSchema>;
export type AssetId = z.infer<typeof AssetIdSchema>;
export type TxId = z.infer<typeof TxIdSchema>;
export type JobId = z.infer<typeof JobIdSchema>;
export type ActionId = z.infer<typeof ActionIdSchema>;
export type PlanId = z.infer<typeof PlanIdSchema>;
export type StepId = z.infer<typeof StepIdSchema>;
export type ThreadId = z.infer<typeof ThreadIdSchema>;

/**
 * Creates a prefixed random ID ("plan_3f2a..."). Uses Web Crypto, available in
 * browsers and Node >= 19. Editor-owned IDs are created by the editor, not here.
 */
export function createId<T extends string>(prefix: string): T {
  return `${prefix}_${globalThis.crypto.randomUUID().replaceAll("-", "")}` as T;
}
