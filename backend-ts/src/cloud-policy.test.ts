/**
 * Model prompts and voice both leave the machine for a cloud provider, so both need a project the
 * caller may use, with consent given, local-only off and budget left (backend governance).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { openDb } from "./db.js";

const answering = () =>
  new MockLanguageModelV4({
    doGenerate: (async () => ({
      content: [{ type: "text", text: '{"ok":true}' }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 2, text: 2, reasoning: 0 },
      },
      warnings: [],
    })) as never,
  });

const plan = {
  route: "plan",
  promptVersion: "test.1",
  system: "You are Tantra.",
  messages: [{ role: "user", content: "Trim the intro" }],
  outputSchema: {
    name: "x",
    jsonSchema: { type: "object", properties: { ok: { type: "boolean" } }, additionalProperties: false },
  },
};

describe("cloud calls under project governance", () => {
  it("refuses model and voice calls without a project, without consent, or under local-only", async () => {
    const heard: string[] = [];
    const app = createApp(openDb(":memory:"), {
      allowedOrigins: ["http://localhost:8080"],
      mediaStorageDir: mkdtempSync(join(tmpdir(), "kalantra-cloud-")),
      allowQueuedWithoutEngine: true,
      gateway: {
        languageModel: () => answering(),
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
      },
    });
    const reg = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Maya", email: "maya@studio.example", password: "a long and fine passphrase" }),
    });
    const { access_token } = (await reg.json()) as { access_token: string };
    const auth = { Authorization: `Bearer ${access_token}` };
    const pid = (
      (await (
        await app.request("/api/v1/projects", {
          method: "POST",
          headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Film" }),
        })
      ).json()) as { id: string }
    ).id;

    const model = async (project?: string) => {
      const res = await app.request("/v1/tantra/model", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json", ...(project ? { "X-Kalantra-Project-Id": project } : {}) },
        body: JSON.stringify(plan),
      });
      const events = (await res.text())
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => JSON.parse(l.slice(5)) as { type: string; message?: string });
      return events;
    };
    const voice = (project?: string) =>
      app.request("/v1/voice/transcribe", {
        method: "POST",
        headers: { ...auth, "Content-Type": "audio/webm", ...(project ? { "X-Kalantra-Project-Id": project } : {}) },
        body: new Uint8Array(4000).fill(7),
      });
    const governance = (settings: Record<string, unknown>) =>
      app.request(`/api/v1/projects/${pid}/governance`, {
        method: "PATCH",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      });

    // No project: nothing to check the call against.
    expect((await model())[0]?.message).toMatch(/^Link this editor project to Kalantra Studio/);
    expect((await voice()).status).toBe(403);
    // A project without consent.
    expect((await model(pid))[0]?.message).toBe("Cloud AI consent has not been granted for this project.");
    expect((await voice(pid)).status).toBe(403);
    expect(heard).toEqual([]);

    // Consent and budget: both go through.
    await governance({ cloud_consent_granted: true, local_only_ai: false, monthly_budget_usd: 5 });
    expect((await model(pid)).map((e) => e.type)).toEqual(["object", "done"]);
    expect((await voice(pid)).status).toBe(200);
    expect(heard).toEqual(["sent"]);

    // Local-only AI stops both again.
    await governance({ cloud_consent_granted: true, local_only_ai: true, monthly_budget_usd: 5 });
    expect((await model(pid))[0]?.message).toBe("Cloud AI model calls are blocked by local-only AI policy.");
    const blocked = await voice(pid);
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { message: string }).message).toBe("Cloud voice is blocked by local-only AI policy.");
    expect(heard).toEqual(["sent"]);
  });
});
