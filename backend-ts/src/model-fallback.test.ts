/**
 * A provider outage through backend-ts (T-24): the model call goes through the backend's own
 * gateway (auth, project consent and budget), the primary provider fails, and the fallback
 * answers; with no fallback left, the reason reaches the panel in plain words.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { routesFromEnv } from "@kalantra/tantra-gateway";
import { createApp } from "./app.js";
import { openDb } from "./db.js";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};
const answering = () =>
  new MockLanguageModelV4({
    doGenerate: (async () => ({
      content: [{ type: "text", text: '{"ok":true}' }],
      finishReason: { unified: "stop", raw: "stop" },
      usage,
      warnings: [],
    })) as never,
  });
const refusingKey = () =>
  new MockLanguageModelV4({
    doGenerate: (async () => {
      throw new APICallError({ message: "API key not valid", url: "https://provider.test", requestBodyValues: {}, statusCode: 401, isRetryable: false });
    }) as never,
  });

const plan = {
  route: "plan",
  promptVersion: "test.1",
  system: "You are Tantra.",
  messages: [{ role: "user", content: "Trim the intro" }],
  outputSchema: { name: "x", jsonSchema: { type: "object", properties: { ok: { type: "boolean" } }, additionalProperties: false } },
};

async function setup(fallbacks: string | undefined) {
  const used: string[] = [];
  const app = createApp(openDb(":memory:"), {
    mediaStorageDir: mkdtempSync(join(tmpdir(), "kalantra-fallback-")),
    gateway: {
      providerRetries: 0,
      routes: routesFromEnv({ TANTRA_PROVIDER: "google", ...(fallbacks ? { TANTRA_FALLBACKS: fallbacks } : {}) }),
      languageModel: (provider) => {
        used.push(provider);
        return provider === "google" ? refusingKey() : answering();
      },
    },
  });
  const reg = await app.request("/api/v1/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Maya", email: "maya@fallback.test", password: "a long and fine passphrase" }),
  });
  const auth = { Authorization: `Bearer ${((await reg.json()) as { access_token: string }).access_token}` };
  const pid = ((await (await app.request("/api/v1/projects", { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Film" }) })).json()) as { id: string }).id;
  await app.request(`/api/v1/projects/${pid}/governance`, {
    method: "PATCH",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ cloud_consent_granted: true }),
  });
  const model = async () => {
    const res = await app.request("/v1/tantra/model", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json", "X-Kalantra-Project-Id": pid },
      body: JSON.stringify(plan),
    });
    return (await res.text())
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => JSON.parse(l.slice(5)) as { type: string; provider?: string; message?: string });
  };
  return { model, used };
}

describe("a model provider outage through backend-ts (T-24)", () => {
  it("moves to the fallback when the primary provider refuses the key", async () => {
    const { model, used } = await setup("openai:gpt-6-luna");
    const events = await model();
    expect(used).toEqual(["google", "openai"]);
    expect(events.map((e) => e.type)).toEqual(["object", "done"]);
    expect(events.at(-1)).toMatchObject({ provider: "openai" });
  });

  it("without a fallback, says plainly that the provider refused the key", async () => {
    const { model } = await setup(undefined);
    const events = await model();
    expect(events).toEqual([
      expect.objectContaining({ type: "error", message: "The model provider refused the server's key (401): it may be wrong or revoked." }),
    ]);
  });
});
