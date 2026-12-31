/**
 * Wire-level tests with the REAL provider adapters (@ai-sdk/google,
 * @ai-sdk/anthropic, @ai-sdk/openai) and a fake fetch: they check the exact HTTP request each
 * provider would send for Tantra's real schemas, and that canned API responses
 * in each provider's format come back as contract events. No API key needed.
 */
import { describe, expect, it } from "vitest";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { ModelStreamEventSchema, type ModelRequest, type ModelStreamEvent } from "@kalantra/tantra-contracts";
import { PLANNER_JSON_SCHEMA, UNDERSTANDING_JSON_SCHEMA } from "@kalantra/tantra-core";
import { routesFromEnv, type Provider, type ServiceTier } from "./config";
import { createGateway } from "./gateway";

interface Captured {
  url: string;
  body: Record<string, unknown>;
}

const plannerAnswer = {
  kind: "answer",
  goal: "Count clips",
  steps: [],
  question: "",
  reason: "none",
  candidates: [],
  answer: "V1 has 2 clips.",
};

function gatewayFor(provider: Provider, respond: (url: string) => Response, serviceTier?: ServiceTier) {
  const captured: Captured[] = [];
  const fetchFake = (async (url: string | URL | Request, init?: RequestInit) => {
    captured.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return respond(String(url));
  }) as typeof fetch;
  const google = createGoogle({ apiKey: "test-key", fetch: fetchFake });
  const anthropic = createAnthropic({ apiKey: "test-key", fetch: fetchFake });
  const openai = createOpenAI({ apiKey: "test-key", fetch: fetchFake });
  const app = createGateway({
    routes: routesFromEnv({ TANTRA_PROVIDER: provider }),
    languageModel: (p, model) =>
      p === "google" ? google(model) : p === "openai" ? openai(model) : anthropic(model),
    ...(serviceTier ? { serviceTier } : {}),
  });
  return { app, captured };
}

async function call(
  app: ReturnType<typeof createGateway>,
  request: ModelRequest,
): Promise<ModelStreamEvent[]> {
  const res = await app.request("/v1/tantra/model", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  return (await res.text())
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => ModelStreamEventSchema.parse(JSON.parse(l.slice(5))));
}

