import { describe, expect, it } from "vitest";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { callModel } from "@kalantra/tantra-core";
import { HttpModelClient } from "@kalantra/tantra-model-client";
import { createGateway } from "./gateway";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

const clientFor = (app: ReturnType<typeof createGateway>) =>
  new HttpModelClient({
    baseUrl: "http://localhost:8787",
    fetch: (input, init) => Promise.resolve(app.fetch(new Request(input as string, init))),
  });

describe("HttpModelClient <-> gateway", () => {
  it("round-trips a structured request", async () => {
    const app = createGateway({
      languageModel: () =>
        new MockLanguageModelV4({
          doGenerate: async () => ({
            content: [{ type: "text", text: '{"answer":42}' }],
            finishReason: { unified: "stop", raw: "end_turn" },
            usage,
            warnings: [],
          }),
        }),
    });
    const result = await callModel(clientFor(app), {
      route: "understand",
      promptVersion: "t",
      system: "s",
      messages: [{ role: "user", content: "q" }],
      outputSchema: {
        name: "a",
        jsonSchema: {
          type: "object",
          properties: { answer: { type: "number" } },
          required: ["answer"],
          additionalProperties: false,
        },
      },
    });
    expect(result).toMatchObject({ ok: true, object: { answer: 42 }, model: "claude-opus-5-5" });
  });

  it("round-trips streamed text and reports each delta", async () => {
    const app = createGateway({
      languageModel: () =>
        new MockLanguageModelV4({
          doStream: async () => ({
            stream: simulateReadableStream({
              chunks: [
                { type: "text-start", id: "t" },
                { type: "text-delta", id: "t", delta: "Done: " },
                { type: "text-delta", id: "t", delta: "trimmed." },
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
        }),
    });
    const deltas: string[] = [];
    const result = await callModel(
      clientFor(app),
      { route: "report", promptVersion: "t", system: "s", messages: [{ role: "user", content: "q" }] },
      { onText: (d) => deltas.push(d) },
    );
    expect(result).toMatchObject({ ok: true, text: "Done: trimmed." });
    expect(deltas).toEqual(["Done: ", "trimmed."]);
  });

  it("turns an unreachable gateway into a retryable error, retried once", async () => {
    let calls = 0;
    const client = new HttpModelClient({
      baseUrl: "http://nowhere.test",
      fetch: () => {
        calls++;
        return Promise.reject(new Error("ECONNREFUSED"));
      },
    });
    const result = await callModel(
      client,
      { route: "chat", promptVersion: "t", system: "s", messages: [{ role: "user", content: "q" }] },
      { retryDelayMs: 0 },
    );
    expect(result).toEqual({
      ok: false,
      error: { code: "MODEL_ERROR", message: "Could not reach the Tantra gateway.", retryable: true },
      attempts: 2,
    });
    expect(calls).toBe(2);
  });

  it("treats a frame that is not JSON as a contract error, not retried (audit REL-06)", async () => {
    let calls = 0;
    const client = new HttpModelClient({
      baseUrl: "http://localhost:8787",
      fetch: async () => {
        calls++;
        return new Response("data: {oops\n\n", { headers: { "content-type": "text/event-stream" } });
      },
    });
    const result = await callModel(
      client,
      { route: "chat", promptVersion: "t", system: "s", messages: [{ role: "user", content: "q" }] },
      { retryDelayMs: 0 },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "MODEL_OUTPUT_INVALID", retryable: false } });
    expect(calls).toBe(1);
  });
});
