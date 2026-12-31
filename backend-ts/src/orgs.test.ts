import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { appendAuditLog, openDb, verifyAuditChain } from "./db.js";

type Json = Record<string, unknown>;
type App = ReturnType<typeof createApp>;

function backend() {
  const db = openDb(":memory:");
  const app = createApp(db, {
    allowedOrigins: ["http://localhost:8080"],
    mediaStorageDir: mkdtempSync(join(tmpdir(), "kalantra-orgs-")),
    allowQueuedWithoutEngine: true,
  });
  return { db, app };
}

/** A new account's headers. */
async function account(app: App, email: string): Promise<Record<string, string>> {
  const res = await app.request("/api/v1/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: email.split("@")[0], email, password: "a-long-passphrase" }),
  });
  expect(res.status).toBe(201);
  const { access_token } = (await res.json()) as { access_token: string };
  return { "Content-Type": "application/json", Authorization: `Bearer ${access_token}` };
}

async function call(app: App, headers: Record<string, string>, method: string, path: string, payload?: Json) {
  const res = await app.request(path, { method, headers, ...(payload ? { body: JSON.stringify(payload) } : {}) });
  return { status: res.status, json: (await res.json()) as Json };
}

const sso = (orgId: string, domain = "studio.example") => ({
  org_id: orgId,
  domain,
  protocol: "oidc",
  issuer_url: "https://idp.studio.example",
  sso_url: "https://idp.studio.example/authorize",
});

