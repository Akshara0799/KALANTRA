import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { MAX_REVISION_BYTES } from "./collab.js";
import { openDb } from "./db.js";

const json = (token: string) => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });

async function setup() {
  const app = createApp(openDb(":memory:"), { mediaStorageDir: mkdtempSync(join(tmpdir(), "kalantra-collab-")) });
  const register = async (name: string, email: string) => {
    const res = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, password: "correct-horse-battery" }),
    });
    return ((await res.json()) as { access_token: string }).access_token;
  };
  const owner = await register("Owner", "owner@collab.test");
  const res = await app.request("/api/v1/projects", { method: "POST", headers: json(owner), body: JSON.stringify({ name: "Shared Film" }) });
  const pid = ((await res.json()) as { id: string }).id;
  const invite = async (email: string, role: "editor" | "reviewer") => {
    const r = await app.request(`/api/v1/projects/${pid}/collaborators`, {
      method: "POST",
      headers: json(owner),
      body: JSON.stringify({ name: email.split("@")[0], email, role }),
    });
    expect(r.status).toBe(201);
    return (await r.json()) as { id: string; invite_code: string; joined: boolean };
  };
  const accept = (token: string, code: string) =>
    app.request("/api/v1/invites/accept", { method: "POST", headers: json(token), body: JSON.stringify({ code }) });
  return { app, owner, pid, register, invite, accept };
}

