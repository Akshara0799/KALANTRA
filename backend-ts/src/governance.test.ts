import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { openDb } from "./db.js";

const json = (token: string) => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });

describe("project AI policy (governance)", () => {
  it("is read by every member, changed only by the owner, and each change is audited", async () => {
    const db = openDb(":memory:");
    const app = createApp(db, { mediaStorageDir: mkdtempSync(join(tmpdir(), "kalantra-gov-")) });
    const register = async (name: string, email: string) => {
      const res = await app.request("/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password: "correct-horse-battery" }),
      });
      return ((await res.json()) as { access_token: string }).access_token;
    };
    const owner = await register("Owner", "owner@gov.test");
    const ed = await register("Ed", "ed@gov.test");
    const stranger = await register("Stranger", "stranger@gov.test");
    const pid = ((await (await app.request("/api/v1/projects", { method: "POST", headers: json(owner), body: JSON.stringify({ name: "Policy Film" }) })).json()) as { id: string }).id;
    const inv = await app.request(`/api/v1/projects/${pid}/collaborators`, {
      method: "POST",
      headers: json(owner),
      body: JSON.stringify({ name: "Ed", email: "ed@gov.test", role: "editor" }),
    });
    const code = ((await inv.json()) as { invite_code: string }).invite_code;
    expect((await app.request("/api/v1/invites/accept", { method: "POST", headers: json(ed), body: JSON.stringify({ code }) })).status).toBe(200);
    const url = `/api/v1/projects/${pid}/governance`;

    const read = await app.request(url, { headers: json(ed) });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ role: "editor", cloud_consent_granted: false, monthly_spent_usd: 0 });
    expect((await app.request(url, { headers: json(stranger) })).status).toBe(404);

    const change = { cloud_consent_granted: true, monthly_budget_usd: 25 };
    expect((await app.request(url, { method: "PATCH", headers: json(ed), body: JSON.stringify(change) })).status).toBe(403);
    expect((await app.request(url, { method: "PATCH", headers: json(stranger), body: JSON.stringify(change) })).status).toBe(404);
    const done = await app.request(url, { method: "PATCH", headers: json(owner), body: JSON.stringify(change) });
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ role: "owner", cloud_consent_granted: true, monthly_budget_usd: 25, local_only_ai: false });

    expect(await (await app.request(url, { headers: json(ed) })).json()).toMatchObject({ cloud_consent_granted: true, monthly_budget_usd: 25 });
    const audit = db.prepare("SELECT action, resource, details_json FROM audit_logs WHERE action = 'project.governance.update'").all() as Array<{ resource: string; details_json: string }>;
    expect(audit).toHaveLength(1);
    expect(audit[0]!.resource).toBe(`project:${pid}`);
    expect(JSON.parse(audit[0]!.details_json)).toEqual(change);
  });
});
