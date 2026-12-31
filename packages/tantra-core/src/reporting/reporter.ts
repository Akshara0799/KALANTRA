/**
 * Reporting (Work Division 5.10, Rule 5): every message about what Tantra did is
 * built from the execution result and the tools' own effect descriptions, never
 * written freely by a model. A report therefore cannot claim an edit that did not
 * happen, and costs no model call.
 */
import type { TantraError } from "@kalantra/tantra-contracts";
import type { ExecutionResult } from "../execution/executor";
import type { PlanDecision } from "../policy/permission-engine";
import type { ValidatedPlan } from "../validation/plan-validator";

const bullets = (items: string[]) => items.map((i) => `- ${i}`).join("\n");

export function friendlyError(error: TantraError | undefined): string {
  if (!error) return "Something went wrong.";
  switch (error.code) {
    case "VERIFICATION_MISMATCH":
      return `the result did not match what was expected (${error.message})`;
    case "TRANSACTION_CONFLICT":
      return "the editor was busy with another change, or later edits depend on this one";
    case "STALE_REVISION":
      return "the project changed while I was preparing this";
    case "CANCELLED":
      return "it was stopped";
    default:
      return error.message.replace(/\.$/, "");
  }
}

const OWN_WORDS = new Set(["VERIFICATION_MISMATCH", "TRANSACTION_CONFLICT", "STALE_REVISION", "CANCELLED"]);

/**
 * Error text raised while a step ran can come from the editor, a media service or project
 * data, and can contain anything, including text posing as instructions from Tantra. The
 * reply shows it as a quote, never as Tantra's own words.
 */
export function quoteErrorText(message: string): string {
  const flat = message
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.$/, "")
    .replaceAll('"', "'");
  return `"${flat.length > 200 ? `${flat.slice(0, 199)}…` : flat}"`;
}

/** "<step> failed because ..." for errors in Tantra's own words; a quoted error otherwise. */
function failureClause(failedStep: string | undefined, error: TantraError | undefined): string {
  if (!error || OWN_WORDS.has(error.code)) {
    return `${failedStep ? `${failedStep} failed because ` : ""}${friendlyError(error)}`;
  }
  return failedStep
    ? `${failedStep} failed with this error: ${quoteErrorText(error.message)}`
    : `there was an error: ${quoteErrorText(error.message)}`;
}

/** Why approval is needed, in the user's terms. */
/** Giving people access (review links, invites) or changing governance asks in every mode. */
export const ALWAYS_ASKS_REASON = "Sharing the project or changing its settings always asks first.";

export function approvalReasons(decision: PlanDecision, plan?: ValidatedPlan): string[] {
  const reasons = [
    ...decision.triggered.filter((t) => t.decision !== "allow").map((t) => t.reason),
    ...decision.limits,
  ];
  if (reasons.length > 0) return reasons;
  // Asked by the mode itself: say so for the classes that ask everywhere (not only in Copilot).
  const asking = new Set(decision.steps.filter((d) => d.base === "approve").map((d) => d.stepId));
  const shares = plan?.steps.some(
    (s) => asking.has(s.id) && (s.tool.actionClass === "share" || s.tool.actionClass === "account"),
  );
  return [shares ? ALWAYS_ASKS_REASON : "Copilot mode asks before changing the project."];
}

export function planSteps(plan: ValidatedPlan): string[] {
  return plan.steps.map((s) => s.preview);
}

export function proposalMessage(plan: ValidatedPlan, decision: PlanDecision): string {
  const notes = plan.notes?.length ? `\n${plan.notes.join(" ")}` : "";
  return `Here's the plan. It needs your OK because: ${approvalReasons(decision, plan).join(" ")}\n${bullets(planSteps(plan))}${notes}\nReply "yes" to apply it or "no" to cancel.`;
}

export function suggestionMessage(plan: ValidatedPlan): string {
  return `I'm in Assistant mode, so I won't change the project. Here's what I would do:\n${bullets(planSteps(plan))}\nSwitch to Copilot or Autopilot if you want me to apply it.`;
}

