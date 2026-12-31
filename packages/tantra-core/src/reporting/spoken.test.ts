import { describe, expect, it } from "vitest";
import type { ExecutionResult } from "../execution/executor";
import type { PlanDecision } from "../policy/permission-engine";
import type { ValidatedPlan } from "../validation/plan-validator";
import { spokenReply } from "./spoken";

const plan = (...previews: string[]) =>
  ({ steps: previews.map((preview, i) => ({ id: `s${i + 1}`, preview })) }) as unknown as ValidatedPlan;
const decision = (...reasons: string[]) =>
  ({
    decision: "approve",
    steps: [],
    limits: [],
    triggered: reasons.map((reason) => ({ reason, decision: "approve" })),
  }) as unknown as PlanDecision;
const executed = (status: string, descriptions: string[], extra: Partial<ExecutionResult> = {}) =>
  ({
    status,
    kind: "edit",
    keptAssets: [],
    steps: descriptions.map((description) => ({ status: "succeeded", description })),
    ...extra,
  }) as unknown as ExecutionResult;

describe("spokenReply", () => {
  it("reads a plan briefly, with a safeguard's reason but not the routine one", () => {
    expect(
      spokenReply({
        outcome: "await_approval",
        reply: "long",
        plan: plan("Trim 3 s from the end of Demo (15 s -> 12 s)."),
        decision: decision("Copilot mode asks before changing the project."),
      }),
    ).toBe("Here's the plan: Trim 3 s from the end of Demo (15 s -> 12 s). Say apply or cancel.");
    expect(
      spokenReply({
        outcome: "await_approval",
        reply: "long",
        plan: plan("Delete Intro", "Delete Demo", "Add title", "Fade out"),
        decision: decision("Deleting several clips at once risks accidental loss of work."),
      }),
    ).toBe(
      "Here's the plan: 4 steps, starting with Delete Intro. Deleting several clips at once risks accidental loss of work. Say apply or cancel.",
    );
  });

  it("says what was done in one breath", () => {
    expect(
      spokenReply({ outcome: "execute", reply: "x", execution: executed("committed", ["Trim Demo"]) }),
    ).toBe("Done: Trim Demo.");
    expect(
      spokenReply({ outcome: "execute", reply: "x", execution: executed("committed", ["a", "b", "c"]) }),
    ).toBe("Done: 3 changes, as one step you can undo.");
    expect(
      spokenReply({
        outcome: "execute",
        reply: "x",
        execution: executed("committed", ["Undo"], { kind: "undo" }),
      }),
    ).toBe("Undone.");
  });

  it("never claims success for a run that did not commit", () => {
    expect(
      spokenReply({
        outcome: "failed",
        reply: "I couldn't finish: overlap.",
        execution: executed("rolled_back", []),
      }),
    ).toBe("I couldn't finish, so nothing was changed. The details are on screen.");
    expect(spokenReply({ outcome: "partial", reply: "x" })).toContain("media bin");
    expect(
      spokenReply({
        outcome: "await_approval",
        reply: "x",
        execution: executed("needs_approval", []),
      }),
    ).toBe("Part of this needs your OK before I change the timeline. Say apply or cancel.");
  });

  it("mentions a failed first try, and reads questions and answers from their opening", () => {
    expect(
      spokenReply({
        outcome: "execute",
        reply: "My first plan didn't work: x. I undid it and made a new plan.\nDone: Place clip",
        firstAttempt: executed("rolled_back", []),
        execution: executed("committed", ["Place clip"]),
      }),
    ).toBe("My first try didn't work, so I undid it and tried again. Done: Place clip.");
    expect(
      spokenReply({
        outcome: "clarify",
        reply: "x",
        clarification: { question: "Which clip do you mean? Intro or Demo?" },
      }),
    ).toBe("Which clip do you mean? Intro or Demo?");
    expect(spokenReply({ outcome: "answer", reply: "V1 has two clips. Intro is 8 s. Demo is 15 s." })).toBe(
      "V1 has two clips. Intro is 8 s.",
    );
  });
});
