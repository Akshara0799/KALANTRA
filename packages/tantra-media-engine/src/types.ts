import {
  tantraError,
  type Asset,
  type ErrorCode,
  type MediaJobKind,
  type MediaJobRequest,
  type ProjectSnapshot,
} from "@kalantra/tantra-contracts";
import { PortError, type Clock } from "@kalantra/tantra-core";

export interface MediaEngineKeys {
  googleApiKey?: string;
  openaiApiKey?: string;
  elevenlabsApiKey?: string;
  falApiKey?: string;
  keladosUrl?: string;
  keladosApiKey?: string;
}

export interface MediaEngineOptions {
  /** API keys; defaults to process.env (GOOGLE_GENERATIVE_AI_API_KEY, OPENAI_API_KEY, ELEVENLABS_API_KEY). */
  keys?: MediaEngineKeys;
  /** Directory where generated/processed media files are written. */
  outputDir: string;
  /** Registers or updates a project asset (e.g. EditorSim.registerAsset or Person 2's asset store). */
  registerAsset: (asset: Asset) => void;
  /** Reads the current project snapshot for source asset lookup. */
  getSnapshot: () => Promise<ProjectSnapshot>;
  /** Resolves an AssetId to a local file path on disk (for audio.cleanup and speech.transcribe). */
  resolveAssetPath?: (assetId: string) => Promise<string | undefined>;
  /** Records a local file path for a newly created AssetId. */
  onAssetFile?: (assetId: string, filePath: string) => void;
  /**
   * Preferred image provider when several keys are present. Default: Google when its key is
   * set, else OpenAI, else fal.ai.
   */
  imageProvider?: "openai" | "google" | "fal";
  /**
   * Video provider. Default: Google (Gemini Omni, Veo) when its key is set, else fal.ai (Kling).
   * The price differs (ENGINE_VIDEO_USD_PER_SECOND): use engineCostUsd with the same provider.
   */
  videoProvider?: VideoProvider;
  /** How often a queued job is polled (fal.ai video). Default 3 s; tests pass 0. */
  pollIntervalMs?: number;
  /** Preferred transcription provider when both keys are present. Defaults to "openai". */
  transcribeProvider?: "openai" | "elevenlabs";
  /** Injectable fetch for testing. */
  fetch?: typeof fetch;
  /** Injectable FFmpeg runner for testing. */
  runFfmpeg?: (args: string[], signal?: AbortSignal) => Promise<void>;
  /** Injectable clock for testing. */
  clock?: Clock;
  /** Per-request network timeout in ms. Default 120_000. */
  requestTimeoutMs?: number;
  /**
   * Put into every job and asset id (`job_eng_<prefix>1`). Ids count from 1 in each
   * engine, so a service that outlives one engine (a restart, one engine per project)
   * gives each a different prefix: an editor never sees the same id twice. Default "".
   */
  idPrefix?: string;
}

export interface ResolvedEngineContext {
  keys: MediaEngineKeys;
  outputDir: string;
  fetchImpl: typeof fetch;
  runFfmpeg: (args: string[], signal?: AbortSignal) => Promise<void>;
  requestTimeoutMs: number;
  imageProvider: "openai" | "google" | "fal";
  /** Resolved video provider; undefined: chosen from the keys (resolveVideoProvider). */
  videoProvider?: VideoProvider;
  /** How often a queued job is polled (fal.ai video). Default 3 s; tests pass 0. */
  pollIntervalMs?: number;
  transcribeProvider: "openai" | "elevenlabs";
  resolveAssetPath?: (assetId: string) => Promise<string | undefined>;
}

export type VideoProvider = "google" | "fal";

/** Video price a second by provider. fal.ai Kling 2.1 Master: about $0.28 a second (fal.ai and
 * Replicate pricing pages, read 31 Dec 2026), four times Gemini Omni. */
export const ENGINE_VIDEO_USD_PER_SECOND: Record<VideoProvider, number> = { google: 0.07, fal: 0.28 };

