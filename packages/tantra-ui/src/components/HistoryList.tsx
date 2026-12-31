import { useEffect, useState } from "react";
import type { HistoryEntry, TantraSession } from "@kalantra/tantra-core";

const STATUS: Record<HistoryEntry["status"], { label: string; color: string }> = {
  applied: { label: "Applied", color: "text-[var(--tantra-success)]" },
  undone: { label: "Undone", color: "text-[var(--tantra-muted)]" },
  not_applied: { label: "Not applied", color: "text-[var(--tantra-warning)]" },
};

const time = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/**
 * Tantra's changes to this project, newest first (the history panel). Read from
 * the action ledger, so it survives a reload with the conversation. Only the
 * newest applied change can be undone from here, because the editor undoes its
 * latest change first; the Undo button sends "Undo that." like the chat would,
 * so the mode's rules (Copilot asks first) still apply.
 */
export function HistoryList(props: {
  session: TantraSession;
  /** Changes when the list should reload (e.g. the message count). */
  refreshKey: unknown;
  busy: boolean;
  /** A plan is waiting for the user's OK: answer it before undoing (a second click made a second plan). */
  waiting?: boolean;
  onUndo: () => void;
  /** Id of the list, for the History button's aria-controls. */
  id?: string;
}) {
  const [entries, setEntries] = useState<HistoryEntry[] | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void props.session.changeHistory().then((list) => alive && setEntries(list));
    return () => {
      alive = false;
    };
  }, [props.session, props.refreshKey]);

  return (
    <section
      id={props.id}
      aria-label="Tantra's changes"
      aria-busy={entries === undefined}
      className="mx-2 mt-2 flex-none rounded-xl border border-[var(--tantra-border)] bg-[var(--tantra-surface-2)] p-2 text-xs"
    >
      {entries === undefined ? (
        <p className="text-[var(--tantra-muted)]">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="text-[var(--tantra-muted)]">Tantra hasn't changed this project yet.</p>
      ) : (
        <ol className="max-h-64 space-y-2 overflow-y-auto">
          {entries.map((e) => (
            <li key={e.id} className="rounded-lg bg-[var(--tantra-surface)] p-2">
              <div className="flex items-center gap-2">
                <span className="flex-1 font-medium">{e.goal || e.steps[0]?.description}</span>
                <span className={STATUS[e.status].color}>{STATUS[e.status].label}</span>
                <span className="text-[var(--tantra-muted)]">{time(e.at)}</span>
              </div>
              {e.steps.length > 0 && (
                <details className="mt-1">
                  <summary className="cursor-pointer text-[var(--tantra-muted)]">
                    {e.steps.length === 1 ? "1 step" : `${e.steps.length} steps`}
                  </summary>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {e.steps.map((s, i) => (
                      <li key={i}>{s.description}</li>
                    ))}
                  </ul>
                </details>
              )}
              {e.canUndo && (
                <>
                  <button
                    type="button"
                    disabled={props.busy || props.waiting}
                    onClick={props.onUndo}
                    aria-label={`Undo: ${e.goal || e.steps[0]?.description || "the latest change"}`}
                    className="mt-1 rounded border border-[var(--tantra-border)] px-2 py-0.5 disabled:opacity-50"
                  >
                    Undo
                  </button>
                  {props.waiting && (
                    <p className="mt-1 text-[var(--tantra-muted)]">Answer the plan waiting below first.</p>
                  )}
                </>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
