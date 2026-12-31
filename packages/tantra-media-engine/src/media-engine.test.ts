import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mediaToolsPortChecks, referenceProject, waitForTerminal } from "@kalantra/tantra-conformance";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import type { AssetId, ProjectId } from "@kalantra/tantra-contracts";
import { MediaEngine, generateVideo } from "./index";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tantra-media-engine-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

function mockFetch(): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/v1/sound-generation")) {
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    }
    if (url.includes("/v1/images/generations")) {
      const b64 = Buffer.from([137, 80, 78, 71]).toString("base64");
      return new Response(JSON.stringify({ data: [{ b64_json: b64 }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes(":predict?") || url.includes("flash-image:generateContent")) {
      const b64 = Buffer.from([137, 80, 78, 71]).toString("base64");
      return new Response(
        JSON.stringify({
          predictions: [{ bytesBase64Encoded: b64 }],
          candidates: [{ content: { parts: [{ inlineData: { data: b64 } }] } }],
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    if (url.includes("/v1/audio-isolation")) {
      return new Response(new Uint8Array([5, 6, 7, 8]), { status: 200 });
    }
    if (url.includes("/v1/audio/transcriptions")) {
      return new Response(
        JSON.stringify({
          language: "en",
          segments: [{ start: 0.5, end: 2.25, text: "Welcome to Kalantra." }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/v1beta/interactions?")) {
      return new Response(JSON.stringify({ id: "inter_omni_1", status: "in_progress" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/v1beta/interactions/inter_omni_1")) {
      return new Response(
        JSON.stringify({
          status: "completed",
          steps: [
            {
              type: "model_output",
              content: [
                {
                  type: "video",
                  mime_type: "video/mp4",
                  data: Buffer.from([0, 0, 0, 24]).toString("base64"),
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("lyria-3.5:generateContent")) {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "audio/mpeg",
                      data: Buffer.from([1, 2, 3, 4]).toString("base64"),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("veo-2.0-generate-001:predictLongRunning")) {
      return new Response(JSON.stringify({ name: "operations/veo-op-1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("operations/veo-op-1")) {
      return new Response(
        JSON.stringify({
          done: true,
          response: {
            generateVideoResponse: {
              generatedSamples: [{ video: { uri: "https://example.com/veo.mp4" } }],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("example.com/veo.mp4")) {
      return new Response(new Uint8Array([0, 0, 0, 24]), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

const mockFfmpeg = async (args: string[]) => {
  const out = args[args.length - 1]!;
  await writeFile(out, new Uint8Array([82, 73, 70, 70]));
};

describe("MediaEngine conformance", () => {
  for (const check of mediaToolsPortChecks(async () => {
    const dir = await makeTempDir();
    const editor = new EditorSim({ initial: referenceProject() });
    const port = new MediaEngine({
      outputDir: dir,
      keys: {
        openaiApiKey: "test-openai",
        googleApiKey: "test-google",
        elevenlabsApiKey: "test-eleven",
      },
      registerAsset: (a) => editor.registerAsset(a),
      getSnapshot: () => editor.getSnapshot(),
      fetch: mockFetch(),
      runFfmpeg: mockFfmpeg,
    });
    const snapshot = await editor.getSnapshot();
    return {
      port,
      projectId: snapshot.project.id,
      assetIds: async () => (await editor.getSnapshot()).assets.map((a) => a.id),
    };
  })) {
    it(`${check.id}: ${check.requirement}`, () => check.run());
  }
});

describe("MediaEngine providers", () => {
  it("generates images with OpenAI and Google Imagen", async () => {
    const dir = await makeTempDir();
    const editor = new EditorSim({ initial: referenceProject() });
    const projectId = (await editor.getSnapshot()).project.id;

    const openaiEngine = new MediaEngine({
      outputDir: dir,
      keys: { openaiApiKey: "test-openai" },
      imageProvider: "openai",
      registerAsset: (a) => editor.registerAsset(a),
      getSnapshot: () => editor.getSnapshot(),
      fetch: mockFetch(),
    });
    const s1 = await openaiEngine.submit({
      kind: "image.generate",
      projectId,
      idempotencyKey: "img-openai-1",
      params: { prompt: "futuristic city", aspectRatio: "16:9", count: 1 },
    });
    const r1 = await waitForTerminal(openaiEngine, s1.jobId, 5_000);
    expect(r1.state).toBe("succeeded");
    expect(r1.result?.provenance.provider).toBe("openai");

    const googleEngine = new MediaEngine({
      outputDir: dir,
      keys: { googleApiKey: "test-google" },
      imageProvider: "google",
      registerAsset: (a) => editor.registerAsset(a),
      getSnapshot: () => editor.getSnapshot(),
      fetch: mockFetch(),
    });
    const s2 = await googleEngine.submit({
      kind: "image.generate",
      projectId,
      idempotencyKey: "img-google-1",
      params: { prompt: "sunset mountains", aspectRatio: "9:16", count: 1 },
    });
    const r2 = await waitForTerminal(googleEngine, s2.jobId, 5_000);
    expect(r2.state).toBe("succeeded");
    expect(r2.result?.provenance.provider).toBe("google");
  });

  it("cleans audio non-destructively and transcribes with millisecond timings", async () => {
    const dir = await makeTempDir();
    const sourceFile = join(dir, "voice.wav");
    await writeFile(sourceFile, new Uint8Array([82, 73, 70, 70]));

    const editor = new EditorSim({ initial: referenceProject() });
    const snap = await editor.getSnapshot();
    const audioAsset = snap.assets.find((a) => a.mediaType === "audio") ?? snap.assets[0]!;

    const engine = new MediaEngine({
      outputDir: dir,
      keys: { openaiApiKey: "test-openai", elevenlabsApiKey: "test-eleven" },
      registerAsset: (a) => editor.registerAsset(a),
      getSnapshot: () => editor.getSnapshot(),
      resolveAssetPath: async (id) => (id === audioAsset.id ? sourceFile : undefined),
      fetch: mockFetch(),
      runFfmpeg: mockFfmpeg,
    });

    const cleanJob = await engine.submit({
      kind: "audio.cleanup",
      projectId: snap.project.id as ProjectId,
      idempotencyKey: "clean-audio-1",
      params: {
        assetId: audioAsset.id as AssetId,
        operations: ["noise_reduction", "speech_enhancement"],
        strength: "medium",
      },
    });
    const cleanRes = await waitForTerminal(engine, cleanJob.jobId, 5_000);
    expect(cleanRes.state).toBe("succeeded");
    expect(cleanRes.result?.assetIds[0]).not.toBe(audioAsset.id);

    const txJob = await engine.submit({
      kind: "speech.transcribe",
      projectId: snap.project.id as ProjectId,
      idempotencyKey: "tx-audio-1",
      params: { assetId: audioAsset.id as AssetId, wordTimestamps: false, diarize: false },
    });
    const txRes = await waitForTerminal(engine, txJob.jobId, 5_000);
    expect(txRes.state).toBe("succeeded");
    const updatedSnap = await editor.getSnapshot();
    const updatedAsset = updatedSnap.assets.find((a) => a.id === audioAsset.id);
    expect(updatedAsset?.transcript?.status).toBe("ready");
    expect(updatedAsset?.transcript?.segments[0]).toEqual({
      startMs: 500,
      endMs: 2250,
      text: "Welcome to Kalantra.",
    });
  });

  it("generates video with Google Gemini Omni 1.2 Flash", async () => {
    const dir = await makeTempDir();
    const out = await generateVideo(
      { prompt: "neon drone shot", aspectRatio: "16:9", durationSeconds: 5 },
      {
        keys: { googleApiKey: "test-google" },
        outputDir: dir,
        fetchImpl: mockFetch(),
        runFfmpeg: mockFfmpeg,
        requestTimeoutMs: 10_000,
        imageProvider: "google",
        transcribeProvider: "openai",
      },
      "vid_test_1",
      new AbortController().signal,
    );
    expect(out.provider).toBe("google");
    expect(out.model).toBe("gemini-omni-1.2-flash");
    expect(out.filePath).toContain("vid_test_1.mp4");
  });

  it("asks Omni as documented and takes the clip from its direct answer, without polling", async () => {
    const dir = await makeTempDir();
    const calls: Array<{ url: string; body?: unknown }> = [];
    const clip = Buffer.from([0, 0, 0, 32, 102, 116, 121, 112]);
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return Response.json({
        id: "v1_direct",
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [{ type: "video", mime_type: "video/mp4", data: clip.toString("base64") }],
          },
        ],
      });
    }) as typeof fetch;
    const ctx = {
      keys: { googleApiKey: "test-google" },
      outputDir: dir,
      fetchImpl,
      runFfmpeg: mockFfmpeg,
      requestTimeoutMs: 10_000,
      imageProvider: "google" as const,
      transcribeProvider: "openai" as const,
    };
    const out = await generateVideo(
      { prompt: "waves at sunset", aspectRatio: "9:16", durationSeconds: 6 },
      ctx,
      "vid_direct_1",
      new AbortController().signal,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toMatchObject({
      model: "gemini-omni-1.2-flash",
      response_format: { type: "video", aspect_ratio: "9:16", duration: "6s" },
    });
    expect(calls[0]!.body).not.toHaveProperty("response_modalities");
    expect(new Uint8Array(await readFile(out.filePath))).toEqual(new Uint8Array(clip));
  });

  it("reports Google's reason when Omni fails", async () => {
    const dir = await makeTempDir();
    const fetchImpl = (async () =>
      Response.json({
        id: "v1_failed",
        status: "failed",
        error: { message: "The prompt was blocked by safety filters." },
      })) as unknown as typeof fetch;
    await expect(
      generateVideo(
        { prompt: "waves at sunset", aspectRatio: "16:9", durationSeconds: 5 },
        {
          keys: { googleApiKey: "test-google" },
          outputDir: dir,
          fetchImpl,
          runFfmpeg: mockFfmpeg,
          requestTimeoutMs: 10_000,
          imageProvider: "google",
          transcribeProvider: "openai",
        },
        "vid_failed_1",
        new AbortController().signal,
      ),
    ).rejects.toThrow(/blocked by safety filters/);
  });

  it("generates music with Google Lyria 3.5 when ElevenLabs key is absent", async () => {
    const dir = await makeTempDir();
    const editor = new EditorSim({ initial: referenceProject() });
    const snap = await editor.getSnapshot();
    const engine = new MediaEngine({
      outputDir: dir,
      keys: { googleApiKey: "test-google" },
      registerAsset: (a) => editor.registerAsset(a),
      getSnapshot: () => editor.getSnapshot(),
      fetch: mockFetch(),
      runFfmpeg: mockFfmpeg,
    });
    const job = await engine.submit({
      kind: "music.generate",
      projectId: snap.project.id as ProjectId,
      idempotencyKey: "lyria-music-1",
      params: { prompt: "calm piano", durationMs: 10_000, instrumentalOnly: true },
    });
    const res = await waitForTerminal(engine, job.jobId, 5_000);
    expect(res.state).toBe("succeeded");
    expect(res.result?.provenance.provider).toBe("google");
    expect(res.result?.provenance.model).toBe("lyria-3.5");
  });
});
