/**
 * Autonomy and permission policy (Work Division 5.9, 5.10, Rule 6, section 13;
 * ENG-027).
 *
 * The policy is DATA. Tantra's permission engine (tantra-core) evaluates it
 * before execution; Person 1 / Person 2 can evaluate the same data on the
 * editor or server side so that a buggy or compromised client cannot bypass it.
 *
 * Safeguards are typed rules, not string expressions, so they can be evaluated
 * identically in every system. Thresholds are migrated from the draft
 * tantra/policies/safety-and-autonomy.json and still need sign-off from
 * Person 2 (section 13 lists them as a Person 4 + Person 2 decision).
 */
import { z } from "zod";

export const POLICY_SCHEMA_VERSION = "0.3.0";

export const AutonomyModeSchema = z
  .enum(["assistant", "copilot", "autopilot"])
  .describe("assistant = suggest only; copilot = prepare, user approves; autopilot = execute within limits.");
export type AutonomyMode = z.infer<typeof AutonomyModeSchema>;

export const ActionClassSchema = z
  .enum([
    "read",
    "reversible_edit",
    "destructive_edit",
    "paid_generation",
    "paid_processing",
    "local_processing",
    "file_write",
    "export",
    "navigate",
    "share",
    "account",
  ])
  .describe(
    "Risk class of a tool. Drives permission decisions. paid_generation creates new media for money; paid_processing works on existing media for money (clean-up, transcription); local_processing costs nothing. navigate changes only what the editor shows (pages, tabs, playback), never the project; share gives other people access (review links, invites, roles); account changes the project's or organisation's governance (AI policy, budget, cap).",
  );
export type ActionClass = z.infer<typeof ActionClassSchema>;

export const DecisionSchema = z.enum(["allow", "approve", "deny"]);
export type Decision = z.infer<typeof DecisionSchema>;

const ModeMatrixSchema = z.record(ActionClassSchema, DecisionSchema);

export const SafeguardSchema = z.discriminatedUnion("kind", [
  z.object({
    id: z.string(),
    kind: z.literal("delete_count"),
    threshold: z.number().int().positive().describe("Deleting at least this many clips in one plan."),
    decision: DecisionSchema,
    reason: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("removed_duration_ratio"),
    threshold: z.number().gt(0).lte(1).describe("Removing more than this fraction of the sequence duration."),
    decision: DecisionSchema,
    reason: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("affected_clip_count"),
    threshold: z.number().int().positive().describe("Modifying at least this many clips in one plan."),
    decision: DecisionSchema,
    reason: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("locked_track"),
    decision: DecisionSchema,
    reason: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("untrusted_origin"),
    decision: DecisionSchema,
    reason: z.string().describe("Steps whose arguments came from untrusted content (transcripts, metadata)."),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("cost_over"),
    thresholdUsd: z.number().min(0),
    decision: DecisionSchema,
    reason: z.string(),
  }),
]);
export type Safeguard = z.infer<typeof SafeguardSchema>;

export const AutopilotLimitsSchema = z.object({
  maxStepsPerPlan: z.number().int().positive(),
  maxWallClockMs: z
    .number()
    .int()
    .positive()
    .describe(
      "Autopilot: the whole plan's time limit (then it is stopped and undone). Other modes: each media job's.",
    ),
  maxSpendUsdPerPlan: z
    .number()
    .min(0)
    .describe("Autopilot: estimated media spend one plan may run without asking."),
  maxSpendUsdPerSession: z
    .number()
    .min(0)
    .describe("Autopilot: media spend in one session (jobs that ran plus this plan) before Tantra asks."),
  maxReplans: z
    .number()
    .int()
    .min(0)
    .max(1)
    .describe("After a failed run, plan again once (1) or never (0). ADR 0010."),
});

export const TantraPolicySchema = z.object({
  version: z.string(),
  defaultMode: AutonomyModeSchema,
  /** Base decision per mode and action class. Safeguards can only make it stricter. */
  modes: z.object({
    assistant: ModeMatrixSchema,
    copilot: ModeMatrixSchema,
    autopilot: ModeMatrixSchema,
  }),
  safeguards: z.array(SafeguardSchema),
  autopilot: AutopilotLimitsSchema,
});
export type TantraPolicy = z.infer<typeof TantraPolicySchema>;

const DECISION_RANK: Record<Decision, number> = { allow: 0, approve: 1, deny: 2 };

/** Returns the stricter of two decisions. Safeguards combine with this, never relax. */
export function stricter(a: Decision, b: Decision): Decision {
  return DECISION_RANK[a] >= DECISION_RANK[b] ? a : b;
}

export const DEFAULT_POLICY: TantraPolicy = TantraPolicySchema.parse({
  version: POLICY_SCHEMA_VERSION,
  defaultMode: "copilot",
  modes: {
    // Assistant never changes the project; plans are shown as suggestions.
    assistant: {
      read: "allow",
      reversible_edit: "deny",
      destructive_edit: "deny",
      paid_generation: "deny",
      paid_processing: "deny",
      local_processing: "deny",
      file_write: "deny",
      export: "deny",
      navigate: "allow",
      share: "deny",
      account: "deny",
    },
    // Copilot prepares everything; the user approves anything that changes state or costs money.
    copilot: {
      read: "allow",
      reversible_edit: "approve",
      destructive_edit: "approve",
      paid_generation: "approve",
      paid_processing: "approve",
      local_processing: "approve",
      file_write: "approve",
      export: "approve",
      navigate: "allow",
      share: "approve",
      account: "approve",
    },
    // Autopilot runs reversible work; destructive, paid-above-cap and file writes still ask.
    autopilot: {
      read: "allow",
      reversible_edit: "allow",
      destructive_edit: "approve",
      paid_generation: "allow",
      paid_processing: "allow",
      local_processing: "allow",
      file_write: "approve",
      export: "approve",
      // Showing another page changes nothing; giving others access or changing governance always asks.
      navigate: "allow",
      share: "approve",
      account: "approve",
    },
  },
  safeguards: [
    {
      id: "multi_clip_delete",
      kind: "delete_count",
      threshold: 2,
      decision: "approve",
      reason: "Deleting several clips at once risks accidental loss of work.",
    },
    {
      id: "large_timeline_removal",
      kind: "removed_duration_ratio",
      threshold: 0.25,
      decision: "approve",
      reason: "Removes more than 25% of the sequence duration.",
    },
    {
      id: "batch_modify",
      kind: "affected_clip_count",
      threshold: 3,
      decision: "approve",
      reason: "Changes three or more clips in one go.",
    },
    {
      id: "locked_track",
      kind: "locked_track",
      decision: "deny",
      reason: "The target track is locked. Tantra never edits locked tracks; unlock it first.",
    },
    {
      id: "untrusted_derived_action",
      kind: "untrusted_origin",
      decision: "approve",
      reason: "This step was derived from media content (e.g. a transcript), not directly from your request.",
    },
    {
      id: "expensive_generation",
      kind: "cost_over",
      thresholdUsd: 0.5,
      decision: "approve",
      reason: "Estimated generation cost is above the auto-approve limit.",
    },
  ],
  autopilot: {
    maxStepsPerPlan: 10,
    maxWallClockMs: 10 * 60 * 1000,
    maxSpendUsdPerPlan: 2,
    maxSpendUsdPerSession: 10,
    maxReplans: 1,
  },
});
