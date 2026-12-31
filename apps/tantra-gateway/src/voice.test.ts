/**
 * Voice routes with the REAL adapters (AI SDK OpenAI transcription, the
 * ElevenLabs streaming client) and a fake fetch: the exact upstream requests,
 * error mapping, size limits and abort propagation. No API keys needed.
 */
import { describe, expect, it } from "vitest";
import { createOpenAI } from "@ai-sdk/openai";
import {
  MAX_VOICE_AUDIO_BYTES,
  TranscriptionResponseSchema,
  VoiceErrorSchema,
  VoiceListSchema,
  VoiceStatusSchema,
} from "@kalantra/tantra-contracts";
import { voiceConfigFromEnv } from "./config";
import { createGateway } from "./gateway";
import { TRANSCRIPTION_HINT, aiSdkTranscriber, elevenLabsSpeech, type VoiceRouteOptions } from "./voice";

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return respond(String(input), init);
  }) as typeof fetch;
  return { fn, calls };
}

const notUsed = () => {
  throw new Error("languageModel is not used by the voice routes");
};

function gateway(voice: Omit<VoiceRouteOptions, "log" | "now">) {
  const logs: Array<Record<string, unknown>> = [];
  const app = createGateway({ languageModel: notUsed, voice, log: (e) => logs.push(e) });
  return { app, logs };
}

const speechOf = (fetch: typeof globalThis.fetch) =>
  elevenLabsSpeech({
    apiKey: "el-test-key",
    model: "eleven_v4_turbo",
    defaultVoiceId: "VoiceDefault01",
    format: "mp3_44100_128",
    fetch,
  });

const audioBody = (bytes = 4000) => new Uint8Array(bytes).fill(7);

describe("voice status", () => {
  it("reports no providers when none is configured", async () => {
    const { app } = gateway({});
    const status = VoiceStatusSchema.parse(await (await app.request("/v1/voice/status")).json());
    expect(status).toEqual({ transcription: null, speech: null });
  });
});

describe("speech to text", () => {
  it("sends the recording to OpenAI transcription with the vocabulary hint and returns the text", async () => {
    const upstream = fakeFetch(() =>
      Response.json({ text: " Trim the opening shot. ", language: "english", duration: 2.4 }),
    );
    const openai = createOpenAI({ apiKey: "test-key", fetch: upstream.fn });
    const { app, logs } = gateway({
      transcriber: aiSdkTranscriber({
        provider: "openai",
        modelId: "gpt-transcribe",
        model: openai.transcription("gpt-transcribe"),
        providerOptions: { openai: { prompt: TRANSCRIPTION_HINT, language: "en" } },
      }),
    });
    const res = await app.request("/v1/voice/transcribe", {
      method: "POST",
      headers: { "content-type": "audio/webm;codecs=opus" },
      body: audioBody(),
    });
    expect(res.status).toBe(200);
    const body = TranscriptionResponseSchema.parse(await res.json());
    expect(body.text).toBe("Trim the opening shot.");

    expect(upstream.calls).toHaveLength(1);
    expect(upstream.calls[0]!.url).toBe("https://api.openai.com/v1/audio/transcriptions");
    const form = upstream.calls[0]!.init.body as FormData;
    expect(form.get("model")).toBe("gpt-transcribe");
    expect(form.get("prompt")).toBe(TRANSCRIPTION_HINT);
    expect(form.get("language")).toBe("en");
    expect(form.get("file")).toBeInstanceOf(Blob);
    // Logs carry sizes and timings, never the words.
    expect(JSON.stringify(logs)).not.toContain("opening shot");
    expect(logs[0]).toMatchObject({ route: "voice.transcribe", bytes: 4000 });
    // 2.4 s at $0.0045 per minute (N-14).
    expect(logs[0]).toMatchObject({ audioSec: 2.4, costUsd: 0.00018 });
  });

  it("answers a recording too short to hold a word without calling the provider", async () => {
    const upstream = fakeFetch(() => Response.json({ text: "should not be called" }));
    const openai = createOpenAI({ apiKey: "test-key", fetch: upstream.fn });
    const { app } = gateway({
      transcriber: aiSdkTranscriber({
        provider: "openai",
        modelId: "gpt-transcribe",
        model: openai.transcription("gpt-transcribe"),
      }),
    });
    const res = await app.request("/v1/voice/transcribe", {
      method: "POST",
      headers: { "content-type": "audio/webm" },
      body: audioBody(200),
    });
    expect(await res.json()).toEqual({ text: "" });
    expect(upstream.calls).toHaveLength(0);
  });

  it("rejects a missing provider, a non-audio body and an oversized recording", async () => {
    const none = gateway({});
    const notConfigured = await none.app.request("/v1/voice/transcribe", {
      method: "POST",
      headers: { "content-type": "audio/webm" },
      body: audioBody(),
    });
    expect(notConfigured.status).toBe(503);
    expect(VoiceErrorSchema.parse(await notConfigured.json())).toMatchObject({
      code: "NOT_CONFIGURED",
      retryable: false,
    });

    const transcriber = {
      provider: "fake",
      model: "fake",
      transcribe: async () => ({ text: "x" }),
    };
    const { app } = gateway({ transcriber });
    const json = await app.request("/v1/voice/transcribe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(json.status).toBe(400);
    const big = await app.request("/v1/voice/transcribe", {
      method: "POST",
      headers: { "content-type": "audio/webm" },
      body: audioBody(MAX_VOICE_AUDIO_BYTES + 1),
    });
    expect(big.status).toBe(413);
    expect((await big.json()).code).toBe("TOO_LARGE");
  });
});

describe("text to speech", () => {
  const mp3 = new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]);

  it("streams ElevenLabs audio with the voice, model, speed and neighbouring sentences", async () => {
    const upstream = fakeFetch(
      () => new Response(mp3, { status: 200, headers: { "content-type": "audio/mpeg" } }),
    );
    const { app, logs } = gateway({ speech: speechOf(upstream.fn) });
    const res = await app.request("/v1/voice/speech", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Here's the plan.",
        voiceId: "VoicePicked99",
        speed: 1.1,
        previousText: "Okay.",
        nextText: "Say apply or cancel.",
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(mp3);

    const call = upstream.calls[0]!;
    expect(call.url).toBe(
      "https://api.elevenlabs.io/v1/text-to-speech/VoicePicked99/stream?output_format=mp3_44100_128",
    );
    expect((call.init.headers as Record<string, string>)["xi-api-key"]).toBe("el-test-key");
    expect(JSON.parse(String(call.init.body))).toEqual({
      text: "Here's the plan.",
      model_id: "eleven_v4_turbo",
      previous_text: "Okay.",
      next_text: "Say apply or cancel.",
      voice_settings: { stability: 0.5, similarity_boost: 0.75, speed: 1.1 },
    });
    expect(logs[0]).toMatchObject({ route: "voice.speech", chars: 16 });
    expect(JSON.stringify(logs)).not.toContain("the plan");
  });

  it("uses the default voice and speed when the client sends none", async () => {
    const upstream = fakeFetch(() => new Response(mp3));
    const { app } = gateway({ speech: speechOf(upstream.fn) });
    await app.request("/v1/voice/speech", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Done." }),
    });
    expect(upstream.calls[0]!.url).toContain("/v1/text-to-speech/VoiceDefault01/stream");
    expect(JSON.parse(String(upstream.calls[0]!.init.body)).voice_settings.speed).toBe(1);
  });

  it("validates the request before any paid call", async () => {
    const upstream = fakeFetch(() => new Response(mp3));
    const { app } = gateway({ speech: speechOf(upstream.fn) });
    for (const body of [
      { text: "" },
      { text: "x".repeat(1001) },
      { text: "Hi", voiceId: "../etc" },
      { text: "Hi", speed: 3 },
    ]) {
      const res = await app.request("/v1/voice/speech", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
    }
    expect(upstream.calls).toHaveLength(0);
  });

  it("maps provider failures to contract errors", async () => {
    for (const [status, code, http] of [
      [401, "BAD_KEY", 502],
      [429, "RATE_LIMITED", 429],
      [500, "PROVIDER_ERROR", 502],
    ] as const) {
      const upstream = fakeFetch(() => new Response("nope", { status }));
      const { app } = gateway({ speech: speechOf(upstream.fn) });
      const res = await app.request("/v1/voice/speech", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Hi" }),
      });
      expect(res.status).toBe(http);
      const error = VoiceErrorSchema.parse(await res.json());
      expect(error.code).toBe(code);
      expect(error.message).not.toContain("el-test-key");
    }
  });

  it("aborts the upstream request when the client stops listening (barge-in)", async () => {
    let upstreamSignal: AbortSignal | undefined;
    const upstream = fakeFetch((_url, init) => {
      upstreamSignal = init.signal ?? undefined;
      // Audio that keeps coming until aborted.
      const body = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => undefined) });
      return new Response(body);
    });
    const { app } = gateway({ speech: speechOf(upstream.fn) });
    const controller = new AbortController();
    const res = await app.request("/v1/voice/speech", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "A long answer." }),
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    controller.abort();
    expect(upstreamSignal?.aborted).toBe(true);
  });
});

