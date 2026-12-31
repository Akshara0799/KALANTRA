import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AssetId, MediaJobRequest, ProjectId } from "@kalantra/tantra-contracts";
import { PortError } from "@kalantra/tantra-core";
import { cleanupAudio } from "./providers/audio-cleanup";
import { transformAudioFile } from "./providers/audio-lab";
import { generateImages } from "./providers/image";
import { generateMusic } from "./providers/music";
import { transcribeAudio } from "./providers/transcribe";
import { generateSpeechAudio } from "./providers/tts";
import { generateVideo } from "./providers/video";
import {
  ENGINE_COST_USD,
  keysFromEnv,
  mapFetchError,
  mapHttpError,
  type ResolvedEngineContext,
} from "./types";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tantra-providers-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

const mockFfmpeg = async (args: string[]) => {
  const out = args[args.length - 1]!;
  await writeFile(out, new Uint8Array([82, 73, 70, 70]));
};

function makeCtx(dir: string, overrides: Partial<ResolvedEngineContext> = {}): ResolvedEngineContext {
  return {
    keys: { googleApiKey: "g-key", openaiApiKey: "o-key", elevenlabsApiKey: "sk_test" },
    outputDir: dir,
    fetchImpl: (async () => new Response("not mocked", { status: 404 })) as typeof fetch,
    runFfmpeg: mockFfmpeg,
    requestTimeoutMs: 5_000,
    imageProvider: "google",
    transcribeProvider: "openai",
    ...overrides,
  };
}

describe("types & error mapping", () => {
  it("extracts keys from env and computes cost estimates", () => {
    const keys = keysFromEnv({
      GOOGLE_GENERATIVE_AI_API_KEY: "gk",
      OPENAI_API_KEY: "ok",
      ELEVENLABS_API_KEY: "ek",
    });
    expect(keys).toEqual({ googleApiKey: "gk", openaiApiKey: "ok", elevenlabsApiKey: "ek" });
    expect(keysFromEnv({})).toEqual({});

    const pid = "proj_1" as ProjectId;
    expect(
      ENGINE_COST_USD["image.generate"]({
        kind: "image.generate",
        projectId: pid,
        idempotencyKey: "k-12345678",
        params: { prompt: "sky", aspectRatio: "16:9", count: 2 },
      }),
    ).toBe(0.08);
    expect(
      ENGINE_COST_USD["video.generate"]({
        kind: "video.generate",
        projectId: pid,
        idempotencyKey: "k-12345678",
        params: { prompt: "sky", aspectRatio: "16:9", durationSeconds: 5 },
      }),
    ).toBeCloseTo(0.35);
    expect(
      ENGINE_COST_USD["audio.cleanup"]({
        kind: "audio.cleanup",
        projectId: pid,
        idempotencyKey: "k-12345678",
        params: { assetId: "a1" as AssetId, operations: ["speech_enhancement"], strength: "medium" },
      }),
    ).toBe(0.02);
    expect(
      ENGINE_COST_USD["audio.cleanup"]({
        kind: "audio.cleanup",
        projectId: pid,
        idempotencyKey: "k-12345678",
        params: { assetId: "a1" as AssetId, operations: ["noise_reduction"], strength: "medium" },
      }),
    ).toBe(0);
  });

  it("maps HTTP and fetch errors to TantraError codes", () => {
    expect(mapHttpError("P", 401, "bad").error.code).toBe("PERMISSION_DENIED");
    expect(mapHttpError("P", 402, "quota").error.code).toBe("PROVIDER_QUOTA_EXCEEDED");
    expect(mapHttpError("P", 429, "rate").error.retryable).toBe(true);
    expect(mapHttpError("P", 504, "timeout").error.code).toBe("PROVIDER_TIMEOUT");
    expect(mapHttpError("P", 503, "down").error.code).toBe("TOOL_UNAVAILABLE");
    expect(mapHttpError("P", 500, "err").error.retryable).toBe(true);

    const portErr = new PortError({ code: "JOB_FAILED", message: "boom", retryable: false });
    expect(mapFetchError("P", portErr)).toBe(portErr);

    const timeoutErr = new Error("timed out");
    timeoutErr.name = "TimeoutError";
    expect(mapFetchError("P", timeoutErr).error.code).toBe("PROVIDER_TIMEOUT");

    const netErr = new Error("fetch failed", { cause: "ECONNRESET" });
    expect(mapFetchError("P", netErr).error.message).toContain("ECONNRESET");
  });
});

