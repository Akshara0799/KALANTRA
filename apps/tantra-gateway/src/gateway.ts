/**
 * Reference model gateway (contracts/model-gateway.ts).
 *
 * POST /v1/tantra/model
 *   body: ModelRequest
 *   response: text/event-stream, one ModelStreamEvent per `data:` line, ending
 *   with exactly one `done` or `error` event.
 *
 * Structured routes (request has outputSchema) use generateText + Output.object
 * and send a single `object` event. Text routes stream `text.delta` events.
 * The first system message (stable instructions) carries the cache breakpoint;
 * the volatile project context follows it uncached.
 *
 * Provider options (providerOptionsFor) are where each provider's own cost and
 * safety controls are set; everything else is the same code path for all.
 */
import { timingSafeEqual } from "node:crypto";
import { getConnInfo } from "@hono/node-server/conninfo";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import {
  APICallError,
  NoOutputGeneratedError,
  Output,
  RetryError,
  generateText,
  jsonSchema,
  streamText,
  type LanguageModel,
  type JSONValue,
  type LanguageModelUsage,
  type ModelMessage as SdkMessage,
  type SystemModelMessage,
} from "ai";
import {
  MAX_VOICE_AUDIO_BYTES,
  ModelRequestSchema,
  type ModelRequest,
  type ModelRoute,
  type ModelStreamEvent,
  type ModelUsage,
} from "@kalantra/tantra-contracts";
import {
  DEFAULT_ROUTES,
  FLEX_FACTOR,
  costUsd,
  type ModelChoice,
  type Provider,
  type RouteConfig,
  type ServiceTier,
} from "./config";
import type { Authorize, ModelGovernance, Principal } from "./hooks";
import { createJobRoutes, type JobRoutesOptions } from "./jobs";
import { MAX_SNAPSHOT_BYTES, type MediaService } from "./media";
import { mountVoiceRoutes, type VoiceRouteOptions } from "./voice";

export interface GatewayOptions {
  /** Returns the language model for a model id (real provider, or a mock in tests). */
  languageModel: (provider: Provider, modelId: string) => LanguageModel;
  routes?: Record<ModelRoute, RouteConfig>;
  /** Browser origins allowed to call the gateway. */
  allowedOrigins?: string[];
  /** Structured log sink. Never receives prompt text or keys. */
  log?: (entry: Record<string, unknown>) => void;
  now?: () => number;
  /**
   * Retries per provider call inside the gateway (AI SDK maxRetries). Default 2.
   * Each retry is a billed or quota-counted request, and the Tantra client retries
   * retryable failures once more, so set 0 on a key with a small daily quota.
   */
  providerRetries?: number;
  /** Speech to text and text to speech (/v1/voice/*). Without providers the routes answer NOT_CONFIGURED. */
  voice?: Omit<VoiceRouteOptions, "log" | "now">;
  /**
   * Shared secret for /v1/* (audit SEC-01), sent as "Authorization: Bearer <token>"
   * or "X-Tantra-Token". Without it the gateway relies on listening on loopback only.
   */
  accessToken?: string;
  /** Requests per minute per client on /v1/* (default 120; 0 turns it off). */
  rateLimitPerMinute?: number;
  /** "flex" asks OpenAI and Gemini for their cheaper, slower tier (evals, batch-like work). Default standard. */
  serviceTier?: ServiceTier;
  /**
   * The backend's own session check (INTEGRATION.md 3.0). When given it replaces
   * `accessToken` and the loopback rule; rate limits then count per principal.
   */
  authorize?: Authorize;
  /** Governance before and after each model call (local-only AI, consent, budgets). */
  governance?: ModelGovernance;
  /**
   * Real media jobs (`createMediaService`, media.ts): the job routes over it and its
   * snapshot, asset and file routes, behind the same access rules. Without it the
   * gateway has no job routes (the panel then simulates media).
   */
  media?: { service: MediaService } & Pick<JobRoutesOptions, "estimateCostUsd" | "governance">;
}

/** Errors worth trying the next model for: the provider is unavailable, not the request wrong. */
/**
 * The provider cannot serve us at all (T-24): its key was refused (401, 403), billing stopped it
 * (402), or the model is not there (404). Another provider would not fail the same way, so the
 * gateway moves on to the fallback, as for an outage; a malformed request (400) would.
 */
function providerUnusable(error: unknown): boolean {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  return APICallError.isInstance(cause) && [401, 402, 403, 404].includes(cause.statusCode ?? 0);
}

