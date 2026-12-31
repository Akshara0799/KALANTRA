import { useEffect, useId, useRef, useState } from "react";
import type { TantraSession } from "@kalantra/tantra-core";
import type { VoiceController } from "@kalantra/tantra-voice";
import { useTantra } from "../use-tantra";
import { useVoice } from "../use-voice";
import { Composer } from "./Composer";
import { ExecutionProgress } from "./ExecutionProgress";
import { HistoryList } from "./HistoryList";
import { ClockIcon } from "./icons";
import { MessageList } from "./MessageList";
import { MicButton } from "./MicButton";
import { ModeSwitch } from "./ModeSwitch";
import { VoiceCaption } from "./VoiceCaption";
import { VoiceSettingsMenu } from "./VoiceSettingsMenu";

const STATUS_LABEL = {
  idle: "Ready",
  thinking: "Thinking…",
  awaiting_approval: "Waiting for your OK",
  executing: "Applying changes…",
} as const;

/**
 * The Tantra chat panel. The editor mounts it in a dock slot (Person 1) and
 * passes the session plus an optional callback to highlight clips.
 */
export function TantraPanel(props: {
  session: TantraSession;
  /** Highlights clips in the editor, e.g. clarification candidates. */
  onHighlightClips?: (clipIds: string[]) => void;
  /** Voice in and out (ADR 0011): adds the mic, a live caption and voice settings. */
  voice?: VoiceController;
  className?: string;
}) {
  const t = useTantra(props.session);
  const voice = props.voice;
  const voiceState = useVoice(voice);
  const panel = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const historyId = useId();

  // Space toggles the mic and Escape stops listening and talking, unless the user is typing.
  useEffect(() => {
    if (!voice) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      // Only keys meant for the panel: inside it, or with nothing focused. Space on the
      // editor's timeline (play/pause) stays the editor's.
      const nothingFocused = !target || target === document.body || target === document.documentElement;
      if (!nothingFocused && !panel.current?.contains(target)) return;
      if (target?.closest("input, textarea, select, button, summary, [contenteditable='true']")) return;
      if (e.code === "Space") {
        e.preventDefault();
        voice.toggleMic();
      } else if (e.key === "Escape") voice.stopAll();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [voice]);
  const { state, busy } = t;
  const [showHistory, setShowHistory] = useState(false);
  const run = (p: Promise<unknown>) => void p.catch(() => undefined);
  // Apply, Don't apply and Undo disappear once used: keep keyboard focus in the panel.
  const thenFocusInput = (p: Promise<unknown>) => {
    input.current?.focus();
    run(p);
  };

  return (
    <aside
      ref={panel}
      aria-label="Tantra"
      className={`flex h-full flex-col bg-[var(--tantra-bg)] font-[family-name:var(--tantra-font)] text-[var(--tantra-text)] ${props.className ?? ""}`}
    >
      {/* A slim bar, as in a chat side panel: the name and what Tantra is doing; icon buttons. */}
      <header className="flex h-10 flex-none items-center justify-between gap-2 border-b border-[var(--tantra-border)] px-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="text-sm font-semibold">Tantra</h2>
          <span role="status" className="truncate text-xs text-[var(--tantra-muted)]">
            {STATUS_LABEL[state.status]}
          </span>
        </div>
        <div className="flex items-center gap-0.5">
          {voice && voiceState && <VoiceSettingsMenu voice={voice} state={voiceState} />}
          <button
            type="button"
            aria-label="History"
            title="History of Tantra's changes"
            aria-expanded={showHistory}
            aria-controls={historyId}
            onClick={() => setShowHistory((v) => !v)}
            className={`flex h-7 w-7 items-center justify-center rounded-md hover:bg-[var(--tantra-surface-2)] hover:text-[var(--tantra-text)] ${
              showHistory
                ? "bg-[var(--tantra-surface-2)] text-[var(--tantra-text)]"
                : "text-[var(--tantra-muted)]"
            }`}
          >
            <ClockIcon />
          </button>
        </div>
      </header>
      {showHistory && (
        <HistoryList
          id={historyId}
          session={props.session}
          refreshKey={`${state.messages.length}:${state.status}`}
          busy={busy}
          waiting={state.status === "awaiting_approval"}
          onUndo={() => thenFocusInput(t.send("Undo that."))}
        />
      )}
      <MessageList
        state={state}
        busy={busy}
        onApprove={() => thenFocusInput(t.approve())}
        onReject={() => thenFocusInput(t.reject())}
        {...(props.onHighlightClips ? { onHighlight: props.onHighlightClips } : {})}
      />
      {state.status === "executing" && state.progress && (
        <ExecutionProgress progress={state.progress} onCancel={t.cancel} />
      )}
      {voiceState && <VoiceCaption state={voiceState} />}
      <Composer
        busy={busy}
        leading={<ModeSwitch mode={state.mode} disabled={busy} onChange={t.setMode} />}
        onSend={(text) => run(t.send(text))}
        onCancel={t.cancel}
        inputRef={input}
        {...(voice && voiceState ? { accessory: <MicButton voice={voice} state={voiceState} /> } : {})}
      />
    </aside>
  );
}