/** Mistakes in the model's plan itself; their text is for the trace, not the user. */
const PLAN_MISTAKES = new Set([
  "INVALID_PLAN",
  "INVALID_INPUT",
  "UNKNOWN_REF",
  "UNKNOWN_TOOL",
  "BAD_DEPENDENCY",
  "DUPLICATE_STEP",
]);
const PLAN_MISTAKE_TEXT =
  "I couldn't put together a plan I can check, so nothing was changed. Try asking again, perhaps one step at a time.";

export function refusalMessage(plan: ValidatedPlan, decision: PlanDecision): string {
  const reasons = decision.triggered.filter((t) => t.decision === "deny").map((t) => t.reason);
  const userIssues = plan.issues.filter((i) => !i.askUser);
  const issues = userIssues.filter((i) => !PLAN_MISTAKES.has(i.code)).map((i) => i.message);
  if (reasons.length === 0 && issues.length === 0 && userIssues.length > 0) return PLAN_MISTAKE_TEXT;
  const why = [...new Set([...reasons, ...issues])];
  return `I can't do that: ${why.length > 0 ? why.join(" ") : "it isn't allowed in the current mode."}`;
}

/** Assets kept in the media bin even though the timeline changes were undone. */
function keptLine(result: ExecutionResult): string {
  return result.keptAssets.length > 0
    ? `Kept in the media bin: ${result.keptAssets.map((a) => a.name).join(", ")}.`
    : "";
}

/** Step descriptions as one list in a sentence (each without its own full stop). */
export function listOfSteps(items: readonly string[]): string {
  return items.map((s) => s.replace(/[.\s]+$/, "")).join("; ");
}

/** Studio actions an unfinished plan could not take back: they are still done. */
function studioKeptLine(result: ExecutionResult): string {
  return result.studioKept?.length
    ? `Still done on Kalantra Studio (it could not be taken back): ${listOfSteps(result.studioKept)}.`
    : "";
}

/** Leads the reply of a turn whose first plan failed and was re-planned. */
export function firstAttemptMessage(result: ExecutionResult): string {
  const failed = result.steps.find((s) => s.status === "failed");
  return [
    `My first plan didn't work: ${failureClause(failed?.description, result.error)}. I undid it and made a new plan.`,
    keptLine(result),
  ]
    .filter(Boolean)
    .join(" ");
}

export function executionMessage(result: ExecutionResult): string {
  const done = result.steps.filter((s) => s.status === "succeeded").map((s) => s.description);
  const failed = result.steps.find((s) => s.status === "failed");
  // Something stays changed: generated media in the bin, or a Studio action that could not be taken back.
  const kept = result.keptAssets.length > 0 || (result.studioKept?.length ?? 0) > 0;
  const notUndoable = result.notUndoable?.length
    ? `\nUndo cannot take back: ${listOfSteps(result.notUndoable)}.`
    : "";
  switch (result.status) {
    case "committed":
      if (result.kind === "undo") {
        const what = done[0]?.replace(/^Undo\s+/, "") ?? "your last change.";
        return result.unverified
          ? `Undone: ${what}\nI have no record of how the timeline looked before that change, so I couldn't check the result.`
          : `Undone: ${what}`;
      }
      return (
        (done.length === 1
          ? `Done: ${done[0]}`
          : `Done, as one change you can undo together:\n${bullets(done)}`) + notUndoable
      );
    case "rolled_back":
      return [
        `I couldn't finish${kept ? "" : ", so nothing was changed"}: ${failureClause(failed?.description, result.error)}.`,
        done.length > 0
          ? `${kept ? "Timeline changes were undone. " : ""}These steps had worked${kept ? "" : " and were reverted"}:\n${bullets(done)}`
          : "",
        keptLine(result),
        studioKeptLine(result),
      ]
        .filter(Boolean)
        .join("\n");
    case "cancelled":
      return kept
        ? [`Stopped. Timeline changes were undone.`, keptLine(result), studioKeptLine(result)]
            .filter(Boolean)
            .join(" ")
        : "Stopped. Nothing was changed.";
    case "needs_approval":
      return [
        "Part of this turned out to need your OK, so the timeline was not changed yet.",
        keptLine(result),
        studioKeptLine(result),
      ]
        .filter(Boolean)
        .join(" ");
    case "rejected":
      return `I didn't make any changes: ${failureClause(undefined, result.error)}.`;
  }
}
