import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp, type AppOptions } from "./app.js";
import { openDb } from "./db.js";

const media = () => mkdtempSync(join(tmpdir(), "kalantra-sec-"));
const jsonHeaders = { "Content-Type": "application/json" };

async function register(app: ReturnType<typeof createApp>, email: string, headers: Record<string, string> = {}) {
  return app.request("/api/v1/auth/register", {
    method: "POST",
    headers: { ...jsonHeaders, ...headers },
    body: JSON.stringify({ name: email.split("@")[0], email, password: "correct-horse-battery" }),
  });
}

const login = (app: ReturnType<typeof createApp>, email: string, password: string, headers: Record<string, string> = {}) =>
  app.request("/api/v1/auth/login", { method: "POST", headers: { ...jsonHeaders, ...headers }, body: JSON.stringify({ email, password }) });

describe("web hardening", () => {
  it("sends security headers and no-store on every answer", async () => {
    const app = createApp(openDb(":memory:"), { mediaStorageDir: media() });
    for (const path of ["/health", "/api/v1/projects"]) {
      const res = await app.request(path);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("strict-transport-security")).toContain("max-age=");
      expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("refuses JSON bodies over the limit before reading them", async () => {
    const app = createApp(openDb(":memory:"), { mediaStorageDir: media(), maxJsonBytes: 1024 });
    const big = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ name: "x".repeat(2000), email: "big@sec.test", password: "correct-horse-battery" }),
    });
    expect(big.status).toBe(413);
    expect((await register(app, "small@sec.test")).status).toBe(201);
  });

  it("keeps sign-in limits in the database, so a restart does not reset them", async () => {
    const db = openDb(":memory:");
    const options: AppOptions = { mediaStorageDir: media(), loginRateLimitMax: 2, loginRateLimitWindowMs: 60_000 };
    const first = createApp(db, options);
    await register(first, "victim@sec.test");
    expect((await login(first, "victim@sec.test", "wrong-password-1")).status).toBe(401);
    expect((await login(first, "victim@sec.test", "wrong-password-2")).status).toBe(401);
    expect((await login(first, "victim@sec.test", "wrong-password-3")).status).toBe(429);
    const restarted = createApp(db, options);
    expect((await login(restarted, "victim@sec.test", "correct-horse-battery")).status).toBe(429);
  });

  it("ignores X-Forwarded-For unless told to trust a proxy", async () => {
    const options: AppOptions = { mediaStorageDir: media(), loginRateLimitMax: 1, loginRateLimitWindowMs: 60_000 };
    const direct = createApp(openDb(":memory:"), options);
    await register(direct, "a@sec.test");
    expect((await login(direct, "a@sec.test", "nope-nope-1", { "X-Forwarded-For": "10.0.0.1" })).status).toBe(401);
    // A made-up address does not buy another try.
    expect((await login(direct, "a@sec.test", "nope-nope-2", { "X-Forwarded-For": "10.0.0.2" })).status).toBe(429);

    const proxied = createApp(openDb(":memory:"), { ...options, trustProxy: true });
    await register(proxied, "b@sec.test");
    expect((await login(proxied, "b@sec.test", "nope-nope-1", { "X-Forwarded-For": "10.0.0.1, 10.9.9.9" })).status).toBe(401);
    expect((await login(proxied, "b@sec.test", "nope-nope-2", { "X-Forwarded-For": "10.0.0.2" })).status).toBe(401);
    expect((await login(proxied, "b@sec.test", "nope-nope-3", { "X-Forwarded-For": "10.0.0.1" })).status).toBe(429);
  });

  it("limits sign-ups per address", async () => {
    const app = createApp(openDb(":memory:"), { mediaStorageDir: media(), registerRateLimitMax: 2 });
    expect((await register(app, "one@sec.test")).status).toBe(201);
    expect((await register(app, "two@sec.test")).status).toBe(201);
    expect((await register(app, "three@sec.test")).status).toBe(429);
  });

  it("limits signed-in requests per account", async () => {
    const app = createApp(openDb(":memory:"), { mediaStorageDir: media(), apiRateLimitPerMinute: 3 });
    const { access_token } = (await (await register(app, "busy@sec.test")).json()) as { access_token: string };
    const list = () => app.request("/api/v1/projects", { headers: { Authorization: `Bearer ${access_token}` } });
    for (let i = 0; i < 3; i += 1) expect((await list()).status).toBe(200);
    expect((await list()).status).toBe(429);
  });

  it("limits comments and approvals on one review link", async () => {
    const app = createApp(openDb(":memory:"), { mediaStorageDir: media(), reviewRateLimitMax: 2 });
    const { access_token } = (await (await register(app, "owner@sec.test")).json()) as { access_token: string };
    const auth = { ...jsonHeaders, Authorization: `Bearer ${access_token}` };
    const { id: pid } = (await (await app.request("/api/v1/projects", { method: "POST", headers: auth, body: JSON.stringify({ name: "Cut" }) })).json()) as {
      id: string;
    };
    const { token } = (await (await app.request(`/api/v1/projects/${pid}/review/links`, { method: "POST", headers: auth, body: "{}" })).json()) as {
      token: string;
    };
    const comment = () =>
      app.request(`/api/v1/review/${token}/comments`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ author_name: "Client", body: "Tighter here", time_ticks: 0 }),
      });
    expect((await comment()).status).toBe(201);
    expect((await comment()).status).toBe(201);
    expect((await comment()).status).toBe(429);
    const approve = await app.request(`/api/v1/review/${token}/approve`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ reviewer_name: "Client", status: "approved" }),
    });
    expect(approve.status).toBe(429);
  });
});