/** The video provider the engine uses with these keys: the preferred one if its key is set. */
export function resolveVideoProvider(
  keys: MediaEngineKeys,
  preferred?: VideoProvider,
): VideoProvider | undefined {
  if (preferred === "fal" && keys.falApiKey) return "fal";
  if (preferred === "google" && keys.googleApiKey) return "google";
  return keys.googleApiKey ? "google" : keys.falApiKey ? "fal" : undefined;
}

/** The engine's cost for a request, with the video provider in use (Google prices otherwise). */
export function engineCostUsd(req: MediaJobRequest, providers: { video?: VideoProvider } = {}): number {
  if (req.kind === "video.generate" && providers.video)
    return ENGINE_VIDEO_USD_PER_SECOND[providers.video] * req.params.durationSeconds;
  return ENGINE_COST_USD[req.kind](req);
}

export const ENGINE_COST_USD: Record<MediaJobKind, (req: MediaJobRequest) => number> = {
  "image.generate": (req) => 0.04 * (req.kind === "image.generate" ? req.params.count : 1),
  // Gemini Omni 1.2 Flash at 720p: about $0.07 a second (5,792 output tokens a second at $12 per
  // million; ai.google.dev/gemini-api/docs/omni, read 24 Dec 2026).
  "video.generate": (req) => 0.07 * (req.kind === "video.generate" ? req.params.durationSeconds : 5),
  "music.generate": (req) =>
    req.kind === "music.generate" ? 0.1 * Math.ceil(req.params.durationMs / 30_000) : 0,
  "audio.cleanup": (req) =>
    req.kind === "audio.cleanup" && req.params.operations.includes("speech_enhancement") ? 0.02 : 0,
  "speech.transcribe": () => 0.01,
};

export function keysFromEnv(env: Record<string, string | undefined> = process.env): MediaEngineKeys {
  const falKey = env.FAL_KEY || env.FAL_API_KEY;
  return {
    ...(env.GOOGLE_GENERATIVE_AI_API_KEY ? { googleApiKey: env.GOOGLE_GENERATIVE_AI_API_KEY } : {}),
    ...(env.OPENAI_API_KEY ? { openaiApiKey: env.OPENAI_API_KEY } : {}),
    ...(env.ELEVENLABS_API_KEY ? { elevenlabsApiKey: env.ELEVENLABS_API_KEY } : {}),
    ...(falKey ? { falApiKey: falKey } : {}),
    ...(env.KELADOS_URL ? { keladosUrl: env.KELADOS_URL } : {}),
    ...(env.KELADOS_API_KEY ? { keladosApiKey: env.KELADOS_API_KEY } : {}),
  };
}

export function mapHttpError(provider: string, status: number, detail: string): PortError {
  let code: ErrorCode = "JOB_FAILED";
  let retryable = false;
  if (status === 401 || status === 403) {
    code = "PERMISSION_DENIED";
  } else if (status === 402) {
    code = "PROVIDER_QUOTA_EXCEEDED";
  } else if (status === 429) {
    code = "RATE_LIMITED";
    retryable = true;
  } else if (status === 408 || status === 504) {
    code = "PROVIDER_TIMEOUT";
    retryable = true;
  } else if (status === 503) {
    code = "TOOL_UNAVAILABLE";
    retryable = true;
  } else if (status >= 500) {
    code = "JOB_FAILED";
    retryable = true;
  }
  return new PortError({
    ...tantraError(code, `${provider} returned HTTP ${status}: ${detail.slice(0, 300)}`),
    retryable,
  });
}

export function mapFetchError(provider: string, error: unknown): PortError {
  if (error instanceof PortError) return error;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return new PortError({
      ...tantraError("PROVIDER_TIMEOUT", `${provider} request timed out or was aborted.`),
      retryable: true,
    });
  }
  const cause = error instanceof Error && error.cause ? ` (${String(error.cause)})` : "";
  return new PortError({
    ...tantraError("TOOL_UNAVAILABLE", `${provider} request failed: ${String(error)}${cause}`),
    retryable: true,
  });
}
