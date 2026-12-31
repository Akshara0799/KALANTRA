import type { VoiceState } from "@kalantra/tantra-voice";

const PHASE_TEXT: Partial<Record<VoiceState["phase"], string>> = {
  listening: "Listening…",
  transcribing: "Transcribing…",
  speaking: "Speaking (press the mic or space to interrupt)",
};

/** Live caption of what is heard, and any voice problem. Hidden when there is nothing to show. */
export function VoiceCaption(props: { state: VoiceState }) {
  const { state } = props;
  const status = PHASE_TEXT[state.phase];
  const caption = state.phase === "listening" || state.phase === "transcribing" ? state.caption : "";
  if (!status && !state.notice && !caption) return null;
  return (
    <div aria-live="polite" className="space-y-1 border-t border-[var(--tantra-border)] px-3 py-2 text-xs">
      {(status || caption) && (
        <p className="text-[var(--tantra-muted)]">
          {status}
          {caption && <span className="ml-1 text-[var(--tantra-text)]">{caption}</span>}
        </p>
      )}
      {state.notice && <p className="text-[var(--tantra-warning)]">{state.notice}</p>}
    </div>
  );
}
