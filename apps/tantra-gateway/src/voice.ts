/**
 * Voice routes of the reference gateway (contracts/voice.ts): speech to text
 * and text to speech, so provider keys stay on the server.
 *
 *   GET  /v1/voice/status       which services are configured
 *   POST /v1/voice/transcribe   raw audio -> { text }          (AI SDK `transcribe`; OpenAI by default)
 *   POST /v1/voice/speech       SpeechRequest -> audio stream  (ElevenLabs streaming HTTP API)
 *   GET  /v1/voice/voices       the voices of the speech account
 *
 * Text to speech calls ElevenLabs' HTTP streaming endpoint directly: the AI SDK's
 * streaming speech for ElevenLabs uses a WebSocket that authenticates with a
 * header Node's built-in WebSocket cannot send (ADR 0011).
 *
 * Cost: ElevenLabs bills per character and OpenAI per audio second. The client
 * speaks a short version of each reply (never whole plans or lists), text is
 * capped per request, audio size is capped, and a client that stops listening
 * (barge-in) aborts the upstream request so the rest is not generated.
 * Logs carry sizes and timings, never what was said.
 */
import type { Hono } from "hono";
import { transcribe, type TranscriptionModel } from "ai";
import {
  MAX_VOICE_AUDIO_BYTES,
  SpeechRequestSchema,
  type TranscriptionResponse,
  type VoiceError,
  type VoiceErrorCode,
  type VoiceInfo,
  type VoiceStatus,
} from "@kalantra/tantra-contracts";

/** Words the recognizer should expect: editing commands and Tantra's own vocabulary. */
export const TRANSCRIPTION_HINT =
  "Video editing commands for Tantra in Kalantra: trim, split, clip, timeline, track, b-roll, voice-over, close-up, fade, transition, apply, cancel, undo, assistant, copilot, autopilot.";

export interface Transcriber {
  provider: string;
  model: string;
  transcribe(audio: Uint8Array, mediaType: string, signal: AbortSignal): Promise<TranscriptionResponse>;
}

/** Speech to text through the AI SDK (any provider's transcription model). */
export function aiSdkTranscriber(options: {
  provider: string;
  modelId: string;
  model: TranscriptionModel;
  /** Provider options, e.g. { openai: { language: "en", prompt } }. */
  providerOptions?: Record<string, Record<string, string>>;
  maxRetries?: number;
}): Transcriber {
  return {
    provider: options.provider,
    model: options.modelId,
    async transcribe(audio, _mediaType, signal) {
      const result = await transcribe({
        model: options.model,
        audio,
        abortSignal: signal,
        maxRetries: options.maxRetries ?? 0,
        ...(options.providerOptions ? { providerOptions: options.providerOptions } : {}),
      });
      return {
        text: result.text.trim(),
        ...(result.language ? { language: result.language } : {}),
        ...(result.durationInSeconds !== undefined ? { durationSec: result.durationInSeconds } : {}),
      };
    },
  };
}

