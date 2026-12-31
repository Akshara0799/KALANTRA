/**
 * Route -> provider/model/effort configuration (ADR 0005).
 *
 * The client names a route; only the gateway decides which provider and model
 * serve it, so switching models needs no client release.
 *
 * Environment (see .env.example):
 *   TANTRA_PROVIDER            anthropic (default) | google | openai
 *   TANTRA_MODEL               model for every route (default per provider)
 *   TANTRA_MODEL_<ROUTE>       per-route override, e.g. TANTRA_MODEL_PLAN
 *   TANTRA_EFFORT_<ROUTE>      per-route effort override: low | medium | high | xhigh | max
 *   TANTRA_SERVICE_TIER        standard (default) | flex: flex is cheaper and slower
 *                              (OpenAI and Gemini; Anthropic has no flex tier)
 *
 * Every provider is first-class: each has a profile below (default model, key,
 * effort per route), provider options in the gateway, and prices. Effort is
 * provider-neutral: the AI SDK's `reasoning` setting maps it to each provider's
 * native control and rounds to the nearest level a model supports.
 */
import type { ModelRoute } from "@kalantra/tantra-contracts";

export const PROVIDERS = ["anthropic", "google", "openai"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const SERVICE_TIERS = ["standard", "flex"] as const;
export type ServiceTier = (typeof SERVICE_TIERS)[number];
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export interface RouteConfig {
  provider: Provider;
  model: string;
  effort: Effort;
  /** Thinking counts toward this limit on reasoning models, so leave room for it. */
  maxOutputTokens: number;
  /**
   * Tried in order when the route's own model is unavailable (outage, rate limit,
   * timeout) before any output was sent (audit SEC-02). Never used after a refusal.
   */
  fallbacks?: readonly ModelChoice[];
}

export interface ModelChoice {
  provider: Provider;
  model: string;
}

/** "report" is reserved: Tantra does not call it (ADR 0009, audit DEAD-01); it stays configurable. */
export const ROUTES: readonly ModelRoute[] = ["understand", "plan", "report", "chat"];

/** Output limits per route, the same for every provider. */
const ROUTE_SHAPE: Record<ModelRoute, { maxOutputTokens: number }> = {
  understand: { maxOutputTokens: 4_000 },
  plan: { maxOutputTokens: 16_000 },
  report: { maxOutputTokens: 4_000 },
  chat: { maxOutputTokens: 8_000 },
};

export interface ProviderProfile {
  /** Default model for every route: the most cost-effective one measured or chosen. */
  defaultModel: string;
  /** Environment variable holding the API key. */
  apiKeyEnv: string;
  /** Default effort per route. */
  effort: Record<ModelRoute, Effort>;
}

/**
 * One profile per provider. Planner effort is "medium" on Gemini and OpenAI:
 * on the Gemini suite it passed as many scenarios as "high" at about half the
 * time (EVALS.md). Claude keeps "high" until it is measured.
 */
export const PROVIDER_PROFILES: Record<Provider, ProviderProfile> = {
  anthropic: {
    defaultModel: "claude-opus-5-5",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    effort: { understand: "low", plan: "high", report: "low", chat: "low" },
  },
  google: {
    // 3.5 Flash Lite: 1-5 s per call on the suite. 3.5 Flash took 10-80 s and allows 20 free requests a day.
    defaultModel: "gemini-3.5-flash-lite",
    apiKeyEnv: "GOOGLE_GENERATIVE_AI_API_KEY",
    effort: { understand: "low", plan: "medium", report: "low", chat: "low" },
  },
  openai: {
    // OpenAI's cost-efficiency model ($0.10 in / $0.50 out per 1M tokens, structured outputs, 1M context).
    // Step up per route with TANTRA_MODEL_PLAN=gpt-6.1-terra or gpt-6.2-sol if evals call for it.
    defaultModel: "gpt-6-luna",
    apiKeyEnv: "OPENAI_API_KEY",
    effort: { understand: "low", plan: "medium", report: "low", chat: "low" },
  },
};

export const DEFAULT_MODEL: Record<Provider, string> = {
  anthropic: PROVIDER_PROFILES.anthropic.defaultModel,
  google: PROVIDER_PROFILES.google.defaultModel,
  openai: PROVIDER_PROFILES.openai.defaultModel,
};

/** Environment variable holding each provider's API key. */
export const API_KEY_ENV: Record<Provider, string> = {
  anthropic: PROVIDER_PROFILES.anthropic.apiKeyEnv,
  google: PROVIDER_PROFILES.google.apiKeyEnv,
  openai: PROVIDER_PROFILES.openai.apiKeyEnv,
};

/**
 * Routes for one provider, or a different one on some routes (`providers`,
 * audit CFG-01): a route's default model and effort come from its own provider.
 */
export function buildRoutes(
  provider: Provider,
  models: Partial<Record<ModelRoute, string>> = {},
  efforts: Partial<Record<ModelRoute, Effort>> = {},
  providers: Partial<Record<ModelRoute, Provider>> = {},
): Record<ModelRoute, RouteConfig> {
  return Object.fromEntries(
    ROUTES.map((route) => {
      const routeProvider = providers[route] ?? provider;
      return [
        route,
        {
          provider: routeProvider,
          model: models[route] ?? DEFAULT_MODEL[routeProvider],
          effort: efforts[route] ?? PROVIDER_PROFILES[routeProvider].effort[route],
          ...ROUTE_SHAPE[route],
        },
      ];
    }),
  ) as Record<ModelRoute, RouteConfig>;
}

export const DEFAULT_ROUTES = buildRoutes("anthropic");

/** Reads the route configuration from environment variables; throws on invalid values. */
export function routesFromEnv(env: Record<string, string | undefined>): Record<ModelRoute, RouteConfig> {
  const readProvider = (name: string, fallback?: string): Provider | undefined => {
    const value = (env[name] ?? fallback)?.trim().toLowerCase();
    if (!value) return undefined;
    if (!PROVIDERS.includes(value as Provider)) {
      throw new Error(`${name} must be one of ${PROVIDERS.join(", ")}, got "${value}".`);
    }
    return value as Provider;
  };
  const provider = readProvider("TANTRA_PROVIDER", "anthropic")!;
  // TANTRA_PROVIDER_PLAN=anthropic and so on: one route on another provider (audit CFG-01).
  const providers: Partial<Record<ModelRoute, Provider>> = {};
  for (const route of ROUTES) {
    const own = readProvider(`TANTRA_PROVIDER_${route.toUpperCase()}`);
    if (own && own !== provider) providers[route] = own;
  }
  const models: Partial<Record<ModelRoute, string>> = {};
  for (const route of ROUTES) {
    // TANTRA_MODEL names a model of TANTRA_PROVIDER, so it does not apply to a route on another provider.
    const model =
      env[`TANTRA_MODEL_${route.toUpperCase()}`] ?? (providers[route] ? undefined : env.TANTRA_MODEL);
    if (model?.trim()) models[route] = model.trim();
  }
  const efforts: Partial<Record<ModelRoute, Effort>> = {};
  for (const route of ROUTES) {
    const name = `TANTRA_EFFORT_${route.toUpperCase()}`;
    const effort = env[name]?.trim().toLowerCase();
    if (!effort) continue;
    if (!EFFORTS.includes(effort as Effort)) {
      throw new Error(`${name} must be one of ${EFFORTS.join(", ")}, got "${effort}".`);
    }
    efforts[route] = effort as Effort;
  }
  const routes = buildRoutes(provider, models, efforts, providers);
  const fallbacks = parseFallbacks(env.TANTRA_FALLBACKS);
  if (fallbacks.length === 0) return routes;
  for (const route of ROUTES) {
    const own = routes[route];
    routes[route] = {
      ...own,
      fallbacks: fallbacks.filter((f) => f.provider !== own.provider || f.model !== own.model),
    };
  }
  return routes;
}

/**
 * TANTRA_FALLBACKS="openai:gpt-6-luna,google:gemini-3.5-flash-lite": models tried in
 * order on every route when its own model is unavailable. A bare provider name
 * means that provider's default model. Throws on an unknown provider.
 */
export function parseFallbacks(value: string | undefined): ModelChoice[] {
  if (!value?.trim()) return [];
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [name = "", ...rest] = part.split(":");
      const provider = name.trim().toLowerCase();
      if (!PROVIDERS.includes(provider as Provider)) {
        throw new Error(`TANTRA_FALLBACKS: unknown provider "${provider}" in "${part}".`);
      }
      const model = rest.join(":").trim() || DEFAULT_MODEL[provider as Provider];
      return { provider: provider as Provider, model };
    });
}

