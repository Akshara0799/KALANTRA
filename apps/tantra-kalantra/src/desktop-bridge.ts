/**
 * The desktop editor hosts Tantra's panel in a web view (ADR 0012). There is no
 * `window.kalantra` there: the page reaches the editor through the web view's
 * message channel instead. This bridge installs the same API the web app has,
 * so the panel, the adapter and the tests run unchanged on both.
 *
 * Protocol (the desktop host implements the other half):
 * - page -> host: `ipc.postMessage(JSON.stringify({ id, command, params }))`;
 * - host -> page: runs `window.__kalantraDesktop.reply(id, ok, value)` once the
 *   engine answered (`value` is the result, or the error message when `ok` is false);
 * - host -> page: dispatches `kalantra:changed` on window when the project changed,
 *   as the web app does (E2).
 * - `importFiles(files)`: each file's bytes go to the host as the command
 *   `tantra.importFile {name, data (base64)}`; the host writes the file into the
 *   app's data folder and imports it with `file.import`, returning its result.
 * - page -> host: `{ host: "focusEditor" | "hidePanel" }` for the keys in
 *   `hostKeyAction`; host -> page: `window.__kalantraDesktop.focusPanel()` after the
 *   editor gave the web view the keyboard.
 * - Kalantra Studio sign-in (`installDesktopStudio`): before the page loads, the host sets
 *   `window.__kalantraStudio = { url, session }`; page -> host:
 *   `{ host: "studioSession", session }` when the panel signs in, refreshes or signs out;
 *   host -> page: `window.__kalantraDesktop.studioSession(session)` when the editor did.
 * - The Generative page's jobs on Kalantra Studio (`installSnapshotSender`): host -> page
 *   `window.__kalantraDesktop.sendSnapshot(projectId, ticket)`; the page sends the project
 *   snapshot (the media engine reads the project from it) and answers
 *   `{ host: "snapshot", ticket, ok, error? }`.
 * Calls the host does not answer within `timeoutMs` reject, as the web API does
 * after 30 s.
 */

