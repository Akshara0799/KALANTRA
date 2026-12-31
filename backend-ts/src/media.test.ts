import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { openDb } from "./db.js";

const json = (token: string) => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });
const raw = (token: string) => ({ "Content-Type": "application/octet-stream", Authorization: `Bearer ${token}` });

async function setup(maxMediaBytes?: number) {
  const dir = mkdtempSync(join(tmpdir(), "kalantra-media-"));
  const app = createApp(openDb(":memory:"), { mediaStorageDir: dir, maxMediaBytes });
  const register = async (name: string, email: string) => {
    const res = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, password: "correct-horse-battery" }),
    });
    return ((await res.json()) as { access_token: string }).access_token;
  };
  const owner = await register("Owner", "owner@media.test");
  const res = await app.request("/api/v1/projects", { method: "POST", headers: json(owner), body: JSON.stringify({ name: "Library Film" }) });
  const pid = ((await res.json()) as { id: string }).id;
  const member = async (name: string, role: "editor" | "reviewer") => {
    const email = `${name.toLowerCase()}@media.test`;
    const token = await register(name, email);
    const inv = await app.request(`/api/v1/projects/${pid}/collaborators`, {
      method: "POST",
      headers: json(owner),
      body: JSON.stringify({ name, email, role }),
    });
    const code = ((await inv.json()) as { invite_code: string }).invite_code;
    expect((await app.request("/api/v1/invites/accept", { method: "POST", headers: json(token), body: JSON.stringify({ code }) })).status).toBe(200);
    return token;
  };
  const send = (token: string, bytes: Uint8Array<ArrayBuffer>, query: string) =>
    app.request(`/api/v1/projects/${pid}/media/file?${query}`, { method: "POST", headers: raw(token), body: bytes });
  return { app, dir, owner, pid, register, member, send };
}

describe("media library", () => {
  it("stores a streamed file with its checksum; members list and download it, with ranges", async () => {
    const { app, owner, pid, member, send } = await setup();
    const bytes = new Uint8Array(4096).map((_, i) => i % 251);
    const up = await send(owner, bytes, "name=Take%201.mov&type=video%2Fquicktime&tags=interview,a-cam");
    expect(up.status).toBe(201);
    const asset = (await up.json()) as { id: string; sha256: string; size_bytes: number; tags: string[]; filename: string };
    expect(asset).toMatchObject({ filename: "Take 1.mov", size_bytes: 4096, tags: ["interview", "a-cam"] });
    expect(asset.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));

    const rev = await member("Rev", "reviewer");
    const list = (await (await app.request(`/api/v1/projects/${pid}/media`, { headers: json(rev) })).json()) as Array<{ id: string; sha256: string }>;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: asset.id, sha256: asset.sha256 });

    const whole = await app.request(`/api/v1/projects/${pid}/media/${asset.id}/download`, { headers: json(rev) });
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-disposition")).toContain('attachment; filename="Take 1.mov"');
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(bytes);

    const part = await app.request(`/api/v1/projects/${pid}/media/${asset.id}/download`, { headers: { ...json(rev), Range: "bytes=100-199" } });
    expect(part.status).toBe(206);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(bytes.slice(100, 200));

    // A resumed download names the file it had (If-Range): the right one gets the range, a
    // different one gets the whole file again.
    const etag = whole.headers.get("etag")!;
    expect(etag).toContain(asset.id);
    const resumed = await app.request(`/api/v1/projects/${pid}/media/${asset.id}/download`, { headers: { ...json(rev), Range: "bytes=4000-", "If-Range": etag } });
    expect(resumed.status).toBe(206);
    expect(new Uint8Array(await resumed.arrayBuffer())).toEqual(bytes.slice(4000));
    const changed = await app.request(`/api/v1/projects/${pid}/media/${asset.id}/download`, { headers: { ...json(rev), Range: "bytes=4000-", "If-Range": "\"other\"" } });
    expect(changed.status).toBe(200);
    expect((await changed.arrayBuffer()).byteLength).toBe(4096);
  });

  it("lets editors add and remove media, and keeps reviewers and strangers out", async () => {
    const { app, dir, pid, register, member, send } = await setup();
    const ed = await member("Ed", "editor");
    const rev = await member("Rev", "reviewer");
    const stranger = await register("Stranger", "stranger@media.test");

    expect((await send(rev, new Uint8Array([1, 2, 3]), "name=a.wav")).status).toBe(403);
    expect((await send(stranger, new Uint8Array([1, 2, 3]), "name=a.wav")).status).toBe(404);
    expect((await app.request(`/api/v1/projects/${pid}/media`, { headers: json(stranger) })).status).toBe(404);

    const up = await send(ed, new Uint8Array([1, 2, 3]), "name=..%2F..%2Fescape.wav");
    expect(up.status).toBe(201);
    const asset = (await up.json()) as { id: string; filename: string };
    expect(asset.filename).not.toContain("/");
    expect(readdirSync(join(dir, pid))).toHaveLength(1);

    expect((await app.request(`/api/v1/projects/${pid}/media/${asset.id}`, { method: "DELETE", headers: json(rev) })).status).toBe(403);
    expect((await app.request(`/api/v1/projects/${pid}/media/${asset.id}`, { method: "DELETE", headers: json(ed) })).status).toBe(200);
    expect(readdirSync(join(dir, pid))).toHaveLength(0);
    expect((await app.request(`/api/v1/projects/${pid}/media/${asset.id}/download`, { headers: json(ed) })).status).toBe(404);
  });

  it("refuses empty files, missing names and files over the limit, leaving nothing behind", async () => {
    const { owner, dir, pid, send } = await setup(1000);
    expect((await send(owner, new Uint8Array(0), "name=empty.mov")).status).toBe(400);
    expect((await send(owner, new Uint8Array([1]), "name=")).status).toBe(400);
    expect((await send(owner, new Uint8Array(1001), "name=big.mov")).status).toBe(413);
    expect(existsSync(join(dir, pid)) ? readdirSync(join(dir, pid)) : []).toHaveLength(0);
  });
});
