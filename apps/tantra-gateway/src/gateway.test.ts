import { describe, expect, it } from "vitest";
import { APICallError, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { ModelStreamEventSchema, type ModelRequest, type ModelStreamEvent } from "@kalantra/tantra-contracts";
import { createGateway } from "./gateway";

const usage = {
  inputTokens: { total: 1000, noCache: 200, cacheRead: 700, cacheWrite: 100 },
  outputTokens: { total: 50, text: 30, reasoning: 20 },
};

type DoGenerate = ConstructorParameters<typeof MockLanguageModelV4>[0] extends infer T
  ? T extends { doGenerate?: infer G }
    ? G
    : never
  : never;

function gatewayWith(model: MockLanguageModelV4) {
  let t = 0;
  return createGateway({ languageModel: () => model, now: () => (t += 10) });
}

async function call(
  app: ReturnType<typeof createGateway>,
  body: unknown,
): Promise<{ status: number; events: ModelStreamEvent[] }> {
  const res = await app.request("/v1/tantra/model", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status !== 200) return { status: res.status, events: [] };
  const text = await res.text();
  const events = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => ModelStreamEventSchema.parse(JSON.parse(line.slice(5))));
  return { status: res.status, events };
}

const base: ModelRequest = {
  route: "plan",
  promptVersion: "test.1",
  system: "You are Tantra.",
  context: "Project: Demo",
  messages: [{ role: "user", content: "Trim the intro" }],
};

describe("structured routes", () => {
  it("returns the validated object, usage with cache tokens, and cost", async () => {
    const calls: unknown[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: (async (options: unknown) => {
        calls.push(options);
        return {
          content: [{ type: "text", text: '{"kind":"plan","goal":"Trim"}' }],
          finishReason: { unified: "stop", raw: "end_turn" },
          usage,
          warnings: [],
        };
      }) as DoGenerate,
    });
    const { events } = await call(gatewayWith(model), {
      ...base,
      outputSchema: {
        name: "plan",
        jsonSchema: {
          type: "object",
          properties: { kind: { type: "string" }, goal: { type: "string" } },
          required: ["kind", "goal"],
          additionalProperties: false,
        },
      },
    });
    expect(events.map((e) => e.type)).toEqual(["object", "done"]);
    expect(events[0]).toEqual({ type: "object", value: { kind: "plan", goal: "Trim" } });
    expect(events[1]).toMatchObject({
      type: "done",
      model: "claude-opus-5-5",
      finishReason: "stop",
      usage: { inputTokens: 1000, cacheReadTokens: 700, cacheWriteTokens: 100, outputTokens: 50 },
    });
    const done = events[1] as Extract<ModelStreamEvent, { type: "done" }>;
    // 200 uncached * $4 + 700 * $0.20 + 100 * $5 + 50 * $20, per million tokens.
    expect(done.usage.costUsd).toBeCloseTo((200 * 4 + 700 * 0.2 + 100 * 5 + 50 * 20) / 1e6, 9);

    // What reached the model: cached instructions first, context second, effort per route.
    const sent = calls[0] as {
      reasoning?: string;
      prompt: Array<{ role: string; content: unknown; providerOptions?: unknown }>;
      providerOptions: unknown;
    };
    expect(sent.prompt[0]).toMatchObject({
      role: "system",
      content: "You are Tantra.",
      providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
    });
    // The project context is untrusted: it rides in the user turn, never as system text (SEC-03).
    expect(sent.prompt.filter((m) => m.role === "system")).toHaveLength(1);
    expect(sent.prompt[1]).toMatchObject({
      role: "user",
      content: [{ type: "text", text: "Project: Demo" }],
    });
    expect(sent.prompt.at(-1)).toMatchObject({ role: "user" });
    expect(sent).toMatchObject({
      reasoning: "high",
      providerOptions: { anthropic: { fallbacks: "default" } },
    });
  });

  it("reports a refusal as MODEL_REFUSAL", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: (async () => ({
        content: [],
        finishReason: { unified: "content-filter", raw: "refusal" },
        usage,
        warnings: [],
      })) as DoGenerate,
    });
    const { events } = await call(gatewayWith(model), {
      ...base,
      outputSchema: {
        name: "x",
        jsonSchema: { type: "object", properties: {}, additionalProperties: false },
      },
    });
    expect(events).toEqual([
      { type: "error", code: "MODEL_REFUSAL", message: "The model declined this request.", retryable: false },
    ]);
  });

  it("maps provider rate limits to a retryable RATE_LIMITED", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: (async () => {
        throw new APICallError({
          message: "rate limited",
          url: "https://api.anthropic.com",
          requestBodyValues: {},
          statusCode: 429,
          isRetryable: false,
        });
      }) as DoGenerate,
    });
    const { events } = await call(gatewayWith(model), {
      ...base,
      outputSchema: {
        name: "x",
        jsonSchema: { type: "object", properties: {}, additionalProperties: false },
      },
    });
    expect(events).toEqual([
      {
        type: "error",
        code: "RATE_LIMITED",
        message: "The model provider is rate limiting requests.",
        retryable: true,
      },
    ]);
  });
});

describe("text routes", () => {
  it("streams text deltas then done", async () => {
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: "Trimmed " },
            { type: "text-delta", id: "t", delta: "the intro." },
            { type: "text-end", id: "t" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "end_turn" },
              logprobs: undefined,
              usage,
            },
          ],
        }),
      }),
    });
    const { events } = await call(gatewayWith(model), { ...base, route: "report" });
    expect(events.map((e) => (e.type === "text.delta" ? e.text : e.type))).toEqual([
      "Trimmed ",
      "the intro.",
      "done",
    ]);
  });
});

describe("requests", () => {
  it("rejects requests that do not match the contract", async () => {
    const model = new MockLanguageModelV4({});
    const { status } = await call(gatewayWith(model), { route: "nope", messages: [] });
    expect(status).toBe(400);
  });
});

describe("health", () => {
  it("answers the browser's cross-origin check", async () => {
    const app = createGateway({ languageModel: () => new MockLanguageModelV4() });
    const res = await app.request("/health", { headers: { origin: "http://localhost:5173" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
  });
});
