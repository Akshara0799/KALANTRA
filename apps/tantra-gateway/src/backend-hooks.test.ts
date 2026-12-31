/**
 * Mounting inside a backend (INTEGRATION.md 3.0): the backend's session check,
 * governance before and after calls, model fallback on outages, and Tantra
 * storage over HTTP. Fake models and in-memory stores; no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { APICallError, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import {
  ModelStreamEventSchema,
  type ModelRequest,
  type ModelStreamEvent,
  type ProjectId,
} from "@kalantra/tantra-contracts";
import {
  ActionLedger,
  createHttpStorage,
  createMemoryStorage,
  isPortError,
  type StoragePort,
} from "@kalantra/tantra-core";
import { mediaToolsPortChecks, musicRequest, referenceProject } from "@kalantra/tantra-conformance";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { HttpMediaTools } from "@kalantra/tantra-media-client";
import { MediaSim, SIM_COST_USD } from "@kalantra/tantra-media-sim";
import { buildRoutes, parseFallbacks, routesFromEnv } from "./config";
import { createGateway, type GatewayOptions } from "./gateway";
import type { Authorize, ModelCall } from "./hooks";
import { createJobRoutes } from "./jobs";
import { createStorageRoutes } from "./storage";

type DoGenerate = ConstructorParameters<typeof MockLanguageModelV4>[0] extends infer T
  ? T extends { doGenerate?: infer G }
    ? G
    : never
  : never;
type DoStream = ConstructorParameters<typeof MockLanguageModelV4>[0] extends infer T
  ? T extends { doStream?: infer S }
    ? S
    : never
  : never;

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};

const answering = (text = '{"ok":true}') =>
  new MockLanguageModelV4({
    doGenerate: (async () => ({
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: "stop" },
      usage,
      warnings: [],
    })) as DoGenerate,
  });

const failing = (statusCode: number, isRetryable: boolean) =>
  new MockLanguageModelV4({
    doGenerate: (async () => {
      throw new APICallError({
        message: `HTTP ${statusCode}`,
        url: "https://provider.test",
        requestBodyValues: {},
        statusCode,
        isRetryable,
      });
    }) as DoGenerate,
  });

const refusing = () =>
  new MockLanguageModelV4({
    doGenerate: (async () => ({
      content: [{ type: "text", text: "" }],
      finishReason: { unified: "content-filter", raw: "refusal" },
      usage,
      warnings: [],
    })) as DoGenerate,
  });

const structured: ModelRequest = {
  route: "plan",
  promptVersion: "test.1",
  system: "You are Tantra.",
  messages: [{ role: "user", content: "Trim the intro" }],
  outputSchema: {
    name: "x",
    jsonSchema: { type: "object", properties: { ok: { type: "boolean" } }, additionalProperties: false },
  },
};

/** Plan route on Claude with one OpenAI fallback. */
const routesWithFallback = () => {
  const routes = buildRoutes("anthropic");
  routes.plan = { ...routes.plan, fallbacks: [{ provider: "openai", model: "gpt-6-luna" }] };
  return routes;
};

async function call(
  app: ReturnType<typeof createGateway>,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; events: ModelStreamEvent[] }> {
  const res = await app.request("http://localhost/v1/tantra/model", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  if (res.status !== 200) return { status: res.status, events: [] };
  const events = (await res.text())
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => ModelStreamEventSchema.parse(JSON.parse(line.slice(5))));
  return { status: res.status, events };
}

/** A backend's session check: a bearer token per user, and the projects each user may open. */
const sessions: Record<string, { id: string; projects: string[] }> = {
  "token-ada": { id: "ada", projects: ["prj_demo"] },
  "token-bob": { id: "bob", projects: ["prj_other"] },
};
const authorize: Authorize = (request, scope) => {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  const user = sessions[token];
  if (!user) return null;
  if (scope.projectId && !user.projects.includes(scope.projectId)) return null;
  return { id: user.id };
};
const as = (token: string) => ({ authorization: `Bearer ${token}` });

