import { describe, expect, it, vi } from "vitest";
import { KalantraEditor, pageTransport } from "@kalantra/tantra-editor-kalantra";
import {
  createDesktopBridge,
  desktopSessionStore,
  installDesktopBridge,
  installDesktopStudio,
  installSnapshotSender,
  installWebSnapshotSender,
  installWebStudio,
  WEB_STUDIO_SESSION_EVENT,
} from "./desktop-bridge";

/** A stand-in for the desktop host: answers each message through bridge.reply. */
function host(answer: (command: string, params: unknown) => unknown) {
  const sent: Array<{ id: number; command: string; params: unknown }> = [];
  const target: Record<string, unknown> = {};
  target.ipc = {
    postMessage(message: string) {
      const m = JSON.parse(message) as { id: number; command: string; params: unknown };
      sent.push(m);
      queueMicrotask(() => {
        const bridge = target.__kalantraDesktop as { reply(id: number, ok: boolean, value: unknown): void };
        try {
          bridge.reply(m.id, true, answer(m.command, m.params));
        } catch (error) {
          bridge.reply(m.id, false, (error as Error).message);
        }
      });
    },
  };
  return { target, sent };
}

describe("desktop bridge", () => {
  it("installs window.kalantra over the web view channel, once", () => {
    const { target } = host(() => null);
    expect(installDesktopBridge(target)).toBe(true);
    expect(typeof (target.kalantra as { execute: unknown }).execute).toBe("function");
    expect((target.kalantraLoad as { readyMs: number }).readyMs).toBeGreaterThan(0);
    expect(installDesktopBridge(target)).toBe(false);
    expect(installDesktopBridge({})).toBe(false); // the web app: no channel
  });

  it("matches answers to calls and passes engine errors through as Errors", async () => {
    const { target, sent } = host((command) => {
      if (command === "fail") throw new Error("edit failed: track is locked");
      return { echoed: command };
    });
    installDesktopBridge(target);
    const api = target.kalantra as { execute(c: string, p?: unknown): Promise<unknown> };
    const [a, b] = await Promise.all([api.execute("one", { x: 1 }), api.execute("two")]);
    expect(a).toEqual({ echoed: "one" });
    expect(b).toEqual({ echoed: "two" });
    expect(sent.map((m) => m.command)).toEqual(["one", "two"]);
    await expect(api.execute("fail")).rejects.toThrow("edit failed: track is locked");
  });

  it("imports files through the host, one call per file, with the bytes in base64", async () => {
    const { target, sent } = host((command, params) => {
      const p = params as { name: string; data: string };
      if (p.name === "bad.wav") throw new Error("media: unreadable file");
      return { items: [41], errors: [], path: `/data/tantra-imports/${p.name}`, command };
    });
    installDesktopBridge(target);
    const api = target.kalantra as {
      importFiles(f: File[]): Promise<{ items: unknown[]; errors: unknown[]; paths: unknown[] }>;
    };
    const r = await api.importFiles([
      new File([new Uint8Array([1, 2, 3])], "a.wav"),
      new File(["x"], "bad.wav"),
    ]);
    expect(sent[0]).toMatchObject({ command: "tantra.importFile", params: { name: "a.wav", data: "AQID" } });
    expect(r).toEqual({
      items: [41],
      errors: ["media: unreadable file"],
      paths: ["/data/tantra-imports/a.wav"],
    });
  });

  it("hands the keyboard back to the editor on its keys and leaves typing alone", () => {
    const { target, sent } = host(() => null);
    let onKey: ((e: KeyboardEvent) => void) | undefined;
    target.addEventListener = (_type: string, listener: (e: KeyboardEvent) => void, capture: boolean) => {
      expect(capture).toBe(true); // before the panel's own handlers
      onKey = listener;
    };
    installDesktopBridge(target);
    const press = (
      key: string,
      code: string,
      mods: Partial<Record<"ctrlKey" | "altKey" | "shiftKey", boolean>> = {},
    ) => {
      let swallowed = false;
      const e = {
        key,
        code,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
        ...mods,
        preventDefault: () => (swallowed = true),
        stopPropagation: () => undefined,
      };
      onKey?.(e as unknown as KeyboardEvent);
      return swallowed;
    };
    const chord = { ctrlKey: true, altKey: true, shiftKey: true };
    const typed = [
      press("t", "KeyT"),
      press("T", "KeyT", { shiftKey: true }),
      press("t", "KeyT", { ctrlKey: true }),
      press("t", "KeyT", { ctrlKey: true, altKey: true }), // AltGr+T on some layouts: a character
      press("Enter", "Enter"),
    ];
    expect(typed.every((s) => !s)).toBe(true);
    expect(sent).toHaveLength(0);
    // The physical key counts: with these modifiers some layouts report another `key`.
    const leaving = [
      press("F6", "F6"),
      press("F6", "F6", { shiftKey: true }),
      press("Ŧ", "KeyT", chord),
      press("H", "KeyH", chord),
    ];
    expect(leaving.every((s) => s)).toBe(true);
    expect(sent as unknown[]).toEqual([
      { host: "focusEditor" },
      { host: "focusEditor" },
      { host: "focusEditor" },
      { host: "hidePanel" },
    ]);
  });

  it("puts the keyboard in the message box when the editor hands it over", () => {
    const { target } = host(() => null);
    const focused: string[] = [];
    const box = { focus: () => focused.push("message box") };
    target.document = { querySelector: (s: string) => (s.includes("textarea") ? box : null) };
    installDesktopBridge(target);
    (target.__kalantraDesktop as { focusPanel(): void }).focusPanel();
    expect(focused).toEqual(["message box"]);
  });

  it("rejects a call the host does not answer in time, and ignores a late answer", async () => {
    vi.useFakeTimers();
    const bridge = createDesktopBridge({ postMessage: () => undefined }, 1000);
    const call = bridge.execute("project.inspect");
    vi.advanceTimersByTime(1001);
    await expect(call).rejects.toThrow("did not answer project.inspect within 1 s");
    bridge.reply(1, true, "late");
    vi.useRealTimers();
  });

  it("lets the unchanged adapter read the project through the bridge", async () => {
    const project = {
      name: "Desk",
      path: null,
      dirty: false,
      revision: 3,
      root: { id: 0, name: "Desk", children: [] },
      activeSequence: 7,
    };
    const sequence = {
      id: 7,
      name: "Main",
      settings: { width: 1920, height: 1080, frame_rate: { num: 25, den: 1 }, sample_rate: 48000 },
      duration: 0,
      durationFrames: 0,
      playhead: 0,
      in: null,
      out: null,
      video: [],
      audio: [],
      selection: [],
    };
    const { target } = host((command) => (command === "project.inspect" ? project : sequence));
    installDesktopBridge(target);
    const editor = new KalantraEditor({ transport: pageTransport(target as never), pollMs: 0 });
    const snapshot = await editor.getSnapshot();
    expect(snapshot.sequence.rate).toEqual({ num: 25, den: 1 });
    expect(snapshot.project.name).toBe("Desk");
  });
});