const planRequest: ModelRequest = {
  route: "plan",
  promptVersion: "test",
  system: "SYSTEM TEXT",
  context: "CONTEXT TEXT",
  messages: [{ role: "user", content: "How many clips are on V1?" }],
  outputSchema: { name: "tantra_plan", jsonSchema: PLANNER_JSON_SCHEMA },
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

describe("Gemini", () => {
  const geminiReply = (text: string, finishReason = "STOP") =>
    json({
      candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason }],
      usageMetadata: {
        promptTokenCount: 1200,
        candidatesTokenCount: 40,
        totalTokenCount: 1240,
        cachedContentTokenCount: 800,
      },
    });

  it("sends the planner schema as a JSON schema with thinking level from the route effort", async () => {
    const { app, captured } = gatewayFor("google", () => geminiReply(JSON.stringify(plannerAnswer)));
    const events = await call(app, planRequest);

    const req = captured[0]!;
    expect(req.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
    );
    const config = req.body.generationConfig as Record<string, unknown>;
    expect(config).toMatchObject({
      responseMimeType: "application/json",
      thinkingConfig: { thinkingLevel: "medium", includeThoughts: false },
      maxOutputTokens: 16000,
    });
    const schema = config.responseJsonSchema as Record<string, unknown>;
    expect(schema.$schema).toBeUndefined();
    expect(schema.additionalProperties).toBe(false);
    expect(JSON.stringify(schema)).not.toContain("anyOf");
    // One system instruction (the fixed prompt); project data only in the user turn (SEC-03).
    expect(req.body.systemInstruction).toEqual({ parts: [{ text: "SYSTEM TEXT" }] });
    expect(JSON.stringify(req.body.contents)).toContain("CONTEXT TEXT");
    expect((req.body.contents as Array<{ role: string }>).every((c) => c.role !== "system")).toBe(true);
    expect(JSON.stringify(req.body.contents).indexOf("CONTEXT TEXT")).toBeLessThan(
      JSON.stringify(req.body.contents).indexOf("How many clips are on V1?"),
    );
    expect(JSON.stringify(req.body)).not.toContain("cache_control");

    expect(events[0]).toEqual({ type: "object", value: plannerAnswer });
    expect(events[1]).toMatchObject({
      type: "done",
      provider: "google",
      model: "gemini-3.5-flash-lite",
      finishReason: "stop",
      usage: { inputTokens: 1200, outputTokens: 40, cacheReadTokens: 800 },
    });
    // (400 * 0.3 + 800 * 0.03 + 40 * 2.5) / 1M
    expect((events[1] as { usage: { costUsd?: number } }).usage.costUsd).toBeCloseTo(0.000244, 6);
  });

  it("uses low thinking for the understanding route", async () => {
    const understanding = { kind: "question", intents: ["project_query"], references: [], summary: "count" };
    const { app, captured } = gatewayFor("google", () => geminiReply(JSON.stringify(understanding)));
    const events = await call(app, {
      ...planRequest,
      route: "understand",
      outputSchema: { name: "understanding", jsonSchema: UNDERSTANDING_JSON_SCHEMA },
    });
    expect((captured[0]!.body.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({
      thinkingLevel: "low",
      includeThoughts: false,
    });
    expect(events[0]).toEqual({ type: "object", value: understanding });
  });

  it("streams chat text", async () => {
    const sse = [
      { candidates: [{ content: { role: "model", parts: [{ text: "V1 has " }] } }] },
      {
        candidates: [{ content: { role: "model", parts: [{ text: "2 clips." }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 6, totalTokenCount: 906 },
      },
    ]
      .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
      .join("");
    const { app, captured } = gatewayFor(
      "google",
      () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );
    const events = await call(app, {
      ...planRequest,
      route: "chat",
      outputSchema: undefined,
    } as ModelRequest);
    expect(captured[0]!.url).toContain(":streamGenerateContent?alt=sse");
    expect(
      events
        .filter((e) => e.type === "text.delta")
        .map((e) => (e as { text: string }).text)
        .join(""),
    ).toBe("V1 has 2 clips.");
    expect(events.at(-1)).toMatchObject({ type: "done", finishReason: "stop", usage: { inputTokens: 900 } });
  });

  it("reports a safety block as MODEL_REFUSAL", async () => {
    const { app } = gatewayFor("google", () => geminiReply("", "SAFETY"));
    const events = await call(app, planRequest);
    expect(events).toEqual([
      { type: "error", code: "MODEL_REFUSAL", message: "The model declined this request.", retryable: false },
    ]);
  });
});

describe("OpenAI", () => {
  const responsesReply = (text: string, usage = { input: 1200, cached: 800, write: 0, output: 40 }) =>
    json({
      id: "resp_1",
      object: "response",
      created_at: 1797000000,
      model: "gpt-6-luna",
      status: "completed",
      output: [
        {
          type: "message",
          id: "msg_1",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text, annotations: [] }],
        },
      ],
      usage: {
        input_tokens: usage.input,
        input_tokens_details: { cached_tokens: usage.cached, cache_write_tokens: usage.write },
        output_tokens: usage.output,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: usage.input + usage.output,
      },
    });

  it("uses the Responses API with strict schema, effort, no storage and an explicit cache breakpoint", async () => {
    const { app, captured } = gatewayFor("openai", () => responsesReply(JSON.stringify(plannerAnswer)));
    const events = await call(app, planRequest);

    const req = captured[0]!;
    expect(req.url).toBe("https://api.openai.com/v1/responses");
    expect(req.body).toMatchObject({
      model: "gpt-6-luna",
      store: false,
      reasoning: { effort: "medium" },
      max_output_tokens: 16000,
      prompt_cache_key: "tantra-plan",
      prompt_cache_options: { mode: "explicit" },
      text: { format: { type: "json_schema", name: "tantra_plan", strict: true } },
    });
    expect(req.body.service_tier).toBeUndefined();
    const input = req.body.input as Array<Record<string, unknown>>;
    // Only the stable system prompt is a cache breakpoint; the project context is not cached.
    expect(input[0]).toMatchObject({
      role: "developer",
      content: [
        {
          type: "input_text",
          text: "SYSTEM TEXT",
          prompt_cache_breakpoint: { mode: "explicit", ttl: "30m" },
        },
      ],
    });
    // One developer message (the fixed prompt); project data only in the user turn (SEC-03).
    expect(input.filter((m) => m.role === "developer" || m.role === "system")).toHaveLength(1);
    expect(input[1]).toMatchObject({ role: "user", content: [{ type: "input_text", text: "CONTEXT TEXT" }] });
    expect(input[2]).toMatchObject({
      role: "user",
      content: [{ type: "input_text", text: "How many clips are on V1?" }],
    });
    expect(JSON.stringify(input.slice(1))).not.toContain("prompt_cache_breakpoint");

    expect(events[0]).toEqual({ type: "object", value: plannerAnswer });
    expect(events[1]).toMatchObject({
      type: "done",
      provider: "openai",
      model: "gpt-6-luna",
      finishReason: "stop",
      usage: { inputTokens: 1200, outputTokens: 40, cacheReadTokens: 800 },
    });
    // (400 * 0.10 + 800 * 0.01 + 40 * 0.50) / 1M
    expect((events[1] as { usage: { costUsd?: number } }).usage.costUsd).toBeCloseTo(0.000068, 6);
  });

  it("reports a refusal as MODEL_REFUSAL, not as invalid output to retry", async () => {
    const { app } = gatewayFor("openai", () =>
      json({
        id: "resp_3",
        object: "response",
        created_at: 1797000000,
        model: "gpt-6-luna",
        status: "completed",
        output: [
          {
            type: "message",
            id: "msg_3",
            role: "assistant",
            status: "completed",
            content: [{ type: "refusal", refusal: "I can't help with that." }],
          },
        ],
        usage: { input_tokens: 100, output_tokens: 5, total_tokens: 105 },
      }),
    );
    const events = await call(app, planRequest);
    expect(events).toEqual([
      { type: "error", code: "MODEL_REFUSAL", message: "The model declined this request.", retryable: false },
    ]);
  });

  it("asks for the flex tier when configured and halves the reported cost", async () => {
    const { app, captured } = gatewayFor(
      "openai",
      () => responsesReply(JSON.stringify(plannerAnswer)),
      "flex",
    );
    const events = await call(app, planRequest);
    expect(captured[0]!.body.service_tier).toBe("flex");
    expect((events[1] as { usage: { costUsd?: number } }).usage.costUsd).toBeCloseTo(0.000034, 6);
  });

  it("uses low effort for the understanding route", async () => {
    const understanding = { kind: "question", intents: ["project_query"], references: [], summary: "count" };
    const { app, captured } = gatewayFor("openai", () => responsesReply(JSON.stringify(understanding)));
    const events = await call(app, {
      ...planRequest,
      route: "understand",
      outputSchema: { name: "understanding", jsonSchema: UNDERSTANDING_JSON_SCHEMA },
    });
    expect(captured[0]!.body).toMatchObject({
      reasoning: { effort: "low" },
      prompt_cache_key: "tantra-understand",
    });
    expect(events[0]).toEqual({ type: "object", value: understanding });
  });

  it("streams chat text with low verbosity", async () => {
    const sse = [
      { type: "response.created", response: { id: "resp_2", created_at: 1797000000, model: "gpt-6-luna" } },
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { type: "message", id: "msg_2", role: "assistant", status: "in_progress", content: [] },
      },
      {
        type: "response.output_text.delta",
        item_id: "msg_2",
        output_index: 0,
        content_index: 0,
        delta: "V1 has ",
      },
      {
        type: "response.output_text.delta",
        item_id: "msg_2",
        output_index: 0,
        content_index: 0,
        delta: "2 clips.",
      },
      {
        type: "response.output_item.done",
        output_index: 0,
        item: {
          type: "message",
          id: "msg_2",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "V1 has 2 clips.", annotations: [] }],
        },
      },
      {
        type: "response.completed",
        response: {
          id: "resp_2",
          status: "completed",
          usage: {
            input_tokens: 900,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: 6,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: 906,
          },
        },
      },
    ]
      .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      .join("");
    const { app, captured } = gatewayFor(
      "openai",
      () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );
    const events = await call(app, {
      ...planRequest,
      route: "chat",
      outputSchema: undefined,
    } as ModelRequest);
    expect(captured[0]!.body).toMatchObject({ stream: true, text: { verbosity: "low" }, store: false });
    expect(
      events
        .filter((e) => e.type === "text.delta")
        .map((e) => (e as { text: string }).text)
        .join(""),
    ).toBe("V1 has 2 clips.");
    expect(events.at(-1)).toMatchObject({ type: "done", provider: "openai", usage: { inputTokens: 900 } });
  });
});

