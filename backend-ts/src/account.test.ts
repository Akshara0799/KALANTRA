import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { openDb } from "./db.js";

type Json = Record<string, unknown>;

function backend() {
  const db = openDb(":memory:");
  const mediaDir = mkdtempSync(join(tmpdir(), "kalantra-account-"));
  const app = createApp(db, { allowedOrigins: ["http://localhost:8080"], mediaStorageDir: mediaDir, allowQueuedWithoutEngine: true });
  const account = async (email: string) => {
    const res = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: email.split("@")[0], email, password: "a long and fine passphrase" }),
    });
    const { access_token, user } = (await res.json()) as { access_token: string; user: { id: string } };
    return { id: user.id, token: access_token, h: { "Content-Type": "application/json", Authorization: `Bearer ${access_token}` } };
  };
  const call = async (h: Record<string, string>, method: string, path: string, payload?: Json) => {
    const res = await app.request(path, { method, headers: h, ...(payload ? { body: JSON.stringify(payload) } : {}) });
    const text = await res.text();
    return { status: res.status, json: (text ? JSON.parse(text) : {}) as Json };
  };
  const upload = async (token: string, pid: string) => {
    const form = new FormData();
    form.append("file", new File(["frames"], "clip.mov", { type: "video/quicktime" }));
    const res = await app.request(`/api/v1/projects/${pid}/media`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
    expect(res.status).toBe(201);
  };
  return { db, app, mediaDir, account, call, upload };
}

describe("deleting an account", () => {
  it("asks for the password, and waits while the account is an organisation's only owner", async () => {
    const { account, call } = backend();
    const maya = await account("maya@studio.example");
    const lee = await account("lee@studio.example");
    expect((await call(maya.h, "DELETE", "/api/v1/auth/me")).status).toBe(400);
    expect((await call(maya.h, "DELETE", "/api/v1/auth/me", { password: "not the password" })).status).toBe(403);

    const org = (await call(maya.h, "POST", "/api/v1/orgs", { name: "Studio" })).json.id as string;
    const refused = await call(maya.h, "DELETE", "/api/v1/auth/me", { password: "a long and fine passphrase" });
    expect(refused.status).toBe(409);
    expect((refused.json.error as Json).message).toBe("Make someone else an owner of Studio first");

    await call(maya.h, "POST", `/api/v1/orgs/${org}/members`, { email: "lee@studio.example", role: "owner" });
    expect((await call(maya.h, "DELETE", "/api/v1/auth/me", { password: "a long and fine passphrase" })).status).toBe(200);
    expect((await call(maya.h, "GET", "/api/v1/auth/me")).status).toBe(401);
    expect(((await call(lee.h, "GET", `/api/v1/orgs/${org}/members`)).json.members as Json[]).map((m) => m.email)).toEqual([
      "lee@studio.example",
    ]);
  });

  it("removes its projects with their files, takes it off others' projects, and leaves no id behind", async () => {
    const { db, mediaDir, account, call, upload } = backend();
    const maya = await account("maya@studio.example");
    const lee = await account("lee@studio.example");
    const mine = (await call(maya.h, "POST", "/api/v1/projects", { name: "Mine" })).json.id as string;
    const theirs = (await call(lee.h, "POST", "/api/v1/projects", { name: "Theirs" })).json.id as string;
    await upload(maya.token, mine);
    await upload(lee.token, theirs);
    await call(lee.h, "POST", `/api/v1/projects/${theirs}/collaborators`, { name: "Maya", email: "maya@studio.example", role: "editor" });
    db.prepare("INSERT INTO tantra_model_calls (id, project_id, user_id, route, provider, model, created_at) VALUES ('c1', ?, ?, 'plan', 'openai', 'm', ?)").run(
      theirs,
      maya.id,
      new Date().toISOString(),
    );
    expect(existsSync(join(mediaDir, mine))).toBe(true);

    const gone = await call(maya.h, "DELETE", "/api/v1/auth/me", { password: "a long and fine passphrase" });
    expect(gone.json).toEqual({ ok: true, deleted: true, projects_deleted: 1 });
    expect(existsSync(join(mediaDir, mine))).toBe(false);
    expect(readdirSync(join(mediaDir, theirs))).toHaveLength(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM projects WHERE id = ?").get(mine)).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM media_assets WHERE project_id = ?").get(mine)).toEqual({ n: 0 });
    expect(((await call(lee.h, "GET", `/api/v1/projects/${theirs}/collaborators`)).json as unknown as Json[]).length).toBe(0);
    // The cost stays on the project's books, without the person.
    expect(db.prepare("SELECT user_id, project_id FROM tantra_model_calls WHERE id = 'c1'").get()).toEqual({ user_id: null, project_id: theirs });
    expect(db.prepare("SELECT action FROM audit_logs WHERE action = 'account.delete'").get()).toEqual({ action: "account.delete" });
  });

  it("removes a deleted project's files", async () => {
    const { mediaDir, account, call, upload } = backend();
    const maya = await account("maya@studio.example");
    const pid = (await call(maya.h, "POST", "/api/v1/projects", { name: "Short" })).json.id as string;
    await upload(maya.token, pid);
    expect((await call(maya.h, "DELETE", `/api/v1/projects/${pid}`)).status).toBe(204);
    expect(existsSync(join(mediaDir, pid))).toBe(false);
  });
});

describe("downloading my data", () => {
  it("gives everything kept about the account, without secrets", async () => {
    const { account, call, upload } = backend();
    const maya = await account("maya@studio.example");
    const pid = (await call(maya.h, "POST", "/api/v1/projects", { name: "Mine" })).json.id as string;
    await upload(maya.token, pid);
    await call(maya.h, "POST", "/api/v1/orgs", { name: "Studio" });
    const res = await call(maya.h, "GET", "/api/v1/auth/me/export");
    expect(res.status).toBe(200);
    const data = res.json;
    expect((data.profile as Json).email).toBe("maya@studio.example");
    expect((data.projects as Json[]).map((p) => p.name)).toEqual(["Mine"]);
    expect((data.media as Json[]).map((m) => m.filename)).toEqual(["clip.mov"]);
    expect((data.organizations as Json[]).map((o) => o.role)).toEqual(["owner"]);
    expect((data.sessions as Json[]).length).toBe(1);
    const text = JSON.stringify(data);
    expect(text).not.toContain("password_hash");
    expect(text).not.toContain("token_hash");
    expect(text).not.toContain(maya.token);
  });
});