describe("gateway mounted in a backend", () => {
  const gateway = (extra: Partial<GatewayOptions> = {}) =>
    createGateway({ languageModel: () => answering(), authorize, ...extra });

  it("refuses a request the backend's check refuses, and serves one it accepts", async () => {
    expect((await call(gateway(), structured)).status).toBe(401);
    expect((await call(gateway(), structured, as("token-nobody"))).status).toBe(401);
    const { events } = await call(gateway(), structured, as("token-ada"));
    expect(events.map((e) => e.type)).toEqual(["object", "done"]);
  });

  it("does not apply the loopback rule once authorize decides (the backend is on the network)", async () => {
    const res = await gateway().request("https://studio.example/v1/tantra/model", {
      method: "POST",
      headers: { "content-type": "application/json", ...as("token-ada") },
      body: JSON.stringify(structured),
    });
    expect(res.status).toBe(200);
  });

  it("counts the rate limit per principal, not per connection", async () => {
    const app = gateway({ rateLimitPerMinute: 1 });
    expect((await call(app, structured, as("token-ada"))).status).toBe(200);
    expect((await call(app, structured, as("token-ada"))).status).toBe(429);
    expect((await call(app, structured, as("token-bob"))).status).toBe(200);
  });

  it("asks governance before the call and reports the cost after it", async () => {
    const after: Array<ModelCall & { usage: { costUsd?: number } }> = [];
    const app = gateway({
      governance: {
        beforeCall: (c) =>
          c.principal?.id === "bob" ? { code: "PERMISSION_DENIED", message: "Local-only AI." } : undefined,
        afterCall: (c) => void after.push(c),
      },
    });
    const denied = await call(app, structured, as("token-bob"));
    expect(denied.events).toEqual([
      { type: "error", code: "PERMISSION_DENIED", message: "Local-only AI.", retryable: false },
    ]);
    await call(app, structured, as("token-ada"));
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ principal: { id: "ada" }, route: "plan", model: "claude-opus-5-5" });
    expect(after[0]!.usage.costUsd).toBeGreaterThan(0);
  });

  it("turns a budget refusal into BUDGET_EXCEEDED for Tantra", async () => {
    const app = gateway({
      governance: { beforeCall: () => ({ code: "BUDGET_EXCEEDED", message: "Monthly budget used." }) },
    });
    const { events } = await call(app, structured, as("token-ada"));
    expect(events).toEqual([
      { type: "error", code: "BUDGET_EXCEEDED", message: "Monthly budget used.", retryable: false },
    ]);
  });
});

describe("voice under the backend's governance", () => {
  it("asks governance before speech to text, and sends nothing when it refuses", async () => {
    const heard: string[] = [];
    const asked: Array<{ id?: string; kind: string }> = [];
    const app = createGateway({
      languageModel: () => answering(),
      authorize,
      voice: {
        transcriber: {
          provider: "openai",
          model: "gpt-transcribe",
          transcribe: async () => {
            heard.push("sent");
            return { text: "trim the intro" };
          },
        },
      },
      governance: {
        beforeVoice: ({ principal, kind }) => {
          asked.push({ ...(principal ? { id: principal.id } : {}), kind });
          return principal?.id === "bob"
            ? { code: "PERMISSION_DENIED", message: "Local-only AI." }
            : undefined;
        },
      },
    });
    const send = (token: string) =>
      app.request("http://localhost/v1/voice/transcribe", {
        method: "POST",
        headers: { "content-type": "audio/webm", ...as(token) },
        body: new Uint8Array(4000).fill(7),
      });
    const refused = await send("token-bob");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      code: "PERMISSION_DENIED",
      message: "Local-only AI.",
      retryable: false,
    });
    expect(heard).toEqual([]);
    const allowed = await send("token-ada");
    expect(allowed.status).toBe(200);
    expect(heard).toEqual(["sent"]);
    expect(asked).toEqual([
      { id: "bob", kind: "transcribe" },
      { id: "ada", kind: "transcribe" },
    ]);
  });

  it("answers a budget refusal for speech with 402", async () => {
    const app = createGateway({
      languageModel: () => answering(),
      authorize,
      governance: { beforeVoice: () => ({ code: "BUDGET_EXCEEDED", message: "Monthly budget used." }) },
    });
    const res = await app.request("http://localhost/v1/voice/speech", {
      method: "POST",
      headers: { "content-type": "application/json", ...as("token-ada") },
      body: JSON.stringify({ text: "Done." }),
    });
    expect(res.status).toBe(402);
    expect(((await res.json()) as { code: string }).code).toBe("BUDGET_EXCEEDED");
  });
});

