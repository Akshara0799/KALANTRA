import type { VoiceController, VoiceState } from "@kalantra/tantra-voice";
import { StopIcon } from "./icons";
import { MicIcon } from "./mic-icon";

const LABEL: Record<VoiceState["phase"], string> = {
  idle: "Speak to Tantra",
  listening: "Stop listening and send",
  transcribing: "Transcribing…",
  thinking: "Speak to Tantra",
  speaking: "Interrupt Tantra and speak",
};

/** The mic: press to talk, press again (or pause) to send; pressing while Tantra talks interrupts it. */
export function MicButton(props: { voice: VoiceController; state: VoiceState }) {
  const { state } = props;
  const listening = state.phase === "listening";
  return (
    <button
      type="button"
      aria-label={LABEL[state.phase]}
      title={state.inputSupported ? `${LABEL[state.phase]} (space bar)` : "This browser cannot record speech"}
      aria-pressed={listening}
      disabled={!state.inputSupported || state.phase === "transcribing"}
      onClick={() => props.voice.toggleMic()}
      data-phase={state.phase}
      style={{
        boxShadow: listening ? `0 0 0 ${2 + Math.round(state.level * 6)}px var(--tantra-accent)` : undefined,
      }}
      className={`flex h-7 w-7 items-center justify-center rounded-lg text-sm transition-shadow disabled:opacity-40 ${
        listening
          ? "bg-[var(--tantra-danger)] text-white"
          : "text-[var(--tantra-muted)] hover:bg-[var(--tantra-surface-2)] hover:text-[var(--tantra-text)]"
      }`}
    >
      {listening ? <StopIcon /> : state.phase === "transcribing" ? "…" : <MicIcon />}
    </button>
  );
}
