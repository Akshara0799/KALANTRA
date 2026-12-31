/**
 * Headless Chrome over the DevTools protocol (no npm packages, like
 * apps/kalantra-web/tests/smoke.mjs), a transport that runs engine commands in
 * the page, and a loader that builds a Tantra project in the real editor.
 * Used by conformance-browser.ts, panel-smoke.ts and workflows.ts.
 *
 * `--attach <port>` connects to a running desktop editor instead: its Tantra web view
 * opened that DevTools port (`KALANTRA_TANTRA_DEVTOOLS_PORT`), and `window.kalantra` there
 * is the desktop bridge (docs/tantra/adr/0012). Nothing is launched, navigated or closed.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectSnapshot } from "@kalantra/tantra-contracts";
import { binItems, framesToTicks, type KalantraTransport, type KProjectInspect } from "../src/index";

export const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? (process.argv[i + 1] ?? d) : d;
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Browser {
  /** Evaluates an expression in the page (promises awaited); throws the page's error message. */
  js(expression: string): Promise<unknown>;
  send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T>;
  until(expression: string, ms: number): Promise<void>;
  screenshot(file: string): Promise<void>;
  /** Uncaught exceptions and Rust panics seen in the page. */
  problems: string[];
  close(): Promise<void>;
}

interface EvalResult {
  result: { value?: unknown };
  exceptionDetails?: { text: string; exception?: { description?: string } };
}

