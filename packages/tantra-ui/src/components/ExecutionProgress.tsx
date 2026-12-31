import type { ProgressEvent } from "@kalantra/tantra-core";

const ICON: Record<ProgressEvent["state"], string> = { running: "…", succeeded: "✓", failed: "✕" };
const SPOKEN: Record<ProgressEvent["state"], string> = {
  running: "running",
  succeeded: "done",
  failed: "failed",
};
const COLOR: Record<ProgressEvent["state"], string> = {
  running: "text-[var(--tantra-muted)]",
  succeeded: "text-[var(--tantra-success)]",
  failed: "text-[var(--tantra-danger)]",
};

/** Live step list while a plan runs, with a Stop button. */
export function ExecutionProgress(props: { progress: readonly ProgressEvent[]; onCancel: () => void }) {
  return (
    <section
      aria-label="Progress of the running plan"
      className="border-t border-[var(--tantra-border)] px-3 py-2"
    >
      <ul className="space-y-1 text-xs">
        {props.progress.map((p) => (
          <li key={p.stepId} className={`flex gap-2 ${COLOR[p.state]}`}>
            <span aria-hidden="true">{ICON[p.state]}</span>
            <span className="flex-1">
              {p.description}
              <span className="sr-only">, {SPOKEN[p.state]}</span>
            </span>
            {p.progress !== undefined && p.state === "running" && (
              <span>{Math.round(p.progress * 100)}%</span>
            )}
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={props.onCancel}
        aria-label="Stop the running plan"
        className="mt-2 text-xs text-[var(--tantra-danger)] underline"
      >
        Stop
      </button>
    </section>
  );
}
