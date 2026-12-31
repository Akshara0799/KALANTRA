import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AssetId, MediaJobRequest } from "@kalantra/tantra-contracts";
import type { ResolvedEngineContext } from "../types";
import { attachWords, segmentWords, transcribeAudio } from "./transcribe";
import { generateVideo } from "./video";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
});

async function context(answer: (url: string, body: FormData | undefined) => Response) {
  const dir = await mkdtemp(join(tmpdir(), "tantra-transcribe-"));
  dirs.push(dir);
  const file = join(dir, "voice.wav");
  await writeFile(file, new Uint8Array([82, 73, 70, 70]));
  const sent: FormData[] = [];
  const ctx: ResolvedEngineContext = {
    keys: { openaiApiKey: "test-openai", elevenlabsApiKey: "test-eleven", googleApiKey: "test-google" },
    outputDir: dir,
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const body = init?.body instanceof FormData ? init.body : undefined;
      if (body) sent.push(body);
      return answer(String(input), body);
    }) as typeof fetch,
    runFfmpeg: async () => undefined,
    requestTimeoutMs: 5_000,
    imageProvider: "google",
    transcribeProvider: "openai",
    resolveAssetPath: async () => file,
  };
  return { ctx, sent };
}

const request = (wordTimestamps: boolean): Extract<MediaJobRequest, { kind: "speech.transcribe" }> => ({
  kind: "speech.transcribe",
  projectId: "p" as never,
  idempotencyKey: "tx",
  params: { assetId: "a" as AssetId, wordTimestamps, diarize: false },
});

describe("word timings", () => {
  it("puts OpenAI's words into the segments they belong to", () => {
    const segments = attachWords(
      [
        { startMs: 0, endMs: 1000, text: "Hello there." },
        { startMs: 1000, endMs: 2000, text: "Welcome." },
      ],
      [
        { startMs: 0, endMs: 400, text: "Hello" },
        { startMs: 450, endMs: 980, text: "there." },
        { startMs: 990, endMs: 1500, text: "Welcome." }, // middle after 1000: the second segment
      ],
    );
    expect(segments.map((s) => s.words?.map((w) => w.text))).toEqual([["Hello", "there."], ["Welcome."]]);
  });

  it("groups ElevenLabs words at sentence ends, pauses and new speakers", () => {
    const w = (text: string, startMs: number, endMs: number, speaker = "s0") => ({
      text,
      startMs,
      endMs,
      speaker,
    });
    const words = [
      w("Hi", 0, 200),
      w("all.", 250, 500),
      w("Today", 600, 900),
      w("we", 950, 1000),
      w("launch", 2000, 2400), // 1 s pause
      w("Yes!", 2500, 2800, "s1"), // new speaker
    ];
    const kept = segmentWords(words, true);
    expect(kept.map((s) => [s.text, s.startMs, s.endMs, s.speaker])).toEqual([
      ["Hi all.", 0, 500, "s0"],
      ["Today we", 600, 1000, "s0"],
      ["launch", 2000, 2400, "s0"],
      ["Yes!", 2500, 2800, "s1"],
    ]);
    expect(kept[0]!.words).toEqual([
      { text: "Hi", startMs: 0, endMs: 200 },
      { text: "all.", startMs: 250, endMs: 500 },
    ]);
    expect(segmentWords(words, false)[0]).not.toHaveProperty("words");
  });

  it("asks OpenAI for word times only when the job asks for them", async () => {
    const { ctx, sent } = await context(() =>
      Response.json({
        language: "en",
        segments: [{ start: 0.5, end: 2.25, text: " Welcome to Kalantra." }],
        words: [
          { word: "Welcome", start: 0.5, end: 1.0 },
          { word: "to", start: 1.05, end: 1.2 },
          { word: "Kalantra.", start: 1.25, end: 2.25 },
        ],
      }),
    );
    const plain = await transcribeAudio(request(false), ctx, new AbortController().signal);
    expect(plain.segments).toEqual([{ startMs: 500, endMs: 2250, text: "Welcome to Kalantra." }]);
    expect(sent[0]!.getAll("timestamp_granularities[]")).toEqual(["segment"]);

    const timed = await transcribeAudio(request(true), ctx, new AbortController().signal);
    expect(sent[1]!.getAll("timestamp_granularities[]")).toEqual(["segment", "word"]);
    expect(timed.segments[0]!.words).toEqual([
      { startMs: 500, endMs: 1000, text: "Welcome" },
      { startMs: 1050, endMs: 1200, text: "to" },
      { startMs: 1250, endMs: 2250, text: "Kalantra." },
    ]);
  });

  it("drops ElevenLabs spacing and sound events", async () => {
    const { ctx } = await context(() =>
      Response.json({
        language_code: "en",
        text: "Hello (laughs) there.",
        words: [
          { text: "Hello", start: 0, end: 0.4, type: "word" },
          { text: " ", start: 0.4, end: 0.45, type: "spacing" },
          { text: "(laughs)", start: 0.45, end: 0.9, type: "audio_event" },
          { text: "there.", start: 0.95, end: 1.3, type: "word" },
        ],
      }),
    );
    const out = await transcribeAudio(
      request(true),
      { ...ctx, transcribeProvider: "elevenlabs" },
      new AbortController().signal,
    );
    expect(out.segments).toEqual([
      {
        startMs: 0,
        endMs: 1300,
        text: "Hello there.",
        words: [
          { startMs: 0, endMs: 400, text: "Hello" },
          { startMs: 950, endMs: 1300, text: "there." },
        ],
      },
    ]);
  });
});

describe("video lengths", () => {
  it("asks Omni for long clips, and Veo (no Omni on the key) refuses lengths it cannot make", async () => {
    const bodies: unknown[] = [];
    const { ctx } = await context(() => new Response("not found", { status: 404 }));
    const omniMissing = {
      ...ctx,
      fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response("not found", { status: 404 });
      }) as typeof fetch,
    };
    await expect(
      generateVideo(
        { prompt: "waves", aspectRatio: "16:9", durationSeconds: 12 },
        omniMissing,
        "v1",
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      error: { code: "TOOL_UNAVAILABLE", message: expect.stringContaining("5 to 8") },
    });
    expect(bodies).toHaveLength(1); // Omni was asked (for 12 s); Veo was not called
    expect(bodies[0]).toMatchObject({ response_format: { duration: "12s" } });
  });
});