/** USD per million tokens. Verify against current pricing before relying on cost reports. */
export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  /** Assumed 1.25x input (5-minute cache write); confirm with the provider's price list. */
  cacheWrite: number;
}

/**
 * Known prices. Models without an entry report no cost rather than a wrong one;
 * add them from the provider's price list before comparing costs.
 *
 * Gemini: paid-tier standard prices from ai.google.dev/gemini-api/docs/pricing
 * (checked 15 Dec 2026; output includes thinking tokens). The free tier costs
 * nothing, so these show what the same traffic would cost on a paid key. Gemini's
 * implicit cache has no write charge (cacheWrite = input). gemini-3.1-flash-lite's
 * cache-read price was not confirmed; 10% of input is assumed, as for 3.5.
 *
 * OpenAI: standard short-context (< 272K input) prices from
 * developers.openai.com/api/docs/pricing (checked 17 Dec 2026). Re-checked 22 Dec
 * 2026 against the providers' pages (audit DEP-03): claude-opus-5-5, -sonnet-5-5,
 * -haiku-5-5 (Haiku costs more above 100K input), gemini-3.5-flash-lite,
 * gpt-6-luna and gpt-6.1-terra match. The other entries are optional
 * alternatives, not re-checked. Output includes
 * reasoning tokens. cacheWrite is the 30-minute write (1.25x input) where listed;
 * models without a listed write charge use the input price.
 */