describe("collaboration", () => {
  it("gives access only to the account that accepts the invite", async () => {
    const { app, pid, register, invite, accept } = await setup();
    const inv = await invite("ed@collab.test", "editor");
    expect(inv.joined).toBe(false);

    // Signing up with the invited address is not enough.
    const ed = await register("Ed", "ed@collab.test");
    expect((await app.request(`/api/v1/projects/${pid}/locks`, { headers: json(ed) })).status).toBe(403);

    // Someone else with the code gets in instead: the code is what counts, and it works once.
    const other = await register("Other", "other@collab.test");
    expect((await accept(other, inv.invite_code)).status).toBe(200);
    expect((await accept(ed, inv.invite_code)).status).toBe(404);
    expect((await app.request(`/api/v1/projects/${pid}/locks`, { headers: json(other) })).status).toBe(200);
    expect((await app.request(`/api/v1/projects/${pid}/locks`, { headers: json(ed) })).status).toBe(403);
  });

  it("never shows invite codes or their hashes in the member list", async () => {
    const { app, owner, pid, invite } = await setup();
    const inv = await invite("rev@collab.test", "reviewer");
    const text = await (await app.request(`/api/v1/projects/${pid}/collaborators`, { headers: json(owner) })).text();
    expect(text).not.toContain(inv.invite_code);
    expect(text).not.toContain("invite_hash");
    expect(JSON.parse(text)[0]).toMatchObject({ email: "rev@collab.test", role: "reviewer", joined: false });
  });

  it("lets editors save revision files that members download, and keeps reviewers read-only", async () => {
    const { app, owner, pid, register, invite, accept } = await setup();
    const ed = await register("Ed", "ed@collab.test");
    const rev = await register("Rev", "rev@collab.test");
    await accept(ed, (await invite("ed@collab.test", "editor")).invite_code);
    await accept(rev, (await invite("rev@collab.test", "reviewer")).invite_code);
    // Members open the project itself (the app checks its saved link this way).
    const proj = await app.request(`/api/v1/projects/${pid}`, { headers: json(rev) });
    expect(proj.status).toBe(200);
    expect(await proj.json()).toMatchObject({ id: pid, role: "reviewer" });

    const file = new TextEncoder().encode(JSON.stringify({ kalantra: 1, name: "Shared Film" }));
    const saved = await app.request(`/api/v1/projects/${pid}/revisions/file?label=Picture%20lock&branch=main`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ed}`, "Content-Type": "application/octet-stream" },
      body: file,
    });
    expect(saved.status).toBe(201);
    const revision = (await saved.json()) as { id: string; has_file: boolean; author_name: string; size_bytes: number };
    expect(revision).toMatchObject({ has_file: true, author_name: "Ed", size_bytes: file.byteLength });

    const down = await app.request(`/api/v1/projects/${pid}/revisions/${revision.id}/file`, { headers: json(rev) });
    expect(down.status).toBe(200);
    expect(new Uint8Array(await down.arrayBuffer())).toEqual(file);

    // Reviewers read, but do not save, lock or spend.
    const refused = await app.request(`/api/v1/projects/${pid}/revisions/file?label=x`, {
      method: "POST",
      headers: { Authorization: `Bearer ${rev}` },
      body: file,
    });
    expect(refused.status).toBe(403);
    const lock = await app.request(`/api/v1/projects/${pid}/locks`, { method: "POST", headers: json(rev), body: JSON.stringify({ resource_key: "project" }) });
    expect(lock.status).toBe(403);
    const job = await app.request("/v1/jobs", {
      method: "POST",
      headers: json(rev),
      body: JSON.stringify({ projectId: pid, kind: "image.generate", idempotencyKey: "reviewer-job-1", params: { prompt: "x" } }),
    });
    expect(job.status).toBe(403);
    expect((await app.request(`/api/v1/projects/${pid}/revisions`, { headers: json(rev) })).status).toBe(200);

    // The shared list names the latest revision with a file.
    const shared = (await (await app.request("/api/v1/shared-projects", { headers: json(rev) })).json()) as Array<Record<string, unknown>>;
    expect(shared).toEqual([expect.objectContaining({ id: pid, role: "reviewer", owner_name: "Owner", latest_revision_id: revision.id })]);

    // The owner promotes the reviewer, who can then lock.
    const members = (await (await app.request(`/api/v1/projects/${pid}/collaborators`, { headers: json(owner) })).json()) as Array<{ id: string; email: string }>;
    const revMember = members.find((m) => m.email === "rev@collab.test")!;
    const promoted = await app.request(`/api/v1/projects/${pid}/collaborators/${revMember.id}`, {
      method: "PATCH",
      headers: json(owner),
      body: JSON.stringify({ role: "editor" }),
    });
    expect(promoted.status).toBe(200);
    const lock2 = await app.request(`/api/v1/projects/${pid}/locks`, { method: "POST", headers: json(rev), body: JSON.stringify({ resource_key: "project" }) });
    expect(lock2.status).toBe(200);
  });

  it("keeps managing members to the owner, and lets a member leave", async () => {
    const { app, owner, pid, register, invite, accept } = await setup();
    const ed = await register("Ed", "ed@collab.test");
    const inv = await invite("ed@collab.test", "editor");
    expect((await accept(owner, (await invite("self@collab.test", "editor")).invite_code)).status).toBe(409);
    await accept(ed, inv.invite_code);

    const byEditor = await app.request(`/api/v1/projects/${pid}/collaborators`, {
      method: "POST",
      headers: json(ed),
      body: JSON.stringify({ name: "X", email: "x@collab.test", role: "editor" }),
    });
    expect(byEditor.status).toBe(403);

    // A held lock goes when its holder leaves.
    await app.request(`/api/v1/projects/${pid}/locks`, { method: "POST", headers: json(ed), body: JSON.stringify({ resource_key: "project" }) });
    expect((await app.request(`/api/v1/projects/${pid}/collaborators/${inv.id}`, { method: "DELETE", headers: json(ed) })).status).toBe(204);
    expect((await app.request(`/api/v1/projects/${pid}/locks`, { headers: json(ed) })).status).toBe(403);
    const locks = (await (await app.request(`/api/v1/projects/${pid}/locks`, { headers: json(owner) })).json()) as unknown[];
    expect(locks).toEqual([]);
  });

  it("refuses an oversized revision before reading it", async () => {
    const { app, owner, pid } = await setup();
    const res = await app.request(`/api/v1/projects/${pid}/revisions/file?label=big`, {
      method: "POST",
      headers: { Authorization: `Bearer ${owner}`, "Content-Length": String(MAX_REVISION_BYTES + 1) },
      body: "x",
    });
    expect(res.status).toBe(413);
  });
});
