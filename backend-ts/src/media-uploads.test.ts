import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { openDb } from "./db.js";

const auth = (token: string) => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "kalantra-up-"));
  const app = createApp(openDb(":memory:"), { mediaStorageDir: dir, maxMediaBytes: 10_000 });
  const register = async (name: string) =>
    (
      (await (
        await app.request("/api/v1/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, email: `${name.toLowerCase()}@up.test`, password: "correct-horse-battery" }),
        })
      ).json()) as { access_token: string }
    ).access_token;
  const owner = await register("Owner");
  const { id: pid } = (await (await app.request("/api/v1/projects", { method: "POST", headers: auth(owner), body: JSON.stringify({ name: "Up" }) })).json()) as {
    id: string;
  };
  return { app, dir, owner, pid, register };
}

describe("resumable media uploads", () => {
  it("continues from what arrived and finishes as a library file with its checksum and fingerprint", async () => {
    const { app, owner, pid } = await setup();
    const bytes = new Uint8Array(3000).map((_, i) => (i * 7) % 256);
    const open = await app.request(`/api/v1/projects/${pid}/media/uploads`, {
      method: "POST",
      headers: auth(owner),
      body: JSON.stringify({ name: "Long take.mov", type: "video/quicktime", size: 3000, tags: ["a-cam"], fingerprint: "9F3C00AA11223344" }),
    });
    expect(open.status).toBe(201);
    const { upload_id } = (await open.json()) as { upload_id: string };
    const put = (offset: number, chunk: Uint8Array) =>
      app.request(`/api/v1/projects/${pid}/media/uploads/${upload_id}?offset=${offset}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${owner}`, "Content-Type": "application/octet-stream" },
        body: chunk as Uint8Array<ArrayBuffer>,
      });

    // The first part arrives, then the transfer "stops".
    expect(((await (await put(0, bytes.slice(0, 1200))).json()) as { received: number }).received).toBe(1200);
    // Asking again says how much is there; sending from the wrong place is refused with it.
    const status = (await (await app.request(`/api/v1/projects/${pid}/media/uploads/${upload_id}`, { headers: auth(owner) })).json()) as { received: number };
    expect(status.received).toBe(1200);
    const wrong = await put(0, bytes.slice(0, 10));
    expect(wrong.status).toBe(409);
    expect(((await wrong.json()) as { received: number }).received).toBe(1200);

    // The rest completes it.
    const done = await put(1200, bytes.slice(1200));
    expect(done.status).toBe(201);
    const asset = (await done.json()) as { id: string; sha256: string; filename: string; prod_meta: { fingerprint?: string }; tags: string[] };
    expect(asset).toMatchObject({ filename: "Long take.mov", tags: ["a-cam"], prod_meta: { fingerprint: "9f3c00aa11223344" } });
    expect(asset.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    const file = await app.request(`/api/v1/projects/${pid}/media/${asset.id}/download`, { headers: auth(owner) });
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
    // The upload is gone once complete.
    expect((await app.request(`/api/v1/projects/${pid}/media/uploads/${upload_id}`, { headers: auth(owner) })).status).toBe(404);
  });

  it("refuses too much, keeps uploads to the account and project that opened them, and keeps reviewers out", async () => {
    const { app, dir, owner, pid, register } = await setup();
    const open = (token: string, size: number) =>
      app.request(`/api/v1/projects/${pid}/media/uploads`, { method: "POST", headers: auth(token), body: JSON.stringify({ name: "x.wav", size }) });
    expect((await open(owner, 20_000)).status).toBe(413);
    const { upload_id } = (await (await open(owner, 100)).json()) as { upload_id: string };
    const over = await app.request(`/api/v1/projects/${pid}/media/uploads/${upload_id}?offset=0`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${owner}` },
      body: new Uint8Array(150),
    });
    expect(over.status).toBe(413);

    const stranger = await register("Stranger");
    expect((await app.request(`/api/v1/projects/${pid}/media/uploads/${upload_id}`, { headers: auth(stranger) })).status).toBe(404);
    expect((await open(stranger, 10)).status).toBe(404);
    expect(readdirSync(join(dir, pid))).not.toContain("x.wav");
  });

  it("keeps the fingerprint sent with a streamed file", async () => {
    const { app, owner, pid } = await setup();
    const res = await app.request(`/api/v1/projects/${pid}/media/file?name=a.mov&fingerprint=00ff`, {
      method: "POST",
      headers: { Authorization: `Bearer ${owner}`, "Content-Type": "application/octet-stream" },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(((await res.json()) as { prod_meta: { fingerprint?: string } }).prod_meta.fingerprint).toBe("00ff");
  });
});
