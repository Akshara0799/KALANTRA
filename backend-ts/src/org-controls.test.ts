import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp, type AppOptions } from "./app.js";
import { openDb } from "./db.js";

type App = ReturnType<typeof createApp>;
const auth = (token: string) => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });

async function setup(extra: Partial<AppOptions> = {}) {
  const db = openDb(":memory:");
  const posted: Array<Record<string, unknown>> = [];
  const app = createApp(db, {
    mediaStorageDir: mkdtempSync(join(tmpdir(), "kalantra-org-")),
    allowQueuedWithoutEngine: true,
    alertWebhook: (a) => posted.push(a),
    ...extra,
  });
  const register = async (name: string) => {
    const res = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email: `${name.toLowerCase()}@org.test`, password: "correct-horse-battery" }),
    });
    return ((await res.json()) as { access_token: string }).access_token;
  };
  return { db, app, posted, register };
}

const post = (app: App, path: string, token: string, body: unknown, method = "POST") =>
  app.request(path, { method, headers: auth(token), body: JSON.stringify(body) });

async function project(app: App, token: string, name: string, budget: number) {
  const { id } = (await (await post(app, "/api/v1/projects", token, { name })).json()) as { id: string };
  await post(app, `/api/v1/projects/${id}/governance`, token, { cloud_consent_granted: true, monthly_budget_usd: budget }, "PATCH");
  return id;
}

const job = (app: App, token: string, projectId: string, key: string) =>
  post(app, "/v1/jobs", token, { projectId, idempotencyKey: key, kind: "image.generate", params: { prompt: "a quiet harbour", count: 1 } });