/** The host command that imports one file sent from the panel (generated media, test media). */
export const IMPORT_COMMAND = "tantra.importFile";

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** `window.kalantra.importFiles` over the bridge: one host call per file. */
export function importFilesOver(execute: DesktopBridge["execute"]) {
  return async (files: File[]): Promise<{ items: unknown[]; errors: unknown[]; paths: unknown[] }> => {
    const out = { items: [] as unknown[], errors: [] as unknown[], paths: [] as unknown[] };
    for (const file of files) {
      try {
        const data = base64(new Uint8Array(await file.arrayBuffer()));
        const r = (await execute(IMPORT_COMMAND, { name: file.name, data })) as {
          items?: unknown[];
          errors?: unknown[];
          path?: string;
        } | null;
        out.items.push(...(r?.items ?? []));
        out.errors.push(...(r?.errors ?? []));
        if (r?.path) out.paths.push(r.path);
      } catch (error) {
        out.errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    return out;
  };
}

export interface DesktopChannel {
  postMessage(message: string): void;
}

export interface DesktopBridge {
  execute(command: string, params?: unknown): Promise<unknown>;
  /** Called by the desktop host with the engine's answer. */
  reply(id: number, ok: boolean, value: unknown): void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createDesktopBridge(channel: DesktopChannel, timeoutMs = 30_000): DesktopBridge {
  const pending = new Map<number, Pending>();
  let nextId = 1;
  return {
    execute(command, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Kalantra did not answer ${command} within ${timeoutMs / 1000} s`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          channel.postMessage(JSON.stringify({ id, command, params }));
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    reply(id, ok, value) {
      const call = pending.get(id);
      if (!call) return; // answered after its timeout: dropped
      pending.delete(id);
      clearTimeout(call.timer);
      if (ok) call.resolve(value);
      else call.reject(new Error(typeof value === "string" ? value : JSON.stringify(value)));
    },
  };
}

/**
 * Keyboard between the editor and the panel (AGENTS.md rule 21: no keyboard trap).
 * The web view keeps every key while it has focus, so these keys hand the keyboard
 * back to the editor by asking the host: `{ host: "focusEditor" }` or
 * `{ host: "hidePanel" }` (the host also gives the editor the keyboard).
 * - Ctrl+Alt+Shift+T, F6, Shift+F6: back to the editor (the editor's
 *   Ctrl+Alt+Shift+T brings the keyboard here; F6 moves between the editor's panes);
 * - Ctrl+Alt+Shift+H: close the panel (its tab in the editor's dock).
 * Cmd for Ctrl on macOS. Both chords are free in every editor shortcut preset.
 */
export function hostKeyAction(
  e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
): "focusEditor" | "hidePanel" | undefined {
  if (e.key === "F6" && !e.ctrlKey && !e.altKey && !e.metaKey) return "focusEditor";
  // `code`, not `key`: with Ctrl+Alt (AltGr on some layouts) `key` is not the letter.
  if (!((e.ctrlKey || e.metaKey) && e.altKey && e.shiftKey)) return undefined;
  if (e.code === "KeyT") return "focusEditor";
  if (e.code === "KeyH") return "hidePanel";
  return undefined;
}

/** The control the host focuses when the editor hands the keyboard to the panel. */
function focusPanel(doc: Document): void {
  const target =
    doc.querySelector<HTMLElement>("#tantra-dock textarea:not([disabled])") ??
    doc.querySelector<HTMLElement>(
      '#tantra-dock :is(button, [href], input, select, textarea, [tabindex]):not([disabled]):not([tabindex="-1"])',
    ) ??
    doc.querySelector<HTMLElement>("#tantra-dock");
  target?.focus();
}

interface DesktopWindow {
  ipc?: DesktopChannel;
  kalantra?: unknown;
  kalantraLoad?: { readyMs?: number };
  __kalantraDesktop?: Partial<DesktopBridge> & {
    focusPanel?: () => void;
    studioSession?: (session: string | null) => void;
    sendSnapshot?: (projectId: string, ticket: number) => void;
  };
  __kalantraStudio?: DesktopStudioSetup;
  addEventListener?: (type: "keydown", listener: (e: KeyboardEvent) => void, capture: boolean) => void;
  document?: Document;
}

/**
 * In the desktop web view (a message channel, no `window.kalantra`): installs
 * `window.kalantra` over the channel and marks the editor as ready. Returns
 * whether it did; in the web app it does nothing.
 */
export function installDesktopBridge(target: DesktopWindow = globalThis as DesktopWindow): boolean {
  if (target.kalantra || !target.ipc) return false;
  const channel = target.ipc;
  const bridge = createDesktopBridge(channel);
  const doc = target.document;
  // Keeps what installDesktopStudio put there (the module that signs in may load first).
  target.__kalantraDesktop = {
    ...target.__kalantraDesktop,
    ...bridge,
    focusPanel: () => doc && focusPanel(doc),
  };
  // Capture phase: the panel's own handlers never see these keys.
  target.addEventListener?.(
    "keydown",
    (e) => {
      const action = hostKeyAction(e);
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      channel.postMessage(JSON.stringify({ host: action }));
    },
    true,
  );
  target.kalantra = { execute: bridge.execute, importFiles: importFilesOver(bridge.execute) };
  // The desktop editor is running before it shows the panel.
  // A positive time: page code (and tests) treat `readyMs` as "started".
  target.kalantraLoad = {
    ...target.kalantraLoad,
    readyMs: target.kalantraLoad?.readyMs || Math.max(1, performance.now()),
  };
  return true;
}

/** What the desktop app hands the page before it loads: Kalantra Studio's address and the saved session. */
export interface DesktopStudioSetup {
  url?: string;
  /** The session as BackendSession keeps it (JSON), or null when signed out. */
  session?: string | null;
}

/**
 * A session store kept by the desktop app (in the OS credential store), so one sign-in serves the
 * editor's pages and the panel. Every change the panel makes goes to the app; a change the app
 * makes (`replace`) is not sent back, and runs the `onReplaced` listeners.
 */
export function desktopSessionStore(channel: DesktopChannel, initial: string | null) {
  let value = initial;
  const listeners = new Set<() => void>();
  const tell = (session: string | null) =>
    channel.postMessage(JSON.stringify({ host: "studioSession", session }));
  return {
    get: () => value,
    set: (next: string) => {
      value = next;
      tell(next);
    },
    remove: () => {
      value = null;
      tell(null);
    },
    replace: (next: string | null) => {
      value = next;
      for (const listener of listeners) listener();
    },
    onReplaced: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/**
 * In the desktop web view, when the app runs Kalantra Studio sign-in: its address and a session
 * store kept by the app. Undefined in the web app, or when the desktop app has no Studio address.
 */
export function installDesktopStudio(
  target: DesktopWindow = globalThis as DesktopWindow,
): { url: string; store: ReturnType<typeof desktopSessionStore> } | undefined {
  const setup = target.__kalantraStudio;
  if (!target.ipc || !setup?.url) return undefined;
  const store = desktopSessionStore(target.ipc, setup.session ?? null);
  target.__kalantraDesktop = { ...target.__kalantraDesktop, studioSession: store.replace };
  return { url: setup.url, store };
}

/** What the web app's pages read from this page (`apps/kalantra-web/src/studio.rs`). */
export interface WebStudioWindow {
  __kalantraWebStudio?: { url: string };
  __kalantraWeb?: { sendSnapshot?: (projectId: string) => Promise<void> };
  addEventListener?: (type: string, listener: () => void) => void;
}

/** The event the web app's pages send after they signed in or out (the panel reloads its session). */
export const WEB_STUDIO_SESSION_EVENT = "kalantra:studio-session";

/**
 * In the web app: tells its pages Kalantra Studio's address, and reloads the panel's session when
 * they change it (they share its stored session).
 */
export function installWebStudio(
  url: string,
  onSessionChanged: () => void,
  target: WebStudioWindow = globalThis as WebStudioWindow,
): void {
  target.__kalantraWebStudio = { url };
  target.addEventListener?.(WEB_STUDIO_SESSION_EVENT, onSessionChanged);
}

/**
 * In the web app: lets the Generative page's media jobs ask for the project snapshot first, as the
 * desktop app does through `installSnapshotSender`. The page calls `sendSnapshot` and awaits it.
 */
export function installWebSnapshotSender(
  send: (projectId: string) => Promise<void>,
  target: WebStudioWindow = globalThis as WebStudioWindow,
): void {
  target.__kalantraWeb = { ...target.__kalantraWeb, sendSnapshot: send };
}

/**
 * Lets the desktop app's Generative page submit media jobs: before each job the app asks the page
 * to send the project snapshot to Kalantra Studio (the page builds it from the editor, as its own
 * media jobs do), and hears back when it is there.
 */
export function installSnapshotSender(
  send: (projectId: string) => Promise<void>,
  target: DesktopWindow = globalThis as DesktopWindow,
): boolean {
  const channel = target.ipc;
  if (!channel) return false;
  const answer = (ticket: number, ok: boolean, error?: string) =>
    channel.postMessage(JSON.stringify({ host: "snapshot", ticket, ok, ...(error ? { error } : {}) }));
  target.__kalantraDesktop = {
    ...target.__kalantraDesktop,
    sendSnapshot: (projectId, ticket) =>
      void send(projectId).then(
        () => answer(ticket, true),
        (error: unknown) => answer(ticket, false, error instanceof Error ? error.message : String(error)),
      ),
  };
  return true;
}