export const PRICES: Record<string, Price> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0.3 },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5, cacheRead: 0.025, cacheWrite: 0.25 },
  "gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
  "gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "gpt-6.3-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25 },
  "gpt-5.4-mini": { input: 0.75, output: 4.5, cacheRead: 0.075, cacheWrite: 0.75 },
  "gpt-5.4-nano": { input: 0.2, output: 1.25, cacheRead: 0.02, cacheWrite: 0.2 },
};

/**
 * Price factor of the flex tier, where the provider documents one. OpenAI flex
 * is 50% of standard. Gemini's flex discount is not confirmed here, so its cost
 * reports stay at the standard price (an upper bound).
 */
export const FLEX_FACTOR: Partial<Record<Provider, number>> = { openai: 0.5 };

export function costUsd(
  model: string,
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number },
  factor = 1,
): number | undefined {
  const price = PRICES[model];
  if (!price) return undefined;
  const uncachedInput = Math.max(0, usage.inputTokens - usage.cacheReadTokens - usage.cacheWriteTokens);
  return (
    ((uncachedInput * price.input +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * price.cacheWrite +
      usage.outputTokens * price.output) /
      1_000_000) *
    factor
  );
}

/** TANTRA_SERVICE_TIER: standard (default) or flex. */
export function serviceTierFromEnv(env: Record<string, string | undefined>): ServiceTier {
  const raw = env.TANTRA_SERVICE_TIER?.trim().toLowerCase();
  if (!raw) return "standard";
  if (!SERVICE_TIERS.includes(raw as ServiceTier)) {
    throw new Error(`TANTRA_SERVICE_TIER must be one of ${SERVICE_TIERS.join(", ")}, got "${raw}".`);
  }
  return raw as ServiceTier;
}

