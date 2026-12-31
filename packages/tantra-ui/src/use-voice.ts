/**
 * useVoice: subscribes a component to a VoiceController (ADR 0011). Returns
 * undefined when the panel has no voice. VoiceController.getState() returns the
 * same object until something changes, as useSyncExternalStore needs.
 */
import { useSyncExternalStore } from "react";
import type { VoiceController, VoiceState } from "@kalantra/tantra-voice";

const noop = () => () => undefined;
const none = () => undefined;

export function useVoice(voice: VoiceController | undefined): VoiceState | undefined {
  return useSyncExternalStore(
    voice ? (onChange) => voice.subscribe(onChange) : noop,
    voice ? () => voice.getState() : none,
    voice ? () => voice.getState() : none,
  );
}
