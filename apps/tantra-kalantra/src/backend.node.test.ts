/**
 * The panel's sign-in client against the real backend (backend-ts), in process, with an
 * in-memory database. Kept out of the app's own tsconfig (it needs Node), checked by the root one.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHttpStorage, createMemoryStorage } from "@kalantra/tantra-core";
import { createStorageRoutes } from "../../tantra-gateway/src/storage";
import { createApp } from "../../../backend-ts/src/app.js";
import { openDb } from "../../../backend-ts/src/db.js";
import type { ModelRequest, ModelStreamEvent } from "@kalantra/tantra-contracts";
import { HttpModelClient } from "@kalantra/tantra-model-client";
import { BackendSession, PROJECT_HEADER, type TokenStore } from "./backend";

const BASE = "http://studio.test";

/** The backend; with `storage`, Tantra's storage routes mounted behind its /v1 session check (plan step 3). */
function backend(storage = false) {
  const app = createApp(openDb(":memory:"), {
    allowedOrigins: ["http://tantra.localhost"],
    mediaStorageDir: mkdtempSync(join(tmpdir(), "tantra-panel-backend-")),
  });
  if (storage)
    app.route("/", createStorageRoutes(createMemoryStorage(), { authorize: () => ({ id: "user" }) }));
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) =>
    app.request(String(input instanceof Request ? input.url : input), init)) as typeof fetch;
  return { app, fetchImpl };
}

function store(): TokenStore & { value: string | null } {
  const s = {
    value: null as string | null,
    get: () => s.value,
    set: (v: string) => void (s.value = v),
    remove: () => void (s.value = null),
  };
  return s;
}