describe("organisation controls", () => {
  it("caps an organisation's AI spend over all its projects and alerts at 80%", async () => {
    const { app, posted, register } = await setup();
    const boss = await register("Boss");
    const maker = await register("Maker");
    const { id: orgId } = (await (await post(app, "/api/v1/orgs", boss, { name: "Harbour Films" })).json()) as { id: string };
    expect((await post(app, `/api/v1/orgs/${orgId}/members`, boss, { email: "maker@org.test", role: "member" })).status).toBeLessThan(300);

    // Each project has plenty of budget of its own; the organisation's cap is what binds.
    const first = await project(app, boss, "Promo", 10);
    const second = await project(app, maker, "Trailer", 10);
    expect((await post(app, `/api/v1/projects/${first}/org`, boss, { org_id: orgId }, "PUT")).status).toBe(200);
    expect((await post(app, `/api/v1/projects/${second}/org`, maker, { org_id: orgId }, "PUT")).status).toBe(200);
    // Only the project's owner moves it, and only into an organisation they belong to.
    expect((await post(app, `/api/v1/projects/${second}/org`, boss, { org_id: null }, "PUT")).status).toBe(404);

    // Only owners set the cap; admins and members do not.
    expect((await post(app, `/api/v1/orgs/${orgId}/cap`, maker, { monthly_cap_usd: 100 }, "PATCH")).status).toBe(403);
    expect((await post(app, `/api/v1/orgs/${orgId}/cap`, boss, { monthly_cap_usd: 0.05 }, "PATCH")).status).toBe(200);

    expect((await job(app, boss, first, "org-job-0001")).status).toBe(200); // $0.04 of $0.05
    const refused = await job(app, maker, second, "org-job-0002"); // would make $0.08
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(((await refused.json()) as { error: { code: string; message: string } }).error).toMatchObject({
      code: "BUDGET_EXCEEDED",
      message: expect.stringContaining("Harbour Films"),
    });

    const spend = (await (await app.request(`/api/v1/orgs/${orgId}/spend`, { headers: auth(boss) })).json()) as {
      spent_usd: number;
      projects: Array<{ id: string; spent_usd: number }>;
    };
    expect(spend.spent_usd).toBeCloseTo(0.04);
    expect(spend.projects.map((p) => p.id).sort()).toEqual([first, second].sort());
    expect((await app.request(`/api/v1/orgs/${orgId}/spend`, { headers: auth(maker) })).status).toBe(403);

    // 80% of the cap: one alert for the organisation's owners and admins, also posted to the webhook.
    const bossAlerts = (await (await app.request("/api/v1/alerts", { headers: auth(boss) })).json()) as {
      alerts: Array<{ id: string; kind: string; message: string }>;
    };
    const orgAlert = bossAlerts.alerts.find((a) => a.kind === "spend.org");
    expect(orgAlert?.message).toContain("80%");
    expect(posted.some((a) => a.kind === "spend.org")).toBe(true);
    const makerAlerts = (await (await app.request("/api/v1/alerts", { headers: auth(maker) })).json()) as { alerts: Array<{ kind: string }> };
    expect(makerAlerts.alerts.some((a) => a.kind === "spend.org")).toBe(false);
    expect((await post(app, `/api/v1/alerts/${orgAlert!.id}/ack`, maker, {})).status).toBe(404);
    expect((await post(app, `/api/v1/alerts/${orgAlert!.id}/ack`, boss, {})).status).toBe(200);
    const after = (await (await app.request("/api/v1/alerts", { headers: auth(boss) })).json()) as { alerts: Array<{ kind: string }> };
    expect(after.alerts.some((a) => a.kind === "spend.org")).toBe(false);
  });

  it("alerts a project's owner at 80% of its budget, once", async () => {
    const { app, register } = await setup();
    const owner = await register("Owner");
    const pid = await project(app, owner, "Short", 0.05);
    expect((await job(app, owner, pid, "budget-job-0001")).status).toBe(200);
    expect((await job(app, owner, pid, "budget-job-0001")).status).toBe(200); // same key: no new spend
    const { alerts } = (await (await app.request("/api/v1/alerts", { headers: auth(owner) })).json()) as {
      alerts: Array<{ kind: string; message: string }>;
    };
    expect(alerts.filter((a) => a.kind === "spend.project")).toHaveLength(1);
    expect(alerts[0]!.message).toContain("“Short” has used 80%");
  });

  it("gives each organisation its own SCIM tokens and directory, and offboards members", async () => {
    const { app, register } = await setup();
    const admin = await register("Admin");
    const other = await register("Other");
    const leaver = await register("Leaver");
    const { id: orgA } = (await (await post(app, "/api/v1/orgs", admin, { name: "A Films" })).json()) as { id: string };
    const { id: orgB } = (await (await post(app, "/api/v1/orgs", other, { name: "B Films" })).json()) as { id: string };
    await post(app, `/api/v1/orgs/${orgA}/members`, admin, { email: "leaver@org.test", role: "member" });

    expect((await post(app, `/api/v1/orgs/${orgA}/scim-tokens`, leaver, { label: "Okta" })).status).toBe(403);
    const made = await post(app, `/api/v1/orgs/${orgA}/scim-tokens`, admin, { label: "Okta" });
    expect(made.status).toBe(201);
    const { id: tokenId, token: tokenA } = (await made.json()) as { id: string; token: string };
    const { token: tokenB } = (await (await post(app, `/api/v1/orgs/${orgB}/scim-tokens`, other, {})).json()) as { token: string };
    const listed = await (await app.request(`/api/v1/orgs/${orgA}/scim-tokens`, { headers: auth(admin) })).text();
    expect(listed).not.toContain(tokenA);
    expect(listed).not.toContain("token_hash");

    const scim = (token: string, path: string, init: RequestInit = {}) =>
      app.request(`/scim/v2${path}`, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` } });
    const created = await scim(tokenA, "/Users", {
      method: "POST",
      body: JSON.stringify({ userName: "leaver", displayName: "Leaver", emails: [{ value: "leaver@org.test", primary: true }] }),
    });
    expect(created.status).toBe(201);
    const { id: scimId } = (await created.json()) as { id: string };

    // B's token sees none of A's directory.
    expect(((await (await scim(tokenB, "/Users")).json()) as { totalResults: number }).totalResults).toBe(0);
    expect((await scim(tokenB, `/Users/${scimId}`, { method: "PATCH", body: JSON.stringify({ active: false }) })).status).toBe(404);
    expect(((await (await scim(tokenA, "/Users")).json()) as { totalResults: number }).totalResults).toBe(1);

    // Deactivating the entry takes the person out of organisation A.
    expect((await scim(tokenA, `/Users/${scimId}`, { method: "PATCH", body: JSON.stringify({ active: false }) })).status).toBe(200);
    const members = (await (await app.request(`/api/v1/orgs/${orgA}/members`, { headers: auth(admin) })).json()) as {
      members: Array<{ email: string }>;
    };
    expect(members.members.map((m) => m.email)).not.toContain("leaver@org.test");

    // A revoked token stops working.
    expect((await app.request(`/api/v1/orgs/${orgA}/scim-tokens/${tokenId}`, { method: "DELETE", headers: auth(admin) })).status).toBe(200);
    expect((await scim(tokenA, "/Users")).status).toBe(401);
  });

  it("alerts an account owner when sign-in attempts pile up", async () => {
    const { app, register } = await setup({ loginRateLimitMax: 1 });
    const token = await register("Target");
    const attempt = () =>
      app.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "target@org.test", password: "not-the-password" }),
      });
    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(429);
    expect((await attempt()).status).toBe(429);
    const { alerts } = (await (await app.request("/api/v1/alerts", { headers: auth(token) })).json()) as { alerts: Array<{ kind: string }> };
    expect(alerts.filter((a) => a.kind === "signin.failures")).toHaveLength(1);
  });

  it("answers an unexpected error with a bare 500 and raises one alert", async () => {
    const { app, posted } = await setup();
    app.get("/test-boom", () => {
      throw new Error("boom with a secret Bearer " + "f".repeat(40));
    });
    const boom = await app.request("/test-boom");
    expect(boom.status).toBe(500);
    expect(await boom.text()).not.toContain("boom");
    await app.request("/test-boom");
    expect(posted.filter((a) => a.kind === "server.error")).toHaveLength(1);
  });
});