/** TANTRA_PROVIDER_RETRIES: retries per provider call in the gateway, 0 to 5 (default 2). */
export function providerRetriesFromEnv(env: Record<string, string | undefined>): number {
  const raw = env.TANTRA_PROVIDER_RETRIES;
  if (raw === undefined || raw.trim() === "") return 2;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 5) {
    throw new Error(`TANTRA_PROVIDER_RETRIES must be a whole number from 0 to 5, got "${raw}".`);
  }
  return n;
}

/**
 * Voice settings (ADR 0011). Each direction is on when its provider's key is set:
 *   speech to text:  OPENAI_API_KEY      TANTRA_STT_MODEL (default gpt-transcribe), TANTRA_STT_LANGUAGE (e.g. en)
 *   text to speech:  ELEVENLABS_API_KEY  TANTRA_TTS_MODEL (default eleven_v4_turbo; eleven_flash_v2_5 costs less),
 *                                        TANTRA_TTS_VOICE (default voice id), TANTRA_TTS_FORMAT (default mp3_44100_128)
 *   TANTRA_VOICE=off turns both off (the browser's own speech is used).
 * Without a key, that direction falls back to the browser in the client.
 */
export interface VoiceConfig {
  transcription?: { provider: "openai"; model: string; language?: string };
  speech?: { provider: "elevenlabs"; model: string; voiceId: string; format: string };
}

export function voiceConfigFromEnv(env: Record<string, string | undefined>): VoiceConfig {
  if (env.TANTRA_VOICE?.trim().toLowerCase() === "off") return {};
  const language = env.TANTRA_STT_LANGUAGE?.trim();
  const format = env.TANTRA_TTS_FORMAT?.trim() || "mp3_44100_128";
  if (!/^[a-z0-9_]+$/.test(format))
    throw new Error(`TANTRA_TTS_FORMAT must look like mp3_44100_128, got "${format}".`);
  return {
    ...(env.OPENAI_API_KEY
      ? {
          transcription: {
            provider: "openai" as const,
            model: env.TANTRA_STT_MODEL?.trim() || "gpt-transcribe",
            ...(language ? { language } : {}),
          },
        }
      : {}),
    ...(env.ELEVENLABS_API_KEY
      ? {
          speech: {
            provider: "elevenlabs" as const,
            model: env.TANTRA_TTS_MODEL?.trim() || "eleven_v4_turbo",
            voiceId: env.TANTRA_TTS_VOICE?.trim() || "JBFqnCBsd6RMkjVDRZzb",
            format,
          },
        }
      : {}),
  };
}

/**
 * Who may reach the gateway (audit SEC-01):
 *   TANTRA_GATEWAY_HOST   interface to listen on; default 127.0.0.1 (this machine only)
 *   TANTRA_GATEWAY_TOKEN  shared secret for /v1/*; required when the host is not loopback
 *   TANTRA_RATE_LIMIT     requests per minute per client on /v1/* (default 120; 0 turns it off)
 */
export interface GatewayAccess {
  host: string;
  token?: string;
  rateLimitPerMinute: number;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export function gatewayAccessFromEnv(env: Record<string, string | undefined>): GatewayAccess {
  const host = env.TANTRA_GATEWAY_HOST?.trim() || "127.0.0.1";
  const token = env.TANTRA_GATEWAY_TOKEN?.trim() || undefined;
  if (!LOOPBACK.has(host) && !token) {
    throw new Error(
      `TANTRA_GATEWAY_HOST=${host} opens the gateway to other machines; set TANTRA_GATEWAY_TOKEN too, or anyone on the network could spend the API keys.`,
    );
  }
  if (token && token.length < 16) throw new Error("TANTRA_GATEWAY_TOKEN must be at least 16 characters.");
  const raw = env.TANTRA_RATE_LIMIT?.trim();
  const rateLimitPerMinute = raw === undefined || raw === "" ? 120 : Number(raw);
  if (!Number.isInteger(rateLimitPerMinute) || rateLimitPerMinute < 0) {
    throw new Error(
      `TANTRA_RATE_LIMIT must be a whole number of requests per minute (0 = off), got "${raw}".`,
    );
  }
  return { host, ...(token ? { token } : {}), rateLimitPerMinute };
}
