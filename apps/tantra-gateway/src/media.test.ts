import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it } from "vitest";
import { mediaToolsPortChecks, referenceProject, waitForTerminal } from "@kalantra/tantra-conformance";
import type { AssetId, MediaJobRequest, MediaJobStatus, ProjectId } from "@kalantra/tantra-contracts";
import type { MediaToolsPort } from "@kalantra/tantra-core";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { GatewayMedia } from "@kalantra/tantra-media-client";
import { createGateway } from "./gateway";
import { createMediaService, mediaConfigFromEnv } from "./media";

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const MP4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);

/** The providers the engine calls, answering like the real ones (no network, no spend). */
const providers = (async (input: string | URL | Request) => {
  const url = String(input);
  if (url.includes(":predict?"))
    return Response.json({ predictions: [{ bytesBase64Encoded: Buffer.from(PNG).toString("base64") }] });
  if (url.includes("/v1/sound-generation")) return new Response(new Uint8Array([1, 2, 3, 4]));
  if (url.includes("/v1beta/interactions?"))
    return Response.json({ id: "inter_video_1", status: "in_progress" });
  if (url.includes("/v1beta/interactions/inter_video_1"))
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [{ type: "video", mime_type: "video/mp4", data: Buffer.from(MP4).toString("base64") }],
        },
      ],
    });
  if (url.includes("/v1/audio-isolation")) return new Response(new Uint8Array([5, 6, 7, 8]));
  if (url.includes("/v1/audio/transcriptions"))
    return Response.json({
      language: "en",
      segments: [{ start: 0.5, end: 2.25, text: "Welcome to Kalantra." }],
    });
  return new Response("unexpected provider call", { status: 500 });
}) as typeof fetch;
const ffmpeg = async (args: string[]) => writeFile(args[args.length - 1]!, new Uint8Array([82, 73, 70, 70]));

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
});

/** A gateway with real media jobs (Person 3's engine on fake providers), and an editor using it. */
async function setup(
  options: {
    fallback?: MediaToolsPort;
    readSource?: (assetId: string) => Promise<{ data: Blob; name?: string } | undefined>;
    maxSourceBytes?: number;
  } = {},
) {
  const { fallback, readSource, maxSourceBytes } = options;
  const dir = await mkdtemp(join(tmpdir(), "tantra-gateway-media-"));
  dirs.push(dir);
  const service = createMediaService({
    outputDir: dir,
    ...(maxSourceBytes ? { maxSourceBytes } : {}),
    engine: {
      keys: { googleApiKey: "test-google", elevenlabsApiKey: "test-eleven", openaiApiKey: "test-openai" },
      imageProvider: "google",
      fetch: providers,
      runFfmpeg: ffmpeg,
    },
  });
  // Tests poll every 10 ms: no rate limit.
  const app = createGateway({
    languageModel: () => new MockLanguageModelV4(),
    media: { service },
    rateLimitPerMinute: 0,
  });
  const editor = new EditorSim({ initial: referenceProject() });
  const media = new GatewayMedia({
    baseUrl: "http://localhost:8787",
    fetch: ((input: string | URL | Request, init?: RequestInit) =>
      app.request(String(input), init)) as typeof fetch,
    getSnapshot: () => editor.getSnapshot(),
    registerAsset: (asset) => editor.registerAsset(asset),
    pollIntervalMs: 10,
    ...(fallback ? { fallback } : {}),
    ...(readSource ? { readSource } : {}),
  });
  const projectId = (await editor.getSnapshot()).project.id;
  return { app, dir, editor, media, projectId, service };
}

const image = (projectId: ProjectId, key: string): MediaJobRequest => ({
  kind: "image.generate",
  params: { prompt: "a lighthouse at dusk", aspectRatio: "16:9", count: 1 },
  projectId,
  idempotencyKey: key,
});

