import { describe, expect, it } from "vitest";
import type { ValidatedPlan } from "../validation/plan-validator";
import type { ExecutionResult } from "./executor";
import { markReplanOrigins } from "./replan";

const step = (id: string, name: string, actionClass: string) => ({
  id,
  origin: "user" as const,
  tool: { name, actionClass },
});
const plan = (...steps: ReturnType<typeof step>[]) => ({ steps, issues: [] }) as unknown as ValidatedPlan;
const failed = (...tools: string[]) =>
  ({ steps: tools.map((tool) => ({ tool })) }) as unknown as ExecutionResult;

describe("markReplanOrigins", () => {
  it("treats a new removal in a re-plan as suggested by content", () => {
    const marked = markReplanOrigins(
      plan(
        step("s1", "timeline.delete_clips", "destructive_edit"),
        step("s2", "timeline.set_clip_volume", "reversible_edit"),
      ),
      failed("timeline.set_clip_volume"),
    );
    expect(marked.steps.map((s) => s.origin)).toEqual(["content", "user"]);
  });

  it("leaves a removal the failed plan already had", () => {
    const original = plan(step("s1", "timeline.delete_clips", "destructive_edit"));
    expect(markReplanOrigins(original, failed("timeline.delete_clips"))).toBe(original);
  });
});
