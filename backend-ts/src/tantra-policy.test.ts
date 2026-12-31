import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { openDb } from "./db.js";
import { cappedMode, jobActionClass, tantraDecision } from "./tantra-policy.js";

describe("Tantra's permission check on the server (T-12)", () => {
  it("runs the panel's mode matrix with the stricter of the client's mode and the owner's cap", () => {
    expect(cappedMode("autopilot", "copilot")).toBe("copilot");
    expect(cappedMode("assistant", "autopilot")).toBe("assistant");
    expect(jobActionClass("image.generate")).toBe("paid_generation");
    expect(jobActionClass("speech.transcribe")).toBe("paid_processing");
    expect(tantraDecision({ mode: "autopilot", cap: "autopilot", actionClass: "reversible_edit", approved: false })).toEqual({ ok: true });
    // Sharing always asks: without the user's OK it is refused even in Autopilot.
    expect(tantraDecision({ mode: "autopilot", cap: "autopilot", actionClass: "share", approved: false }).ok).toBe(false);
    expect(tantraDecision({ mode: "autopilot", cap: "autopilot", actionClass: "share", approved: true }).ok).toBe(true);
    const capped = tantraDecision({ mode: "autopilot", cap: "copilot", actionClass: "paid_generation", approved: false });
    expect(capped).toMatchObject({ ok: false, message: expect.stringContaining("owner has Tantra ask first (copilot mode)") });
    const assistant = tantraDecision({ mode: "copilot", cap: "assistant", actionClass: "share", approved: true });
    expect(assistant).toMatchObject({ ok: false, message: expect.stringContaining("limits Tantra to assistant mode") });
    expect(tantraDecision({ mode: "copilot", cap: "assistant", actionClass: "read", approved: false })).toEqual({ ok: true });
  });

  it("refuses Tantra's requests beyond the owner's cap, and leaves the user's own requests alone", async () => {
    const db = openDb(":memory:");
    const app = createApp(db, { mediaStorageDir: mkdtempSync(join(tmpdir(), "kalantra-tantra-cap-")) });
    const res = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Owner", email: "owner@cap.test", password: "correct-horse-battery" }),
    });
    const token = ((await res.json()) as { access_token: string }).access_token;
    const json = (extra: Record<string, string> = {}) => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...extra });
    const pid = ((await (await app.request("/api/v1/projects", { method: "POST", headers: json(), body: JSON.stringify({ name: "Cap Film" }) })).json()) as { id: string }).id;
    const link = (headers: Record<string, string>) =>
      app.request(`/api/v1/projects/${pid}/review/links`, { method: "POST", headers: json(headers), body: JSON.stringify({ label: "Client" }) });
    const tantra = (mode: string, approved: boolean) => ({
      "x-tantra-mode": mode,
      "x-tantra-action": "share",
      ...(approved ? { "x-tantra-approved": "1" } : {}),
    });

    // Default cap (autopilot): sharing still needs the user's OK.
    expect((await link(tantra("autopilot", false))).status).toBe(403);
    expect((await link(tantra("autopilot", true))).status).toBe(201);

    const governance = `/api/v1/projects/${pid}/governance`;
    expect(await (await app.request(governance, { headers: json() })).json()).toMatchObject({ tantra_max_mode: "autopilot" });
    const capped = await app.request(governance, { method: "PATCH", headers: json(), body: JSON.stringify({ tantra_max_mode: "assistant" }) });
    expect(await capped.json()).toMatchObject({ tantra_max_mode: "assistant" });

    const refused = await link(tantra("copilot", true));
    expect(refused.status).toBe(403);
    expect(JSON.stringify(await refused.json())).toContain("limits Tantra to assistant mode");
    // A request Tantra does not mark is the user acting with their own role.
    expect((await link({})).status).toBe(201);
    // An unmarked action class is judged as the strictest edit.
    expect((await link({ "x-tantra-mode": "autopilot", "x-tantra-approved": "1" })).status).toBe(403);
    expect((await link({ "x-tantra-mode": "nonsense" })).status).toBe(400);

    // Media jobs: Autopilot running one without asking (it sets a spend cap) is refused under a copilot cap.
    await app.request(governance, { method: "PATCH", headers: json(), body: JSON.stringify({ tantra_max_mode: "copilot", cloud_consent_granted: true }) });
    const job = (maxCostUsd?: number) =>
      app.request("/v1/jobs", {
        method: "POST",
        headers: json({ "x-tantra-mode": "autopilot" }),
        body: JSON.stringify({
          kind: "image.generate",
          projectId: pid,
          idempotencyKey: `k-${maxCostUsd ?? "approved"}-12345678`,
          params: { prompt: "sky", aspectRatio: "16:9", count: 1 },
          ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
        }),
      });
    const unasked = await job(1);
    expect(unasked.status).toBe(403);
    expect(JSON.stringify(await unasked.json())).toContain("ask first");
    // Approved by the user (no spend cap): past the Tantra check; this backend has no media engine.
    expect((await job()).status).not.toBe(403);
  });
});