describe("real media jobs through the gateway", () => {
  for (const check of mediaToolsPortChecks(async () => {
    const { media, editor, projectId } = await setup();
    return {
      port: media,
      projectId,
      assetIds: async () => (await editor.getSnapshot()).assets.map((a) => a.id),
    };
  })) {
    it(`${check.id}: ${check.requirement}`, () => check.run());
  }

  it("sends the editor the file's bytes from the gateway that made it", async () => {
    const { app, media, projectId } = await setup();
    const job = await waitForTerminal(
      media,
      (await media.submit(image(projectId, "image-file-2"))).jobId,
      5000,
    );
    const file = await app.request(media.fileUrl(job.result!.assetIds[0]!)!);
    expect(file.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PNG);
  });

  it("makes a short video clip the editor can import", async () => {
    const { app, editor, media, projectId } = await setup();
    const job = await waitForTerminal(
      media,
      (
        await media.submit({
          kind: "video.generate",
          params: { prompt: "waves at sunset", aspectRatio: "16:9", durationSeconds: 5 },
          projectId,
          idempotencyKey: "video-job-1",
        })
      ).jobId,
      15_000,
    );
    expect(job.state).toBe("succeeded");
    const clip = (await editor.getSnapshot()).assets.find((a) => a.id === job.result!.assetIds[0]);
    expect(clip).toMatchObject({ mediaType: "video", origin: "generated" });
    const file = await app.request(media.fileUrl(clip!.id)!);
    expect(file.headers.get("content-type")).toBe("video/mp4");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(MP4);
  }, 20_000);

  it("keeps job and asset ids unique across gateway restarts", async () => {
    const first = await setup();
    const second = await setup();
    const a = await waitForTerminal(
      first.media,
      (await first.media.submit(image(first.projectId, "restart-1"))).jobId,
      5000,
    );
    const b = await waitForTerminal(
      second.media,
      (await second.media.submit(image(second.projectId, "restart-1"))).jobId,
      5000,
    );
    expect(a.jobId).not.toBe(b.jobId);
    expect(a.result!.assetIds[0]).not.toBe(b.result!.assetIds[0]);
  });

  it("refuses a snapshot of another project, and keeps each project's assets to itself", async () => {
    const { app, editor, media, projectId } = await setup();
    const snapshot = await editor.getSnapshot();
    const wrong = await app.request("/v1/projects/someone-else/snapshot", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(snapshot),
    });
    expect(wrong.status).toBe(400);
    const job = await waitForTerminal(
      media,
      (await media.submit(image(projectId, "image-own-1"))).jobId,
      5000,
    );
    const assetId = job.result!.assetIds[0]!;
    expect((await app.request(`/v1/projects/someone-else/assets/${assetId}`)).status).toBe(404);
  });

  it("sends the kinds the gateway cannot run yet to the fallback", async () => {
    const submitted: string[] = [];
    const fallback: MediaToolsPort = {
      submit: async (r) => {
        submitted.push(r.kind);
        return {
          jobId: "job_sim_1",
          kind: r.kind,
          state: "queued",
          progress: 0,
          updatedAt: new Date().toISOString(),
        } as MediaJobStatus;
      },
      get: async () => {
        throw new Error("not used");
      },
      cancel: async () => {
        throw new Error("not used");
      },
      subscribe: () => () => undefined,
    };
    const { media, projectId } = await setup({ fallback });
    await media.submit({
      kind: "audio.cleanup",
      params: { assetId: "asset_any" as AssetId, operations: ["noise_reduction"], strength: "medium" },
      projectId,
      idempotencyKey: "cleanup-fallback-1",
    });
    expect(submitted).toEqual(["audio.cleanup"]);
  });

  it("refuses jobs that need FFmpeg before calling any provider when it is missing", async () => {
    const calls: string[] = [];
    const dir = await mkdtemp(join(tmpdir(), "tantra-gateway-media-"));
    dirs.push(dir);
    const service = createMediaService({
      outputDir: dir,
      ffmpeg: false,
      engine: {
        keys: { googleApiKey: "test-google" },
        fetch: (async (input: string | URL | Request) => {
          calls.push(String(input));
          return providers(input);
        }) as typeof fetch,
      },
    });
    const projectId = (await new EditorSim({ initial: referenceProject() }).getSnapshot()).project.id;
    await expect(
      service.port.submit({
        kind: "music.generate",
        params: { prompt: "calm piano", durationMs: 10_000, instrumentalOnly: true },
        projectId,
        idempotencyKey: "no-ffmpeg-1",
      }),
    ).rejects.toMatchObject({ error: { code: "TOOL_UNAVAILABLE" } });
    expect(calls).toEqual([]);
  });

  it("tells clients whether it runs real media jobs", async () => {
    const { app } = await setup();
    expect(await (await app.request("/health")).json()).toMatchObject({ media: true });
    const plain = createGateway({ languageModel: () => new MockLanguageModelV4() });
    expect(await (await plain.request("/health")).json()).toMatchObject({ media: false });
    expect((await plain.request("/v1/jobs/job_1")).status).toBe(404);
  });
});

