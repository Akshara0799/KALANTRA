import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { serve } from "@hono/node-server";
import type { LanguageModel } from "ai";
import {
  API_KEY_ENV,
  ROUTES,
  aiSdkTranscriber,
  createMediaService,
  elevenLabsSpeech,
  ffmpegAvailable,
  ffmpegRunner,
  mediaConfigFromEnv,
  providerRetriesFromEnv,
  routesFromEnv,
  serviceTierFromEnv,
  TRANSCRIPTION_HINT,
  voiceConfigFromEnv,
  type GatewayOptions,
  type MediaService,
  type Provider,
} from "@kalantra/tantra-gateway";
import { createApp } from "./app.js";
import { installLogRedaction } from "./redact.js";

// Before anything is logged: keys and tokens never reach the logs.
installLogRedaction();

const envFile = join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const port = Number(process.env.PORT ?? 8788);
const host = process.env.HOST ?? "127.0.0.1";
const mediaStorageDir = process.env.MEDIA_STORAGE_DIR ?? "./data/media";

// --- Optional Media Engine (Person 3) ---
let mediaService: MediaService | undefined;
let hasFfmpeg = false;
try {
  const mediaConfig = mediaConfigFromEnv(process.env, join(mediaStorageDir, "generated"));
  if (mediaConfig) {
    hasFfmpeg = await ffmpegAvailable(mediaConfig.ffmpeg);
    mediaService = createMediaService({
      outputDir: mediaConfig.outputDir,
      engine: {
        keys: mediaConfig.keys,
        runFfmpeg: ffmpegRunner(mediaConfig.ffmpeg),
        ...(mediaConfig.imageProvider ? { imageProvider: mediaConfig.imageProvider } : {}),
        ...(mediaConfig.videoProvider ? { videoProvider: mediaConfig.videoProvider } : {}),
      },
      ffmpeg: hasFfmpeg,
    });
  }
} catch (error) {
  console.warn(`Media engine disabled: ${error instanceof Error ? error.message : String(error)}`);
}

// --- Optional Unified Model & Voice Gateway ---
let gatewayOptions: Omit<GatewayOptions, "authorize" | "allowedOrigins" | "media" | "governance"> | undefined;
try {
  const routes = routesFromEnv(process.env);
  const providersInUse = new Set<Provider>(ROUTES.map((r) => routes[r].provider));
  const missingKey = [...providersInUse].find((p) => !process.env[API_KEY_ENV[p]]);
  if (!missingKey) {
    const providerRetries = providerRetriesFromEnv(process.env);
    const serviceTier = serviceTierFromEnv(process.env);
    const voiceConfig = voiceConfigFromEnv(process.env);

    const factories: Record<Provider, (model: string) => LanguageModel> = {
      anthropic: (() => {
        const client = createAnthropic();
        return (model: string) => client(model);
      })(),
      google: (() => {
        const client = createGoogle();
        return (model: string) => client(model);
      })(),
      openai: (() => {
        const client = createOpenAI();
        return (model: string) => client(model);
      })(),
    };

    const voice = {
      ...(voiceConfig.transcription
        ? {
            transcriber: aiSdkTranscriber({
              provider: "openai",
              modelId: voiceConfig.transcription.model,
              model: createOpenAI().transcription(voiceConfig.transcription.model),
              providerOptions: {
                openai: {
                  prompt: TRANSCRIPTION_HINT,
                  ...(voiceConfig.transcription.language ? { language: voiceConfig.transcription.language } : {}),
                },
              },
              maxRetries: providerRetries,
            }),
          }
        : {}),
      ...(voiceConfig.speech
        ? {
            speech: elevenLabsSpeech({
              apiKey: process.env.ELEVENLABS_API_KEY ?? "",
              model: voiceConfig.speech.model,
              defaultVoiceId: voiceConfig.speech.voiceId,
              format: voiceConfig.speech.format,
            }),
          }
        : {}),
    };

    gatewayOptions = {
      routes,
      languageModel: (provider: Provider, model: string) => factories[provider](model),
      providerRetries,
      serviceTier,
      voice,
      rateLimitPerMinute: Number(process.env.TANTRA_RATE_LIMIT ?? 120),
    };
  } else {
    console.warn(`Model gateway disabled: ${API_KEY_ENV[missingKey]} is not set.`);
  }
} catch (error) {
  console.warn(`Model gateway disabled: ${error instanceof Error ? error.message : String(error)}`);
}

const app = createApp(undefined, {
  mediaStorageDir,
  ffmpegAvailable: hasFfmpeg,
  ...(mediaService ? { mediaService } : {}),
  ...(gatewayOptions ? { gateway: gatewayOptions } : {}),
});

serve({ fetch: app.fetch, port, hostname: host }, (info) => {
  console.log(`Kalantra Studio unified backend listening on http://${host}:${info.port}`);
  console.log(
    `  media engine: ${mediaService ? (hasFfmpeg ? "ON (full audio/video/image)" : "ON (images only; FFmpeg missing)") : "OFF (set TANTRA_MEDIA=engine + keys)"}`,
  );
  console.log(`  model gateway: ${gatewayOptions ? "ON (/v1/tantra/model + /v1/voice/*)" : "OFF"}`);
  console.log(`  tantra storage: ON (/v1/projects/:id/tantra/*)`);
});
