import { useEffect, useRef } from "react";
import type { ChatMessage, SessionState } from "@kalantra/tantra-core";
import { SparkIcon } from "./icons";
import { PlanCard } from "./PlanCard";

const KIND_STYLE: Record<ChatMessage["kind"], string> = {
  text: "",
  plan: "",
  suggestion: "",
  clarification: "border-l-2 border-[var(--tantra-accent)] pl-2",
  result: "border-l-2 border-[var(--tantra-success)] pl-2",
  error: "border-l-2 border-[var(--tantra-danger)] pl-2",
};

/**
 * Light formatting for model text: **bold** is shown bold, `code` as plain text.
 * Built from React elements only, never HTML, so text from the model or the
 * project cannot inject markup.
 */
function Inline({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);
  return (
    <>
      {parts.map((part, i) =>
        part.length > 4 && part.startsWith("**") && part.endsWith("**") ? (
          <strong key={i}>{part.slice(2, -2)}</strong>
        ) : part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
          <span key={i}>{part.slice(1, -1)}</span>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** Text with plain line breaks and "- " or "* " bullets; no HTML is ever rendered from messages. */
function MessageText({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((line, i) => {
        const bullet = /^\s*[-*] (.*)$/.exec(line);
        return bullet ? (
          <div key={i} className="pl-3 before:mr-1.5 before:content-['•']">
            <Inline text={bullet[1]!} />
          </div>
        ) : (
          <div key={i}>{line ? <Inline text={line} /> : " "}</div>
        );
      })}
    </>
  );
}

export function MessageList(props: {
  state: SessionState;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
  onHighlight?: (clipIds: string[]) => void;
}) {
  const { state } = props;
  const end = useRef<HTMLDivElement>(null);
  const empty = state.messages.length === 0;
  // Block body on purpose: current browsers return a Promise from scrollIntoView, and an
  // effect must return nothing or a cleanup function (returning the Promise crashes React).
  useEffect(() => {
    void end.current?.scrollIntoView?.({ block: "end" });
  }, [state.messages.length]);

  return (
    <div
      role="log"
      aria-live="polite"
      aria-label="Conversation with Tantra"
      // While a reply streams in, screen readers wait and read it once (not every word).
      aria-busy={state.status === "thinking"}
      // Positioned, so the screen-reader-only labels inside are placed against the list, not the page.
      className={`relative min-h-0 flex-1 overflow-y-auto p-3 ${empty ? "flex flex-col items-center justify-center" : "space-y-4"}`}
    >
      {empty && (
        <div className="flex max-w-xs flex-col items-center gap-3 text-center">
          <span className="text-[var(--tantra-accent)]">
            <SparkIcon />
          </span>
          <p className="text-sm text-[var(--tantra-muted)]">
            Ask Tantra to edit, generate media, or explain something about your project.
          </p>
          <p className="text-xs text-[var(--tantra-muted)]">
            For example: “Trim 2 seconds off the end of the selected clip”.
          </p>
        </div>
      )}
      {state.messages.map((m) => {
        const isPending = m.plan && state.pending?.planId === m.plan.planId;
        return (
          <div key={m.id} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
            <div
              className={`text-sm text-[var(--tantra-text)] ${
                m.role === "user"
                  ? "w-full rounded-lg border border-[var(--tantra-border)] bg-[var(--tantra-surface)] px-3 py-2"
                  : `w-full leading-relaxed ${KIND_STYLE[m.kind]}`
              }`}
              data-kind={m.kind}
            >
              <span className="sr-only">{m.role === "user" ? "You: " : "Tantra: "}</span>
              {m.plan && m.kind !== "result" ? (
                <>
                  {/* The steps are in the card; every other line (notes, reasons, how to reply) stays. */}
                  <MessageText text={withoutStepLines(m.text)} />
                  <PlanCard
                    plan={m.plan}
                    variant={m.kind === "suggestion" ? "suggestion" : isPending ? "approval" : "history"}
                    onApprove={props.onApprove}
                    onReject={props.onReject}
                    disabled={props.busy}
                    projectChanged={!!(isPending && state.pending?.projectChanged)}
                  />
                </>
              ) : (
                <MessageText text={m.text} />
              )}
              {m.candidates && m.candidates.length > 0 && props.onHighlight && (
                <button
                  type="button"
                  onClick={() => props.onHighlight?.(m.candidates!)}
                  className="mt-2 text-xs text-[var(--tantra-accent)] underline"
                >
                  Show the options in the timeline
                </button>
              )}
            </div>
          </div>
        );
      })}
      <div ref={end} />
    </div>
  );
}

/** A plan message without its "- step" lines, which the plan card shows (audit UI-01). */
export function withoutStepLines(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.startsWith("- "))
    .join("\n");
}
