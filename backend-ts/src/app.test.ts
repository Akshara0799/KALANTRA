import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createMediaService } from "@kalantra/tantra-gateway";
import { createApp } from "./app.js";
import { openDb } from "./db.js";

/** An error answer: { error: TantraError }. */
type ErrorBody = { error: { code: string } };
/** A response's JSON, as the shape the test reads. */
const body = async <T>(response: Response): Promise<T> => (await response.json()) as T;

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

describe("kalantra-backend-ts", () => {
  it("enforces CORS allowlist, safe JSON parsing, hashed/refreshable sessions, rate limit, governance, media, and /v1/jobs contract", async () => {
    const mediaDir = mkdtempSync(join(tmpdir(), "kalantra-ts-media-"));
    const app = createApp(openDb(":memory:"), {
      allowedOrigins: ["http://localhost:8080"],
      mediaStorageDir: mediaDir,
      loginRateLimitMax: 3,
      loginRateLimitWindowMs: 60_000,
      allowQueuedWithoutEngine: true,
    });

    // 1. Health & CORS allowlist
    const hAllowed = await app.request("/health", { headers: { Origin: "http://localhost:8080" } });
    expect(hAllowed.status).toBe(200);
    expect(hAllowed.headers.get("access-control-allow-origin")).toBe("http://localhost:8080");
    const healthData = await body<{ ok: boolean; status: string }>(hAllowed);
    expect(healthData.ok).toBe(true);

    const hBlocked = await app.request("/health", { headers: { Origin: "https://evil.example" } });
    expect(hBlocked.headers.get("access-control-allow-origin")).toBeNull();

    // 2. Malformed JSON returns 400 (not 500)
    const badJson = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{broken-json",
    });
    expect(badJson.status).toBe(400);
    expect((await body<ErrorBody>(badJson)).error.code).toBe("INVALID_ARGUMENT");

    // 3. Register & refresh session
    const reg = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Navneet", email: "ts@example.com", password: "correct-horse-battery" }),
    });
    expect(reg.status).toBe(201);
    const regData = await body<{ access_token: string }>(reg);
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${regData.access_token}` };

    const refreshed = await app.request("/api/v1/auth/refresh", { method: "POST", headers });
    expect(refreshed.status).toBe(200);
    const newToken = (await body<{ access_token: string }>(refreshed)).access_token;
    expect((await app.request("/api/v1/auth/me", { headers })).status).toBe(401);
    const authHeaders = { "Content-Type": "application/json", Authorization: `Bearer ${newToken}` };

    // 4. Create project, collaborators, review comments (with frame/rate), approvals, QC
    const proj = await app.request("/api/v1/projects", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "TS Studio Demo" }),
    });
    expect(proj.status).toBe(201);
    const pid = (await body<{ id: string }>(proj)).id;

    const collab = await app.request(`/api/v1/projects/${pid}/collaborators`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Alex", email: "alex@example.com", role: "editor" }),
    });
    expect(collab.status).toBe(201);

    const comment = await app.request(`/api/v1/projects/${pid}/review/comments`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ author_name: "Alex", frame: 48, fps_num: 24, fps_den: 1, body: "Trim here" }),
    });
    expect(comment.status).toBe(201);
    const cid = (await body<{ id: string }>(comment)).id;
    expect(
      (await app.request(`/api/v1/projects/${pid}/review/comments/${cid}/resolve`, { method: "POST", headers: authHeaders })).status,
    ).toBe(200);

    expect(
      (
        await app.request(`/api/v1/projects/${pid}/review/approvals`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ reviewer_name: "Producer", status: "approved", note: "Looks great" }),
        })
      ).status,
    ).toBe(201);

    // 5. Media upload & download
    const form = new FormData();
    form.append("file", new File(["hello-ts-media"], "clip.txt", { type: "text/plain" }));
    const up = await app.request(`/api/v1/projects/${pid}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${newToken}` },
      body: form,
    });
    expect(up.status).toBe(201);
    const aid = (await body<{ id: string }>(up)).id;
    const dl = await app.request(`/api/v1/projects/${pid}/media/${aid}/download`, {
      headers: { Authorization: `Bearer ${newToken}` },
    });
    expect(dl.status).toBe(200);
    expect(await dl.text()).toBe("hello-ts-media");

    // 6. Standard /v1/jobs contract: governance blocks without consent
    const jobReq = {
      projectId: pid,
      idempotencyKey: "idem-key-0001",
      kind: "image.generate",
      params: { prompt: "sunset over mountains", aspectRatio: "16:9", count: 1 },
    };
    const blocked = await app.request("/v1/jobs", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify(jobReq),
    });
    expect(blocked.status).toBe(403);
    expect((await body<ErrorBody>(blocked)).error.code).toBe("PERMISSION_DENIED");

    // Grant consent & check dynamic ENGINE_COST_USD + idempotency + get + cancel
    await app.request(`/api/v1/projects/${pid}/governance`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ cloud_consent_granted: true, local_only_ai: false, monthly_budget_usd: 1.0 }),
    });

    const j1 = await app.request("/v1/jobs", { method: "POST", headers: authHeaders, body: JSON.stringify(jobReq) });
    expect(j1.status).toBe(200);
    const j1Data = await body<{ jobId: string; estimatedCostUsd: number }>(j1);
    expect(j1Data.estimatedCostUsd).toBe(0.04);

    // Same idempotencyKey returns same jobId
    const j2 = await app.request("/v1/jobs", { method: "POST", headers: authHeaders, body: JSON.stringify(jobReq) });
    expect((await body<{ jobId: string }>(j2)).jobId).toBe(j1Data.jobId);

    const fetched = await app.request(`/v1/jobs/${j1Data.jobId}`, { headers: authHeaders });
    expect(fetched.status).toBe(200);

    // Another user cannot read or cancel someone else's job (403)
    const otherReg = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Other", email: "other@example.com", password: "correct-horse-battery" }),
    });
    const otherToken = (await body<{ access_token: string }>(otherReg)).access_token;
    const otherHeaders = { "Content-Type": "application/json", Authorization: `Bearer ${otherToken}` };
    expect((await app.request(`/v1/jobs/${j1Data.jobId}`, { headers: otherHeaders })).status).toBe(403);
    expect((await app.request(`/v1/jobs/${j1Data.jobId}/cancel`, { method: "POST", headers: otherHeaders })).status).toBe(403);

    const cancelled = await app.request(`/v1/jobs/${j1Data.jobId}/cancel`, { method: "POST", headers: authHeaders });
    expect((await body<{ state: string }>(cancelled)).state).toBe("cancelled");

    // 7. Login rate limit -> 429
    for (let i = 0; i < 3; i++) {
      const r = await app.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "ts@example.com", password: "wrong" }),
      });
      expect(r.status).toBe(401);
    }
    const limited = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "ts@example.com", password: "wrong" }),
    });
    expect(limited.status).toBe(429);
  });

  it("executes real media jobs via createMediaService, prices video by duration, blocks over-budget before provider call, and persists generated assets", async () => {
    const mediaDir = mkdtempSync(join(tmpdir(), "kalantra-ts-engine-"));
    const genDir = mkdtempSync(join(tmpdir(), "kalantra-ts-gen-"));
    let providerCalls = 0;

    const fakeFetch = (async (input: string | URL | Request) => {
      providerCalls += 1;
      const url = String(input);
      if (url.includes(":predict?")) {
        return Response.json({ predictions: [{ bytesBase64Encoded: Buffer.from(PNG).toString("base64") }] });
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;

    const mediaService = createMediaService({
      outputDir: genDir,
      ffmpeg: false,
      engine: {
        keys: { googleApiKey: "fake-google" },
        imageProvider: "google",
        fetch: fakeFetch,
      },
    });

    const app = createApp(openDb(":memory:"), {
      mediaStorageDir: mediaDir,
      mediaService,
      ffmpegAvailable: false,
    });

    const reg = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Engine Test", email: "eng@example.com", password: "correct-horse-battery" }),
    });
    const token = (await body<{ access_token: string }>(reg)).access_token;
    const authHeaders = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };

    const proj = await app.request("/api/v1/projects", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Engine Demo" }),
    });
    const pid = (await body<{ id: string }>(proj)).id;

    // Allow cloud with tight $0.40 monthly budget
    await app.request(`/api/v1/projects/${pid}/governance`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ cloud_consent_granted: true, local_only_ai: false, monthly_budget_usd: 0.4 }),
    });

    // Send project snapshot (required by MediaEngine)
    const snapRes = await app.request(`/v1/projects/${pid}/snapshot`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        schemaVersion: "0.2.0",
        capturedAt: new Date().toISOString(),
        project: { id: pid, name: "Engine Demo" },
        revision: 1,
        sequence: {
          id: "seq_1",
          name: "Main",
          rate: { num: 24, den: 1 },
          width: 1920,
          height: 1080,
          durationFrames: 240,
          tracks: [],
        },
        assets: [],
        selection: { clipIds: [], trackIds: [], assetIds: [] },
        playheadFrame: 0,
        capabilities: { tools: [] },
        recentActions: [],
      }),
    });
    expect(snapRes.status).toBe(200);

    // 8s video costs $0.56 > $0.40 budget -> refused BEFORE any provider call!
    const overBudget = await app.request("/v1/jobs", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectId: pid,
        idempotencyKey: "vid-over-budget",
        kind: "video.generate",
        params: { prompt: "ocean waves", aspectRatio: "16:9", durationSeconds: 8 },
      }),
    });
    expect(overBudget.status).toBe(402);
    expect((await body<ErrorBody>(overBudget)).error.code).toBe("BUDGET_EXCEEDED");
    expect(providerCalls).toBe(0);

    // Image job ($0.04) succeeds end-to-end through createMediaService
    const submitted = await app.request("/v1/jobs", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectId: pid,
        idempotencyKey: "img-ok-1",
        kind: "image.generate",
        params: { prompt: "golden hour skyline", aspectRatio: "16:9", count: 1 },
      }),
    });
    expect(submitted.status).toBe(200);
    const jobId = (await body<{ jobId: string }>(submitted)).jobId;

    let finalState = "queued";
    let assetIds: string[] = [];
    for (let i = 0; i < 40; i++) {
      const poll = await app.request(`/v1/jobs/${jobId}`, { headers: authHeaders });
      const st = await body<{ state: string; result?: { assetIds: string[] } }>(poll);
      finalState = st.state;
      assetIds = st.result?.assetIds ?? [];
      if (finalState === "succeeded" || finalState === "failed") break;
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(finalState).toBe("succeeded");
    expect(assetIds.length).toBe(1);
    expect(providerCalls).toBe(1);

    // Download generated file via service route
    const imgFile = await app.request(`/v1/projects/${pid}/assets/${assetIds[0]}/file`, { headers: authHeaders });
    expect(imgFile.status).toBe(200);
    expect(new Uint8Array(await imgFile.arrayBuffer())).toEqual(PNG);

    // Verify monthly spend recorded the $0.04 job
    const gov = await body<{ monthly_spent_usd: number }>(
      await app.request(`/api/v1/projects/${pid}/governance`, { headers: authHeaders }),
    );
    expect(gov.monthly_spent_usd).toBeCloseTo(0.04, 4);

    // Verify auto-persisted asset shows up in /api/v1/projects/:id/media
    await new Promise((r) => setTimeout(r, 50));
    const mediaList = await body<Array<{ id: string }>>(
      await app.request(`/api/v1/projects/${pid}/media`, { headers: authHeaders }),
    );
    expect(mediaList.some((m) => m.id === assetIds[0])).toBe(true);
  });

  it("supports Phase 4 real-time sequence locks, shareable client review links, and semantic media search", async () => {
    const mediaDir = mkdtempSync(join(tmpdir(), "kalantra-ts-p4-"));
    const app = createApp(openDb(":memory:"), { mediaStorageDir: mediaDir });

    // Owner + Collaborator accounts
    const ownerReg = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Owner", email: "owner@p4.test", password: "correct-horse-battery" }),
    });
    const ownerToken = (await body<{ access_token: string }>(ownerReg)).access_token;
    const ownerH = { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` };

    const collabReg = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "EditorTwo", email: "ed2@p4.test", password: "correct-horse-battery" }),
    });
    const collabToken = (await body<{ access_token: string }>(collabReg)).access_token;
    const collabH = { "Content-Type": "application/json", Authorization: `Bearer ${collabToken}` };

    const pid = (
      await body<{ id: string }>(
        await app.request("/api/v1/projects", {
          method: "POST",
          headers: ownerH,
          body: JSON.stringify({ name: "Phase 4 Film" }),
        }),
      )
    ).id;

    const invite = await app.request(`/api/v1/projects/${pid}/collaborators`, {
      method: "POST",
      headers: ownerH,
      body: JSON.stringify({ name: "EditorTwo", email: "ed2@p4.test", role: "editor" }),
    });
    const { invite_code } = await body<{ invite_code: string }>(invite);
    const accepted = await app.request("/api/v1/invites/accept", { method: "POST", headers: collabH, body: JSON.stringify({ code: invite_code }) });
    expect(accepted.status).toBe(200);

    // 1. Real-time lock acquisition, 409 conflict, release, re-acquire
    const lock1 = await app.request(`/api/v1/projects/${pid}/locks`, {
      method: "POST",
      headers: ownerH,
      body: JSON.stringify({ resource_key: "sequence:main", ttl_seconds: 120 }),
    });
    expect(lock1.status).toBe(200);

    const conflict = await app.request(`/api/v1/projects/${pid}/locks`, {
      method: "POST",
      headers: collabH,
      body: JSON.stringify({ resource_key: "sequence:main", ttl_seconds: 120 }),
    });
    expect(conflict.status).toBe(409);

    const release = await app.request(`/api/v1/projects/${pid}/locks/sequence%3Amain`, {
      method: "DELETE",
      headers: ownerH,
    });
    expect(release.status).toBe(204);

    const lock2 = await app.request(`/api/v1/projects/${pid}/locks`, {
      method: "POST",
      headers: collabH,
      body: JSON.stringify({ resource_key: "sequence:main", ttl_seconds: 120 }),
    });
    expect(lock2.status).toBe(200);

    // 2. Shareable external review link (unauthenticated client comment + approval + revoke)
    const createdLink = await app.request(`/api/v1/projects/${pid}/review/links`, {
      method: "POST",
      headers: ownerH,
      body: JSON.stringify({ label: "Director Cut", allow_download: false, watermark: true, expires_hours: 24 }),
    });
    expect(createdLink.status).toBe(201);
    const linkData = await body<{ id: string; token: string }>(createdLink);

    const publicView = await app.request(`/api/v1/review/${linkData.token}`);
    expect(publicView.status).toBe(200);
    expect((await body<{ watermark: boolean }>(publicView)).watermark).toBe(true);

    const extComment = await app.request(`/api/v1/review/${linkData.token}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ author_name: "Client", frame: 120, fps_num: 24, fps_den: 1, body: "Brighten sky" }),
    });
    expect(extComment.status).toBe(201);

    const extApprove = await app.request(`/api/v1/review/${linkData.token}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reviewer_name: "Client", status: "approved", note: "Ship it!" }),
    });
    expect(extApprove.status).toBe(201);

    // Revoking blocks further external access
    await app.request(`/api/v1/projects/${pid}/review/links/${linkData.id}/revoke`, { method: "POST", headers: ownerH });
    expect((await app.request(`/api/v1/review/${linkData.token}`)).status).toBe(401);

    // 3. Semantic tag & media search
    const form = new FormData();
    form.append("file", new File(["clip-bytes"], "hero_sunset.mp4", { type: "video/mp4" }));
    const uploaded = await body<{ id: string }>(
      await app.request(`/api/v1/projects/${pid}/media`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: form,
      }),
    );
    const tagged = await app.request(`/api/v1/projects/${pid}/media/${uploaded.id}/tags`, {
      method: "PATCH",
      headers: ownerH,
      body: JSON.stringify({ tags: ["golden-hour", "drone"], prod_meta: { transcript: "over the mountains at sunset" } }),
    });
    expect(tagged.status).toBe(200);

    const hit = await body<{ count: number }>(
      await app.request(`/api/v1/projects/${pid}/media/search?q=golden-hour`, { headers: ownerH }),
    );
    expect(hit.count).toBe(1);

    const miss = await body<{ count: number }>(
      await app.request(`/api/v1/projects/${pid}/media/search?q=nonexistent-tag`, { headers: ownerH }),
    );
    expect(miss.count).toBe(0);
  });

  it("Phase 5: supports SOC 2 hash-chained audit logs, SSO/SCIM provisioning, template marketplace, remote rooms, plugin registry, and S3 driver factory", async () => {
    const prevScim = process.env.SCIM_BEARER_TOKEN;
    process.env.SCIM_BEARER_TOKEN = "scim-test-secret";
    try {
      const mediaDir = mkdtempSync(join(tmpdir(), "kalantra-ts-p5-"));
      const db = openDb(":memory:");
      const app = createApp(db, {
        allowedOrigins: ["http://localhost:8080"],
        mediaStorageDir: mediaDir,
        allowQueuedWithoutEngine: true,
      });

      const h = await body<{ storage_driver: string; enterprise: { audit_chain: boolean; scim: boolean; marketplace: boolean } }>(
        await app.request("/health"),
      );
      expect(h.storage_driver).toBe("local-disk");
      expect(h.enterprise.audit_chain).toBe(true);
      expect(h.enterprise.scim).toBe(true);
      expect(h.enterprise.marketplace).toBe(true);

      const reg = await body<{ access_token: string }>(
        await app.request("/api/v1/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Owner", email: "p5@example.com", password: "correct-horse-battery" }),
        }),
      );
      const authH = { "Content-Type": "application/json", Authorization: `Bearer ${reg.access_token}` };
      const pid = (
        await body<{ id: string }>(
          await app.request("/api/v1/projects", { method: "POST", headers: authH, body: JSON.stringify({ name: "Phase 5 Film" }) }),
        )
      ).id;

      // 1. SAML/OIDC SSO config, for an organisation the account owns
      const org = (
        await body<{ id: string }>(
          await app.request("/api/v1/orgs", { method: "POST", headers: authH, body: JSON.stringify({ name: "Studio" }) }),
        )
      ).id;
      const sso = await app.request("/api/v1/enterprise/sso", {
        method: "POST",
        headers: authH,
        body: JSON.stringify({
          org_id: org,
          domain: "studio.example",
          protocol: "oidc",
          issuer_url: "https://idp.studio.example",
          sso_url: "https://idp.studio.example/authorize",
          client_id: "kalantra-desktop",
          enforce_sso: true,
        }),
      });
      expect(sso.status).toBe(201);

      // 2. SCIM 2.0 user provisioning (requires bearer token)
      expect((await app.request("/scim/v2/Users")).status).toBe(401);
      const scimH = { "Content-Type": "application/json", Authorization: "Bearer scim-test-secret" };
      const scimCreate = await app.request("/scim/v2/Users", {
        method: "POST",
        headers: scimH,
        body: JSON.stringify({
          userName: "maya@studio.example",
          displayName: "Maya Lin",
          emails: [{ value: "maya@studio.example", primary: true }],
          groups: ["Colorists"],
        }),
      });
      expect(scimCreate.status).toBe(201);
      const scimId = (await body<{ id: string }>(scimCreate)).id;
      expect(
        (await app.request(`/scim/v2/Users/${scimId}`, { method: "PATCH", headers: scimH, body: JSON.stringify({ active: false }) })).status,
      ).toBe(200);

      // 3. Creator .fcgt template marketplace
      const tpl = await app.request("/api/v1/marketplace/templates", {
        method: "POST",
        headers: authH,
        body: JSON.stringify({ name: "Imperial Lower Third", category: "Lower Third", aspect: "16:9", tags: ["gold", "cinema"] }),
      });
      expect(tpl.status).toBe(201);
      const tid = (await body<{ id: string }>(tpl)).id;
      const installed = await body<{ installs: number }>(
        await app.request(`/api/v1/marketplace/templates/${tid}/install`, { method: "POST", headers: authH }),
      );
      expect(installed.installs).toBe(1);
      const list = await body<{ templates: Array<{ id: string }> }>(await app.request("/api/v1/marketplace/templates?category=Lower%20Third"));
      expect(list.templates.length).toBeGreaterThanOrEqual(1);

      // 4. Remote recording room lifecycle
      const room = await app.request(`/api/v1/projects/${pid}/rooms`, {
        method: "POST",
        headers: authH,
        body: JSON.stringify({ title: "Director Interview", max_guests: 4, record_resolution: "4k", fps: 24 }),
      });
      expect(room.status).toBe(201);
      const roomData = await body<{ id: string; guest_token: string }>(room);
      expect((await app.request(`/api/v1/rooms/${roomData.guest_token}`)).status).toBe(200);
      expect((await app.request(`/api/v1/projects/${pid}/rooms/${roomData.id}/end`, { method: "POST", headers: authH })).status).toBe(200);
      expect((await app.request(`/api/v1/rooms/${roomData.guest_token}`)).status).toBe(410);

      // 5. Third-party plugin registry (VST3 / AU / OpenFX)
      const pl = await app.request(`/api/v1/projects/${pid}/plugins`, {
        method: "POST",
        headers: authH,
        body: JSON.stringify({ plugin_type: "vst3", name: "Pro-Q 3", vendor: "FabFilter", version: "3.24", sandbox_mode: "out-of-process" }),
      });
      expect(pl.status).toBe(201);
      const plId = (await body<{ id: string }>(pl)).id;
      const plPatch = await body<{ enabled: boolean }>(
        await app.request(`/api/v1/projects/${pid}/plugins/${plId}`, { method: "PATCH", headers: authH, body: JSON.stringify({ enabled: false }) }),
      );
      expect(plPatch.enabled).toBe(false);

      // 6. SOC 2 hash-chained audit ledger verifies cleanly & catches tampering
      const verifyOk = await body<{ valid: boolean; count: number }>(
        await app.request(`/api/v1/enterprise/audit/verify?org=${org}`, { headers: authH }),
      );
      expect(verifyOk.valid).toBe(true);
      // the organisation's own entries: its creation and the SSO configuration
      expect(verifyOk.count).toBe(2);

      db.prepare("UPDATE audit_logs SET action = 'tampered' WHERE seq = 1").run();
      const verifyTampered = await body<{ valid: boolean; brokenAtSeq?: number }>(
        await app.request(`/api/v1/enterprise/audit/verify?org=${org}`, { headers: authH }),
      );
      expect(verifyTampered.valid).toBe(false);
      expect(verifyTampered.brokenAtSeq).toBe(1);
    } finally {
      if (prevScim === undefined) delete process.env.SCIM_BEARER_TOKEN;
      else process.env.SCIM_BEARER_TOKEN = prevScim;
    }
  });
});
