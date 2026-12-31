/**
 * How the adapter reaches the engine. In the web app this is `window.kalantra`
 * (craft-web-api: `execute(command, params)` resolves with the command's result
 * and rejects with an `Error`; calls not answered in 30 s reject). On the
 * desktop the same calls go over the control channel or MCP (later).
 */
export interface KalantraTransport {
  execute(command: string, params?: Record<string, unknown>): Promise<unknown>;
  /**
   * Calls `listener` when the editor says the project changed (engine change E2:
   * the page's `kalantra:changed` event). Without it the adapter polls.
   */
  onChanged?(listener: () => void): () => void;
}

interface PageApi {
  execute(command: string, params?: unknown): Promise<unknown>;
}

/**
 * The page transport. Resolves `window.kalantra` on each call, so the adapter
 * can be created before the wasm app has started.
 */
export function pageTransport(
  target: { kalantra?: PageApi } & Partial<
    Pick<EventTarget, "addEventListener" | "removeEventListener">
  > = globalThis as {
    kalantra?: PageApi;
  },
): KalantraTransport {
  const events = target.addEventListener && target.removeEventListener ? target : undefined;
  return {
    async execute(command, params = {}) {
      const api = target.kalantra;
      if (!api) throw new Error("Kalantra is not running yet: window.kalantra is missing");
      return api.execute(command, params);
    },
    ...(events
      ? {
          onChanged(listener: () => void) {
            const handler = () => listener();
            events.addEventListener!("kalantra:changed", handler);
            return () => events.removeEventListener!("kalantra:changed", handler);
          },
        }
      : {}),
  };
}
