/**
 * Local gateway server: `pnpm gateway`.
 *
 * Reads settings from the environment or the repo-root .env (never commit it):
 *   TANTRA_PROVIDER=anthropic  with ANTHROPIC_API_KEY             (default)
 *   TANTRA_PROVIDER=google     with GOOGLE_GENERATIVE_AI_API_KEY
 *   TANTRA_PROVIDER=openai     with OPENAI_API_KEY
 *   TANTRA_MODEL / TANTRA_MODEL_<ROUTE> to choose models, TANTRA_SERVICE_TIER=flex
 *   for the cheaper, slower tier (see config.ts).
 *   TANTRA_GATEWAY_HOST (default 127.0.0.1), TANTRA_GATEWAY_TOKEN, TANTRA_RATE_LIMIT: who may call it.
 *   TANTRA_MEDIA=engine: real media jobs through Person 3's engine (media.ts, mediaConfigFromEnv).
 */
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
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
  gatewayAccessFromEnv,
  providerRetriesFromEnv,
  routesFromEnv,
  serviceTierFromEnv,
  voiceConfigFromEnv,
  type Provider,
} from "./config";
import { createGateway } from "./gateway";
import { createMediaService, ffmpegAvailable, ffmpegRunner, mediaConfigFromEnv } from "./media";
import { engineCostUsd } from "@kalantra/tantra-media-engine";
import { TRANSCRIPTION_HINT, aiSdkTranscriber, elevenLabsSpeech } from "./voice";

const envFile = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

let routes;
let providerRetries;
let serviceTier;
let voiceConfig;
let access;
let mediaConfig;
try {
  mediaConfig = mediaConfigFromEnv(process.env, join(tmpdir(), "tantra-media"));
  access = gatewayAccessFromEnv(process.env);
  voiceConfig = voiceConfigFromEnv(process.env);
  routes = routesFromEnv(process.env);
  providerRetries = providerRetriesFromEnv(process.env);
  serviceTier = serviceTierFromEnv(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const providersInUse = new Set<Provider>(ROUTES.map((r) => routes[r].provider));
for (const provider of providersInUse) {
  if (!process.env[API_KEY_ENV[provider]]) {
    console.error(
      `${API_KEY_ENV[provider]} is not set (a route uses ${provider}). Put it in the repo-root .env (see .env.example).`,
    );
    process.exit(1);
  }
}

const factories: Record<Provider, (model: string) => LanguageModel> = {
  anthropic: (() => {
    const anthropic = createAnthropic();
    return (model: string) => anthropic(model);
  })(),
  google: (() => {
    const google = createGoogle();
    return (model: string) => google(model);
  })(),
  openai: (() => {
    // The Responses API (the provider's default): structured outputs, reasoning effort, cache breakpoints.
    const openai = createOpenAI();
    return (model: string) => openai(model);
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

const hasFfmpeg = mediaConfig ? await ffmpegAvailable(mediaConfig.ffmpeg) : false;

const port = Number(process.env.TANTRA_GATEWAY_PORT ?? 8787);
const app = createGateway({
  routes,
  languageModel: (provider, model) => factories[provider](model),
  allowedOrigins: (process.env.TANTRA_ALLOWED_ORIGINS ?? "http://localhost:5173").split(","),
  log: (entry) => console.log(JSON.stringify(entry)),
  providerRetries,
  serviceTier,
  voice,
  ...(access.token ? { accessToken: access.token } : {}),
  rateLimitPerMinute: access.rateLimitPerMinute,
  ...(mediaConfig
    ? {
        media: {
          service: createMediaService({
            outputDir: mediaConfig.outputDir,
            engine: {
              keys: mediaConfig.keys,
              runFfmpeg: ffmpegRunner(mediaConfig.ffmpeg),
              ...(mediaConfig.imageProvider ? { imageProvider: mediaConfig.imageProvider } : {}),
              ...(mediaConfig.videoProvider ? { videoProvider: mediaConfig.videoProvider } : {}),
            },
            ffmpeg: hasFfmpeg,
          }),
          // The server's own estimate with the providers in use, checked against each job's limit.
          estimateCostUsd: (request) =>
            engineCostUsd(request, mediaConfig.videoProvider ? { video: mediaConfig.videoProvider } : {}),
        },
      }
    : {}),
});

serve({ fetch: app.fetch, port, hostname: access.host }, (info) => {
  console.log(`Tantra gateway listening on http://${access.host}:${info.port}`);
  console.log(
    `  access: ${access.token ? "token required" : "this machine only (no token)"}, rate limit ${access.rateLimitPerMinute > 0 ? `${access.rateLimitPerMinute}/min per client` : "off"}`,
  );
  for (const route of ROUTES) {
    const r = routes[route];
    console.log(`  ${route.padEnd(10)} ${r.provider}/${r.model} (effort ${r.effort})`);
  }
  console.log(`  provider retries per call: ${providerRetries}`);
  console.log(
    `  media jobs: ${mediaConfig ? `media engine (${Object.keys(mediaConfig.keys).join(", ")}), files in ${mediaConfig.outputDir}${hasFfmpeg ? "" : "; no FFmpeg (TANTRA_FFMPEG): images only, other jobs refused before any cost"}` : "off (the panel simulates media; TANTRA_MEDIA=engine turns them on)"}`,
  );
  console.log(
    `  voice: speech to text ${voiceConfig.transcription ? `openai/${voiceConfig.transcription.model}` : "browser (no OPENAI_API_KEY)"}, text to speech ${voiceConfig.speech ? `elevenlabs/${voiceConfig.speech.model}` : "browser (no ELEVENLABS_API_KEY)"}`,
  );
  console.log(
    `  service tier: ${serviceTier}${serviceTier === "flex" && providersInUse.has("anthropic") ? " (not available on Anthropic; standard used)" : ""}`,
  );
});
