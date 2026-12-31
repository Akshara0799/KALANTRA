import { describe, expect, it } from "vitest";
import type { ModelRequest, ModelStreamEvent } from "@kalantra/tantra-contracts";
import { callModel } from "./call-model";
import type { ModelPort } from "./model";

const request: ModelRequest = {
  route: "chat",
  promptVersion: "t",
  system: "s",
  messages: [{ role: "user", content: "q" }],
};

const done: ModelStreamEvent = {
  type: "done",
  provider: "p",
  model: "m",
  finishReason: "stop",
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
  latencyMs: 1,
};

const error = (retryable: boolean): ModelStreamEvent => ({
  type: "error",
  code: retryable ? "RATE_LIMITED" : "MODEL_REFUSAL",
  message: "nope",
  retryable,
});

/** Each call plays the next script; "hang" never yields until aborted. */
function scripted(scripts: Array<ModelStreamEvent[] | "hang">): ModelPort & { calls: number } {
  const port = {
    calls: 0,
    stream(_request: ModelRequest, options?: { signal?: AbortSignal }) {
      const script = scripts[port.calls++] ?? [error(false)];
      return (async function* () {
        if (script === "hang") {
          await new Promise((resolve) => options?.signal?.addEventListener("abort", resolve, { once: true }));
          return;
        }
        yield* script;
      })();
    },
  };
  return port;
}

describe("callModel hardening", () => {
  it("retries a retryable failure once and succeeds", async () => {
    const port = scripted([[error(true)], [{ type: "text.delta", text: "hi" }, done]]);
    const result = await callModel(port, request, { retryDelayMs: 0 });
    expect(result).toMatchObject({ ok: true, text: "hi", attempts: 2 });
  });

  it("gives up after one retry", async () => {
    const port = scripted([[error(true)], [error(true)], [done]]);
    const result = await callModel(port, request, { retryDelayMs: 0 });
    expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" }, attempts: 2 });
    expect(port.calls).toBe(2);
  });

  it("does not retry a failure that is not retryable", async () => {
    const port = scripted([[error(false)], [done]]);
    const result = await callModel(port, request, { retryDelayMs: 0 });
    expect(result).toMatchObject({ ok: false, error: { code: "MODEL_REFUSAL" }, attempts: 1 });
  });

  it("does not retry once text has reached the user (no duplicated text)", async () => {
    const port = scripted([[{ type: "text.delta", text: "partial" }, error(true)], [done]]);
    const seen: string[] = [];
    const result = await callModel(port, request, { retryDelayMs: 0, onText: (t) => seen.push(t) });
    expect(result).toMatchObject({ ok: false, attempts: 1 });
    expect(seen).toEqual(["partial"]);
  });

  it("abandons a hung stream after the timeout and retries", async () => {
    const port = scripted(["hang", [{ type: "object", value: { a: 1 } }, done]]);
    const result = await callModel(port, request, { retryDelayMs: 0, timeoutMs: 20 });
    expect(result).toMatchObject({ ok: true, object: { a: 1 }, attempts: 2 });
  });

  it("reports a timeout as a retryable model error when retries run out", async () => {
    const port = scripted(["hang", "hang"]);
    const result = await callModel(port, request, { retryDelayMs: 0, timeoutMs: 20 });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "MODEL_ERROR", retryable: true, message: "The AI model did not answer within 0 s." },
    });
  });

  it("never retries after the user cancels", async () => {
    const controller = new AbortController();
    const port = scripted(["hang", [done]]);
    setTimeout(() => controller.abort(), 10);
    const result = await callModel(port, request, { signal: controller.signal, retryDelayMs: 0 });
    expect(result).toMatchObject({ ok: false, error: { code: "CANCELLED" }, attempts: 1 });
    expect(port.calls).toBe(1);
  });
});

describe("callModel stream lifetime", () => {
  it("closes the stream after the final event so the port can release its connection", async () => {
    let closed = false;
    const port: ModelPort = {
      stream: () =>
        (async function* () {
          try {
            yield done;
            yield done; // never read
          } finally {
            closed = true;
          }
        })(),
    };
    const result = await callModel(port, request);
    expect(result.ok).toBe(true);
    await Promise.resolve();
    expect(closed).toBe(true);
  });
});

describe("finish reasons (audit COR-07)", () => {
  it("a stream that ends with a refusal is a failure, not an answer, and is not retried", async () => {
    const port = scripted([
      [
        { type: "text.delta", text: "partial" },
        { ...done, finishReason: "refusal" },
      ],
    ]);
    const result = await callModel(port, request, { retryDelayMs: 0 });
    expect(result).toMatchObject({ ok: false, error: { code: "MODEL_REFUSAL" } });
    expect(port.calls).toBe(1);
  });

  it("a stream that ends with an error is a failure (retried once like other model errors)", async () => {
    const ended: ModelStreamEvent[] = [
      { type: "text.delta", text: "partial" },
      { ...done, finishReason: "error" },
    ];
    const port = scripted([ended, ended]);
    const result = await callModel(port, request, { retryDelayMs: 0 });
    expect(result).toMatchObject({ ok: false, error: { code: "MODEL_ERROR" } });
    expect(port.calls).toBe(2);
  });
});