describe("Claude", () => {
  it("sends effort, native structured output, the cache breakpoint and refusal fallbacks", async () => {
    const { app, captured } = gatewayFor("anthropic", () =>
      json({
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [{ type: "text", text: JSON.stringify(plannerAnswer) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: {
          input_tokens: 1200,
          output_tokens: 40,
          cache_read_input_tokens: 800,
          cache_creation_input_tokens: 0,
        },
      }),
    );
    const events = await call(app, planRequest);

    const body = captured[0]!.body;
    expect(captured[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(body).toMatchObject({
      model: "claude-opus-5-5",
      fallbacks: "default",
      output_config: { effort: "high", format: { type: "json_schema" } },
      // One system block (the fixed prompt, cached); project data only in the user turn (SEC-03).
      system: [{ type: "text", text: "SYSTEM TEXT", cache_control: { type: "ephemeral" } }],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "CONTEXT TEXT" },
            { type: "text", text: "How many clips are on V1?" },
          ],
        },
      ],
    });
    expect((body.system as unknown[]).length).toBe(1);
    expect(events[0]).toEqual({ type: "object", value: plannerAnswer });
    expect(events[1]).toMatchObject({ type: "done", provider: "anthropic", usage: { cacheReadTokens: 800 } });
    expect((events[1] as { usage: { costUsd?: number } }).usage.costUsd).toBeGreaterThan(0);
  });
});

