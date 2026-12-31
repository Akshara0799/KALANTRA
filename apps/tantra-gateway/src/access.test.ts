/** Who may call the gateway, and how much (audit SEC-01). */
import { describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import type { ModelRequest } from "@kalantra/tantra-contracts";
import { gatewayAccessFromEnv } from "./config";
import { MAX_MODEL_REQUEST_BYTES, createGateway, type GatewayOptions } from "./gateway";

type DoStream = NonNullable<ConstructorParameters<typeof MockLanguageModelV4>[0]>["doStream"];

/** A model that records the options it was called with and streams "ok". */
function recordingModel() {
  const calls: Array<{ maxOutputTokens?: number }> = [];
  const model = new MockLanguageModelV4({
    doStream: (async (options: { maxOutputTokens?: number }) => {
      calls.push(options);
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "text-start", id: "t" });
            controller.enqueue({ type: "text-delta", id: "t", delta: "ok" });
            controller.enqueue({ type: "text-end", id: "t" });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            });
            controller.close();
          },
        }),
      };
    }) as DoStream,
  });
  return { model, calls };
}

const chat: ModelRequest = {
  route: "chat",
  promptVersion: "t",
  system: "You are Tantra.",
  messages: [{ role: "user", content: "hi" }],
};

function gateway(options: Partial<GatewayOptions> = {}) {
  const { model, calls } = recordingModel();
  let t = 0;
  const app = createGateway({ languageModel: () => model, now: () => t, ...options });
  return { app, calls, advance: (ms: number) => (t += ms) };
}

/** Posts a model request and reads the whole response, so the model call has happened. */
async function post(
  app: ReturnType<typeof createGateway>,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const res = await app.request("/v1/tantra/model", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  await res.text();
  return res;
}

const TOKEN = "a-long-dev-token-123";

describe("access token", () => {
  it("is required on /v1/* when configured, in either header", async () => {
    const { app, calls } = gateway({ accessToken: TOKEN });
    expect((await post(app, chat)).status).toBe(401);
    expect((await post(app, chat, { authorization: "Bearer wrong-token-of-length" })).status).toBe(401);
    expect((await app.request("/v1/voice/status")).status).toBe(401);
    expect(calls).toHaveLength(0);

    expect((await post(app, chat, { authorization: `Bearer ${TOKEN}` })).status).toBe(200);
    expect((await post(app, chat, { "x-tantra-token": TOKEN })).status).toBe(200);
  });

  it("lets browser preflights and the health check through", async () => {
    const { app } = gateway({ accessToken: TOKEN });
    const preflight = await app.request("/v1/tantra/model", {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:5173",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");
    expect((await app.request("/health")).status).toBe(200);
  });
});

describe("tokenless gateway (this machine only)", () => {
  it("refuses a request addressed to another host name, e.g. through DNS rebinding (N-01)", async () => {
    const { app, calls } = gateway();
    const rebound = await app.request("http://evil.example:8787/v1/tantra/model", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(chat),
    });
    expect(rebound.status).toBe(403);
    expect((await app.request("http://evil.example:8787/v1/voice/status")).status).toBe(403);
    expect(calls).toHaveLength(0);
    expect((await app.request("http://evil.example:8787/health")).status).toBe(200);

    for (const host of ["localhost:8787", "127.0.0.1:8787", "[::1]:8787"]) {
      const res = await app.request(`http://${host}/v1/tantra/model`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(chat),
      });
      await res.text();
      expect(res.status).toBe(200);
    }
  });

  it("serves any host name once a token is required", async () => {
    const { app } = gateway({ accessToken: TOKEN });
    const res = await app.request("http://tantra.internal:8787/v1/tantra/model", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(chat),
    });
    await res.text();
    expect(res.status).toBe(200);
  });
});

describe("voice body limits", () => {
  it("rejects a streamed recording over the limit without a content-length (N-11)", async () => {
    const { app } = gateway();
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < 9) controller.enqueue(chunk);
        else controller.close();
      },
    });
    const res = await app.request("/v1/voice/transcribe", {
      method: "POST",
      headers: { "content-type": "audio/webm" },
      body,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ code: "TOO_LARGE" });
  });
});

describe("limits", () => {
  it("caps output tokens at the route's own limit", async () => {
    const { app, calls } = gateway();
    await post(app, { ...chat, maxOutputTokens: 60_000 });
    await post(app, { ...chat, maxOutputTokens: 500 });
    expect(calls.map((c) => c.maxOutputTokens)).toEqual([8_000, 500]);
    expect((await post(app, { ...chat, maxOutputTokens: 10_000_000 })).status).toBe(400);
  });

  it("rejects oversized requests before any model call", async () => {
    const { app, calls } = gateway();
    const huge = JSON.stringify({ ...chat, context: "x".repeat(MAX_MODEL_REQUEST_BYTES) });
    expect((await post(app, huge)).status).toBe(413);
    expect((await post(app, { ...chat, system: "x".repeat(200_001) })).status).toBe(400);
    expect(
      (
        await post(app, {
          ...chat,
          messages: Array.from({ length: 65 }, () => ({ role: "user", content: "hi" })),
        })
      ).status,
    ).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("rate-limits each client per minute", async () => {
    const { app, advance } = gateway({ rateLimitPerMinute: 2 });
    expect((await post(app, chat)).status).toBe(200);
    expect((await post(app, chat)).status).toBe(200);
    const limited = await post(app, chat);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    advance(60_000);
    expect((await post(app, chat)).status).toBe(200);
  });
});

describe("gatewayAccessFromEnv", () => {
  it("listens on this machine only by default", () => {
    expect(gatewayAccessFromEnv({})).toEqual({ host: "127.0.0.1", rateLimitPerMinute: 120 });
  });

  it("refuses to open the gateway to the network without a token", () => {
    expect(() => gatewayAccessFromEnv({ TANTRA_GATEWAY_HOST: "0.0.0.0" })).toThrow(/TANTRA_GATEWAY_TOKEN/);
    expect(gatewayAccessFromEnv({ TANTRA_GATEWAY_HOST: "0.0.0.0", TANTRA_GATEWAY_TOKEN: TOKEN })).toEqual({
      host: "0.0.0.0",
      token: TOKEN,
      rateLimitPerMinute: 120,
    });
    expect(() => gatewayAccessFromEnv({ TANTRA_GATEWAY_TOKEN: "short" })).toThrow(/16 characters/);
    expect(() => gatewayAccessFromEnv({ TANTRA_RATE_LIMIT: "-1" })).toThrow(/TANTRA_RATE_LIMIT/);
    expect(gatewayAccessFromEnv({ TANTRA_RATE_LIMIT: "0" }).rateLimitPerMinute).toBe(0);
  });
});