export interface SpeechProvider {
  provider: string;
  model: string;
  defaultVoiceId: string;
  /** Content-Type of the audio stream. */
  mediaType: string;
  stream(
    request: { text: string; voiceId?: string; speed: number; previousText?: string; nextText?: string },
    signal: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>>;
  voices(): Promise<VoiceInfo[]>;
}

/** Thrown by voice providers; carries the contract's error code. */
export class VoiceProviderError extends Error {
  constructor(
    readonly code: VoiceErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function providerFailure(service: string, status: number, detail: string): VoiceProviderError {
  if (status === 401 || status === 403) {
    return new VoiceProviderError("BAD_KEY", `${service} rejected the API key.`);
  }
  if (status === 429)
    return new VoiceProviderError("RATE_LIMITED", `${service} rate limit or quota reached.`);
  return new VoiceProviderError("PROVIDER_ERROR", `${service} error ${status}: ${detail.slice(0, 200)}`);
}

/** Content-Type for an ElevenLabs output_format such as mp3_44100_128 or pcm_24000. */
export function elevenLabsMediaType(format: string): string {
  if (format.startsWith("mp3")) return "audio/mpeg";
  if (format.startsWith("opus")) return "audio/ogg";
  if (format.startsWith("pcm")) return "audio/pcm";
  if (format.startsWith("ulaw")) return "audio/basic";
  return "application/octet-stream";
}

/** ElevenLabs text to speech over its streaming HTTP endpoint, one sentence per request. */
export function elevenLabsSpeech(options: {
  apiKey: string;
  model: string;
  defaultVoiceId: string;
  format: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}): SpeechProvider {
  const base = options.baseUrl ?? "https://api.elevenlabs.io";
  const fetcher = options.fetch ?? fetch;
  let voiceCache: { at: number; voices: VoiceInfo[] } | undefined;
  return {
    provider: "elevenlabs",
    model: options.model,
    defaultVoiceId: options.defaultVoiceId,
    mediaType: elevenLabsMediaType(options.format),
    async stream(request, signal) {
      const voice = request.voiceId ?? options.defaultVoiceId;
      const url = `${base}/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=${encodeURIComponent(options.format)}`;
      const res = await fetcher(url, {
        method: "POST",
        headers: { "xi-api-key": options.apiKey, "content-type": "application/json", accept: "audio/*" },
        body: JSON.stringify({
          text: request.text,
          model_id: options.model,
          ...(request.previousText ? { previous_text: request.previousText } : {}),
          ...(request.nextText ? { next_text: request.nextText } : {}),
          voice_settings: { stability: 0.5, similarity_boost: 0.75, speed: request.speed },
        }),
        signal,
      });
      if (!res.ok || !res.body) {
        throw providerFailure("ElevenLabs", res.status, await res.text().catch(() => ""));
      }
      return res.body;
    },
    async voices() {
      // The list rarely changes: fetch it at most every 10 minutes.
      if (voiceCache && Date.now() - voiceCache.at < 10 * 60_000) return voiceCache.voices;
      const res = await fetcher(`${base}/v1/voices`, { headers: { "xi-api-key": options.apiKey } });
      if (!res.ok) throw providerFailure("ElevenLabs", res.status, await res.text().catch(() => ""));
      const body = (await res.json()) as {
        voices?: Array<{ voice_id: string; name: string; labels?: { accent?: string; language?: string } }>;
      };
      const voices = (body.voices ?? []).map((v) => ({
        id: v.voice_id,
        name: v.name,
        language: v.labels?.language ?? v.labels?.accent ?? "",
      }));
      voiceCache = { at: Date.now(), voices };
      return voices;
    },
  };
}

export interface VoiceRouteOptions {
  transcriber?: Transcriber;
  speech?: SpeechProvider;
  log?: (entry: Record<string, unknown>) => void;
  now?: () => number;
}

const STATUS_OF: Record<VoiceErrorCode, 400 | 413 | 429 | 502 | 503> = {
  NOT_CONFIGURED: 503,
  INVALID_REQUEST: 400,
  TOO_LARGE: 413,
  BAD_KEY: 502,
  RATE_LIMITED: 429,
  PROVIDER_ERROR: 502,
};

const voiceError = (code: VoiceErrorCode, message: string): VoiceError => ({
  code,
  message,
  retryable: code === "RATE_LIMITED" || code === "PROVIDER_ERROR",
});

/**
 * Speech-to-text prices, USD per minute of audio (OpenAI pricing page, checked
 * 22 Dec 2026; audit v2 N-14). A model not listed is logged without a cost.
 * Speech output (ElevenLabs) is billed per character on the account's plan, so
 * it is logged as characters only.
 */
export const TRANSCRIPTION_USD_PER_MINUTE: Record<string, number> = {
  "gpt-transcribe": 0.0045,
  "gpt-4o-transcribe": 0.006,
  "gpt-4o-mini-transcribe": 0.003,
};

const AUDIO_TYPES = /^audio\/(webm|ogg|mp4|mpeg|wav|x-wav|m4a|x-m4a)\b/;

/** Mounts the /v1/voice routes on the gateway app (CORS for /v1/* is set by createGateway). */
export function mountVoiceRoutes(app: Hono, options: VoiceRouteOptions): void {
  const log = options.log ?? (() => undefined);
  const now = options.now ?? Date.now;

  const fail = (code: VoiceErrorCode, message: string) =>
    new Response(JSON.stringify(voiceError(code, message)), {
      status: STATUS_OF[code],
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  const failFrom = (route: string, error: unknown, started: number) => {
    if (error instanceof Error && error.name === "AbortError")
      return fail("PROVIDER_ERROR", "Request cancelled.");
    const known = error instanceof VoiceProviderError;
    const code: VoiceErrorCode = known ? error.code : "PROVIDER_ERROR";
    const message = known ? error.message : "The voice provider failed.";
    log({
      route,
      error: code,
      latencyMs: now() - started,
      detail: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 300) : String(error),
    });
    return fail(code, message);
  };

  app.get("/v1/voice/status", (c) => {
    const status: VoiceStatus = {
      transcription: options.transcriber
        ? { provider: options.transcriber.provider, model: options.transcriber.model }
        : null,
      speech: options.speech
        ? {
            provider: options.speech.provider,
            model: options.speech.model,
            defaultVoiceId: options.speech.defaultVoiceId,
          }
        : null,
    };
    return c.json(status);
  });

  app.post("/v1/voice/transcribe", async (c) => {
    const transcriber = options.transcriber;
    if (!transcriber) return fail("NOT_CONFIGURED", "No speech-to-text provider is configured.");
    const mediaType = (c.req.header("content-type") ?? "").toLowerCase();
    if (!AUDIO_TYPES.test(mediaType)) {
      return fail("INVALID_REQUEST", "Send the recording as the body, with an audio Content-Type.");
    }
    const declared = Number(c.req.header("content-length") ?? "0");
    if (declared > MAX_VOICE_AUDIO_BYTES) return fail("TOO_LARGE", "The recording is too long.");
    const audio = new Uint8Array(await c.req.arrayBuffer());
    if (audio.byteLength > MAX_VOICE_AUDIO_BYTES) return fail("TOO_LARGE", "The recording is too long.");
    // Too short to hold a word: answer without a paid call.
    if (audio.byteLength < 1000) return c.json({ text: "" } satisfies TranscriptionResponse);
    const started = now();
    try {
      const result = await transcriber.transcribe(audio, mediaType, c.req.raw.signal);
      log({
        route: "voice.transcribe",
        provider: transcriber.provider,
        model: transcriber.model,
        bytes: audio.byteLength,
        audioSec: result.durationSec,
        ...(result.durationSec !== undefined && TRANSCRIPTION_USD_PER_MINUTE[transcriber.model] !== undefined
          ? {
              costUsd: Number(
                ((result.durationSec / 60) * TRANSCRIPTION_USD_PER_MINUTE[transcriber.model]!).toFixed(6),
              ),
            }
          : {}),
        latencyMs: now() - started,
      });
      return c.json(result);
    } catch (error) {
      return failFrom("voice.transcribe", error, started);
    }
  });

  app.post("/v1/voice/speech", async (c) => {
    const speech = options.speech;
    if (!speech) return fail("NOT_CONFIGURED", "No text-to-speech provider is configured.");
    const parsed = SpeechRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) {
      return fail(
        "INVALID_REQUEST",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      );
    }
    const request = parsed.data;
    const started = now();
    try {
      // The client's abort (barge-in, or the page closing) aborts the upstream request too.
      const audio = await speech.stream(
        {
          text: request.text,
          speed: request.speed,
          ...(request.voiceId ? { voiceId: request.voiceId } : {}),
          ...(request.previousText ? { previousText: request.previousText } : {}),
          ...(request.nextText ? { nextText: request.nextText } : {}),
        },
        c.req.raw.signal,
      );
      log({
        route: "voice.speech",
        provider: speech.provider,
        model: speech.model,
        chars: [...request.text].length,
        firstByteMs: now() - started,
      });
      return new Response(audio, {
        status: 200,
        headers: { "content-type": speech.mediaType, "cache-control": "no-store" },
      });
    } catch (error) {
      return failFrom("voice.speech", error, started);
    }
  });

  app.get("/v1/voice/voices", async (c) => {
    if (!options.speech) return c.json({ voices: [], defaultVoiceId: null });
    const started = now();
    try {
      return c.json({ voices: await options.speech.voices(), defaultVoiceId: options.speech.defaultVoiceId });
    } catch (error) {
      return failFrom("voice.voices", error, started);
    }
  });
}