describe("configuration from the environment", () => {
  it("defaults to Claude and supports a per-route model override", () => {
    expect(routesFromEnv({}).plan).toMatchObject({
      provider: "anthropic",
      model: "claude-opus-5-5",
      effort: "high",
    });
    const routes = routesFromEnv({
      TANTRA_PROVIDER: "google",
      TANTRA_MODEL: "gemini-3.1-flash-lite",
      TANTRA_MODEL_PLAN: "gemini-4-argon",
    });
    expect(routes.understand).toMatchObject({
      provider: "google",
      model: "gemini-3.1-flash-lite",
      effort: "low",
    });
    expect(routes.plan).toMatchObject({ provider: "google", model: "gemini-4-argon", effort: "medium" });
  });

  it("gives each provider its cost-effective default model", () => {
    expect(routesFromEnv({ TANTRA_PROVIDER: "google" }).plan.model).toBe("gemini-3.5-flash-lite");
    expect(routesFromEnv({ TANTRA_PROVIDER: "OpenAI" }).plan).toMatchObject({
      provider: "openai",
      model: "gpt-6-luna",
      effort: "medium",
    });
  });

  it("supports a per-route effort override and rejects unknown levels", () => {
    const routes = routesFromEnv({ TANTRA_PROVIDER: "google", TANTRA_EFFORT_PLAN: "Medium" });
    expect(routes.plan.effort).toBe("medium");
    expect(routes.understand.effort).toBe("low");
    expect(() => routesFromEnv({ TANTRA_EFFORT_PLAN: "turbo" })).toThrow(/TANTRA_EFFORT_PLAN must be one of/);
  });

  it("rejects an unknown provider", () => {
    expect(() => routesFromEnv({ TANTRA_PROVIDER: "mistral" })).toThrow(
      /must be one of anthropic, google, openai/,
    );
  });
});