/** Starts Chrome, opens `url` and waits until the Kalantra app is ready. */
export async function openKalantra(options: { url: string; out: string }): Promise<Browser> {
  const chrome = arg(
    "chrome",
    process.platform === "win32"
      ? "C:/Program Files/Google/Chrome/Application/chrome.exe"
      : process.platform === "darwin"
        ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        : "google-chrome",
  );
  const attach = arg("attach", "");
  const port = Number(attach || arg("port", "9334"));
  const headless = !process.argv.includes("--headed");
  mkdirSync(options.out, { recursive: true });
  const profile = attach ? "" : mkdtempSync(join(tmpdir(), "tantra-chrome-"));
  const proc = attach
    ? undefined
    : spawn(
        chrome,
        [
          ...(headless ? ["--headless=new"] : []),
          `--remote-debugging-port=${port}`,
          `--user-data-dir=${profile}`,
          "--no-first-run",
          "--no-default-browser-check",
          "--enable-unsafe-webgpu",
          "--window-size=1600,1000",
          "about:blank",
        ],
        { stdio: "ignore" },
      );

  let ws: WebSocket | undefined;
  let nextId = 1;
  const waiting = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  const problems: string[] = [];
  for (let i = 0; i < 100 && !ws; i++) {
    try {
      const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
        type: string;
        webSocketDebuggerUrl: string;
        url?: string;
      }>;
      const page = list.find((t) => t.type === "page" && (!attach || /tantra/i.test(t.url ?? "")));
      if (page) {
        const socket = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((res, rej) => {
          socket.onopen = res;
          socket.onerror = rej;
        });
        socket.onmessage = (m) => {
          const msg = JSON.parse(String(m.data));
          if (msg.id && waiting.has(msg.id)) {
            waiting.get(msg.id)!(msg);
            waiting.delete(msg.id);
          } else if (msg.method === "Runtime.exceptionThrown") {
            const d = msg.params.exceptionDetails;
            problems.push(`exception: ${d.exception?.description ?? d.text}`);
          } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
            const text = msg.params.args
              .map((a: { value?: unknown; description?: string }) => a.value ?? a.description ?? "")
              .join(" ");
            if (/panicked/i.test(text)) problems.push(`panic: ${text}`);
          }
        };
        ws = socket;
      }
    } catch {
      // Chrome not up yet
    }
    if (!ws) await sleep(100);
  }
  if (!ws) throw new Error("Chrome did not start");
  const socket = ws;

  const send = <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> => {
    const id = nextId++;
    socket.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) =>
      waiting.set(id, (m) =>
        m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result as T),
      ),
    );
  };
  const js = async (expression: string): Promise<unknown> => {
    const r = await send<EvalResult>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      timeout: 60_000,
    });
    if (r.exceptionDetails) {
      const text = r.exceptionDetails.exception?.description ?? r.exceptionDetails.text;
      // "Error: <message>\n    at ..." -> "<message>", as the page would see e.message
      throw new Error(text.split("\n")[0]!.replace(/^Error:\s*/, ""));
    }
    return r.result.value;
  };
  const until = async (expression: string, ms: number): Promise<void> => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await js(expression)) return;
      await sleep(200);
    }
    throw new Error(`timeout waiting for ${expression}`);
  };

  await send("Page.enable");
  await send("Runtime.enable");
  if (!attach) {
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1600,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await send("Page.navigate", { url: options.url });
  }
  await until(
    "!!(window.kalantraLoad && (window.kalantraLoad.readyMs || window.kalantraLoad.error))",
    180_000,
  );
  await until("!!window.kalantra", 30_000);

  return {
    js,
    send,
    until,
    problems,
    async screenshot(file) {
      const shot = await send<{ data: string }>("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(options.out, file), Buffer.from(shot.data, "base64"));
    },
    async close() {
      if (!proc) {
        socket.close();
        return;
      }
      proc.kill();
      await sleep(500);
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

/** Engine commands sent into the page as `window.kalantra.execute(...)`. */
export function pageCommands(browser: Browser): KalantraTransport {
  return {
    execute: (command, params = {}) =>
      browser.js(`window.kalantra.execute(${JSON.stringify(command)}, ${JSON.stringify(params)})`),
  };
}

/**
 * Builds `project` in a new Kalantra project with engine commands: black video
 * items stand in for video assets, short silent WAV files (made in the page)
 * for audio ones. Clips get their labels as names; locked tracks are locked.
 */
export async function loadProject(browser: Browser, project: ProjectSnapshot): Promise<void> {
  const transport = pageCommands(browser);
  const call = (command: string, params: Record<string, unknown> = {}) => transport.execute(command, params);
  const itemIds = async () =>
    new Set(binItems(((await call("project.inspect")) as KProjectInspect).root).map((i) => i.item));
  const newItem = async (make: () => Promise<unknown>) => {
    const before = await itemIds();
    await make();
    const added = [...(await itemIds())].filter((i) => !before.has(i));
    if (added.length !== 1) throw new Error(`expected one new bin item, got ${added.length}`);
    return added[0]!;
  };
  const importSilentWav = (name: string, seconds: number) =>
    browser.js(`(async () => {
      const rate = 8000, n = Math.round(${seconds} * rate), b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
      const s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
      s(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true);
      v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
      v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 2, true);
      const r = await window.kalantra.importFiles([new File([b], ${JSON.stringify(name)}, { type: "audio/wav" })]);
      if (r && r.errors && r.errors.length) throw new Error("import failed: " + JSON.stringify(r.errors));
      return r;
    })()`);

  const { rate } = project.sequence;
  const ticks = (frames: number) => framesToTicks(frames, rate);
  await call("file.newProject", { name: project.project.name, force: true });
  const items = new Map<string, number>();
  for (const asset of project.assets) {
    const length = asset.duration
      ? (asset.duration.value * asset.duration.rate.den) / asset.duration.rate.num
      : 10;
    const id =
      asset.mediaType === "audio"
        ? await newItem(() => importSilentWav(asset.name, length))
        : await newItem(() => call("file.newBlackVideo", { seconds: length }));
    await call("clip.rename", { item: id, name: asset.name });
    items.set(asset.id, id);
  }
  const video = project.sequence.tracks.filter((t) => t.kind === "video");
  const audio = project.sequence.tracks.filter((t) => t.kind === "audio");
  await call("file.newSequence", {
    name: project.sequence.name,
    fps: rate.num / rate.den,
    width: project.sequence.width,
    height: project.sequence.height,
    video: Math.max(1, video.length),
    audio: Math.max(1, audio.length),
  });
  for (const track of project.sequence.tracks) {
    const name = `${track.kind === "video" ? "V" : "A"}${track.index + 1}`;
    for (const clip of track.clips) {
      const item = clip.assetId ? items.get(clip.assetId) : undefined;
      if (item === undefined) throw new Error(`the loader cannot place clip ${clip.id} (no asset)`);
      const placed = (await call("timeline.place", {
        item,
        track: name,
        time: ticks(clip.startFrame),
        sourceIn: ticks(clip.sourceInFrame),
        duration: ticks(clip.durationFrames),
        insert: false,
        video: track.kind === "video",
        audio: track.kind === "audio",
      })) as { clips?: number[] };
      const id = placed?.clips?.[0];
      if (typeof id !== "number") {
        throw new Error(`timeline.place returned no clip for ${clip.id}: ${JSON.stringify(placed)}`);
      }
      await call("clip.rename", { clip: id, name: clip.label ?? clip.id });
    }
    if (track.locked) await call("timeline.setTrack", { track: name, locked: true });
  }
}