describe("organisations", () => {
  it("keeps an organisation's audit log and SSO to its owners and admins", async () => {
    const { app } = backend();
    const owner = await account(app, "owner@studio.example");
    const stranger = await account(app, "stranger@elsewhere.example");
    const org = (await call(app, owner, "POST", "/api/v1/orgs", { name: "Studio" })).json.id as string;
    const config = await call(app, owner, "POST", "/api/v1/enterprise/sso", sso(org));
    expect(config.status).toBe(201);
    const configId = config.json.id as string;

    // Another account: nothing of the organisation's, and nothing it can change.
    expect((await call(app, stranger, "GET", `/api/v1/enterprise/audit?org=${org}`)).status).toBe(403);
    expect((await call(app, stranger, "GET", `/api/v1/enterprise/audit/verify?org=${org}`)).status).toBe(403);
    expect(
      (await call(app, stranger, "POST", "/api/v1/enterprise/audit", { org_id: org, action: "x", resource: "y" })).status,
    ).toBe(403);
    expect((await call(app, stranger, "GET", `/api/v1/enterprise/sso?org=${org}`)).status).toBe(403);
    expect((await call(app, stranger, "POST", "/api/v1/enterprise/sso", sso(org))).status).toBe(403);
    expect((await call(app, stranger, "DELETE", `/api/v1/enterprise/sso/${configId}`)).status).toBe(404);
    expect((await call(app, stranger, "GET", `/api/v1/orgs/${org}/members`)).status).toBe(403);
    // Its own organisation cannot take the domain.
    const theirs = (await call(app, stranger, "POST", "/api/v1/orgs", { name: "Elsewhere" })).json.id as string;
    expect((await call(app, stranger, "POST", "/api/v1/enterprise/sso", sso(theirs))).status).toBe(409);

    // Without an organisation, an account reads only its own activity.
    const mine = (await call(app, stranger, "GET", "/api/v1/enterprise/audit")).json.entries as Json[];
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((e) => e.org_id !== org)).toBe(true);

    // The owner reads the organisation's log, and entries written by a client say so.
    const written = await call(app, owner, "POST", "/api/v1/enterprise/audit", {
      org_id: org,
      action: "export.delivered",
      resource: "sequence:1",
    });
    expect(written.status).toBe(201);
    expect(written.json.action).toBe("client.export.delivered");
    const log = (await call(app, owner, "GET", `/api/v1/enterprise/audit?org=${org}`)).json.entries as Json[];
    expect(log.map((e) => e.action)).toEqual(["client.export.delivered", "sso.configure", "org.create"]);
    expect(log.every((e) => e.org_id === org)).toBe(true);

    expect((await call(app, owner, "DELETE", `/api/v1/enterprise/sso/${configId}`)).status).toBe(200);
  });

  it("lets admins manage members, keeps the owner role to owners, and always keeps one owner", async () => {
    const { app } = backend();
    const owner = await account(app, "owner@studio.example");
    const admin = await account(app, "admin@studio.example");
    const member = await account(app, "member@studio.example");
    await account(app, "late@studio.example");
    const org = (await call(app, owner, "POST", "/api/v1/orgs", { name: "Studio" })).json.id as string;
    const ids = Object.fromEntries(
      (
        await Promise.all(
          ["admin", "member"].map(async (who) => [
            who,
            (await call(app, owner, "POST", `/api/v1/orgs/${org}/members`, { email: `${who}@studio.example`, role: who })).json
              .user_id,
          ]),
        )
      ).map(([k, v]) => [k as string, v as string]),
    );
    const ownerId = ((await call(app, owner, "GET", "/api/v1/auth/me")).json.id as string) ?? "";

    // A member reads the member list but manages nothing, and reads no audit log or SSO.
    expect((await call(app, member, "GET", `/api/v1/orgs/${org}/members`)).status).toBe(200);
    expect((await call(app, member, "POST", `/api/v1/orgs/${org}/members`, { email: "late@studio.example" })).status).toBe(403);
    expect((await call(app, member, "GET", `/api/v1/enterprise/audit?org=${org}`)).status).toBe(403);
    expect((await call(app, member, "GET", `/api/v1/enterprise/sso?org=${org}`)).status).toBe(403);

    // An admin adds members and SSO, but neither grants the owner role nor removes the owner.
    expect((await call(app, admin, "POST", `/api/v1/orgs/${org}/members`, { email: "late@studio.example" })).status).toBe(201);
    expect((await call(app, admin, "POST", "/api/v1/enterprise/sso", sso(org))).status).toBe(201);
    expect(
      (await call(app, admin, "POST", `/api/v1/orgs/${org}/members`, { email: "member@studio.example", role: "owner" })).status,
    ).toBe(403);
    expect((await call(app, admin, "DELETE", `/api/v1/orgs/${org}/members/${ownerId}`)).status).toBe(403);

    // The only owner can neither leave nor step down; with a second owner, they can.
    expect((await call(app, owner, "DELETE", `/api/v1/orgs/${org}/members/${ownerId}`)).status).toBe(409);
    expect(
      (await call(app, owner, "POST", `/api/v1/orgs/${org}/members`, { email: "owner@studio.example", role: "admin" })).status,
    ).toBe(409);
    expect(
      (await call(app, owner, "POST", `/api/v1/orgs/${org}/members`, { email: "admin@studio.example", role: "owner" })).status,
    ).toBe(200);
    expect((await call(app, owner, "DELETE", `/api/v1/orgs/${org}/members/${ownerId}`)).status).toBe(200);

    // Anyone may leave.
    expect((await call(app, member, "DELETE", `/api/v1/orgs/${org}/members/${ids.member}`)).status).toBe(200);
    expect((await call(app, member, "GET", `/api/v1/orgs/${org}/members`)).status).toBe(403);
    expect(((await call(app, admin, "GET", "/api/v1/orgs")).json.orgs as Json[]).map((o) => o.role)).toEqual(["owner"]);
  });

  it("still verifies entries written before organisations, beside new ones", () => {
    const { db } = backend();
    appendAuditLog(db, null, "legacy.action", "thing:1");
    appendAuditLog(db, null, "org.thing", "thing:2", {}, "org-1");
    appendAuditLog(db, null, "legacy.again", "thing:3");
    expect(verifyAuditChain(db)).toEqual({ valid: true, count: 3 });
    expect(verifyAuditChain(db, "org-1")).toEqual({ valid: true, count: 1 });
    // The organisation is part of an entry's hash: moving an entry to another organisation breaks the chain.
    db.prepare("UPDATE audit_logs SET org_id = 'org-2' WHERE action = 'org.thing'").run();
    expect(verifyAuditChain(db).valid).toBe(false);
  });
});
