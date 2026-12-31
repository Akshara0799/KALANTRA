/**
 * The spoken version of a turn (ADR 0011): one or two short sentences for the
 * voice, built in code from the same structured result as the on-screen reply
 * (ADR 0009), so it costs no model call and can never claim more than the reply.
 * The chat keeps the full reply; the voice reads this.
 */
import type { ExecutionResult } from "../execution/executor";
import type { PlanDecision } from "../policy/permission-engine";
import type { ValidatedPlan } from "../validation/plan-validator";
import { approvalReasons } from "./reporter";

export interface SpokenTurn {
  outcome: string;
  reply: string;
  plan?: ValidatedPlan;
  decision?: PlanDecision;
  execution?: ExecutionResult;
  firstAttempt?: ExecutionResult;
  clarification?: { question: string };
}

/** Copilot's routine reason; not worth saying aloud every time. */
const ROUTINE_REASON = "Copilot mode asks before changing the project.";

/** The first `count` sentences of a text, on one line. */
export function firstSentences(text: string, count: number): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+/)
    .slice(0, count)
    .join(" ");
}

const sentence = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/** A plan's steps in one breath: one or two in full, more as a count and the first. */
function stepsLine(plan: ValidatedPlan | undefined): string {
  const steps = (plan?.steps ?? []).map((s) => s.preview.replace(/[.\s]+$/, ""));
  if (steps.length === 0) return "";
  if (steps.length === 1) return steps[0]!;
  if (steps.length === 2) return `${steps[0]}, then ${steps[1]}`;
  return `${steps.length} steps, starting with ${steps[0]}`;
}

export function spokenReply(turn: SpokenTurn): string {
  const retried = turn.firstAttempt ? "My first try didn't work, so I undid it and tried again. " : "";
  const said = (text: string) => `${retried}${text}`.trim();
  const execution = turn.execution;

  switch (turn.outcome) {
    case "await_approval": {
      if (execution?.status === "needs_approval") {
        return said("Part of this needs your OK before I change the timeline. Say apply or cancel.");
      }
      const steps = stepsLine(turn.plan);
      const reason = turn.decision
        ? approvalReasons(turn.decision).find((r) => r !== ROUTINE_REASON)
        : undefined;
      return said(
        [
          steps ? `Here's the plan: ${sentence(steps)}` : "I have a plan.",
          reason ? sentence(reason) : "",
          "Say apply or cancel.",
        ]
          .filter(Boolean)
          .join(" "),
      );
    }
    case "suggest": {
      const steps = stepsLine(turn.plan);
      return said(
        `In Assistant mode I only suggest${steps ? `: ${sentence(steps)}` : "."} Switch to Copilot or Autopilot to apply it.`,
      );
    }
    case "execute": {
      if (execution?.status === "committed") {
        if (execution.kind === "undo")
          return said(execution.unverified ? "Undone, but I couldn't check the result." : "Undone.");
        const done = execution.steps.filter((s) => s.status === "succeeded").map((s) => s.description);
        if (done.length === 1) return said(`Done: ${sentence(done[0]!)}`);
        if (done.length > 1) return said(`Done: ${done.length} changes, as one step you can undo.`);
      }
      return said(firstSentences(turn.reply, 2));
    }
    case "clarify":
      return said(
        turn.clarification?.question
          ? firstSentences(turn.clarification.question, 2)
          : firstSentences(turn.reply, 2),
      );
    case "partial":
      return said(
        "I couldn't finish, so the timeline changes were undone. What I generated is in the media bin.",
      );
    case "cancelled":
      return said(
        execution && execution.keptAssets.length > 0
          ? "Stopped. Timeline changes were undone; what I generated is in the media bin."
          : "Stopped. Nothing was changed.",
      );
    case "failed":
      if (execution?.status === "rolled_back")
        return said("I couldn't finish, so nothing was changed. The details are on screen.");
      return said(firstSentences(turn.reply.replace(/^My first plan didn't work:[^\n]*\n/, ""), 1));
    default:
      // answer, refuse, declined: the reply's opening, without a re-plan preamble the prefix already covers.
      return said(firstSentences(turn.reply.replace(/^My first plan didn't work:[^\n]*\n/, ""), 2));
  }
}