async function register(fetchImpl: typeof fetch, email: string) {
  const response = await fetchImpl(`${BASE}/api/v1/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Editor", email, password: "secret-pass-phrase" }),
  });
  expect(response.status).toBe(201);
}

describe("BackendSession against backend-ts", () => {
  it("creates an account from the panel and is signed in; the same email again is refused", async () => {
    const { fetchImpl } = backend();
    const kept = store();
    const session = new BackendSession({ baseUrl: BASE, fetch: fetchImpl, store: kept });
    await session.register("New Editor", "new@example.com", "secret-pass-phrase");
    expect(session.state).toMatchObject({
      status: "signed-in",
      user: { name: "New Editor", email: "new@example.com" },
    });
    expect((await session.headers()).authorization).toMatch(/^Bearer .+/);
    expect(kept.value).not.toBeNull();

    const again = new BackendSession({ baseUrl: BASE, fetch: fetchImpl, store: store() });
    await again.register("Someone", "new@example.com", "other-pass-phrase");
    expect(again.state).toEqual({ status: "signed-out", error: "Email already registered" });
  });

  it("signs in, keeps the session, links the project once, and signs out", async () => {
    const { fetchImpl } = backend();
    await register(fetchImpl, "editor@example.com");
    const kept = store();
    const session = new BackendSession({ baseUrl: BASE, fetch: fetchImpl, store: kept });
    const states: string[] = [];
    session.subscribe((s) => states.push(s.status));

    await session.signIn("editor@example.com", "wrong-pass");
    expect(session.state).toEqual({ status: "signed-out", error: "Invalid email or password" });
    expect(await session.headers()).toEqual({});

    await session.signIn("Editor@Example.com", "secret-pass-phrase");
    expect(session.state).toMatchObject({ status: "signed-in", user: { email: "editor@example.com" } });
    expect(states).toEqual(["busy", "signed-out", "busy", "signed-in"]);
    expect((await session.headers()).authorization).toMatch(/^Bearer .+/);

    // One backend project per editor project, found again on the next link.
    const id = await session.linkProject("kalantra:C:/films/trailer.kalantra", "trailer");
    expect(await session.linkProject("kalantra:C:/films/trailer.kalantra", "trailer")).toBe(id);
    expect(await session.linkProject("kalantra:C:/films/other.kalantra", "other")).not.toBe(id);
    // The backend's job API takes the linked id under the session.
    const jobs = await fetchImpl(`${BASE}/v1/projects/${id}/jobs/events`, {
      headers: await session.headers(),
    });
    expect(jobs.status).not.toBe(401);

    // Storage routes are now mounted on backend-ts (plan step 3).
    expect(await session.hasStorage(id)).toBe(true);

    // A new panel picks the session up again.
    const again = new BackendSession({ baseUrl: BASE, fetch: fetchImpl, store: kept });
    await again.restore();
    expect(again.state).toMatchObject({ status: "signed-in" });

    await again.signOut();
    expect(kept.value).toBeNull();
    // The token is revoked on the backend, so the first panel's copy is refused too.
    const me = await fetchImpl(`${BASE}/api/v1/auth/me`, { headers: session.currentHeaders() });
    expect(me.status).toBe(401);
    const third = new BackendSession({
      baseUrl: BASE,
      fetch: fetchImpl,
      store: {
        ...kept,
        get: () =>
          JSON.stringify({
            token: "x",
            sessionId: "y",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            user: { id: "1", name: "n", email: "e" },
          }),
      },
    });
    await third.restore();
    expect(third.state).toEqual({ status: "signed-out", error: "Signed out: Invalid or revoked session" });
  });

  it("uses the link saved in the project file when this account may open it", async () => {
    const { fetchImpl } = backend();
    await register(fetchImpl, "editor@example.com");
    await register(fetchImpl, "other@example.com");
    const mine = new BackendSession({ baseUrl: BASE, fetch: fetchImpl, store: store() });
    const theirs = new BackendSession({ baseUrl: BASE, fetch: fetchImpl, store: store() });
    await mine.signIn("editor@example.com", "secret-pass-phrase");
    await theirs.signIn("other@example.com", "secret-pass-phrase");
    // On another computer the editor's id for the same file differs: the saved link still finds it.
    const first = await mine.linkProject("kalantra:C:/films/trailer.kalantra", "trailer");
    expect(await mine.linkProject("kalantra:D:/copy/trailer.kalantra", "trailer", first)).toBe(first);
    // A saved link to a project this account may not open is not used.
    const other = await theirs.linkProject("kalantra:E:/theirs.kalantra", "theirs");
    const fallback = await mine.linkProject("kalantra:C:/films/trailer.kalantra", "trailer", other);
    expect(fallback).toBe(first);
  });

  it("follows a sign-in or sign-out made elsewhere (the desktop app)", async () => {
    const { fetchImpl } = backend();
    await register(fetchImpl, "editor@example.com");
    const kept = store();
    const session = new BackendSession({ baseUrl: BASE, fetch: fetchImpl, store: kept });
    // The app signed in with its own session object; the panel picks it up from the shared store.
    const other = new BackendSession({ baseUrl: BASE, fetch: fetchImpl, store: kept });
    await other.signIn("editor@example.com", "secret-pass-phrase");
    await session.reload();
    expect(session.state).toMatchObject({ status: "signed-in", user: { email: "editor@example.com" } });
    // The app signed out: the store is empty, and the panel is signed out with it.
    kept.remove();
    await session.reload();
    expect(session.state).toEqual({ status: "signed-out" });
    expect(await session.headers()).toEqual({});
  });

  it("refreshes a token that is about to run out, and signs out one that has", async () => {
    const { fetchImpl } = backend();
    await register(fetchImpl, "a@example.com");
    let now = Date.now();
    const session = new BackendSession({ baseUrl: BASE, fetch: fetchImpl, store: store(), now: () => now });
    await session.signIn("a@example.com", "secret-pass-phrase");
    const first = session.currentHeaders().authorization;

    now += 24 * 60 * 60_000 - 5 * 60_000; // 5 minutes left of the backend's 24 hours
    const [a, b] = await Promise.all([session.headers(), session.headers()]);
    expect(a.authorization).not.toBe(first);
    expect(b.authorization).toBe(a.authorization); // one refresh for both
    const old = await fetchImpl(`${BASE}/api/v1/auth/me`, { headers: { authorization: first! } });
    expect(old.status).toBe(401); // the backend revokes the old token on refresh

    now += 25 * 60 * 60_000;
    expect(await session.headers()).toEqual({});
    expect(session.state).toEqual({ status: "signed-out", error: "Your session ran out. Sign in again." });
  });

  it("uses server history when the backend mounts Tantra's storage routes", async () => {
    const { fetchImpl } = backend(true);
    await register(fetchImpl, "s@example.com");
    const session = new BackendSession({ baseUrl: BASE, fetch: fetchImpl });
    await session.signIn("s@example.com", "secret-pass-phrase");
    const id = await session.linkProject("kalantra:demo", "demo");

    expect(await session.hasStorage(id)).toBe(true);
    const history = createHttpStorage({
      baseUrl: BASE,
      projectId: id,
      fetch: fetchImpl,
      headers: () => session.headers(),
    });
    await history.set(`tantra:${id}:conversation`, { turns: 1 });
    expect(await history.get(`tantra:${id}:conversation`)).toEqual({ turns: 1 });
  });

  it("sends the session only to the backend", () => {
    const session = new BackendSession({ baseUrl: "http://127.0.0.1:8000/" });
    expect(session.ownsUrl("http://127.0.0.1:8000")).toBe(true);
    expect(session.ownsUrl("http://127.0.0.1:8787")).toBe(false);
    expect(session.ownsUrl("http://localhost:8000")).toBe(false);
    expect(session.ownsUrl("not a url")).toBe(false);
  });

  it("finds what the backend runs, and sends model calls with the project for its consent check", async () => {
    // The backend with its model gateway on, over a fake model (the AI SDK's model interface).
    const calls: string[] = [];
    const fakeModel = {
      specificationVersion: "v4",
      provider: "fake",
      modelId: "fake-1",
      supportedUrls: {},
      doGenerate: async () => {
        calls.push("model");
        return {
          content: [{ type: "text", text: '{"ok":true}' }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 2, text: 2, reasoning: 0 },
          },
          warnings: [],
        };
      },
      doStream: async () => {
        throw new Error("not used");
      },
    };
    const app = createApp(openDb(":memory:"), {
      allowedOrigins: ["http://tantra.localhost"],
      mediaStorageDir: mkdtempSync(join(tmpdir(), "tantra-panel-backend-")),
      gateway: { languageModel: (() => fakeModel) as never },
    });
    const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) =>
      app.request(String(input instanceof Request ? input.url : input), init)) as typeof fetch;
    await register(fetchImpl, "owner@example.com");
    const session = new BackendSession({ baseUrl: BASE, fetch: fetchImpl });
    await session.signIn("owner@example.com", "secret-pass-phrase");
    expect(await session.services()).toEqual({ model: true, media: false, voice: false });
    const id = await session.linkProject("kalantra:demo", "demo");

    const ask = async (): Promise<ModelStreamEvent[]> => {
      const model = new HttpModelClient({
        baseUrl: BASE,
        fetch: fetchImpl,
        headers: () => session.projectHeaders(id),
      });
      const request: ModelRequest = {
        route: "plan",
        promptVersion: "test.1",
        system: "You are Tantra.",
        messages: [{ role: "user", content: "Trim the intro" }],
        outputSchema: { name: "x", jsonSchema: { type: "object", properties: { ok: { type: "boolean" } } } },
      };
      const events: ModelStreamEvent[] = [];
      for await (const event of model.stream(request)) events.push(event);
      return events;
    };

    // A new project has no cloud consent: the backend refuses before calling the model, and says why.
    expect(await session.governance(id)).toEqual({
      owner: true,
      localOnly: false,
      cloudConsent: false,
      budgetUsd: 50,
      spentUsd: 0,
    });
    const refused = await ask();
    expect(refused).toEqual([
      expect.objectContaining({
        type: "error",
        code: "PERMISSION_DENIED",
        message: expect.stringContaining("consent"),
      }),
    ]);
    expect(calls).toEqual([]);

    // The owner allows cloud AI: the same call goes through.
    expect((await session.allowCloudAi(id)).cloudConsent).toBe(true);
    expect((await ask()).map((e) => e.type)).toEqual(["object", "done"]);
    expect(calls).toEqual(["model"]);
    expect(session.currentProjectHeaders(id)[PROJECT_HEADER]).toBe(id);

    // A collaborator reads the AI rules once they have joined, but cannot change them.
    await register(fetchImpl, "editor@example.com");
    const invite = await fetchImpl(`${BASE}/api/v1/projects/${id}/collaborators`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(await session.headers()) },
      body: JSON.stringify({ name: "Editor", email: "editor@example.com", role: "editor" }),
    });
    expect(invite.status).toBeLessThan(300);
    const editor = new BackendSession({ baseUrl: BASE, fetch: fetchImpl });
    await editor.signIn("editor@example.com", "secret-pass-phrase");
    expect(await editor.governance(id)).toBeUndefined();
    const { invite_code } = (await invite.json()) as { invite_code: string };
    const joined = await fetchImpl(`${BASE}/api/v1/invites/accept`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(await editor.headers()) },
      body: JSON.stringify({ code: invite_code }),
    });
    expect(joined.status).toBe(200);
    expect(await editor.governance(id)).toMatchObject({ owner: false, cloudConsent: true });
    await expect(editor.allowCloudAi(id)).rejects.toThrow(/owner/);
  });

  it("reports nothing running when the backend cannot be reached", async () => {
    const session = new BackendSession({
      baseUrl: BASE,
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    expect(await session.services()).toEqual({ model: false, media: false, voice: false });
  });
});

describe("Tantra's requests carry what the server checks (T-12)", () => {
  it("marks studio calls with the mode, the action and the user's OK; the owner's cap is enforced", async () => {
    const { fetchImpl } = backend();
    await register(fetchImpl, "cap@example.com");
    const session = new BackendSession({ baseUrl: BASE, fetch: fetchImpl, store: store() });
    await session.signIn("cap@example.com", "secret-pass-phrase");
    const created = await fetchImpl(`${BASE}/api/v1/projects`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(await session.headers()) },
      body: JSON.stringify({ name: "Cap" }),
    });
    const pid = ((await created.json()) as { id: string }).id;
    const link = {
      method: "POST",
      path: "/api/v1/projects/{project}/review/links",
      body: { label: "Client" },
    };

    await expect(
      session.studioCall(link, pid, { mode: "autopilot", actionClass: "share", approved: false }),
    ).rejects.toThrow(/needs your OK/);
    await expect(
      session.studioCall(link, pid, { mode: "autopilot", actionClass: "share", approved: true }),
    ).resolves.toMatchObject({
      label: "Client",
    });
    await session.studioCall(
      {
        method: "PATCH",
        path: "/api/v1/projects/{project}/governance",
        body: { tantra_max_mode: "assistant" },
      },
      pid,
    );
    await expect(
      session.studioCall(link, pid, { mode: "copilot", actionClass: "share", approved: true }),
    ).rejects.toThrow(/limits Tantra to assistant mode/);
    // Without a context (a reversal, or the user's own page) the user\x27s role decides.
    await expect(session.studioCall(link, pid)).resolves.toMatchObject({ label: "Client" });
  });
});