describe("voices", () => {
  it("lists the account's voices and caches the list", async () => {
    const upstream = fakeFetch(() =>
      Response.json({
        voices: [
          { voice_id: "v1", name: "George", labels: { accent: "british" } },
          { voice_id: "v2", name: "Asha", labels: { language: "hi" } },
        ],
      }),
    );
    const { app } = gateway({ speech: speechOf(upstream.fn) });
    const list = VoiceListSchema.parse(await (await app.request("/v1/voice/voices")).json());
    expect(list).toEqual({
      voices: [
        { id: "v1", name: "George", language: "british" },
        { id: "v2", name: "Asha", language: "hi" },
      ],
      defaultVoiceId: "VoiceDefault01",
    });
    await app.request("/v1/voice/voices");
    expect(upstream.calls).toHaveLength(1);
  });

  it("returns an empty list without a speech provider", async () => {
    const { app } = gateway({});
    expect(await (await app.request("/v1/voice/voices")).json()).toEqual({
      voices: [],
      defaultVoiceId: null,
    });
  });
});

describe("voice configuration from the environment", () => {
  it("turns each direction on with its provider key", () => {
    expect(voiceConfigFromEnv({})).toEqual({});
    expect(voiceConfigFromEnv({ OPENAI_API_KEY: "k", TANTRA_STT_LANGUAGE: "en" })).toEqual({
      transcription: { provider: "openai", model: "gpt-transcribe", language: "en" },
    });
    expect(voiceConfigFromEnv({ ELEVENLABS_API_KEY: "k", TANTRA_TTS_MODEL: "eleven_flash_v2_5" })).toEqual({
      speech: {
        provider: "elevenlabs",
        model: "eleven_flash_v2_5",
        voiceId: "JBFqnCBsd6RMkjVDRZzb",
        format: "mp3_44100_128",
      },
    });
    expect(voiceConfigFromEnv({ OPENAI_API_KEY: "k", ELEVENLABS_API_KEY: "k", TANTRA_VOICE: "off" })).toEqual(
      {},
    );
    expect(() => voiceConfigFromEnv({ ELEVENLABS_API_KEY: "k", TANTRA_TTS_FORMAT: "mp3/../x" })).toThrow(
      /TANTRA_TTS_FORMAT/,
    );
  });
});