function isOutage(event: ErrorEvent): boolean {
  return (
    event.code === "RATE_LIMITED" ||
    event.code === "PROVIDER_TIMEOUT" ||
    (event.code === "MODEL_ERROR" && event.retryable)
  );
}

type ErrorEvent = Extract<ModelStreamEvent, { type: "error" }>;

/** Largest model request body accepted, in bytes (the schema limits each field too). */
export const MAX_MODEL_REQUEST_BYTES = 2 * 1024 * 1024;

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** A speech request is at most MAX_SPEECH_CHARS of text plus a few fields. */
const MAX_SPEECH_REQUEST_BYTES = 64 * 1024;

const MAX_RATE_WINDOWS = 1000;

/**
 * Keeps the rate-limit table bounded without resetting everyone: expired windows
 * go first, then the oldest ones (a Map iterates in insertion order) (audit v2 N-12).
 */
function evictWindows(windows: Map<string, { start: number }>, at: number): void {
  for (const [key, w] of windows) if (at - w.start >= 60_000) windows.delete(key);
  for (const key of windows.keys()) {
    if (windows.size < MAX_RATE_WINDOWS) break;
    windows.delete(key);
  }
}

function clientKey(c: Context): string {
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "local"; // not served by node (tests): one shared bucket
  }
}

function toUsage(model: string, usage: LanguageModelUsage, factor = 1): ModelUsage {
  const counts = {
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cacheReadTokens: usage.inputTokenDetails?.cacheReadTokens ?? 0,
    cacheWriteTokens: usage.inputTokenDetails?.cacheWriteTokens ?? 0,
  };
  const cost = costUsd(model, counts, factor);
  return { ...counts, ...(cost === undefined ? {} : { costUsd: Number(cost.toFixed(6)) }) };
}

function toErrorEvent(error: unknown): ErrorEvent {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  // A refusal during structured output fails parsing (the reply is not JSON), but
  // it is a refusal, not invalid output: retrying it would only cost more.
  if ((cause as { finishReason?: unknown } | undefined)?.finishReason === "content-filter") {
    return {
      type: "error",
      code: "MODEL_REFUSAL",
      message: "The model declined this request.",
      retryable: false,
    };
  }
  if (NoOutputGeneratedError.isInstance(cause)) {
    return {
      type: "error",
      code: "MODEL_OUTPUT_INVALID",
      message: "The model did not return valid output.",
      retryable: true,
    };
  }
  if (APICallError.isInstance(cause)) {
    if (cause.statusCode === 429) {
      return {
        type: "error",
        code: "RATE_LIMITED",
        message: "The model provider is rate limiting requests.",
        retryable: true,
      };
    }
    if (cause.statusCode === 401 || cause.statusCode === 403) {
      return {
        type: "error",
        code: "MODEL_ERROR",
        message: `The model provider refused the server's key (${cause.statusCode}): it may be wrong or revoked.`,
        retryable: false,
      };
    }
    if (cause.statusCode === 402) {
      return {
        type: "error",
        code: "MODEL_ERROR",
        message: "The model provider stopped serving this account (402, billing).",
        retryable: false,
      };
    }
    if (cause.statusCode === 408 || cause.statusCode === 504) {
      return {
        type: "error",
        code: "PROVIDER_TIMEOUT",
        message: "The model provider timed out.",
        retryable: true,
      };
    }
    return {
      type: "error",
      code: "MODEL_ERROR",
      message: `Model provider error (${cause.statusCode ?? "network"}).`,
      retryable: cause.isRetryable,
    };
  }
  if (error instanceof Error && error.name === "AbortError") {
    return { type: "error", code: "MODEL_ERROR", message: "Request cancelled.", retryable: false };
  }
  return { type: "error", code: "MODEL_ERROR", message: "Unexpected gateway error.", retryable: false };
}

/**
 * Cache breakpoint on the stable system prompt, per provider:
 * - Claude: explicit `cacheControl` (5-minute cache; writes cost 1.25x input).
 * - OpenAI: explicit `promptCacheBreakpoint` with `promptCacheOptions.mode: "explicit"`,
 *   so only the stable prefix is written to the cache (30 minutes, 1.25x input). In
 *   the default implicit mode every request would also write its volatile project
 *   context and messages, which are never reused.
 * - Gemini: implicit caching of repeated prefixes, no write charge; nothing to set.
 */
