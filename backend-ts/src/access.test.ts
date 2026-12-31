/**
 * Every route that takes an id answers another account with a refusal (401, 403 or 404), never
 * with the data or the change. One owner makes one of everything; a second account tries each.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { openDb } from "./db.js";

type Json = Record<string, unknown>;

describe("another account's data", () => {
  it("is refused on every route that takes an id", async () => {
    const db = openDb(":memory:");
    const app = createApp(db, {
      allowedOrigins: ["http://localhost:8080"],
      mediaStorageDir: mkdtempSync(join(tmpdir(), "kalantra-access-")),
      allowQueuedWithoutEngine: true,
    });
    const account = async (email: string) => {
      const res = await app.request("/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: email, email, password: "a-long-passphrase" }),
      });
      const { access_token, session_id } = (await res.json()) as { access_token: string; session_id: string };
      return { token: access_token, session: session_id, h: { "Content-Type": "application/json", Authorization: `Bearer ${access_token}` } };
    };
    const owner = await account("owner@example.com");
    const other = await account("other@example.com");
    const make = async (path: string, payload: Json, method = "POST") => {
      const res = await app.request(path, { method, headers: owner.h, body: JSON.stringify(payload) });
      expect(res.status, `${method} ${path}`).toBeLessThan(300);
      return (await res.json()) as Json;
    };

    // One of everything, owned by `owner`.
    const pid = (await make("/api/v1/projects", { name: "Private film" })).id as string;
    const form = new FormData();
    form.append("file", new File(["private"], "clip.txt", { type: "text/plain" }));
    const upload = await app.request(`/api/v1/projects/${pid}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${owner.token}` },
      body: form,
    });
    const aid = ((await upload.json()) as Json).id as string;
    const cid = (await make(`/api/v1/projects/${pid}/review/comments`, { author_name: "A", frame: 1, fps_num: 24, fps_den: 1, body: "x" }))
      .id as string;
    const link = await make(`/api/v1/projects/${pid}/review/links`, { label: "Cut", allow_download: false, watermark: true, expires_hours: 24 });
    const room = await make(`/api/v1/projects/${pid}/rooms`, { title: "Interview", max_guests: 2, record_resolution: "1080p", fps: 24 });
    const plugin = await make(`/api/v1/projects/${pid}/plugins`, { plugin_type: "vst3", name: "EQ", vendor: "V", version: "1", sandbox_mode: "out-of-process" });
    await make(`/api/v1/projects/${pid}/locks`, { resource_key: "sequence:main", ttl_seconds: 120 });
    await make(`/api/v1/projects/${pid}/governance`, { cloud_consent_granted: true, local_only_ai: false, monthly_budget_usd: 5 }, "PATCH");
    const job = await make("/v1/jobs", {
      projectId: pid,
      kind: "image.generate",
      params: { prompt: "a private frame", aspectRatio: "16:9", count: 1 },
      idempotencyKey: "access-1",
    });
    const jobId = (job.jobId ?? job.id) as string;
    expect(jobId).toBeTruthy();

    const attempts: Array<[string, string, Json?]> = [
      ["GET", `/api/v1/projects/${pid}`],
      ["GET", `/api/v1/projects/${pid}/collaborators`],
      ["POST", `/api/v1/projects/${pid}/collaborators`, { name: "Me", email: "other@example.com", role: "editor" }],
      ["GET", `/api/v1/projects/${pid}/events`],
      ["GET", `/api/v1/projects/${pid}/governance`],
      ["PATCH", `/api/v1/projects/${pid}/governance`, { monthly_budget_usd: 1000 }],
      ["GET", `/api/v1/projects/${pid}/locks`],
      ["POST", `/api/v1/projects/${pid}/locks`, { resource_key: "sequence:other", ttl_seconds: 60 }],
      ["DELETE", `/api/v1/projects/${pid}/locks/sequence%3Amain`],
      ["GET", `/api/v1/projects/${pid}/media`],
      ["GET", `/api/v1/projects/${pid}/media/search?q=clip`],
      ["GET", `/api/v1/projects/${pid}/media/${aid}/download`],
      ["PATCH", `/api/v1/projects/${pid}/media/${aid}/tags`, { tags: ["mine"] }],
      ["GET", `/api/v1/projects/${pid}/plugins`],
      ["POST", `/api/v1/projects/${pid}/plugins`, { plugin_type: "vst3", name: "Mine", vendor: "V", version: "1", sandbox_mode: "out-of-process" }],
      ["PATCH", `/api/v1/projects/${pid}/plugins/${String(plugin.id)}`, { enabled: false }],
      ["GET", `/api/v1/projects/${pid}/qc`],
      ["POST", `/api/v1/projects/${pid}/qc`, { sequence_name: "Main" }],
      ["GET", `/api/v1/projects/${pid}/review/approvals`],
      ["POST", `/api/v1/projects/${pid}/review/approvals`, { reviewer_name: "Me", status: "approved", note: "" }],
      ["GET", `/api/v1/projects/${pid}/review/comments`],
      ["POST", `/api/v1/projects/${pid}/review/comments`, { author_name: "Me", frame: 1, fps_num: 24, fps_den: 1, body: "y" }],
      ["POST", `/api/v1/projects/${pid}/review/comments/${cid}/resolve`],
      ["GET", `/api/v1/projects/${pid}/review/links`],
      ["POST", `/api/v1/projects/${pid}/review/links`, { label: "Mine", allow_download: true, watermark: false, expires_hours: 24 }],
      ["POST", `/api/v1/projects/${pid}/review/links/${String(link.id)}/revoke`],
      ["GET", `/api/v1/projects/${pid}/revisions`],
      ["POST", `/api/v1/projects/${pid}/revisions`, { label: "Mine" }],
      ["GET", `/api/v1/projects/${pid}/rooms`],
      ["POST", `/api/v1/projects/${pid}/rooms`, { title: "Mine", max_guests: 2, record_resolution: "1080p", fps: 24 }],
      ["POST", `/api/v1/projects/${pid}/rooms/${String(room.id)}/end`],
      ["GET", `/v1/jobs/${jobId}`],
      ["POST", `/v1/jobs/${jobId}/cancel`],
      ["POST", "/v1/jobs", { projectId: pid, kind: "image.generate", params: { prompt: "mine", aspectRatio: "1:1", count: 1 }, idempotencyKey: "access-2" }],
      ["GET", `/v1/projects/${pid}/jobs/events`],
      ["POST", `/v1/projects/${pid}/snapshot`, { project: {} }],
      ["GET", `/v1/projects/${pid}/tantra/values/history`],
      ["PUT", `/v1/projects/${pid}/tantra/values/history`, { value: "mine" }],
      ["DELETE", `/v1/projects/${pid}/tantra/values/history`],
      ["POST", `/v1/projects/${pid}/tantra/streams/ledger`, { record: {} }],
      ["POST", `/api/v1/auth/sessions/${owner.session}/revoke`],
      // Last: a delete that went through would turn every later attempt into a 404.
      ["DELETE", `/api/v1/projects/${pid}`],
    ];
    const leaks: string[] = [];
    for (const [method, path, payload] of attempts) {
      const res = await app.request(path, { method, headers: other.h, ...(payload ? { body: JSON.stringify(payload) } : {}) });
      if (![401, 403, 404].includes(res.status)) leaks.push(`${method} ${path} -> ${res.status}`);
    }
    expect(leaks).toEqual([]);

    // A job id this backend never made is refused, for the owner too.
    for (const [method, path] of [
      ["GET", "/v1/jobs/job_unknown"],
      ["POST", "/v1/jobs/job_unknown/cancel"],
    ] as const) {
      const res = await app.request(path, { method, headers: owner.h });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("JOB_NOT_FOUND");
    }

    // Nothing changed for the owner.
    const project = await app.request(`/api/v1/projects/${pid}`, { headers: owner.h });
    expect(project.status).toBe(200);
    const sessions = (await (await app.request("/api/v1/auth/sessions", { headers: owner.h })).json()) as Json[];
    expect(sessions.find((s) => s.id === owner.session)?.revoked).toBe(false);
  });
});
