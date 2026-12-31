/**
 * useTantra: subscribes a React component to a TantraSession.
 *
 * useSyncExternalStore needs getSnapshot to return the same object until the
 * state changes; TantraSession.getState() builds a new object each call, so the
 * store below caches the latest state and only replaces it on change events.
 */
import { useMemo, useSyncExternalStore } from "react";
import type { AutonomyMode } from "@kalantra/tantra-contracts";
import type { SessionState, TantraSession, TurnRecord } from "@kalantra/tantra-core";

interface Store {
  subscribe: (onChange: () => void) => () => void;
  getSnapshot: () => SessionState;
}

function createStore(session: TantraSession): Store {
  let current = session.getState();
  return {
    subscribe(onChange) {
      return session.subscribe((state) => {
        current = state;
        onChange();
      });
    },
    getSnapshot: () => current,
  };
}

export interface TantraControls {
  state: SessionState;
  busy: boolean;
  send: (text: string) => Promise<TurnRecord>;
  approve: () => Promise<TurnRecord>;
  reject: () => Promise<TurnRecord>;
  cancel: () => void;
  setMode: (mode: AutonomyMode) => void;
}

export function useTantra(session: TantraSession): TantraControls {
  const store = useMemo(() => createStore(session), [session]);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return useMemo(
    () => ({
      state,
      busy: state.status === "thinking" || state.status === "executing",
      send: (text: string) => session.send(text),
      approve: () => session.approve(),
      reject: () => session.reject(),
      cancel: () => session.cancel(),
      setMode: (mode: AutonomyMode) => session.setMode(mode),
    }),
    [session, state],
  );
}
