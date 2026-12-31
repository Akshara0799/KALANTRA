import type { VoiceController, VoiceState } from "@kalantra/tantra-voice";
import { SlidersIcon } from "./icons";

/** Voice settings: speak replies, hands-free, interrupt by voice, voice, speed and pause length. */
export function VoiceSettingsMenu(props: { voice: VoiceController; state: VoiceState }) {
  const { voice, state } = props;
  const s = state.settings;
  const engines = `Listening: ${state.inputEngine === "gateway" ? "gateway speech-to-text" : "browser"} · Voice: ${state.outputEngine === "gateway" ? "gateway voice" : "browser"}`;
  return (
    <details className="relative text-xs">
      <summary
        title="Voice settings"
        className="flex h-7 w-7 cursor-pointer list-none items-center justify-center rounded-md text-[var(--tantra-muted)] select-none hover:bg-[var(--tantra-surface-2)] hover:text-[var(--tantra-text)] [&::-webkit-details-marker]:hidden"
      >
        <SlidersIcon />
        <span className="sr-only">Voice settings</span>
      </summary>
      <div className="absolute right-0 z-20 mt-1 w-64 space-y-2 rounded-xl border border-[var(--tantra-border)] bg-[var(--tantra-surface-2)] p-3 shadow-lg shadow-black/40">
        <p className="text-[var(--tantra-muted)]">{engines}</p>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={s.speakReplies}
            onChange={(e) => voice.setSettings({ speakReplies: e.target.checked })}
          />
          Speak replies
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={s.handsFree}
            onChange={(e) => voice.setSettings({ handsFree: e.target.checked })}
          />
          Hands-free (listen again after each reply)
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={s.bargeIn}
            onChange={(e) => voice.setSettings({ bargeIn: e.target.checked })}
          />
          Interrupt by voice (use headphones)
        </label>
        {state.voices.length > 0 && (
          <label className="flex flex-col gap-1">
            Voice
            <select
              value={s.voiceId ?? ""}
              onChange={(e) => voice.setSettings({ voiceId: e.target.value || undefined })}
              className="rounded bg-[var(--tantra-surface)] px-2 py-1"
            >
              <option value="">Default</option>
              {state.voices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                  {v.language ? ` (${v.language})` : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1">
          Speed {s.rate.toFixed(1)}×
          <input
            type="range"
            min={0.7}
            max={1.2}
            step={0.1}
            value={s.rate}
            onChange={(e) => voice.setSettings({ rate: Number(e.target.value) })}
          />
        </label>
        <label className="flex flex-col gap-1">
          Pause before sending {(s.pauseMs / 1000).toFixed(1)} s
          <input
            type="range"
            min={600}
            max={3000}
            step={100}
            value={s.pauseMs}
            onChange={(e) => voice.setSettings({ pauseMs: Number(e.target.value) })}
          />
        </label>
      </div>
    </details>
  );
}
