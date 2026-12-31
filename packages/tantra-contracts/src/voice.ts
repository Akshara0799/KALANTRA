/**
 * Wire contract for Tantra's voice: speech to text and text to speech through
 * the gateway, so provider keys never reach the browser (same rule as
 * model-gateway.ts). Voice only changes how the user talks to Tantra; every
 * request still goes through the TantraSession pipeline.
 *
 * Routes (reference gateway, apps/tantra-gateway):
 *   GET  /v1/voice/status       which voice services are configured
 *   POST /v1/voice/transcribe   raw audio body (Content-Type audio/webm, ogg, mp4 or wav) -> TranscriptionResponse
 *   POST /v1/voice/speech       SpeechRequest -> audio stream (Content-Type of the audio format)
 *   GET  /v1/voice/voices       VoiceList
 * Errors on every route are a VoiceError with a 4xx or 5xx status.
 */
import { z } from "zod";

export const VOICE_CONTRACT_VERSION = "0.1.0";

/** Longest recording the gateway accepts, in bytes (about 2 minutes of compressed speech). */
export const MAX_VOICE_AUDIO_BYTES = 8 * 1024 * 1024;
/** Longest text spoken in one speech request. The client speaks a reply sentence by sentence. */
export const MAX_SPEECH_CHARS = 1000;

export const VoiceStatusSchema = z.object({
  transcription: z
    .object({ provider: z.string(), model: z.string() })
    .nullable()
    .describe(
      "Null when no speech-to-text provider is configured; the client then uses the browser's recognizer.",
    ),
  speech: z
    .object({ provider: z.string(), model: z.string(), defaultVoiceId: z.string() })
    .nullable()
    .describe(
      "Null when no text-to-speech provider is configured; the client then uses the browser's voices.",
    ),
});
export type VoiceStatus = z.infer<typeof VoiceStatusSchema>;

export const TranscriptionResponseSchema = z.object({
  text: z.string().describe("What was said; empty when the recording held no speech."),
  language: z.string().optional().describe("Detected language (ISO 639-1), when the provider reports it."),
  durationSec: z.number().min(0).optional(),
});
export type TranscriptionResponse = z.infer<typeof TranscriptionResponseSchema>;

export const SpeechRequestSchema = z.object({
  text: z.string().trim().min(1).max(MAX_SPEECH_CHARS),
  voiceId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional()
    .describe("Provider voice id; the gateway's default voice when absent."),
  speed: z.number().min(0.7).max(1.2).default(1),
  previousText: z
    .string()
    .max(MAX_SPEECH_CHARS)
    .optional()
    .describe("The sentence spoken before this one, so intonation flows across requests."),
  nextText: z
    .string()
    .max(MAX_SPEECH_CHARS)
    .optional()
    .describe("The sentence that follows, for the same reason."),
});
export type SpeechRequest = z.input<typeof SpeechRequestSchema>;

export const VoiceInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  language: z.string().describe("Accent or language label from the provider; may be empty."),
});
export type VoiceInfo = z.infer<typeof VoiceInfoSchema>;

export const VoiceListSchema = z.object({
  voices: z.array(VoiceInfoSchema),
  defaultVoiceId: z.string().nullable(),
});
export type VoiceList = z.infer<typeof VoiceListSchema>;

export const VoiceErrorCodeSchema = z.enum([
  "NOT_CONFIGURED", // no provider for this direction: use the browser's own speech
  "INVALID_REQUEST",
  "TOO_LARGE",
  "BAD_KEY", // the provider rejected the gateway's key
  "RATE_LIMITED",
  "PROVIDER_ERROR",
]);
export type VoiceErrorCode = z.infer<typeof VoiceErrorCodeSchema>;

export const VoiceErrorSchema = z.object({
  code: VoiceErrorCodeSchema,
  message: z.string(),
  retryable: z.boolean(),
});
export type VoiceError = z.infer<typeof VoiceErrorSchema>;
