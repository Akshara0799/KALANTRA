/**
 * Kalantra Studio actions the app runs (StudioCall `method: "APP"`): they move files, which only
 * the app can do (crates/ui-egui/src/panels/kalantra/studio_actions.rs). The command answers at
 * once with a ticket; the action is then followed with `studio.actionStatus` until it is done or
 * has failed.
 */
export type Execute = (command: string, params?: Record<string, unknown>) => Promise<unknown>;

export interface AppActionOptions {
  /** Time between status checks. */
  pollMs?: number;
  /** How long an action may take (large uploads take a while). */
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** The app commands a studio tool may run this way: nothing else goes through. */
export const APP_ACTIONS = [
  "studio.saveRevision",
  "studio.sendClip",
  "studio.sendReviewCopy",
  "studio.addToBin",
  "studio.setEditing",
] as const;

export async function runAppAction(
  execute: Execute,
  action: string,
  params: unknown,
  options: AppActionOptions = {},
): Promise<unknown> {
  if (!(APP_ACTIONS as readonly string[]).includes(action)) {
    throw new Error(`${action} is not a Kalantra Studio action of the app.`);
  }
  const pollMs = options.pollMs ?? 1000;
  const timeoutMs = options.timeoutMs ?? 30 * 60_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const started = (await execute(action, (params ?? {}) as Record<string, unknown>)) as { tag?: unknown };
  const tag = typeof started?.tag === "string" ? started.tag : undefined;
  if (!tag) throw new Error(`The app did not start ${action}.`);
  const deadline = now() + timeoutMs;
  for (;;) {
    const status = (await execute("studio.actionStatus", { tag })) as {
      state?: string;
      result?: unknown;
      message?: string;
    };
    if (status?.state === "done") return status.result ?? {};
    if (status?.state === "failed") throw new Error(status.message ?? `${action} failed.`);
    if (now() >= deadline) {
      throw new Error(
        `${action} is still running after ${Math.round(timeoutMs / 60_000)} minutes; the app keeps going and its page shows when it ends.`,
      );
    }
    await sleep(pollMs);
  }
}
