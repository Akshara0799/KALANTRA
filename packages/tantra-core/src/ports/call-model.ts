import type { ModelRequest, ModelUsage, TantraError } from "@kalantra/tantra-contracts";
import { tantraError } from "@kalantra/tantra-contracts";
import type { ModelPort } from "./model";

export type ModelCallResult =
  | {
      ok: true;
      text: string;
      object?: unknown;
      usage: ModelUsage;
      model: string;
      latencyMs: number;
      attempts: number;
    }
  | { ok: false; error: TantraError; attempts: number };

/** How long one model call may take before it is abandoned, per route. */
export const MODEL_TIMEOUT_MS: Record<ModelRequest["route"], number> = {
  understand: 30_000,
  plan: 120_000,
  report: 30_000,
  chat: 60_000,
};

export interface CallModelOptions {
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  /** Extra attempts after a retryable failure. Default 1. */
  retries?: number;
  /** Wait before a retry, multiplied by the attempt number. Default 500 ms. */
  retryDelayMs?: number;
  /** Overrides MODEL_TIMEOUT_MS for this call. */
  timeoutMs?: number;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ms <= 0) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/**
 * Drains a model stream into one result. Exactly one terminal event is expected;
 * a stream without one is treated as a retryable model error.
 *
 * Hardening (Phase 5): each attempt has a timeout, and a retryable failure
 * (rate limit, outage, dropped stream, timeout) is retried once with backoff,
 * but only before any text reached the user, so a retry never duplicates
 * streamed text. A cancel by the user is never retried.
 */
export async function callModel(
  port: ModelPort,
  request: ModelRequest,
  options: CallModelOptions = {},
): Promise<ModelCallResult> {
  const retries = options.retries ?? 1;
  let streamed = false;
  const onText = options.onText
    ? (delta: string) => {
        streamed = true;
        options.onText!(delta);
      }
    : undefined;
  let attempt = 0;
  for (;;) {
    attempt++;
    const result = await attemptCall(port, request, {
      ...(options.signal ? { signal: options.signal } : {}),
      ...(onText ? { onText } : {}),
      timeoutMs: options.timeoutMs ?? MODEL_TIMEOUT_MS[request.route],
    });
    const retry =
      !result.ok && result.error.retryable && attempt <= retries && !streamed && !options.signal?.aborted;
    if (!retry) return { ...result, attempts: attempt };
    await sleep((options.retryDelayMs ?? 500) * attempt, options.signal);
    if (options.signal?.aborted) {
      return { ok: false, error: tantraError("CANCELLED", "Stopped by the user."), attempts: attempt };
    }
  }
}

type AttemptResult =
  | { ok: true; text: string; object?: unknown; usage: ModelUsage; model: string; latencyMs: number }
  | { ok: false; error: TantraError };

async function attemptCall(
  port: ModelPort,
  request: ModelRequest,
  options: { signal?: AbortSignal; onText?: (delta: string) => void; timeoutMs: number },
): Promise<AttemptResult> {
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, options.timeoutMs);
  });
  const timeoutError = (): AttemptResult => ({
    ok: false,
    error: {
      ...tantraError(
        "MODEL_ERROR",
        `The AI model did not answer within ${Math.round(options.timeoutMs / 1000)} s.`,
      ),
      retryable: true,
    },
  });

  let text = "";
  let object: unknown;
  let hasObject = false;
  const iterator = port.stream(request, { signal: controller.signal })[Symbol.asyncIterator]();
  try {
    for (;;) {
      const next = await Promise.race([iterator.next(), timedOut]);
      if (next === "timeout") return timeoutError();
      if (next.done) break;
      const event = next.value;
      switch (event.type) {
        case "text.delta":
          text += event.text;
          options.onText?.(event.text);
          break;
        case "object":
          object = event.value;
          hasObject = true;
          break;
        case "error":
          return {
            ok: false,
            error: { code: event.code, message: event.message, retryable: event.retryable },
          };
        case "done":
          if (event.finishReason === "length") {
            return {
              ok: false,
              error: tantraError("MODEL_OUTPUT_INVALID", "The model ran out of output tokens."),
            };
          }
          // A refusal or an unexpected finish is not an answer, even if text came first (audit COR-07).
          if (event.finishReason === "refusal") {
            return {
              ok: false,
              error: tantraError("MODEL_REFUSAL", "The model declined to answer this request."),
            };
          }
          if (event.finishReason === "error") {
            return {
              ok: false,
              error: tantraError("MODEL_ERROR", "The model stopped before finishing its answer."),
            };
          }
          return {
            ok: true,
            text,
            ...(hasObject ? { object } : {}),
            usage: event.usage,
            model: event.model,
            latencyMs: event.latencyMs,
          };
      }
    }
  } catch (error) {
    if (options.signal?.aborted)
      return { ok: false, error: tantraError("CANCELLED", "Stopped by the user.") };
    return {
      ok: false,
      error: {
        ...tantraError("MODEL_ERROR", error instanceof Error ? error.message : String(error)),
        retryable: true,
      },
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abortFromCaller);
    // Close the stream on every exit (result, error, timeout) so the port can release its connection.
    void iterator.return?.(undefined).catch(() => undefined);
  }
  if (options.signal?.aborted) return { ok: false, error: tantraError("CANCELLED", "Stopped by the user.") };
  return {
    ok: false,
    error: { ...tantraError("MODEL_ERROR", "The model stream ended without a result."), retryable: true },
  };
}