describe("Kalantra Studio sign-in shared with the desktop app", () => {
  const channel = () => {
    const posted: unknown[] = [];
    return { posted, postMessage: (m: string) => void posted.push(JSON.parse(m)) };
  };

  it("tells the app of every change the panel makes, and not of the app's own", () => {
    const ipc = channel();
    const store = desktopSessionStore(ipc, '{"token":"t0"}');
    const replaced = vi.fn();
    store.onReplaced(replaced);
    expect(store.get()).toBe('{"token":"t0"}');
    store.set('{"token":"t1"}');
    store.remove();
    expect(ipc.posted).toEqual([
      { host: "studioSession", session: '{"token":"t1"}' },
      { host: "studioSession", session: null },
    ]);
    // Signed in on the Settings page: the panel follows, and nothing goes back.
    store.replace('{"token":"t2"}');
    expect(store.get()).toBe('{"token":"t2"}');
    expect(replaced).toHaveBeenCalledTimes(1);
    expect(ipc.posted).toHaveLength(2);
  });

  it("is set up only in the desktop app, and only with a Studio address", () => {
    expect(installDesktopStudio({})).toBeUndefined();
    expect(installDesktopStudio({ ipc: channel(), __kalantraStudio: {} })).toBeUndefined();
    const target: Record<string, unknown> = {
      ipc: channel(),
      __kalantraStudio: { url: "http://studio.test", session: null },
    };
    const studio = installDesktopStudio(target);
    expect(studio?.url).toBe("http://studio.test");
    expect(studio?.store.get()).toBeNull();
    // The bridge installed afterwards keeps the app's way in.
    installDesktopBridge(target);
    const desktop = target.__kalantraDesktop as { studioSession(s: string | null): void };
    desktop.studioSession('{"token":"t3"}');
    expect(studio?.store.get()).toBe('{"token":"t3"}');
  });
});

describe("project snapshots for the Generative page's jobs", () => {
  it("sends the snapshot when the app asks, and says whether it got there", async () => {
    const posted: unknown[] = [];
    const target: Record<string, unknown> = {
      ipc: { postMessage: (m: string) => void posted.push(JSON.parse(m)) },
    };
    const sent: string[] = [];
    expect(
      installSnapshotSender(async (projectId) => {
        if (projectId === "p-bad") throw new Error("Kalantra Studio refused the project (403)");
        sent.push(projectId);
      }, target),
    ).toBe(true);
    const desktop = target.__kalantraDesktop as { sendSnapshot(projectId: string, ticket: number): void };
    desktop.sendSnapshot("p1", 7);
    desktop.sendSnapshot("p-bad", 8);
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual(["p1"]);
    expect(posted).toEqual([
      { host: "snapshot", ticket: 7, ok: true },
      { host: "snapshot", ticket: 8, ok: false, error: "Kalantra Studio refused the project (403)" },
    ]);
    expect(installSnapshotSender(async () => undefined, {})).toBe(false);
  });
});

describe("Kalantra Studio shared with the web app's pages", () => {
  it("tells the pages the address and reloads the session when they change it", () => {
    const listeners = new Map<string, () => void>();
    const target = {
      addEventListener: (type: string, listener: () => void) => void listeners.set(type, listener),
    };
    const reload = vi.fn();
    installWebStudio("http://studio.test", reload, target);
    expect((target as { __kalantraWebStudio?: { url: string } }).__kalantraWebStudio).toEqual({
      url: "http://studio.test",
    });
    listeners.get(WEB_STUDIO_SESSION_EVENT)?.();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("lets the pages ask for the project snapshot before a media job", async () => {
    const target: { __kalantraWeb?: { sendSnapshot?: (projectId: string) => Promise<void> } } = {};
    const sent: string[] = [];
    installWebSnapshotSender(async (projectId) => void sent.push(projectId), target);
    await target.__kalantraWeb?.sendSnapshot?.("p1");
    expect(sent).toEqual(["p1"]);
  });
});
