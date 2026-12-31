import { useId } from "react";
import type { PlanView } from "@kalantra/tantra-core";

/**
 * A plan waiting for the user (Copilot, or a safeguard in Autopilot), or a
 * suggestion (Assistant). Shows every step and why approval is needed.
 */
export function PlanCard(props: {
  plan: PlanView;
  variant: "approval" | "suggestion" | "history";
  onApprove?: () => void;
  onReject?: () => void;
  disabled?: boolean;
  /** The user edited the project after the plan was made (audit INT-02). */
  projectChanged?: boolean;
}) {
  const { plan, variant } = props;
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      aria-roledescription={variant === "suggestion" ? "suggested plan" : "plan"}
      className="mt-2 rounded-[var(--tantra-radius)] border border-[var(--tantra-border)] bg-[var(--tantra-surface-2)] p-3"
    >
      <h3 id={titleId} className="text-sm font-semibold text-[var(--tantra-text)]">
        {plan.goal}
      </h3>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-[var(--tantra-text)]">
        {plan.steps.map((step) => (
          <li key={step.id}>{step.description}</li>
        ))}
      </ol>
      {variant === "approval" && props.projectChanged && (
        <p className="mt-2 text-xs text-[var(--tantra-warning)]">
          You changed the project after this plan was made. Apply checks it again first.
        </p>
      )}
      {variant === "approval" && plan.reasons.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-[var(--tantra-warning)]">
          {plan.reasons.map((reason, i) => (
            <li key={i}>Needs your OK: {reason}</li>
          ))}
        </ul>
      )}
      {variant === "approval" && (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={props.onApprove}
            disabled={props.disabled}
            className="rounded-[var(--tantra-radius)] bg-[var(--tantra-accent)] px-3 py-1.5 text-sm font-medium text-[var(--tantra-accent-text)] disabled:opacity-50"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={props.onReject}
            disabled={props.disabled}
            className="rounded-[var(--tantra-radius)] border border-[var(--tantra-border)] px-3 py-1.5 text-sm text-[var(--tantra-text)] disabled:opacity-50"
          >
            Don&apos;t apply
          </button>
        </div>
      )}
    </section>
  );
}
