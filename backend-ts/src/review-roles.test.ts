import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { openDb } from "./db.js";

const auth = (token: string) => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });

describe("review and QC for project members", () => {
  it("lets members comment and approve, editors share and resolve, and keeps strangers out", async () => {
    const app = createApp(openDb(":memory:"), { mediaStorageDir: mkdtempSync(join(tmpdir(), "kalantra-rr-")) });
    const register = async (name: string) =>
      (
        (await (
          await app.request("/api/v1/auth/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, email: `${name.toLowerCase()}@rr.test`, password: "correct-horse-battery" }),
          })
        ).json()) as { access_token: string }
      ).access_token;
    const owner = await register("Owner");
    const ed = await register("Ed");
    const rev = await register("Rev");
    const stranger = await register("Stranger");
    const call = (token: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST") =>
      app.request(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const { id: pid } = (await (await call(owner, "/api/v1/projects", { name: "Cut" })).json()) as { id: string };
    for (const [token, email, role] of [
      [ed, "ed@rr.test", "editor"],
      [rev, "rev@rr.test", "reviewer"],
    ] as const) {
      const inv = (await (await call(owner, `/api/v1/projects/${pid}/collaborators`, { name: role, email, role })).json()) as { invite_code: string };
      expect((await call(token, "/api/v1/invites/accept", { code: inv.invite_code })).status).toBe(200);
    }
    const base = `/api/v1/projects/${pid}`;

    // Reviewers comment, approve and read; they cannot share, resolve or write QC reports.
    const comment = await call(rev, `${base}/review/comments`, { author_name: "Rev", time_ticks: 0, body: "Hold this shot longer" });
    expect(comment.status).toBe(201);
    const { id: commentId } = (await comment.json()) as { id: string };
    expect((await call(rev, `${base}/review/approvals`, { reviewer_name: "Rev", status: "changes_requested" })).status).toBeLessThan(300);
    expect((await call(rev, `${base}/review/comments`)).status).toBe(200);
    expect((await call(rev, `${base}/review/links`)).status).toBe(200);
    expect((await call(rev, `${base}/review/links`, { label: "Client" })).status).toBe(403);
    expect((await call(rev, `${base}/review/comments/${commentId}/resolve`, {})).status).toBe(403);

    // Editors share the cut, revoke links and resolve comments.
    const link = await call(ed, `${base}/review/links`, { label: "Client", expires_hours: 24, allow_download: true });
    expect(link.status).toBe(201);
    const made = (await link.json()) as { id: string; expires_at: string; allow_download: boolean };
    expect(made.allow_download).toBe(true);
    expect(Date.parse(made.expires_at) - Date.now()).toBeLessThanOrEqual(24 * 3_600_000 + 5_000);
    expect((await call(ed, `${base}/review/comments/${commentId}/resolve`, {})).status).toBe(200);
    expect((await call(ed, `${base}/review/links/${made.id}/revoke`, {})).status).toBe(200);

    // Strangers see nothing.
    for (const path of ["/review/comments", "/review/approvals", "/review/links", "/qc"]) {
      expect((await call(stranger, `${base}${path}`)).status).toBe(404);
    }
  });
});
