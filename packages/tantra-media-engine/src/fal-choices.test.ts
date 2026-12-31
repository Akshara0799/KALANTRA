/**
 * Which provider runs a job when several keys are set, what it costs, and how fal.ai video
 * fails (review of #50): Google stays the default; fal.ai is used when chosen or when it is the
 * only key, is priced at its own rate, makes only 5 or 10 second clips, and fails clearly.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { MediaJobRequest, ProjectId } from "@kalantra/tantra-contracts";
import { isPortError } from "@kalantra/tantra-core";
import { MediaEngine } from "./media-engine";
import { generateImages } from "./providers/image";
import { generateVideo } from "./providers/video";
import {
  ENGINE_VIDEO_USD_PER_SECOND,
  engineCostUsd,
  resolveVideoProvider,
  type ResolvedEngineContext,
} from "./types";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
});
async function dir() {
  const d = await mkdtemp(join(tmpdir(), "tantra-fal-"));
  dirs.push(d);
  return d;
}

const ffmpeg = async (args: string[]) => {
  await writeFile(args[args.length - 1]!, new Uint8Array([1, 2, 3, 4]));
};

function ctx(outputDir: string, fetchImpl: typeof fetch, over: Partial<ResolvedEngineContext> = {}) {
  return {
    keys: { googleApiKey: "g", falApiKey: "f" },
    outputDir,
    fetchImpl,
    runFfmpeg: ffmpeg,
    requestTimeoutMs: 5_000,
    imageProvider: "google",
    transcribeProvider: "openai",
    pollIntervalMs: 0,
    ...over,
  } satisfies ResolvedEngineContext;
}

const video = (durationSeconds: number): Extract<MediaJobRequest, { kind: "video.generate" }> => ({
  kind: "video.generate",
  projectId: "p1" as ProjectId,
  idempotencyKey: "k-12345678",
  params: { prompt: "waves", aspectRatio: "16:9", durationSeconds },
});

describe("provider choice and price", () => {
  it("keeps Google for video when its key is set, fal.ai when chosen or alone", () => {
    expect(resolveVideoProvider({ googleApiKey: "g", falApiKey: "f" })).toBe("google");
    expect(resolveVideoProvider({ googleApiKey: "g", falApiKey: "f" }, "fal")).toBe("fal");
    expect(resolveVideoProvider({ falApiKey: "f" })).toBe("fal");
    expect(resolveVideoProvider({ falApiKey: "f" }, "google")).toBe("fal");
    expect(resolveVideoProvider({ openaiApiKey: "o" })).toBeUndefined();
  });

  it("prices video with the provider that makes it", () => {
    expect(engineCostUsd(video(5))).toBeCloseTo(0.35);
    expect(engineCostUsd(video(5), { video: "google" })).toBeCloseTo(0.35);
    expect(engineCostUsd(video(5), { video: "fal" })).toBeCloseTo(5 * ENGINE_VIDEO_USD_PER_SECOND.fal);
    expect(engineCostUsd(video(10), { video: "fal" })).toBeCloseTo(2.8);
  });

  it("keeps Google as the default image provider with several keys", async () => {
    const engine = new MediaEngine({
      keys: { googleApiKey: "g", openaiApiKey: "o", falApiKey: "f" },
      outputDir: await dir(),
      registerAsset: () => undefined,
      getSnapshot: async () => {
        throw new Error("not used");
      },
    });
    const resolved = (engine as unknown as { ctx: ResolvedEngineContext }).ctx;
    expect(resolved.imageProvider).toBe("google");
    expect(resolved.videoProvider).toBe("google");
  });

  it("does not send images to fal.ai just because a reference is given", async () => {
    const out = await dir();
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response("no", { status: 500 });
    }) as typeof fetch;
    await generateImages(
      {
        kind: "image.generate",
        projectId: "p1" as ProjectId,
        idempotencyKey: "k-12345678",
        params: { prompt: "sky", aspectRatio: "16:9", count: 1, referenceAssetId: "a1" as never },
      },
      ctx(out, fetchImpl, { keys: { googleApiKey: "g", falApiKey: "f" } }),
      "j1",
      new AbortController().signal,
    ).catch(() => undefined);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.some((c) => c.includes("fal.run"))).toBe(false);
  });
});

describe("fal.ai video", () => {
  it("refuses a length Kling cannot make, before calling it", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const failed = await generateVideo(
      { prompt: "waves", durationSeconds: 7 },
      ctx(await dir(), fetchImpl, { videoProvider: "fal" }),
      "j1",
      new AbortController().signal,
    ).catch((e: unknown) => e);
    expect(isPortError(failed) && failed.error.code).toBe("INVALID_ARGUMENT");
    expect(calls).toEqual([]);
  });

  it("goes to Google, not fal.ai, when both keys are set and nothing is chosen", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response("no", { status: 500 });
    }) as typeof fetch;
    await generateVideo(
      { prompt: "waves", durationSeconds: 5 },
      ctx(await dir(), fetchImpl),
      "j1",
      new AbortController().signal,
    ).catch(() => undefined);
    expect(calls.some((c) => c.includes("googleapis.com"))).toBe(true);
    expect(calls.some((c) => c.includes("fal.run"))).toBe(false);
  });

  it("waits in the queue, then downloads the clip", async () => {
    let polls = 0;
    const fetchImpl = (async (url: string | URL | Request) => {
      const s = String(url);
      if (s.startsWith("https://queue.fal.run/fal-ai/kling-video"))
        return Response.json({ status_url: "https://q/status", response_url: "https://q/result" });
      if (s === "https://q/status")
        return Response.json({ status: ++polls < 3 ? "IN_PROGRESS" : "COMPLETED" });
      if (s === "https://q/result") return Response.json({ video: { url: "https://cdn/clip.mp4" } });
      if (s === "https://cdn/clip.mp4") return new Response(new Uint8Array([0, 0, 0, 24]));
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    const out = await generateVideo(
      { prompt: "waves", durationSeconds: 10 },
      ctx(await dir(), fetchImpl, { videoProvider: "fal" }),
      "j1",
      new AbortController().signal,
    );
    expect(out).toMatchObject({ provider: "fal", model: "fal-ai/kling-video/v2.1/master/text-to-video" });
    expect(polls).toBe(3);
  });

  it("reports a network failure while waiting as a provider error", async () => {
    const fetchImpl = (async (url: string | URL | Request) => {
      const s = String(url);
      if (s.startsWith("https://queue.fal.run/"))
        return Response.json({ status_url: "https://q/status", response_url: "https://q/result" });
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const failed = await generateVideo(
      { prompt: "waves", durationSeconds: 5 },
      ctx(await dir(), fetchImpl, { videoProvider: "fal" }),
      "j1",
      new AbortController().signal,
    ).catch((e: unknown) => e);
    expect(isPortError(failed)).toBe(true);
  });
});
