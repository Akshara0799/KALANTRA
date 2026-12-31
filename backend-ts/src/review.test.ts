import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { openDb } from "./db.js";
import { TICKS_PER_SECOND } from "./review-page.js";

type Json = Record<string, unknown>;

describe("review links for reviewers without an account", () => {
  it("serves the page, the latest review copy (with ranges), comments at a time, and stops when revoked", async () => {
    const app = createApp(openDb(":memory:"), {
      allowedOrigins: ["http://localhost:8080"],
      mediaStorageDir: mkdtempSync(join(tmpdir(), "kalantra-review-")),
      allowQueuedWithoutEngine: true,
    });
    const reg = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Editor", email: "editor@studio.example", password: "a long and fine passphrase" }),
    });
    const { access_token } = (await reg.json()) as { access_token: string };
    const auth = { Authorization: `Bearer ${access_token}` };
    const h = { ...auth, "Content-Type": "application/json" };
    const pid = ((await (await app.request("/api/v1/projects", { method: "POST", headers: h, body: JSON.stringify({ name: "Trailer" }) })).json()) as Json)
      .id as string;
    const link = (await (
      await app.request(`/api/v1/projects/${pid}/review/links`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ label: "Cut 2", allow_download: false, watermark: false, expires_hours: 24 }),
      })
    ).json()) as { id: string; token: string; share_path: string };
    expect(link.share_path).toBe(`/review/${link.token}`);

    // The page: static, with a policy that runs only its own script.
    const page = await app.request(link.share_path);
    expect(page.status).toBe(200);
    const csp = page.headers.get("content-security-policy") ?? "";
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(await page.text()).toContain(`<script nonce="${nonce}">`);
    expect(csp).toContain("default-src 'none'");

    // No review copy yet.
    expect(((await (await app.request(`/api/v1/review/${link.token}`)).json()) as Json).media).toBeNull();
    expect((await app.request(`/api/v1/review/${link.token}/media`)).status).toBe(404);

    // The editor uploads one and tags it for review; another upload is not shown.
    const upload = async (name: string, text: string) => {
      const form = new FormData();
      form.append("file", new File([text], name, { type: "video/mp4" }));
      const res = await app.request(`/api/v1/projects/${pid}/media`, { method: "POST", headers: auth, body: form });
      return ((await res.json()) as Json).id as string;
    };
    const copy = await upload("cut2.mp4", "0123456789");
    await upload("other.mp4", "not for review");
    await app.request(`/api/v1/projects/${pid}/media/${copy}/tags`, { method: "PATCH", headers: h, body: JSON.stringify({ tags: ["review"] }) });
    const view = (await (await app.request(`/api/v1/review/${link.token}`)).json()) as { media: Json };
    expect(view.media.filename).toBe("cut2.mp4");

    const whole = await app.request(`/api/v1/review/${link.token}/media`);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(whole.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(await whole.text()).toBe("0123456789");
    const part = await app.request(`/api/v1/review/${link.token}/media`, { headers: { Range: "bytes=2-5" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await part.text()).toBe("2345");
    expect((await app.request(`/api/v1/review/${link.token}/media`, { headers: { Range: "bytes=50-" } })).status).toBe(416);

    // A comment at 3.5 s, as the page sends it, and the editor sees it with its time.
    const posted = await app.request(`/api/v1/review/${link.token}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ author_name: "Producer", body: "<b>Hold</b> this shot", time_ticks: 3.5 * TICKS_PER_SECOND }),
    });
    expect(posted.status).toBe(201);
    const comments = (await (await app.request(`/api/v1/projects/${pid}/review/comments`, { headers: auth })).json()) as Json[];
    expect(comments.map((c) => [c.author_name, c.time_ticks, c.body])).toEqual([["Producer", 3.5 * TICKS_PER_SECOND, "<b>Hold</b> this shot"]]);

    // Revoked: the page loads, but nothing behind it answers.
    await app.request(`/api/v1/projects/${pid}/review/links/${link.id}/revoke`, { method: "POST", headers: auth });
    expect((await app.request(`/api/v1/review/${link.token}`)).status).toBe(401);
    expect((await app.request(`/api/v1/review/${link.token}/media`)).status).toBe(401);
  });
});