const SYSTEM_CACHE: Record<Provider, SystemModelMessage["providerOptions"] | undefined> = {
  anthropic: { anthropic: { cacheControl: { type: "ephemeral" } } },
  openai: { openai: { promptCacheBreakpoint: { mode: "explicit", ttl: "30m" } } },
  google: undefined,
};

/**
 * Request-level provider options: each provider's cost and safety controls.
 * - Claude: server-side refusal fallbacks (Opus 5.5 can decline in some categories).
 * - OpenAI: `store: false` (nothing kept server-side; Tantra sends the whole
 *   conversation each time), explicit cache mode (see SYSTEM_CACHE), strict JSON
 *   schemas, a per-route cache key for cache accounting, low verbosity for text
 *   replies (fewer output tokens), and the flex tier on request.
 * - Gemini: thoughts are not returned (they are still billed as output), and the flex tier on request.
 */
export function providerOptionsFor(
  provider: Provider,
  route: ModelRoute,
  serviceTier: ServiceTier,
): Record<string, Record<string, JSONValue>> {
  const flex = serviceTier === "flex";
  switch (provider) {
    case "anthropic":
      return { anthropic: { fallbacks: "default" } };
    case "openai":
      return {
        openai: {
          store: false,
          promptCacheOptions: { mode: "explicit" },
          promptCacheKey: `tantra-${route}`,
          strictJsonSchema: true,
          ...(route === "chat" || route === "report" ? { textVerbosity: "low" } : {}),
          ...(flex ? { serviceTier: "flex" } : {}),
        },
      };
    case "google":
      return {
        google: {
          thinkingConfig: { includeThoughts: false },
          ...(flex ? { serviceTier: "flex" } : {}),
        },
      };
  }
}

/**
 * AI SDK 7 takes system text through `instructions` (system messages inside
 * `messages` are rejected). Only Tantra's own, stable prompt goes there, and it
 * is the one cache breakpoint (SYSTEM_CACHE).
 */
function buildInstructions(request: ModelRequest, provider: Provider): SystemModelMessage[] {
  const cache = SYSTEM_CACHE[provider];
  return [{ role: "system", content: request.system, ...(cache ? { providerOptions: cache } : {}) }];
}

/**
 * The project context holds untrusted text (clip labels, asset names,
 * transcripts), so it never rides with system authority (audit SEC-03). It is
 * the first user message, before the conversation, as the system text was
 * before: the user's latest request stays the last message on its own. (With
 * the data in the same message as the request, Gemini 3.5 Flash Lite repeated
 * the previous request instead of the new one.) The cached prefix (the system
 * prompt) is unchanged.
 */
export function buildMessages(request: ModelRequest): SdkMessage[] {
  const messages: SdkMessage[] = request.messages.map((m) => ({ role: m.role, content: m.content }));
  if (!request.context) return messages;
  return [{ role: "user", content: request.context }, ...messages];
}

const mapFinish = (reason: string): "stop" | "length" | "refusal" | "error" =>
  reason === "stop"
    ? "stop"
    : reason === "length"
      ? "length"
      : reason === "content-filter"
        ? "refusal"
        : "error";