describe("clean-up and transcription of a project clip", () => {
  const speech = new Blob([new Uint8Array([82, 73, 70, 70, 1, 2, 3])], { type: "audio/wav" });
  const voiceOf = async (editor: EditorSim) =>
    (await editor.getSnapshot()).assets.find((a) => a.mediaType === "audio")!;

  it("uploads the clip, then adds the transcript to it without a new asset", async () => {
    const read: string[] = [];
    const { editor, media, projectId } = await setup({
      readSource: async (assetId) => (read.push(assetId), { data: speech, name: "voice.wav" }),
    });
    const voice = await voiceOf(editor);
    const before = (await editor.getSnapshot()).assets.length;
    const job = await waitForTerminal(
      media,
      (
        await media.submit({
          kind: "speech.transcribe",
          params: { assetId: voice.id, wordTimestamps: false, diarize: false },
          projectId,
          idempotencyKey: "transcribe-1",
        })
      ).jobId,
      5000,
    );
    expect(job.state).toBe("succeeded");
    expect(read).toEqual([voice.id]);
    const after = await editor.getSnapshot();
    expect(after.assets).toHaveLength(before);
    expect(after.assets.find((a) => a.id === voice.id)?.transcript).toMatchObject({
      status: "ready",
      segments: [{ startMs: 500, endMs: 2250, text: "Welcome to Kalantra." }],
    });
  });

  it("cleans a copy of the clip: a new asset with its own file, the original kept", async () => {
    const { app, editor, media, projectId } = await setup({ readSource: async () => ({ data: speech }) });
    const voice = await voiceOf(editor);
    const job = await waitForTerminal(
      media,
      (
        await media.submit({
          kind: "audio.cleanup",
          params: { assetId: voice.id, operations: ["noise_reduction"], strength: "medium" },
          projectId,
          idempotencyKey: "cleanup-1",
        })
      ).jobId,
      5000,
    );
    expect(job.state).toBe("succeeded");
    const cleaned = job.result!.assetIds[0]!;
    expect(cleaned).not.toBe(voice.id);
    expect((await editor.getSnapshot()).assets.find((a) => a.id === cleaned)).toMatchObject({
      origin: "processed",
      derivedFromAssetId: voice.id,
    });
    expect((await app.request(media.fileUrl(cleaned)!)).status).toBe(200);
  });

  it("goes to the simulator when the page cannot read the clip", async () => {
    const submitted: string[] = [];
    const fallback: MediaToolsPort = {
      submit: async (r) => {
        submitted.push(r.kind);
        return {
          jobId: "job_sim_2",
          kind: r.kind,
          state: "queued",
          progress: 0,
          updatedAt: new Date().toISOString(),
        } as MediaJobStatus;
      },
      get: async () => {
        throw new Error("not used");
      },
      cancel: async () => {
        throw new Error("not used");
      },
      subscribe: () => () => undefined,
    };
    const { editor, media, projectId } = await setup({ fallback, readSource: async () => undefined });
    const voice = await voiceOf(editor);
    await media.submit({
      kind: "speech.transcribe",
      params: { assetId: voice.id, wordTimestamps: false, diarize: false },
      projectId,
      idempotencyKey: "transcribe-fallback-1",
    });
    expect(submitted).toEqual(["speech.transcribe"]);
  });

  it("takes uploads only for assets of the project, and only up to the size limit", async () => {
    const { app, editor, projectId } = await setup({ maxSourceBytes: 4 });
    const snapshot = await editor.getSnapshot();
    const post = (path: string, body: BodyInit, type = "application/json") =>
      app.request(path, { method: "POST", headers: { "content-type": type }, body });
    const base = `/v1/projects/${encodeURIComponent(projectId)}`;
    expect((await post(`${base}/assets/someone-elses/source`, speech, "audio/wav")).status).toBe(404); // no snapshot yet
    await post(`${base}/snapshot`, JSON.stringify(snapshot));
    expect((await post(`${base}/assets/someone-elses/source`, speech, "audio/wav")).status).toBe(404);
    const voice = snapshot.assets.find((a) => a.mediaType === "audio")!;
    expect((await post(`${base}/assets/${voice.id}/source`, speech, "audio/wav")).status).toBe(413);
    expect(
      (await post(`${base}/assets/${voice.id}/source`, new Blob([new Uint8Array([1, 2])]), "audio/wav"))
        .status,
    ).toBe(200);
  });
});

