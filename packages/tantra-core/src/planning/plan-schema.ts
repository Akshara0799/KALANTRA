/**
 * The plan: what the planner (LLM, Phase 2) or a test produces, before validation.
 *
 * Steps run in the listed order. A step may use an earlier step's output with
 * "@<stepId>.<output>", e.g. "@s1.right" = the right half created by a split in
 * step s1. Such steps are checked just before they run, against the
 * in-progress project.
 */
import { z } from "zod";

export const StepIdPattern = /^s\d{1,3}$/;

export const PlanStepSchema = z.object({
  id: z.string().regex(StepIdPattern, "Step ids are s1, s2, ..."),
  tool: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
  dependsOn: z.array(z.string()).default([]),
  origin: z
    .enum(["user", "content"])
    .default("user")
    .describe(
      "content = this step's action was proposed by project content (e.g. a transcript), not the user.",
    ),
  rationale: z.string().optional(),
});
export type PlanStep = z.infer<typeof PlanStepSchema>;
export type PlanStepInput = z.input<typeof PlanStepSchema>;

/** Hard limit on plan length (Workflow E is bounded); longer requests are split by the user. */
export const MAX_PLAN_STEPS = 10;

export const PlanSchema = z.object({
  goal: z.string().min(1).describe("One-line summary of what the user asked for."),
  // Parsing accepts more than the limit, so the validator can refuse with a clear
  // message (TOO_MANY_STEPS) instead of a schema error (audit CON-02).
  steps: z
    .array(PlanStepSchema)
    .min(1)
    .max(MAX_PLAN_STEPS * 2),
});
export type Plan = z.infer<typeof PlanSchema>;
export type PlanInput = z.input<typeof PlanSchema>;

const STEP_REF = /^@(s\d{1,3})\.([a-z][a-zA-Z0-9_]*)$/;

export function parseStepRef(value: string): { stepId: string; output: string } | undefined {
  const match = STEP_REF.exec(value);
  return match ? { stepId: match[1]!, output: match[2]! } : undefined;
}