describe("model fallback (audit SEC-02)", () => {
  it("moves to the next model when the provider is down, and says which model answered", async () => {
    const logs: Array<Record<string, unknown>> = [];
    const used: string[] = [];
    const app = createGateway({
      providerRetries: 0,
      routes: routesWithFallback(),
      log: (entry) => void logs.push(entry),
      languageModel: (provider, model) => {
        used.push(`${provider}:${model}`);
        return provider === "anthropic" ? failing(503, true) : answering();
      },
    });
    const { events } = await call(app, structured);
    expect(used).toEqual(["anthropic:claude-opus-5-5", "openai:gpt-6-luna"]);
    expect(events.map((e) => e.type)).toEqual(["object", "done"]);
    expect(events[1]).toMatchObject({ provider: "openai", model: "gpt-6-luna" });
    expect(logs.find((l) => l.type === "done")).toMatchObject({ fallbackFrom: "anthropic:claude-opus-5-5" });
  });

  it("also moves on after a rate limit", async () => {
    const app = createGateway({
      providerRetries: 0,
      routes: routesWithFallback(),
      languageModel: (provider) => (provider === "anthropic" ? failing(429, false) : answering()),
    });
    const { events } = await call(app, structured);
    expect(events.at(-1)).toMatchObject({ type: "done", provider: "openai" });
  });

  it("never sends a refused request to another model", async () => {
    const used: string[] = [];
    const app = createGateway({
      providerRetries: 0,
      routes: routesWithFallback(),
      languageModel: (provider) => {
        used.push(provider);
        return refusing();
      },
    });
    const { events } = await call(app, structured);
    expect(used).toEqual(["anthropic"]);
    expect(events).toEqual([
      { type: "error", code: "MODEL_REFUSAL", message: "The model declined this request.", retryable: false },
    ]);
  });

  it("does not move on after a request error (it would fail the same way)", async () => {
    const used: string[] = [];
    const app = createGateway({
      providerRetries: 0,
      routes: routesWithFallback(),
      languageModel: (provider) => {
        used.push(provider);
        return failing(400, false);
      },
    });
    const { events } = await call(app, structured);
    expect(used).toEqual(["anthropic"]);
    expect(events[0]).toMatchObject({ type: "error", code: "MODEL_ERROR", retryable: false });
  });

  it("keeps the first model's error when a fallback is not configured", async () => {
    const app = createGateway({
      providerRetries: 0,
      routes: routesWithFallback(),
      languageModel: (provider) => {
        if (provider === "openai") throw new Error("OPENAI_API_KEY is not set");
        return failing(503, true);
      },
    });
    const { events } = await call(app, structured);
    expect(events).toEqual([
      { type: "error", code: "MODEL_ERROR", message: "Model provider error (503).", retryable: true },
    ]);
  });

  it("falls back on a text route that failed before sending anything", async () => {
    const app = createGateway({
      providerRetries: 0,
      routes: (() => {
        const routes = buildRoutes("anthropic");
        routes.chat = { ...routes.chat, fallbacks: [{ provider: "google", model: "gemini-3.5-flash-lite" }] };
        return routes;
      })(),
      languageModel: (provider) =>
        provider === "anthropic"
          ? new MockLanguageModelV4({
              doStream: (async () => {
                throw new APICallError({
                  message: "overloaded",
                  url: "https://provider.test",
                  requestBodyValues: {},
                  statusCode: 529,
                  isRetryable: true,
                });
              }) as DoStream,
            })
          : new MockLanguageModelV4({
              doStream: (async () => ({
                stream: simulateReadableStream({
                  chunks: [
                    { type: "text-start", id: "t" },
                    { type: "text-delta", id: "t", delta: "Hello" },
                    { type: "text-end", id: "t" },
                    { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
                  ],
                }),
              })) as DoStream,
            }),
    });
    const { events } = await call(app, { ...structured, route: "chat", outputSchema: undefined });
    expect(events.map((e) => e.type)).toEqual(["text.delta", "done"]);
    expect(events.at(-1)).toMatchObject({ provider: "google" });
  });

  it("reads TANTRA_FALLBACKS for every route, skipping a route's own model", () => {
    expect(parseFallbacks("openai:gpt-6.1-terra, google")).toEqual([
      { provider: "openai", model: "gpt-6.1-terra" },
      { provider: "google", model: "gemini-3.5-flash-lite" },
    ]);
    expect(() => parseFallbacks("acme:model-1")).toThrow(/unknown provider/);
    const routes = routesFromEnv({ TANTRA_PROVIDER: "openai", TANTRA_FALLBACKS: "openai,anthropic" });
    expect(routes.plan.fallbacks).toEqual([{ provider: "anthropic", model: "claude-opus-5-5" }]);
    expect(routesFromEnv({}).plan.fallbacks).toBeUndefined();
  });
});

describe("job routes mounted in a backend", () => {
  const clients: HttpMediaTools[] = [];
  afterEach(() => {
    for (const client of clients.splice(0)) client.close();
  });

  function stack(token: string, extra: Parameters<typeof createJobRoutes>[1] = {}) {
    const project = { ...referenceProject() };
    project.project = { ...project.project, id: "prj_demo" as ProjectId };
    const editor = new EditorSim({ initial: project });
    const media = new MediaSim({
      registerAsset: (a) => editor.registerAsset(a),
      getSnapshot: () => editor.getSnapshot(),
      latencyMs: 5,
    });
    const app = createJobRoutes(media, { authorize, ...extra });
    const client = (bearer: string, projectId = project.project.id) => {
      const port = new HttpMediaTools({
        baseUrl: "http://jobs.test",
        projectId,
        fetch: async (input, init) => app.fetch(new Request(input, init)),
        headers: async () => as(bearer),
        pollIntervalMs: 20,
      });
      clients.push(port);
      return port;
    };
    return { project, editor, app, port: client(token), client };
  }

  describe("still conforms to MediaToolsPort behind the session check", () => {
    for (const check of mediaToolsPortChecks(
      async () => {
        const { project, editor, port } = stack("token-ada", {
          estimateCostUsd: (r) => SIM_COST_USD[r.kind](r),
        });
        return {
          port,
          projectId: project.project.id,
          assetIds: async () => (await editor.getSnapshot()).assets.map((a) => a.id),
        };
      },
      { timeoutMs: 5_000 },
    )) {
      it(`${check.id}: ${check.requirement}`, () => check.run());
    }
  });

  it("refuses another user's project, and hides its jobs", async () => {
    const { project, port, client } = stack("token-ada");
    const bob = client("token-bob");
    const error = await bob.submit(musicRequest(project.project.id)).catch((e) => e);
    expect(isPortError(error) && error.error.code).toBe("PERMISSION_DENIED");
    const job = await port.submit(musicRequest(project.project.id));
    const peek = await bob.get(job.jobId).catch((e) => e);
    expect(isPortError(peek) && peek.error.code).toBe("PERMISSION_DENIED");
    const unknown = await port.get("job_unknown" as typeof job.jobId).catch((e) => e);
    expect(isPortError(unknown) && unknown.error.code).toBe("JOB_NOT_FOUND");
  });

  it("checks the server's estimate against the job's limit, and reports it", async () => {
    const { project, port } = stack("token-ada", { estimateCostUsd: () => 0.3 });
    const over = await port.submit({ ...musicRequest(project.project.id), maxCostUsd: 0.25 }).catch((e) => e);
    expect(isPortError(over) && over.error.code).toBe("BUDGET_EXCEEDED");
    const ok = await port.submit({ ...musicRequest(project.project.id), maxCostUsd: 1 });
    expect(ok.estimatedCostUsd).toBe(0.3);
  });

  it("asks governance with the server's estimate, never the client's", async () => {
    const seen: Array<number | undefined> = [];
    const { project, port } = stack("token-ada", {
      estimateCostUsd: () => 0.1,
      governance: {
        beforeSubmit: ({ estimatedCostUsd, principal }) => {
          seen.push(estimatedCostUsd);
          return principal?.id === "ada" && seen.length > 1
            ? { code: "BUDGET_EXCEEDED", message: "Monthly budget used." }
            : undefined;
        },
      },
    });
    await port.submit(musicRequest(project.project.id));
    const second = await port.submit(musicRequest(project.project.id)).catch((e) => e);
    expect(seen).toEqual([0.1, 0.1]);
    expect(isPortError(second) && second.error).toMatchObject({
      code: "BUDGET_EXCEEDED",
      message: "Monthly budget used.",
    });
  });
});

describe("Tantra storage over HTTP", () => {
  function storage(
    backing: StoragePort = createMemoryStorage(),
    token = "token-ada",
    projectId = "prj_demo",
  ) {
    const app = createStorageRoutes(backing, { authorize });
    return createHttpStorage({
      baseUrl: "http://backend.test",
      projectId,
      fetch: async (input, init) => app.fetch(new Request(input, init)),
      headers: () => as(token),
    });
  }

  it("keeps values and streams per project, in the backing store", async () => {
    const backing = createMemoryStorage();
    const store = storage(backing);
    expect(await store.get("tantra:prj_demo:thread")).toBeUndefined();
    await store.set("tantra:prj_demo:thread", { turns: [{ text: "Trim the intro" }] });
    expect(await store.get("tantra:prj_demo:thread")).toEqual({ turns: [{ text: "Trim the intro" }] });
    expect(await backing.get("tantra:prj_demo:thread")).toEqual({ turns: [{ text: "Trim the intro" }] });
    await store.delete("tantra:prj_demo:thread");
    expect(await store.get("tantra:prj_demo:thread")).toBeUndefined();

    for (const n of [1, 2, 3]) await store.append("tantra:prj_demo:ledger", { n });
    expect(await store.read("tantra:prj_demo:ledger")).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(await store.read("tantra:prj_demo:ledger", { limit: 2 })).toEqual([{ n: 2 }, { n: 3 }]);
    expect(await store.read("tantra:prj_demo:ledger", { limit: 5000 })).toHaveLength(3);
  });

  it("serves the action ledger unchanged", async () => {
    const ledger = new ActionLedger(storage(), "prj_demo");
    expect(await ledger.list()).toEqual([]);
  });

  it("refuses keys of another project before sending anything", async () => {
    const error = await storage()
      .get("tantra:prj_other:thread")
      .catch((e) => e);
    expect(isPortError(error) && error.error.code).toBe("INVALID_ARGUMENT");
  });

  it("refuses a user without access to the project", async () => {
    const error = await storage(undefined, "token-bob")
      .get("tantra:prj_demo:thread")
      .catch((e) => e);
    expect(isPortError(error) && error.error.code).toBe("PERMISSION_DENIED");
  });

  it("reports a failing store as a typed, retryable-when-transient error", async () => {
    const broken: StoragePort = {
      ...createMemoryStorage(),
      get: async () => {
        throw new Error("database is locked");
      },
    };
    const error = await storage(broken)
      .get("tantra:prj_demo:thread")
      .catch((e) => e);
    expect(isPortError(error) && error.error.code).toBe("INTERNAL_ERROR");
  });

  it("says when the server cannot be reached", async () => {
    const store = createHttpStorage({
      baseUrl: "http://backend.test",
      projectId: "prj_demo",
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    const error = await store.get("tantra:prj_demo:thread").catch((e) => e);
    expect(isPortError(error) && error.error).toMatchObject({ code: "TOOL_UNAVAILABLE", retryable: true });
  });
});

describe("each provider turned off in turn (T-24)", () => {
  const PRIMARY: Array<[string, string]> = [
    ["anthropic", "claude-opus-5-5"],
    ["google", "gemini-3.5-flash-lite"],
    ["openai", "gpt-6-luna"],
  ];

  for (const [provider] of PRIMARY) {
    for (const [status, why] of [
      [503, "down"],
      [401, "key refused"],
      [402, "billing stopped"],
    ] as const) {
      it(`${provider} ${why} (${status}): the fallback answers`, async () => {
        const fallback = PRIMARY.find(([p]) => p !== provider)!;
        const routes = routesFromEnv({
          TANTRA_PROVIDER: provider,
          TANTRA_FALLBACKS: `${fallback[0]}:${fallback[1]}`,
        });
        const used: string[] = [];
        const app = createGateway({
          providerRetries: 0,
          routes,
          languageModel: (p, m) => {
            used.push(`${p}:${m}`);
            return p === provider ? failing(status, status >= 500) : answering();
          },
        });
        const { events } = await call(app, structured);
        expect(used[0]).toBe(`${provider}:${routes.plan.model}`);
        expect(events.at(-1)).toMatchObject({ type: "done", provider: fallback[0] });
      });
    }
  }

  it("does not move on after a bad request (any model would refuse it the same way)", async () => {
    const used: string[] = [];
    const app = createGateway({
      providerRetries: 0,
      routes: routesFromEnv({ TANTRA_PROVIDER: "google", TANTRA_FALLBACKS: "openai:gpt-6-luna" }),
      languageModel: (p) => {
        used.push(p);
        return p === "google" ? failing(400, false) : answering();
      },
    });
    const { events } = await call(app, structured);
    expect(used).toEqual(["google"]);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "MODEL_ERROR" });
  });

  it("with every provider off, says why in plain words", async () => {
    const app = createGateway({
      providerRetries: 0,
      routes: routesFromEnv({ TANTRA_PROVIDER: "google", TANTRA_FALLBACKS: "openai:gpt-6-luna" }),
      languageModel: () => failing(401, false),
    });
    const { events } = await call(app, structured);
    expect(events).toEqual([
      {
        type: "error",
        code: "MODEL_ERROR",
        message: "The model provider refused the server's key (401): it may be wrong or revoked.",
        retryable: false,
      },
    ]);
  });
});