describe("media settings", () => {
  it("are off unless asked for, and prefer the media key over the model key", () => {
    expect(mediaConfigFromEnv({ GOOGLE_GENERATIVE_AI_API_KEY: "free" }, "/tmp/m")).toBeUndefined();
    const on = mediaConfigFromEnv(
      { TANTRA_MEDIA: "engine", GOOGLE_GENERATIVE_AI_API_KEY: "free", TANTRA_MEDIA_GOOGLE_API_KEY: "paid" },
      "/tmp/m",
    );
    expect(on?.keys.googleApiKey).toBe("paid");
    expect(() => mediaConfigFromEnv({ TANTRA_MEDIA: "engine" }, "/tmp/m")).toThrow(/needs a media key/);
    expect(() => mediaConfigFromEnv({ TANTRA_MEDIA: "yes" }, "/tmp/m")).toThrow(/engine or off/);
    const openaiImages = mediaConfigFromEnv(
      { TANTRA_MEDIA: "engine", OPENAI_API_KEY: "k", TANTRA_MEDIA_IMAGE_PROVIDER: "openai" },
      "/tmp/m",
    );
    expect(openaiImages?.imageProvider).toBe("openai");
    expect(() =>
      mediaConfigFromEnv(
        { TANTRA_MEDIA: "engine", OPENAI_API_KEY: "k", TANTRA_MEDIA_IMAGE_PROVIDER: "dalle" },
        "/tmp/m",
      ),
    ).toThrow(/google, openai, or fal/);
  });
});

describe("video provider and its price (#50)", () => {
  const env = { TANTRA_MEDIA: "engine", GOOGLE_GENERATIVE_AI_API_KEY: "g", FAL_KEY: "f" };
  const five: MediaJobRequest = {
    kind: "video.generate",
    projectId: "p1" as ProjectId,
    idempotencyKey: "k-12345678",
    params: { prompt: "waves", aspectRatio: "16:9", durationSeconds: 5 },
  };

  it("keeps Google unless fal.ai is chosen, and checks the choice has its key", () => {
    expect(mediaConfigFromEnv(env, "/tmp/m")?.videoProvider).toBe("google");
    expect(mediaConfigFromEnv({ ...env, TANTRA_MEDIA_VIDEO_PROVIDER: "fal" }, "/tmp/m")?.videoProvider).toBe(
      "fal",
    );
    expect(mediaConfigFromEnv({ TANTRA_MEDIA: "engine", FAL_KEY: "f" }, "/tmp/m")?.videoProvider).toBe("fal");
    expect(() => mediaConfigFromEnv({ ...env, TANTRA_MEDIA_VIDEO_PROVIDER: "kling" }, "/tmp/m")).toThrow(
      /google or fal/,
    );
    expect(() =>
      mediaConfigFromEnv(
        { TANTRA_MEDIA: "engine", OPENAI_API_KEY: "o", TANTRA_MEDIA_VIDEO_PROVIDER: "fal" },
        "/tmp/m",
      ),
    ).toThrow(/needs FAL_KEY/);
  });

  it("prices video at the rate of the provider the service uses", () => {
    const google = createMediaService({
      outputDir: "/tmp/m",
      engine: { keys: { googleApiKey: "g", falApiKey: "f" } },
    });
    const fal = createMediaService({
      outputDir: "/tmp/m",
      engine: { keys: { googleApiKey: "g", falApiKey: "f" }, videoProvider: "fal" },
    });
    expect(google.estimateCostUsd(five)).toBeCloseTo(0.35);
    expect(fal.estimateCostUsd(five)).toBeCloseTo(1.4);
  });
});