export function createGateway(options: GatewayOptions): Hono {
  const routes = options.routes ?? DEFAULT_ROUTES;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const app = new Hono();

  app.use(
    "/v1/*",
    cors({
      origin: options.allowedOrigins ?? ["http://localhost:5173"],
      allowMethods: ["GET", "POST"],
      // x-file-name: a source upload's file name (media.ts).
      allowHeaders: ["content-type", "authorization", "x-tantra-token", "x-file-name"],
    }),
  );

  // The playground checks this from the browser, so it needs CORS too.
  app.use(
    "/health",
    cors({ origin: options.allowedOrigins ?? ["http://localhost:5173"], allowMethods: ["GET"] }),
  );
  // `media`: whether real media jobs run here (clients fall back to simulated media otherwise).
  app.get("/health", (c) => c.json({ ok: true, media: Boolean(options.media) }));

  // Access control for everything that spends money (after CORS, so browser preflights still pass).
  // Keyed by the request context: body limits replace c.req.raw on the way in.
  const principals = new WeakMap<Context, Principal>();
  const token = options.accessToken;
  const authorize = options.authorize;
  if (authorize) {
    app.use("/v1/*", async (c, next) => {
      if (c.req.method === "OPTIONS") return next();
      const principal = await authorize(c.req.raw, {});
      if (!principal) return c.json({ error: "UNAUTHORIZED" }, 401);
      principals.set(c, principal);
      return next();
    });
  } else if (token) {
    app.use("/v1/*", async (c, next) => {
      if (c.req.method === "OPTIONS") return next();
      const header = c.req.header("authorization") ?? "";
      const given = header.startsWith("Bearer ") ? header.slice(7) : (c.req.header("x-tantra-token") ?? "");
      if (!sameSecret(given, token)) return c.json({ error: "UNAUTHORIZED" }, 401);
      return next();
    });
  } else {
    // Without a token the gateway trusts "this machine only". A web page can still
    // reach a loopback port through DNS rebinding (its own domain resolved to
    // 127.0.0.1), but its requests then carry its own host name: only loopback
    // names are served (audit v2 N-01).
    app.use("/v1/*", async (c, next) => {
      if (!LOOPBACK_HOSTS.has(hostOf(c.req.url))) return c.json({ error: "FORBIDDEN_HOST" }, 403);
      return next();
    });
  }
  const perMinute = options.rateLimitPerMinute ?? 120;
  if (perMinute > 0) {
    const windows = new Map<string, { start: number; count: number }>();
    app.use("/v1/*", async (c, next) => {
      if (c.req.method === "OPTIONS") return next();
      const key = principals.get(c)?.id ?? clientKey(c);
      const at = now();
      const window = windows.get(key);
      if (!window || at - window.start >= 60_000) {
        if (!window && windows.size >= MAX_RATE_WINDOWS) evictWindows(windows, at);
        windows.set(key, { start: at, count: 1 });
      } else if (++window.count > perMinute) {
        c.header("retry-after", String(Math.ceil((window.start + 60_000 - at) / 1000)));
        return c.json({ error: "RATE_LIMITED" }, 429);
      }
      return next();
    });
  }
  app.use(
    "/v1/tantra/model",
    bodyLimit({ maxSize: MAX_MODEL_REQUEST_BYTES, onError: (c) => c.json({ error: "TOO_LARGE" }, 413) }),
  );

  // Voice bodies are limited while they stream in, not only by their declared length (audit v2 N-11).
  const tooLarge = (c: Context) =>
    c.json({ code: "TOO_LARGE", message: "The request is too large.", retryable: false }, 413);
  app.use("/v1/voice/transcribe", bodyLimit({ maxSize: MAX_VOICE_AUDIO_BYTES, onError: tooLarge }));
  app.use("/v1/voice/speech", bodyLimit({ maxSize: MAX_SPEECH_REQUEST_BYTES, onError: tooLarge }));

  // Voice goes to cloud providers too: the governance hook may refuse it (consent, local-only, budget).
  const beforeVoice = options.governance?.beforeVoice;
  if (beforeVoice) {
    for (const [path, kind] of [
      ["/v1/voice/transcribe", "transcribe"],
      ["/v1/voice/speech", "speech"],
    ] as const) {
      app.use(path, async (c, next) => {
        if (c.req.method === "OPTIONS") return next();
        const denial = await beforeVoice({ principal: principals.get(c), kind });
        if (!denial) return next();
        return c.json(
          { code: denial.code, message: denial.message, retryable: false },
          denial.code === "BUDGET_EXCEEDED" ? 402 : 403,
        );
      });
    }
  }
  mountVoiceRoutes(app, { ...options.voice, log, now });

  if (options.media) {
    const { service, ...jobOptions } = options.media;
    app.use(
      "/v1/projects/:projectId/snapshot",
      bodyLimit({ maxSize: MAX_SNAPSHOT_BYTES, onError: (c) => c.json({ error: "TOO_LARGE" }, 413) }),
    );
    app.route("/", createJobRoutes(service.port, { ...jobOptions, ...(authorize ? { authorize } : {}) }));
    app.route("/", service.routes);
  }

  app.post("/v1/tantra/model", async (c) => {
    const parsed = ModelRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) {
      return c.json(
        {
          error: "INVALID_REQUEST",
          issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
        },
        400,
      );
    }
    const request = parsed.data;
    const route = routes[request.route];
    const principal = principals.get(c);
    const started = now();
    const serviceTier = options.serviceTier ?? "standard";
    const candidates: ModelChoice[] = [
      { provider: route.provider, model: route.model },
      ...(route.fallbacks ?? []),
    ];

    return streamSSE(c, async (stream) => {
      const send = (event: ModelStreamEvent) => stream.writeSSE({ data: JSON.stringify(event) });
      const refusal = (): ErrorEvent => ({
        type: "error",
        code: "MODEL_REFUSAL",
        message: "The model declined this request.",
        retryable: false,
      });

      /** One provider call. Returns the error, whether output was already sent, and whether to move on. */
      const attempt = async (
        choice: ModelChoice,
        model: LanguageModel,
      ): Promise<{ error?: ErrorEvent; sent: boolean; outage?: boolean }> => {
        const costFactor = serviceTier === "flex" ? (FLEX_FACTOR[choice.provider] ?? 1) : 1;
        const common = {
          model,
          instructions: buildInstructions(request, choice.provider),
          messages: buildMessages(request),
          // Never above the route's own limit, whatever the client asks.
          maxOutputTokens: Math.min(request.maxOutputTokens ?? route.maxOutputTokens, route.maxOutputTokens),
          maxRetries: options.providerRetries ?? 2,
          abortSignal: c.req.raw.signal,
          // Portable effort: the AI SDK maps it to Claude's effort or Gemini's thinking level,
          // rounding to the nearest level the model supports.
          reasoning: route.effort,
          providerOptions: providerOptionsFor(choice.provider, request.route, serviceTier),
        };
        let sent = false;
        const finish = async (finishReason: string, sdkUsage: LanguageModelUsage) => {
          const usage = toUsage(choice.model, sdkUsage, costFactor);
          const done: ModelStreamEvent = {
            type: "done",
            provider: choice.provider,
            model: choice.model,
            finishReason: mapFinish(finishReason),
            usage,
            latencyMs: now() - started,
          };
          log({
            route: request.route,
            promptVersion: request.promptVersion,
            traceId: request.traceId,
            ...(choice.model !== route.model || choice.provider !== route.provider
              ? { fallbackFrom: `${route.provider}:${route.model}` }
              : {}),
            ...done,
          });
          await send(done);
          await options.governance?.afterCall?.({
            principal,
            route: request.route,
            provider: choice.provider,
            model: choice.model,
            ...(request.traceId ? { traceId: request.traceId } : {}),
            usage,
          });
        };
        try {
          if (request.outputSchema) {
            const result = await generateText({
              ...common,
              output: Output.object({
                schema: jsonSchema(request.outputSchema.jsonSchema),
                name: request.outputSchema.name,
              }),
            });
            if (result.finishReason === "content-filter") return { error: refusal(), sent };
            sent = true;
            await send({ type: "object", value: result.output });
            await finish(result.finishReason, result.usage);
          } else {
            let streamError: unknown;
            const result = streamText({ ...common, onError: ({ error }) => void (streamError = error) });
            for await (const text of result.textStream) {
              sent = true;
              await send({ type: "text.delta", text });
            }
            if (streamError) throw streamError;
            const finishReason = await result.finishReason;
            if (finishReason === "content-filter") return { error: refusal(), sent };
            await finish(finishReason, await result.usage);
          }
          return { sent };
        } catch (error) {
          const event = toErrorEvent(error);
          log({
            route: request.route,
            traceId: request.traceId,
            provider: choice.provider,
            model: choice.model,
            error: event.code,
            detail: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          });
          return { error: event, sent, outage: isOutage(event) || providerUnusable(error) };
        }
      };

      let last: ErrorEvent | undefined;
      for (const choice of candidates) {
        if (c.req.raw.signal.aborted) break;
        const denial = await options.governance?.beforeCall?.({
          principal,
          route: request.route,
          provider: choice.provider,
          model: choice.model,
          ...(request.traceId ? { traceId: request.traceId } : {}),
        });
        if (denial) {
          last = { type: "error", code: denial.code, message: denial.message, retryable: false };
          continue;
        }
        let model: LanguageModel;
        try {
          model = options.languageModel(choice.provider, choice.model);
        } catch (error) {
          // A fallback whose provider has no key: skip it.
          log({
            route: request.route,
            provider: choice.provider,
            model: choice.model,
            error: "UNAVAILABLE",
            detail: String(error),
          });
          // Keep the earlier model's error: it says more than "not configured".
          last ??= {
            type: "error",
            code: "MODEL_ERROR",
            message: "The model is not available.",
            retryable: true,
          };
          continue;
        }
        const outcome = await attempt(choice, model);
        if (!outcome.error) return;
        last = outcome.error;
        // Only an outage moves on, and only while nothing has been sent: a refusal is final,
        // and switching models halfway through a reply would mix two answers.
        if (outcome.sent || !outcome.outage) break;
      }
      if (last) await send(last);
    });
  });
  return app;
}