describe("image provider", () => {
  const baseReq = (count = 1): Extract<MediaJobRequest, { kind: "image.generate" }> => ({
    kind: "image.generate",
    projectId: "p1" as ProjectId,
    idempotencyKey: "img-key-1234",
    params: { prompt: "neon city", aspectRatio: "16:9", style: "cyberpunk", count },
  });

  it("handles OpenAI url download and missing key error", async () => {
    const dir = await makeTempDir();
    await expect(
      generateImages(baseReq(), makeCtx(dir, { keys: {} }), "j1", new AbortController().signal),
    ).rejects.toThrow(/No image generation API key/);

    const ctx = makeCtx(dir, {
      imageProvider: "openai",
      fetchImpl: (async (url: string | URL | Request) => {
        if (String(url).includes("/v1/images/generations")) {
          return new Response(JSON.stringify({ data: [{ url: "https://cdn.example/img.png" }] }), {
            status: 200,
          });
        }
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      }) as typeof fetch,
    });
    const out = await generateImages(baseReq(), ctx, "j2", new AbortController().signal);
    expect(out[0]!.provider).toBe("openai");
    expect(out[0]!.model).toBe("gpt-image-2");
  });

  it("falls back from 503 on gemini-2.5-flash-image to gemini-3.1-flash-image with referenceAssetId", async () => {
    const dir = await makeTempDir();
    const refFile = join(dir, "ref.png");
    await writeFile(refFile, new Uint8Array([137, 80, 78, 71]));

    const ctx = makeCtx(dir, {
      resolveAssetPath: async () => refFile,
      fetchImpl: (async (url: string | URL | Request) => {
        if (String(url).includes("gemini-2.5-flash-image")) {
          return new Response("busy", { status: 503 });
        }
        return new Response(
          JSON.stringify({
            candidates: [
              { content: { parts: [{ inlineData: { data: Buffer.from("png").toString("base64") } }] } },
            ],
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    });
    const req = baseReq();
    req.params.referenceAssetId = "asset_ref" as AssetId;
    const out = await generateImages(req, ctx, "j3", new AbortController().signal);
    expect(out[0]!.model).toBe("gemini-3.1-flash-image");
  });

  it("generates text-to-image and reference-guided images via fal.ai", async () => {
    const dir = await makeTempDir();
    const refImg = join(dir, "ref.png");
    await writeFile(refImg, new Uint8Array([137, 80, 78, 71]));
    const calls: string[] = [];
    const ctx = makeCtx(dir, {
      imageProvider: "fal",
      keys: { falApiKey: "fal-test-key" },
      resolveAssetPath: async () => refImg,
      fetchImpl: (async (url: string | URL | Request) => {
        const s = String(url);
        calls.push(s);
        if (s.includes("fal.run/fal-ai/")) {
          return new Response(JSON.stringify({ images: [{ url: "https://fal.media/out.png" }] }), {
            status: 200,
          });
        }
        return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
      }) as typeof fetch,
    });
    const req1 = baseReq();
    const out1 = await generateImages(req1, ctx, "jfal1", new AbortController().signal);
    expect(out1[0]!.provider).toBe("fal");
    expect(out1[0]!.model).toBe("fal-ai/flux-pro/v1.1");

    const req2 = baseReq();
    req2.params.referenceAssetId = "asset_ref" as AssetId;
    const out2 = await generateImages(req2, ctx, "jfal2", new AbortController().signal);
    expect(out2[0]!.model).toBe("fal-ai/flux-pro/kontext");
    expect(calls.some((c) => c.includes("flux-pro/kontext"))).toBe(true);
  });
});

describe("video provider", () => {
  it("supports reference video, audio muxing, and URI download", async () => {
    const dir = await makeTempDir();
    const refVid = join(dir, "clip.mp4");
    const song = join(dir, "song.wav");
    await writeFile(refVid, new Uint8Array([0, 0, 0, 1]));
    await writeFile(song, new Uint8Array([82, 73, 70, 70]));

    let pollCount = 0;
    const ctx = makeCtx(dir, {
      resolveAssetPath: async (id) => (id === "v1" ? refVid : id === "a1" ? song : undefined),
      fetchImpl: (async (url: string | URL | Request) => {
        const s = String(url);
        if (s.includes("/v1beta/interactions?")) {
          return new Response(JSON.stringify({ id: "int_1" }), { status: 200 });
        }
        if (s.includes("/v1beta/interactions/int_1")) {
          pollCount++;
          if (pollCount === 1)
            return new Response(JSON.stringify({ status: "in_progress" }), { status: 200 });
          return new Response(
            JSON.stringify({
              status: "completed",
              steps: [{ content: [{ type: "video", uri: "https://cdn.example/out.mp4" }] }],
            }),
            { status: 200 },
          );
        }
        return new Response(new Uint8Array([0, 0, 0, 24]), { status: 200 });
      }) as typeof fetch,
    });

    const out = await generateVideo(
      {
        prompt: "neon rain",
        aspectRatio: "9:16",
        durationSeconds: 5,
        referenceAssetId: "v1",
        audioAssetId: "a1",
      },
      ctx,
      "vid1",
      new AbortController().signal,
    );
    expect(out.filePath).toContain("vid1.mp4");
    expect(out.model).toBe("gemini-omni-1.2-flash");
  }, 10_000);

  it("falls back to Veo on 404 and handles missing key", async () => {
    const dir = await makeTempDir();
    await expect(
      generateVideo({ prompt: "sky" }, makeCtx(dir, { keys: {} }), "v0", new AbortController().signal),
    ).rejects.toThrow(/GOOGLE_GENERATIVE_AI_API_KEY/);

    const ctx = makeCtx(dir, {
      fetchImpl: (async (url: string | URL | Request) => {
        const s = String(url);
        if (s.includes("/v1beta/interactions")) return new Response("not found", { status: 404 });
        if (s.includes("predictLongRunning"))
          return new Response(JSON.stringify({ name: "op/1" }), { status: 200 });
        if (s.includes("/op/1")) {
          return new Response(
            JSON.stringify({
              done: true,
              response: {
                generateVideoResponse: {
                  generatedSamples: [{ video: { uri: "https://cdn.example/v.mp4" } }],
                },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(new Uint8Array([0, 0, 0, 1]), { status: 200 });
      }) as typeof fetch,
    });
    const out = await generateVideo({ prompt: "sky" }, ctx, "v_veo", new AbortController().signal);
    expect(out.model).toBe("veo-2.0-generate-001");
  });
});

describe("music, tts, audio-cleanup, audio-lab, and transcribe providers", () => {
  it("generates music via ElevenLabs and Lyria with basedOnAssetId", async () => {
    const dir = await makeTempDir();
    const baseAudio = join(dir, "base.mp3");
    await writeFile(baseAudio, new Uint8Array([1, 2, 3]));

    const elevenOut = await generateMusic(
      {
        kind: "music.generate",
        projectId: "p1" as ProjectId,
        idempotencyKey: "m-12345678",
        params: {
          prompt: "piano",
          durationMs: 10_000,
          mood: "calm",
          genre: "ambient",
          tempoBpm: 80,
          instrumentalOnly: true,
        },
      },
      makeCtx(dir, {
        fetchImpl: (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })) as typeof fetch,
      }),
      "m1",
      new AbortController().signal,
    );
    expect(elevenOut.provider).toBe("elevenlabs");

    const lyriaOut = await generateMusic(
      {
        kind: "music.generate",
        projectId: "p1" as ProjectId,
        idempotencyKey: "m-87654321",
        params: {
          prompt: "faster",
          durationMs: 8_000,
          instrumentalOnly: true,
          basedOnAssetId: "a_base" as AssetId,
        },
      },
      makeCtx(dir, {
        keys: { googleApiKey: "g-key" },
        resolveAssetPath: async () => baseAudio,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              candidates: [
                { content: { parts: [{ inlineData: { data: Buffer.from("mp3").toString("base64") } }] } },
              ],
            }),
            { status: 200 },
          )) as typeof fetch,
      }),
      "m2",
      new AbortController().signal,
    );
    expect(lyriaOut.model).toBe("lyria-3.5");
  });

  it("generates TTS audio and transforms/cleans audio", async () => {
    const dir = await makeTempDir();
    const src = join(dir, "voice.wav");
    await writeFile(src, new Uint8Array([82, 73, 70, 70]));

    const keladosOut = await generateSpeechAudio(
      { text: "Hello from Kelados", voiceName: "af_heart" },
      makeCtx(dir, {
        keys: { keladosUrl: "http://127.0.0.1:8880", keladosApiKey: "kel_test" },
        fetchImpl: (async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })) as typeof fetch,
      }),
      "tts_kel",
      new AbortController().signal,
    );
    expect(keladosOut.provider).toBe("kelados");
    expect(keladosOut.model).toBe("kokoro-82m");

    const oaiTtsOut = await generateSpeechAudio(
      { text: "Hello from OpenAI", voiceName: "alloy" },
      makeCtx(dir, {
        keys: { openaiApiKey: "o-key" },
        fetchImpl: (async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })) as typeof fetch,
      }),
      "tts_oai",
      new AbortController().signal,
    );
    expect(oaiTtsOut.provider).toBe("openai");
    expect(oaiTtsOut.model).toBe("tts-1");

    const ttsOut = await generateSpeechAudio(
      { text: "Hello", voiceName: "Kore", style: "warm" },
      makeCtx(dir, {
        keys: { googleApiKey: "g-key" },
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              candidates: [
                { content: { parts: [{ inlineData: { data: Buffer.from("pcm").toString("base64") } }] } },
              ],
            }),
            { status: 200 },
          )) as typeof fetch,
      }),
      "tts1",
      new AbortController().signal,
    );
    expect(ttsOut.model).toBe("gemini-2.5-flash-preview-tts");

    const cleanOut = await cleanupAudio(
      {
        kind: "audio.cleanup",
        projectId: "p1" as ProjectId,
        idempotencyKey: "cl-1234567",
        params: {
          assetId: "a1" as AssetId,
          operations: ["hum_removal", "hiss_reduction", "noise_reduction", "loudness_normalisation"],
          strength: "strong",
        },
      },
      makeCtx(dir, { resolveAssetPath: async () => src }),
      "cl1",
      new AbortController().signal,
    );
    expect(cleanOut.provider).toBe("ffmpeg");

    const txOut = await transformAudioFile(
      { assetId: "a1", pitchSemitones: 2, speed: 1.2, format: "mp3", separation: "center_vocals" },
      makeCtx(dir, { resolveAssetPath: async () => src }),
      "tx1",
      new AbortController().signal,
    );
    expect(txOut.format).toBe("mp3");
  });

  it("transcribes video via FFmpeg extraction and supports ElevenLabs Scribe", async () => {
    const dir = await makeTempDir();
    const vid = join(dir, "talk.mp4");
    await writeFile(vid, new Uint8Array([0, 0, 0, 1]));

    const openaiTx = await transcribeAudio(
      {
        kind: "speech.transcribe",
        projectId: "p1" as ProjectId,
        idempotencyKey: "tx-1234567",
        params: { assetId: "v1" as AssetId, language: "en-US", wordTimestamps: false, diarize: false },
      },
      makeCtx(dir, {
        resolveAssetPath: async () => vid,
        fetchImpl: (async () =>
          new Response(JSON.stringify({ language: "en", text: "Hello world." }), {
            status: 200,
          })) as typeof fetch,
      }),
      new AbortController().signal,
    );
    expect(openaiTx.segments[0]!.text).toBe("Hello world.");

    const elevenTx = await transcribeAudio(
      {
        kind: "speech.transcribe",
        projectId: "p1" as ProjectId,
        idempotencyKey: "tx-7654321",
        params: { assetId: "v1" as AssetId, language: "en-US", wordTimestamps: true, diarize: true },
      },
      makeCtx(dir, {
        transcribeProvider: "elevenlabs",
        resolveAssetPath: async () => vid,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              language_code: "en",
              text: "Hi there",
              words: [
                { text: "Hi", start: 0.1, end: 0.3 },
                { text: "there", start: 0.4, end: 0.8 },
              ],
            }),
            { status: 200 },
          )) as typeof fetch,
      }),
      new AbortController().signal,
    );
    expect(elevenTx.provider).toBe("elevenlabs");
    expect(elevenTx.segments[0]).toMatchObject({ startMs: 100, endMs: 800, text: "Hi there" });
  });
});
