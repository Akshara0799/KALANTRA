/**
 * Wire contract between Tantra (in the client) and the model gateway (server,
 * Person 2 owns it; Phase 2 ships a reference implementation built on the
 * Vercel AI SDK). The client never holds provider API keys.
 *
 * The client names a ROUTE, not a provider or model. The gateway maps
 * route -> provider/model/effort from its own config, so models can change
 * without a client release (ADR 0005).
 *
 * Transport: POST {GATEWAY_URL}/v1/tantra/model, response is Server-Sent Events,
 * one ModelStreamEvent per `data:` line.
 */
import { z } from "zod";

export const MODEL_GATEWAY_VERSION = "0.3.0";

export const ModelRouteSchema = z
  .enum(["understand", "plan", "report", "chat"])
  .describe(
    "understand = classify intent and mentions; plan = build the action plan; chat = answer questions; report = reserved: Tantra builds reports in code (ADR 0009) and does not call it, but a gateway should still accept it.",
  );
export type ModelRoute = z.infer<typeof ModelRouteSchema>;

/**
 * Size limits (audit SEC-01): far above what Tantra sends (a planner prompt is
 * about 15,000 characters, a project context with transcripts well under
 * 100,000), but they stop the gateway being used as an open-ended proxy.
 */
export const MODEL_REQUEST_LIMITS = {
  systemChars: 200_000,
  contextChars: 400_000,
  messages: 64,
  messageChars: 50_000,
  maxOutputTokens: 64_000,
} as const;

export const ModelMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(MODEL_REQUEST_LIMITS.messageChars),
});
export type ModelMessage = z.infer<typeof ModelMessageSchema>;

export const ModelRequestSchema = z.object({
  route: ModelRouteSchema,
  promptVersion: z.string().describe("Version of Tantra's prompt templates, for tracing and cache keys."),
  /** Stable part of the prompt (instructions). Kept byte-identical across turns for prompt caching. */
  system: z.string().max(MODEL_REQUEST_LIMITS.systemChars),
  /** Volatile context (snapshot summary, handles) placed after the cached prefix. */
  context: z.string().max(MODEL_REQUEST_LIMITS.contextChars).optional(),
  messages: z.array(ModelMessageSchema).min(1).max(MODEL_REQUEST_LIMITS.messages),
  /** When present the gateway returns a JSON object matching this JSON Schema. */
  outputSchema: z.object({ name: z.string(), jsonSchema: z.record(z.string(), z.unknown()) }).optional(),
  maxOutputTokens: z
    .number()
    .int()
    .positive()
    .max(MODEL_REQUEST_LIMITS.maxOutputTokens)
    .optional()
    .describe("The gateway caps this at the route's own limit."),
  traceId: z.string().optional(),
});
export type ModelRequest = z.infer<typeof ModelRequestSchema>;

export const ModelUsageSchema = z.object({
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  cacheReadTokens: z.number().int().min(0).default(0),
  cacheWriteTokens: z.number().int().min(0).default(0),
  costUsd: z.number().min(0).optional(),
});
export type ModelUsage = z.infer<typeof ModelUsageSchema>;

export const ModelStreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text.delta"), text: z.string() }),
  z.object({
    type: z.literal("object"),
    value: z.unknown().describe("Final structured output, already schema-validated by the gateway."),
  }),
  z.object({
    type: z.literal("done"),
    provider: z.string(),
    model: z.string(),
    finishReason: z.enum(["stop", "length", "refusal", "error"]),
    usage: ModelUsageSchema,
    latencyMs: z.number().int().min(0),
  }),
  z.object({
    type: z.literal("error"),
    code: z.enum([
      "MODEL_ERROR",
      "MODEL_REFUSAL",
      "MODEL_OUTPUT_INVALID",
      "RATE_LIMITED",
      "PROVIDER_TIMEOUT",
      "BUDGET_EXCEEDED",
      // Since 0.3.0: the backend's governance refused the call (local-only AI, no cloud consent).
      "PERMISSION_DENIED",
    ]),
    message: z.string(),
    retryable: z.boolean(),
  }),
]);
export type ModelStreamEvent = z.infer<typeof ModelStreamEventSchema>;
