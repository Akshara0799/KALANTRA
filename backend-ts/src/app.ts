import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { HTTPException } from "hono/http-exception";
import { getConnInfo } from "@hono/node-server/conninfo";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { tantraError, type ActionClass, type AutonomyMode, type MediaJobKind } from "@kalantra/tantra-contracts";
import { isMode, jobActionClass, parseActionClass, tantraDecision } from "./tantra-policy.js";
import {
  createGateway,
  createJobRoutes,
  createStorageRoutes,
  type Authorize,
  type GatewayOptions,
  type MediaService,
  type ModelGovernance,
} from "@kalantra/tantra-gateway";
import { hashPassword, hashToken, makeId, makeToken, verifyPassword } from "./crypto.js";
import { MAX_PASSWORD_LENGTH, minPasswordLength as defaultMinPasswordLength, passwordProblem } from "./passwords.js";
import { appendAuditLog, hitRateLimit, monthlySpendUsd, openDb } from "./db.js";
import { reviewPageCsp, reviewPageHtml } from "./review-page.js";
import { canEdit, createCollabRoutes, projectRole } from "./collab.js";
import { createEnterpriseRoutes } from "./enterprise.js";
import { createDbMediaToolsPort, estimateJobCostUsd } from "./media-port.js";
import { cleanFingerprint, createMediaUploadRoutes } from "./media-uploads.js";
import { checkSpendAlerts, createOrgControlRoutes, orgCapProblem, raiseAlert, webhookFromEnv, type AlertWebhook } from "./org-controls.js";
import { createDbStoragePort } from "./storage-port.js";
import { createBlobStoreFromEnv } from "./store.js";

type Vars = {
  userId: string;
  sessionId: string;
};

export interface AppOptions {
  allowedOrigins?: string[];
  sessionTtlMinutes?: number;
  mediaStorageDir?: string;
  /** Largest file the media library takes in one upload (default: MEDIA_MAX_UPLOAD_BYTES, else 8 GiB). */
  maxMediaBytes?: number;
  loginRateLimitMax?: number;
  /** Sign-ups allowed from one address per 10 minutes (default 20). */
  registerRateLimitMax?: number;
  /** Requests one signed-in account makes to the backend's own routes per minute (default: API_RATE_LIMIT, else 600). */
  apiRateLimitPerMinute?: number;
  /** Comments and approvals one review link takes per 10 minutes (default 60). */
  reviewRateLimitMax?: number;
  /** Largest JSON body the `/api` routes read (default: MAX_JSON_BYTES, else 2 MiB). */
  maxJsonBytes?: number;
  /** Largest multipart upload (default: MAX_MULTIPART_BYTES, else 512 MiB); large files use the streaming routes. */
  maxMultipartBytes?: number;
  /**
   * Whether the client's address comes from X-Forwarded-For (default: TRUST_PROXY=1). Only behind
   * a proxy that sets it: otherwise any client can claim any address and slip past rate limits.
   */
  trustProxy?: boolean;
  /** Where alerts are posted as they are raised (default: ALERT_WEBHOOK_URL, else nowhere). */
  alertWebhook?: AlertWebhook;
  /** Shortest password accepted when one is set (default: PASSWORD_MIN_LENGTH, else 8). */
  minPasswordLength?: number;
  loginRateLimitWindowMs?: number;
  /** Person 3's media service (`createMediaService`). Enables real media job execution & asset routes. */
  mediaService?: MediaService;
  /** Whether FFmpeg is available for video/music/cleanup/transcription jobs. */
  ffmpegAvailable?: boolean;
  /** Optional model/voice gateway configuration mounted inside backend-ts (retires standalone port 8787). */
  gateway?: Omit<GatewayOptions, "authorize" | "allowedOrigins" | "media" | "governance">;
  /** Only for unit tests verifying DB governance without attaching a media engine. */
  allowQueuedWithoutEngine?: boolean;
}

const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:8766",
  "http://tantra.localhost",
];

function parseAllowedOrigins(): string[] {
  const raw = process.env.CORS_ORIGINS;
  if (!raw) return DEFAULT_ALLOWED_ORIGINS;
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function readJsonSafe(c: Context): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    return { ok: true, data: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

export function createApp(db: DatabaseSync = openDb(), options: AppOptions = {}) {
  const app = new Hono<{ Variables: Vars }>();
  const allowedOrigins = new Set(options.allowedOrigins ?? parseAllowedOrigins());
  const sessionTtlMinutes = options.sessionTtlMinutes ?? Number(process.env.SESSION_TTL_MINUTES ?? 1440);
  const mediaStorageDir = options.mediaStorageDir ?? process.env.MEDIA_STORAGE_DIR ?? "./data/media";
  const maxMediaBytes = options.maxMediaBytes ?? Number(process.env.MEDIA_MAX_UPLOAD_BYTES ?? 8 * 1024 ** 3);
  const tantraGatewayUrl = process.env.TANTRA_GATEWAY_URL ?? "http://127.0.0.1:8788";
  const rateLimitMax = options.loginRateLimitMax ?? 10;
  const minPasswordLength = options.minPasswordLength ?? defaultMinPasswordLength();
  const rateLimitWindowMs = options.loginRateLimitWindowMs ?? 60_000;
  const mediaService = options.mediaService;
  const hasFfmpeg = Boolean(options.ffmpegAvailable);
  const blobStore = createBlobStoreFromEnv(mediaStorageDir);

  const registerRateLimitMax = options.registerRateLimitMax ?? 20;
  const reviewRateLimitMax = options.reviewRateLimitMax ?? 60;
  const apiRateLimitPerMinute = options.apiRateLimitPerMinute ?? Number(process.env.API_RATE_LIMIT ?? 600);
  const maxJsonBytes = options.maxJsonBytes ?? Number(process.env.MAX_JSON_BYTES ?? 2 * 1024 * 1024);
  const maxMultipartBytes = options.maxMultipartBytes ?? Number(process.env.MAX_MULTIPART_BYTES ?? 512 * 1024 * 1024);
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === "1";
  const alertWebhook = options.alertWebhook ?? webhookFromEnv();
  const hourBucket = () => new Date().toISOString().slice(0, 13);

  // An unexpected error answers 500 without details, and raises one alert per hour.
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    console.error(`Unhandled error on ${c.req.method} ${c.req.path}:`, err);
    raiseAlert(
      db,
      {
        kind: "server.error",
        message: "Kalantra Studio answered a request with a server error.",
        details: { method: c.req.method, path: c.req.path },
        dedupeKey: `server.error:${hourBucket()}`,
      },
      alertWebhook,
    );
    return c.json({ error: tantraError("INTERNAL_ERROR", "Something went wrong on Kalantra Studio") }, 500);
  });

  // Real-time collaboration SSE listeners keyed by projectId.
  const collabListeners = new Map<string, Set<(event: { type: string; data: unknown }) => void>>();
  const emitCollab = (projectId: string, type: string, data: unknown) => {
    const subs = collabListeners.get(projectId);
    if (!subs) return;
    for (const fn of [...subs]) {
      fn({ type, data });
    }
  };

  /** The client's address: the connection's, or the first X-Forwarded-For entry behind a trusted proxy. */
  const clientIp = (c: Context): string => {
    if (trustProxy) {
      const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
      if (forwarded) return forwarded;
    }
    try {
      return getConnInfo(c).remote.address ?? "local";
    } catch {
      return "local"; // not served by Node (tests call app.request)
    }
  };

  // Sign-in attempts are limited per address and account, and per account from anywhere (so
  // spreading guesses over many addresses does not help much). Kept in the database.
  const checkLoginRateLimit = (ip: string, email: string): boolean =>
    hitRateLimit(db, `login:${ip}:${email}`, rateLimitMax, rateLimitWindowMs) &&
    hitRateLimit(db, `login:${email}`, rateLimitMax * 3, rateLimitWindowMs);
  const tooMany = (c: Context, message: string) => c.json({ error: tantraError("RATE_LIMITED", message) }, 429);

  // Explicit CORS allowlist (never reflect arbitrary origins with credentials).
  app.use(
    "*",
    cors({
      origin: (origin) => (origin && allowedOrigins.has(origin) ? origin : ""),
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: [
        "Content-Type",
        "Authorization",
        "X-File-Name",
        "X-Kalantra-Project-Id",
        "X-Tantra-Token",
        "X-Tantra-Mode",
        "X-Tantra-Action",
        "X-Tantra-Approved",
      ],
      credentials: true,
    }),
  );

  // Security headers on every answer: no MIME sniffing, no framing by other sites, no referrer,
  // HSTS (browsers honour it over HTTPS only). Resources stay loadable cross-origin, as Tantra's
  // panel runs on its own origin. The reviewer's page sets its own Content-Security-Policy.
  app.use("*", secureHeaders({ crossOriginResourcePolicy: "cross-origin", crossOriginOpenerPolicy: "same-origin" }));
  // Answers carry account data: nothing is cached unless a route says otherwise.
  app.use("*", async (c, next) => {
    await next();
    if (!c.res.headers.has("cache-control")) c.res.headers.set("cache-control", "no-store");
  });
  // The backend's own JSON routes read bounded bodies (file uploads have their own limits; the
  // model gateway under /v1 has its own).
  const bodyTooLarge = (c: Context) => c.json({ error: tantraError("INVALID_ARGUMENT", "The request is too large") }, 413);
  const jsonLimit = bodyLimit({ maxSize: maxJsonBytes, onError: bodyTooLarge });
  const multipartLimit = bodyLimit({ maxSize: maxMultipartBytes, onError: bodyTooLarge });
  app.use("/api/*", async (c, next) => {
    const type = c.req.header("content-type") ?? "";
    if (type.includes("json")) return jsonLimit(c, next);
    if (type.includes("multipart/")) return multipartLimit(c, next);
    return next();
  });

  // Tantra's requests (x-tantra-mode) run the same mode matrix as the panel, with the project
  // owner's cap (T-12, tantra-policy.ts). Registered before the project routes, so it runs first.
  const tantraCap = (pid: string): AutonomyMode => {
    const row = db.prepare("SELECT tantra_max_mode FROM studio_governance WHERE project_id = ?").get(pid) as
      | { tantra_max_mode?: string }
      | undefined;
    return isMode(row?.tantra_max_mode) ? row.tantra_max_mode : "autopilot";
  };
  const tantraRefusal = (
    c: Context,
    pid: string,
    actionClass: ActionClass,
    approved: boolean,
  ): Response | undefined => {
    const mode = c.req.header("x-tantra-mode");
    if (mode === undefined) return undefined;
    if (!isMode(mode)) return c.json({ error: tantraError("INVALID_ARGUMENT", "Unknown x-tantra-mode") }, 400);
    const decision = tantraDecision({ mode, cap: tantraCap(pid), actionClass, approved });
    return decision.ok ? undefined : c.json({ error: tantraError("PERMISSION_DENIED", decision.message) }, 403);
  };
  app.use("/api/v1/projects/:projectId/*", async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS") return next();
    // A Tantra request that does not say what it does is judged as the strictest edit.
    const actionClass = parseActionClass(c.req.header("x-tantra-action")) ?? "destructive_edit";
    const refused = tantraRefusal(c, c.req.param("projectId")!, actionClass, c.req.header("x-tantra-approved") === "1");
    return refused ?? next();
  });

  const nowIso = () => new Date().toISOString();
  const expiresIso = () => new Date(Date.now() + sessionTtlMinutes * 60_000).toISOString();

  const issueSession = (userId: string, device: string) => {
    const sessionId = makeId();
    const token = makeToken();
    const ts = nowIso();
    const expiresAt = expiresIso();
    db.prepare(
      "INSERT INTO user_sessions (id, user_id, device, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(sessionId, userId, device, hashToken(token), expiresAt, ts);
    return { sessionId, token, expiresAt };
  };

  const requireAuth = async (c: Context<{ Variables: Vars }>, next: () => Promise<void>) => {
    const auth = c.req.header("authorization");
    if (!auth?.startsWith("Bearer ")) {
      return c.json({ error: tantraError("PERMISSION_DENIED", "Missing bearer token") }, 401);
    }
    const token = auth.slice(7).trim();
    const sess = db
      .prepare("SELECT * FROM user_sessions WHERE token_hash = ? AND revoked = 0")
      .get(hashToken(token)) as Record<string, unknown> | undefined;
    if (!sess) {
      return c.json({ error: tantraError("PERMISSION_DENIED", "Invalid or revoked session") }, 401);
    }
    if (Date.parse(String(sess.expires_at)) <= Date.now()) {
      return c.json({ error: tantraError("PERMISSION_DENIED", "Session expired") }, 401);
    }
    c.set("userId", String(sess.user_id));
    c.set("sessionId", String(sess.id));
    // Signed-in API use is bounded per account (the model gateway has its own limit).
    if (!hitRateLimit(db, `api:${String(sess.user_id)}`, apiRateLimitPerMinute, 60_000)) {
      return c.json({ error: tantraError("RATE_LIMITED", "Too many requests from this account; please wait a minute") }, 429);
    }
    await next();
  };

  const ownedProject = (projectId: string, userId: string) =>
    db.prepare("SELECT * FROM projects WHERE id = ? AND owner_id = ?").get(projectId, userId) as
      | Record<string, unknown>
      | undefined;

  const badJson = (c: Context) =>
    c.json({ error: tantraError("INVALID_ARGUMENT", "Malformed JSON request body") }, 400);

  const badSchema = (c: Context, issues: z.ZodIssue[]) =>
    c.json(
      {
        error: tantraError(
          "INVALID_ARGUMENT",
          issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
        ),
      },
      400,
    );

  // --- Health (compatible with both backend-ts clients & Tantra panel checks) ---
  app.get("/health", (c) =>
    c.json({
      ok: true,
      status: "ok",
      service: "kalantra-backend-ts",
      runtime: "node-sqlite",
      media: Boolean(mediaService),
      ffmpeg: hasFfmpeg,
      model: Boolean(options.gateway),
      voice: {
        stt: Boolean(options.gateway?.voice?.transcriber),
        tts: Boolean(options.gateway?.voice?.speech),
      },
      storage_driver: blobStore.driver,
      enterprise: {
        audit_chain: true,
        sso: true,
        scim: Boolean(process.env.SCIM_BEARER_TOKEN),
        marketplace: true,
        rooms: true,
        plugins: true,
      },
      tantra_gateway_url: tantraGatewayUrl,
    }),
  );

  // --- Auth ---
  const registerSchema = z.object({
    name: z.string().min(1).max(120),
    email: z.string().email(),
    password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
    device: z.string().default("desktop"),
  });

  app.post("/api/v1/auth/register", async (c) => {
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = registerSchema.safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    if (!hitRateLimit(db, `register:${clientIp(c)}`, registerRateLimitMax, 10 * 60_000)) {
      return tooMany(c, "Too many accounts created from this address; please wait");
    }

    const { name, password, device } = parsed.data;
    const email = parsed.data.email.toLowerCase();
    const weak = passwordProblem(password, { email, name }, minPasswordLength);
    if (weak) return c.json({ error: tantraError("INVALID_ARGUMENT", weak) }, 400);
    if (db.prepare("SELECT id FROM users WHERE email = ?").get(email)) {
      return c.json({ error: tantraError("INVALID_ARGUMENT", "Email already registered") }, 409);
    }

    const userId = makeId();
    const ts = nowIso();
    db.prepare("INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(
      userId,
      name,
      email,
      hashPassword(password),
      ts,
    );
    const { sessionId, token, expiresAt } = issueSession(userId, device);
    return c.json(
      {
        access_token: token,
        token_type: "bearer",
        session_id: sessionId,
        expires_at: expiresAt,
        user: { id: userId, name, email, plan: "studio", mfa_enabled: false, verified: false, created_at: ts },
      },
      201,
    );
  });

  const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
    device: z.string().default("desktop"),
  });

  app.post("/api/v1/auth/login", async (c) => {
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = loginSchema.safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);

    const email = parsed.data.email.toLowerCase();
    if (!checkLoginRateLimit(clientIp(c), email)) {
      const target = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: string } | undefined;
      if (target) {
        raiseAlert(
          db,
          {
            kind: "signin.failures",
            message: "Many sign-in attempts failed on your account. If that was not you, change your password.",
            userId: target.id,
            details: { address: clientIp(c) },
            dedupeKey: `signin.failures:${target.id}:${hourBucket()}`,
          },
          alertWebhook,
        );
      }
      return tooMany(c, "Too many login attempts; please wait");
    }

    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as Record<string, unknown> | undefined;
    if (!user || !verifyPassword(parsed.data.password, String(user.password_hash))) {
      return c.json({ error: tantraError("PERMISSION_DENIED", "Invalid email or password") }, 401);
    }

    const { sessionId, token, expiresAt } = issueSession(String(user.id), parsed.data.device);
    return c.json({
      access_token: token,
      token_type: "bearer",
      session_id: sessionId,
      expires_at: expiresAt,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        plan: user.plan,
        mfa_enabled: Boolean(user.mfa_enabled),
        verified: Boolean(user.verified),
        created_at: user.created_at,
      },
    });
  });

  app.post("/api/v1/auth/refresh", requireAuth, (c) => {
    const oldSessionId = c.get("sessionId");
    const userId = c.get("userId");
    const old = db.prepare("SELECT device FROM user_sessions WHERE id = ?").get(oldSessionId) as { device: string };
    db.prepare("UPDATE user_sessions SET revoked = 1 WHERE id = ?").run(oldSessionId);
    const { sessionId, token, expiresAt } = issueSession(userId, old.device);
    return c.json({ access_token: token, token_type: "bearer", session_id: sessionId, expires_at: expiresAt });
  });

  app.get("/api/v1/auth/me", requireAuth, (c) => {
    const user = db
      .prepare("SELECT id, name, email, plan, mfa_enabled, verified, created_at FROM users WHERE id = ?")
      .get(c.get("userId")) as Record<string, unknown>;
    return c.json({ ...user, mfa_enabled: Boolean(user.mfa_enabled), verified: Boolean(user.verified) });
  });

  // A project's uploaded and generated files live in one folder per project (ids are hex).
  const removeProjectFiles = (projectId: string) => {
    if (/^[A-Za-z0-9_-]+$/.test(projectId)) rmSync(join(mediaStorageDir, projectId), { recursive: true, force: true });
  };

  // Deleting an account asks for its password again (a stolen session alone cannot do it). It
  // removes the account's projects with their files, takes it off other projects, and leaves no
  // id in what others keep (revisions, model call costs). The only owner of an organisation hands
  // it over first, so no organisation is left without one.
  app.delete("/api/v1/auth/me", requireAuth, async (c) => {
    const userId = c.get("userId");
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z.object({ password: z.string().min(1).max(MAX_PASSWORD_LENGTH) }).safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const user = db.prepare("SELECT email, password_hash FROM users WHERE id = ?").get(userId) as
      | { email: string; password_hash: string }
      | undefined;
    if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
      return c.json({ error: tantraError("PERMISSION_DENIED", "The password is not right") }, 403);
    }
    const soleOwner = db
      .prepare(
        `SELECT o.name FROM organizations o JOIN org_members m ON m.org_id = o.id
         WHERE m.user_id = ? AND m.role = 'owner'
           AND (SELECT COUNT(*) FROM org_members x WHERE x.org_id = o.id AND x.role = 'owner') = 1`,
      )
      .all(userId) as Array<{ name: string }>;
    if (soleOwner.length > 0) {
      return c.json(
        {
          error: tantraError(
            "PRECONDITION_FAILED",
            `Make someone else an owner of ${soleOwner.map((o) => o.name).join(", ")} first`,
          ),
        },
        409,
      );
    }
    const projects = (db.prepare("SELECT id FROM projects WHERE owner_id = ?").all(userId) as Array<{ id: string }>).map((p) => p.id);
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM collaborators WHERE email = ? OR user_id = ?").run(user.email, userId);
      db.prepare("DELETE FROM project_locks WHERE holder_user_id = ?").run(userId);
      db.prepare("UPDATE project_revisions SET author_id = NULL WHERE author_id = ?").run(userId);
      db.prepare("UPDATE tantra_model_calls SET user_id = NULL WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM marketplace_templates WHERE author_id = ?").run(userId);
      db.prepare("DELETE FROM user_sessions WHERE user_id = ?").run(userId);
      // Projects (and through them media, jobs, comments, links, rooms) and memberships go with the account.
      db.prepare("DELETE FROM users WHERE id = ?").run(userId);
      appendAuditLog(db, null, "account.delete", `user:${userId}`, { projects: projects.length });
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    for (const pid of projects) removeProjectFiles(pid);
    return c.json({ ok: true, deleted: true, projects_deleted: projects.length });
  });

  // Everything the backend keeps about the account, as one JSON document (files themselves come
  // from each asset's download route).
  app.get("/api/v1/auth/me/export", requireAuth, (c) => {
    const userId = c.get("userId");
    const profile = db.prepare("SELECT id, name, email, plan, mfa_enabled, verified, created_at FROM users WHERE id = ?").get(userId) as
      | { email: string }
      | undefined;
    if (!profile) return c.json({ error: tantraError("PERMISSION_DENIED", "No such account") }, 404);
    const owned = "SELECT id FROM projects WHERE owner_id = ?";
    const all = (sql: string, ...args: string[]) => db.prepare(sql).all(...args);
    return c.json({
      exported_at: nowIso(),
      profile,
      sessions: all("SELECT id, device, expires_at, revoked, created_at FROM user_sessions WHERE user_id = ?", userId),
      organizations: all(
        "SELECT o.id, o.name, m.role FROM organizations o JOIN org_members m ON m.org_id = o.id WHERE m.user_id = ?",
        userId,
      ),
      projects: all("SELECT * FROM projects WHERE owner_id = ?", userId),
      collaborations: all("SELECT project_id, role, accepted_at, created_at FROM collaborators WHERE user_id = ?", userId),
      media: all(`SELECT id, project_id, filename, content_type, size_bytes, tags, created_at FROM media_assets WHERE project_id IN (${owned})`, userId),
      revisions: all(`SELECT * FROM project_revisions WHERE project_id IN (${owned}) OR author_id = ?`, userId, userId),
      comments: all(`SELECT * FROM review_comments WHERE project_id IN (${owned})`, userId),
      generation_jobs: all(`SELECT id, project_id, kind, provider, status, cost_usd, created_at FROM gen_jobs WHERE project_id IN (${owned})`, userId),
      model_calls: all("SELECT project_id, route, provider, model, input_tokens, output_tokens, cost_usd, created_at FROM tantra_model_calls WHERE user_id = ?", userId),
      templates: all("SELECT * FROM marketplace_templates WHERE author_id = ?", userId),
      activity: all("SELECT action, resource, details_json, created_at FROM audit_logs WHERE actor_user_id = ? ORDER BY seq", userId),
    });
  });

  app.get("/api/v1/auth/sessions", requireAuth, (c) => {
    const rows = db
      .prepare("SELECT id, device, expires_at, revoked, created_at FROM user_sessions WHERE user_id = ? ORDER BY created_at DESC")
      .all(c.get("userId")) as Array<Record<string, unknown>>;
    return c.json(rows.map((r) => ({ ...r, revoked: Boolean(r.revoked) })));
  });

  app.post("/api/v1/auth/sessions/:sessionId/revoke", requireAuth, (c) => {
    const sid = c.req.param("sessionId")!;
    const info = db
      .prepare("UPDATE user_sessions SET revoked = 1 WHERE id = ? AND user_id = ?")
      .run(sid, c.get("userId"));
    if (info.changes === 0) return c.json({ error: tantraError("INVALID_ARGUMENT", "Session not found") }, 404);
    const row = db
      .prepare("SELECT id, device, expires_at, revoked, created_at FROM user_sessions WHERE id = ?")
      .get(sid) as Record<string, unknown>;
    return c.json({ ...row, revoked: Boolean(row.revoked) });
  });

  // --- Projects, Branches, Revisions & Collaborators ---
  const projectCreateSchema = z.object({
    name: z.string().min(1).max(200),
    active_branch: z.string().default("main"),
    template_name: z.string().nullable().optional(),
    project_meta: z.record(z.string(), z.unknown()).default({}),
  });

  app.post("/api/v1/projects", requireAuth, async (c) => {
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = projectCreateSchema.safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const id = makeId();
    const ts = nowIso();
    const userId = c.get("userId");
    db.prepare(
      "INSERT INTO projects (id, owner_id, name, active_branch, template_name, project_meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(id, userId, parsed.data.name, parsed.data.active_branch, parsed.data.template_name ?? null, JSON.stringify(parsed.data.project_meta), ts, ts);
    db.prepare("INSERT INTO studio_governance (project_id, updated_at) VALUES (?, ?)").run(id, ts);
    return c.json(
      {
        id,
        owner_id: userId,
        name: parsed.data.name,
        active_branch: parsed.data.active_branch,
        template_name: parsed.data.template_name ?? null,
        review_download_allowed: false,
        project_meta: parsed.data.project_meta,
        created_at: ts,
        updated_at: ts,
      },
      201,
    );
  });

  app.get("/api/v1/projects", requireAuth, (c) => {
    const rows = db
      .prepare("SELECT * FROM projects WHERE owner_id = ? ORDER BY updated_at DESC")
      .all(c.get("userId")) as Array<Record<string, unknown>>;
    return c.json(
      rows.map((p) => ({
        ...p,
        review_download_allowed: Boolean(p.review_download_allowed),
        project_meta: JSON.parse(String(p.project_meta || "{}")),
      })),
    );
  });

  // Members read the project too (with their role): a collaborator who opens the owner's project
  // file keeps working on that backend project instead of making one of their own.
  app.get("/api/v1/projects/:projectId", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const role = projectRole(db, pid, c.get("userId"));
    const p = role ? (db.prepare("SELECT * FROM projects WHERE id = ?").get(pid) as Record<string, unknown>) : undefined;
    if (!p) return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    return c.json({
      ...p,
      role,
      review_download_allowed: Boolean(p.review_download_allowed),
      project_meta: JSON.parse(String(p.project_meta || "{}")),
    });
  });

  app.delete("/api/v1/projects/:projectId", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    if (!ownedProject(pid, c.get("userId"))) {
      return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    }
    db.prepare("DELETE FROM projects WHERE id = ?").run(pid);
    removeProjectFiles(pid);
    return c.body(null, 204);
  });

  // Invites, members, revisions and shared projects: ./collab.ts.
  app.route(
    "/",
    createCollabRoutes({ db, requireAuth, readJsonSafe, badJson, badSchema, tantraError, mediaStorageDir, emitCollab }),
  );

  // --- Review Comments & Approvals ---
  app.post("/api/v1/projects/:projectId/review/comments", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const gate = readGate(c, pid, c.get("userId"));
    if (gate) return gate;
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        author_name: z.string().min(1),
        frame: z.number().int().min(0).optional(),
        fps_num: z.number().int().positive().optional(),
        fps_den: z.number().int().positive().optional(),
        time_ticks: z.number().int().default(0),
        body: z.string().min(1),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const id = makeId();
    const ts = nowIso();
    db.prepare(
      "INSERT INTO review_comments (id, project_id, author_name, frame, fps_num, fps_den, time_ticks, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(id, pid, parsed.data.author_name, parsed.data.frame ?? null, parsed.data.fps_num ?? null, parsed.data.fps_den ?? null, parsed.data.time_ticks, parsed.data.body, ts);
    return c.json({ id, project_id: pid, ...parsed.data, resolved: false, created_at: ts }, 201);
  });

  app.get("/api/v1/projects/:projectId/review/comments", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const gate = readGate(c, pid, c.get("userId"));
    if (gate) return gate;
    const rows = db
      .prepare("SELECT * FROM review_comments WHERE project_id = ? ORDER BY COALESCE(frame, time_ticks) ASC, created_at ASC")
      .all(pid) as Array<Record<string, unknown>>;
    return c.json(rows.map((r) => ({ ...r, resolved: Boolean(r.resolved) })));
  });

  app.post("/api/v1/projects/:projectId/review/comments/:commentId/resolve", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const gate = editGate(c, pid, c.get("userId"));
    if (gate) return gate;
    const cid = c.req.param("commentId")!;
    const info = db.prepare("UPDATE review_comments SET resolved = 1 WHERE id = ? AND project_id = ?").run(cid, pid);
    if (info.changes === 0) return c.json({ error: tantraError("INVALID_ARGUMENT", "Comment not found") }, 404);
    const row = db.prepare("SELECT * FROM review_comments WHERE id = ?").get(cid) as Record<string, unknown>;
    return c.json({ ...row, resolved: Boolean(row.resolved) });
  });

  app.post("/api/v1/projects/:projectId/review/approvals", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const gate = readGate(c, pid, c.get("userId"));
    if (gate) return gate;
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({ reviewer_name: z.string().min(1), status: z.string().default("approved"), note: z.string().default("") })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const id = makeId();
    const ts = nowIso();
    db.prepare("INSERT INTO review_approvals (id, project_id, reviewer_name, status, note, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      id,
      pid,
      parsed.data.reviewer_name,
      parsed.data.status,
      parsed.data.note,
      ts,
    );
    return c.json({ id, project_id: pid, ...parsed.data, created_at: ts }, 201);
  });

  app.get("/api/v1/projects/:projectId/review/approvals", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const gate = readGate(c, pid, c.get("userId"));
    if (gate) return gate;
    return c.json(db.prepare("SELECT * FROM review_approvals WHERE project_id = ? ORDER BY created_at DESC").all(pid));
  });

  // --- Phase 4: Real-Time Bin/Sequence Locks & Collaboration SSE ---
  const purgeExpiredLocks = (projectId: string) => {
    db.prepare("DELETE FROM project_locks WHERE project_id = ? AND expires_at <= ?").run(projectId, nowIso());
  };

  app.get("/api/v1/projects/:projectId/locks", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    if (!canAccessProject(pid, c.get("userId"))) return c.json({ error: tantraError("PERMISSION_DENIED", "Project access denied") }, 403);
    purgeExpiredLocks(pid);
    return c.json(db.prepare("SELECT * FROM project_locks WHERE project_id = ? ORDER BY resource_key ASC").all(pid));
  });

  app.post("/api/v1/projects/:projectId/locks", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const userId = c.get("userId");
    if (!canAccessProject(pid, userId)) return c.json({ error: tantraError("PERMISSION_DENIED", "Project access denied") }, 403);
    if (!canEditProject(pid, userId)) return c.json({ error: tantraError("PERMISSION_DENIED", "Reviewers can only read this project") }, 403);
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        resource_key: z.string().min(1).max(160),
        ttl_seconds: z.number().int().min(30).max(3600).default(300),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    purgeExpiredLocks(pid);
    const existing = db
      .prepare("SELECT * FROM project_locks WHERE project_id = ? AND resource_key = ?")
      .get(pid, parsed.data.resource_key) as Record<string, unknown> | undefined;
    if (existing && String(existing.holder_user_id) !== userId) {
      return c.json(
        {
          error: tantraError("INVALID_ARGUMENT", `Locked by ${String(existing.holder_name)}`),
          lock: existing,
        },
        409,
      );
    }
    const user = db.prepare("SELECT name FROM users WHERE id = ?").get(userId) as { name: string } | undefined;
    const holderName = user?.name ?? "Editor";
    const ts = nowIso();
    const expiresAt = new Date(Date.now() + parsed.data.ttl_seconds * 1000).toISOString();
    db.prepare(
      `INSERT INTO project_locks (project_id, resource_key, holder_user_id, holder_name, acquired_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id, resource_key) DO UPDATE SET holder_name = excluded.holder_name, expires_at = excluded.expires_at`,
    ).run(pid, parsed.data.resource_key, userId, holderName, ts, expiresAt);
    const lock = { project_id: pid, resource_key: parsed.data.resource_key, holder_user_id: userId, holder_name: holderName, acquired_at: ts, expires_at: expiresAt };
    emitCollab(pid, "lock.updated", { action: "acquired", lock });
    return c.json(lock);
  });

  app.delete("/api/v1/projects/:projectId/locks/:resourceKey", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const userId = c.get("userId");
    const resourceKey = c.req.param("resourceKey")!;
    if (!canAccessProject(pid, userId)) return c.json({ error: tantraError("PERMISSION_DENIED", "Project access denied") }, 403);
    if (!canEditProject(pid, userId)) return c.json({ error: tantraError("PERMISSION_DENIED", "Reviewers can only read this project") }, 403);
    const existing = db
      .prepare("SELECT * FROM project_locks WHERE project_id = ? AND resource_key = ?")
      .get(pid, resourceKey) as Record<string, unknown> | undefined;
    if (!existing) return c.body(null, 204);
    const isOwner = Boolean(ownedProject(pid, userId));
    if (!isOwner && String(existing.holder_user_id) !== userId) {
      return c.json({ error: tantraError("PERMISSION_DENIED", "Only the lock holder or project owner can release this lock") }, 403);
    }
    db.prepare("DELETE FROM project_locks WHERE project_id = ? AND resource_key = ?").run(pid, resourceKey);
    emitCollab(pid, "lock.updated", { action: "released", resource_key: resourceKey });
    return c.body(null, 204);
  });

  app.get("/api/v1/projects/:projectId/events", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    if (!canAccessProject(pid, c.get("userId"))) return c.json({ error: tantraError("PERMISSION_DENIED", "Project access denied") }, 403);
    return streamSSE(c, async (stream) => {
      const closed = new Promise<void>((resolve) => stream.onAbort(resolve));
      const listener = (ev: { type: string; data: unknown }) => {
        void stream.writeSSE({ event: ev.type, data: JSON.stringify(ev.data) }).catch(() => undefined);
      };
      let set = collabListeners.get(pid);
      if (!set) {
        set = new Set();
        collabListeners.set(pid, set);
      }
      set.add(listener);
      const keepAlive = setInterval(() => void stream.write(": keep-alive\n\n").catch(() => undefined), 15_000);
      try {
        await closed;
      } finally {
        clearInterval(keepAlive);
        set.delete(listener);
        if (set.size === 0) collabListeners.delete(pid);
      }
    });
  });

  // --- Phase 4: Shareable Client Review Links (hashed token, expiring, public review endpoints) ---
  app.post("/api/v1/projects/:projectId/review/links", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const userId = c.get("userId");
    const gate = editGate(c, pid, userId);
    if (gate) return gate;
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        label: z.string().min(1).max(120).default("Client Review"),
        allow_download: z.boolean().default(false),
        watermark: z.boolean().default(true),
        expires_hours: z.number().int().min(1).max(24 * 90).default(24 * 7),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const id = makeId();
    const token = makeToken();
    const ts = nowIso();
    const expiresAt = new Date(Date.now() + parsed.data.expires_hours * 3_600_000).toISOString();
    db.prepare(
      `INSERT INTO review_links (id, project_id, token_hash, label, allow_download, watermark, expires_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, pid, hashToken(token), parsed.data.label, Number(parsed.data.allow_download), Number(parsed.data.watermark), expiresAt, userId, ts);
    return c.json(
      {
        id,
        project_id: pid,
        token,
        // The reviewer's page; its data is at /api/v1/review/:token.
        share_path: `/review/${token}`,
        label: parsed.data.label,
        allow_download: parsed.data.allow_download,
        watermark: parsed.data.watermark,
        expires_at: expiresAt,
        revoked: false,
        created_at: ts,
      },
      201,
    );
  });

  app.get("/api/v1/projects/:projectId/review/links", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const gate = readGate(c, pid, c.get("userId"));
    if (gate) return gate;
    const rows = db
      .prepare("SELECT id, project_id, label, allow_download, watermark, expires_at, created_by, revoked, created_at FROM review_links WHERE project_id = ? ORDER BY created_at DESC")
      .all(pid) as Array<Record<string, unknown>>;
    return c.json(
      rows.map((r) => ({ ...r, allow_download: Boolean(r.allow_download), watermark: Boolean(r.watermark), revoked: Boolean(r.revoked) })),
    );
  });

  app.post("/api/v1/projects/:projectId/review/links/:linkId/revoke", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const gate = editGate(c, pid, c.get("userId"));
    if (gate) return gate;
    const info = db.prepare("UPDATE review_links SET revoked = 1 WHERE id = ? AND project_id = ?").run(c.req.param("linkId")!, pid);
    if (info.changes === 0) return c.json({ error: tantraError("INVALID_ARGUMENT", "Review link not found") }, 404);
    return c.json({ ok: true, revoked: true });
  });

  const resolveReviewLink = (token: string): Record<string, unknown> | undefined => {
    const link = db
      .prepare("SELECT * FROM review_links WHERE token_hash = ? AND revoked = 0")
      .get(hashToken(token)) as Record<string, unknown> | undefined;
    if (!link) return undefined;
    if (Date.parse(String(link.expires_at)) <= Date.now()) return undefined;
    return link;
  };

  /** The project's latest review copy: its newest media asset tagged "review". */
  const latestReviewCopy = (projectId: string) =>
    db
      .prepare("SELECT * FROM media_assets WHERE project_id = ? AND tags LIKE '%\"review\"%' ORDER BY created_at DESC LIMIT 1")
      .get(projectId) as Record<string, unknown> | undefined;

  // A stored file as a response, streamed, with byte ranges (players seek; downloads resume).
  const streamFile = (c: Context, fullPath: string, asset: Record<string, unknown>, disposition: "inline" | "attachment") => {
    const size = statSync(fullPath).size;
    // Stored files never change in place (a new upload is a new asset), so the asset id is a
    // strong ETag; a resumed download sends it in If-Range and gets the whole file if it differs.
    const etag = `"${String(asset.id)}-${size}"`;
    const headers: Record<string, string> = {
      etag,
      "content-type": String(asset.content_type),
      "accept-ranges": "bytes",
      "cache-control": "no-store",
      "content-disposition": `${disposition}; filename="${String(asset.filename).replace(/["\r\n]/g, "")}"`,
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("range") ?? "");
    const ifRange = c.req.header("if-range");
    if (range && (range[1] || range[2]) && (!ifRange || ifRange === etag)) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start >= size || start > end) {
        return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
      }
      const body = Readable.toWeb(createReadStream(fullPath, { start, end })) as ReadableStream;
      return new Response(body, {
        status: 206,
        headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) },
      });
    }
    const body = Readable.toWeb(createReadStream(fullPath)) as ReadableStream;
    return new Response(body, { status: 200, headers: { ...headers, "content-length": String(size) } });
  };

  // The reviewer's page (review-page.ts): static; its script reads the routes below with the token.
  app.get("/review/:token", (c) => {
    const nonce = makeToken().slice(0, 32);
    return c.html(reviewPageHtml(nonce), 200, {
      "content-security-policy": reviewPageCsp(nonce),
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    });
  });

  // The review copy itself, for the page's player: ranges, so the reviewer can seek.
  app.get("/api/v1/review/:token/media", (c) => {
    const link = resolveReviewLink(c.req.param("token")!);
    if (!link) return c.json({ error: tantraError("PERMISSION_DENIED", "Review link is invalid, revoked, or expired") }, 401);
    const asset = latestReviewCopy(String(link.project_id));
    if (!asset) return c.json({ error: tantraError("INVALID_ARGUMENT", "No review copy has been shared yet") }, 404);
    const fullPath = join(mediaStorageDir, String(asset.storage_key));
    if (!existsSync(fullPath)) return c.json({ error: tantraError("INTERNAL_ERROR", "Review copy missing on disk") }, 404);
    return streamFile(c, fullPath, asset, link.allow_download ? "attachment" : "inline");
  });

  app.get("/api/v1/review/:token", (c) => {
    const link = resolveReviewLink(c.req.param("token")!);
    if (!link) return c.json({ error: tantraError("PERMISSION_DENIED", "Review link is invalid, revoked, or expired") }, 401);
    const pid = String(link.project_id);
    const copy = latestReviewCopy(pid);
    const project = db.prepare("SELECT id, name, active_branch, updated_at FROM projects WHERE id = ?").get(pid);
    const comments = (
      db.prepare("SELECT * FROM review_comments WHERE project_id = ? ORDER BY COALESCE(frame, time_ticks) ASC, created_at ASC").all(pid) as Array<
        Record<string, unknown>
      >
    ).map((r) => ({ ...r, resolved: Boolean(r.resolved) }));
    const approvals = db.prepare("SELECT * FROM review_approvals WHERE project_id = ? ORDER BY created_at DESC").all(pid);
    return c.json({
      project,
      label: link.label,
      allow_download: Boolean(link.allow_download),
      watermark: Boolean(link.watermark),
      expires_at: link.expires_at,
      media: copy
        ? { filename: copy.filename, content_type: copy.content_type, size_bytes: copy.size_bytes, created_at: copy.created_at }
        : null,
      comments,
      approvals,
    });
  });

  // Reviewers are not signed in: each link takes a bounded number of comments and approvals.
  const reviewFlood = (link: Record<string, unknown>) => !hitRateLimit(db, `review:${String(link.id)}`, reviewRateLimitMax, 10 * 60_000);

  app.post("/api/v1/review/:token/comments", async (c) => {
    const link = resolveReviewLink(c.req.param("token")!);
    if (!link) return c.json({ error: tantraError("PERMISSION_DENIED", "Review link is invalid, revoked, or expired") }, 401);
    if (reviewFlood(link)) return tooMany(c, "Too many comments on this link; please wait a few minutes");
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        author_name: z.string().min(1).max(120),
        frame: z.number().int().min(0).optional(),
        fps_num: z.number().int().positive().optional(),
        fps_den: z.number().int().positive().optional(),
        time_ticks: z.number().int().default(0),
        body: z.string().min(1).max(2000),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const pid = String(link.project_id);
    const id = makeId();
    const ts = nowIso();
    db.prepare(
      "INSERT INTO review_comments (id, project_id, author_name, frame, fps_num, fps_den, time_ticks, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(id, pid, parsed.data.author_name, parsed.data.frame ?? null, parsed.data.fps_num ?? null, parsed.data.fps_den ?? null, parsed.data.time_ticks, parsed.data.body, ts);
    const comment = { id, project_id: pid, ...parsed.data, resolved: false, created_at: ts };
    emitCollab(pid, "comment.created", comment);
    return c.json(comment, 201);
  });

  app.post("/api/v1/review/:token/approve", async (c) => {
    const link = resolveReviewLink(c.req.param("token")!);
    if (!link) return c.json({ error: tantraError("PERMISSION_DENIED", "Review link is invalid, revoked, or expired") }, 401);
    if (reviewFlood(link)) return tooMany(c, "Too many approvals on this link; please wait a few minutes");
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        reviewer_name: z.string().min(1).max(120),
        status: z.enum(["approved", "changes_requested"]).default("approved"),
        note: z.string().max(1000).default(""),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const pid = String(link.project_id);
    const id = makeId();
    const ts = nowIso();
    db.prepare("INSERT INTO review_approvals (id, project_id, reviewer_name, status, note, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      id,
      pid,
      parsed.data.reviewer_name,
      parsed.data.status,
      parsed.data.note,
      ts,
    );
    const approval = { id, project_id: pid, ...parsed.data, created_at: ts };
    emitCollab(pid, "approval.updated", approval);
    return c.json(approval, 201);
  });

  // --- Governance (cloud AI consent, local-only, monthly USD budget) ---
  // Every member reads the project's policy (Tantra and media jobs follow it for everyone);
  // only the owner changes it, and each change goes to the audit log.
  app.get("/api/v1/projects/:projectId/governance", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const role = projectRole(db, pid, c.get("userId"));
    if (!role) return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    const g = db.prepare("SELECT * FROM studio_governance WHERE project_id = ?").get(pid) as Record<string, unknown>;
    return c.json({
      project_id: pid,
      role,
      local_only_ai: Boolean(g.local_only_ai),
      local_only_project: Boolean(g.local_only_project),
      cloud_consent_granted: Boolean(g.cloud_consent_granted),
      training_opt_out: Boolean(g.training_opt_out),
      monthly_budget_usd: Number(g.monthly_budget_usd),
      monthly_spent_usd: monthlySpendUsd(db, pid),
      tantra_max_mode: isMode(g.tantra_max_mode) ? g.tantra_max_mode : "autopilot",
      updated_at: g.updated_at,
    });
  });

  app.patch("/api/v1/projects/:projectId/governance", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const role = projectRole(db, pid, c.get("userId"));
    if (!role) return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    if (role !== "owner") return c.json({ error: tantraError("PERMISSION_DENIED", "Only the project owner changes its AI policy") }, 403);
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        local_only_ai: z.boolean().optional(),
        local_only_project: z.boolean().optional(),
        cloud_consent_granted: z.boolean().optional(),
        training_opt_out: z.boolean().optional(),
        monthly_budget_usd: z.number().min(0).optional(),
        tantra_max_mode: z.enum(["assistant", "copilot", "autopilot"]).optional(),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const cur = db.prepare("SELECT * FROM studio_governance WHERE project_id = ?").get(pid) as Record<string, unknown>;
    const ts = nowIso();
    const next = {
      local_only_ai: parsed.data.local_only_ai ?? Boolean(cur.local_only_ai),
      local_only_project: parsed.data.local_only_project ?? Boolean(cur.local_only_project),
      cloud_consent_granted: parsed.data.cloud_consent_granted ?? Boolean(cur.cloud_consent_granted),
      training_opt_out: parsed.data.training_opt_out ?? Boolean(cur.training_opt_out),
      monthly_budget_usd: parsed.data.monthly_budget_usd ?? Number(cur.monthly_budget_usd),
      tantra_max_mode: parsed.data.tantra_max_mode ?? (isMode(cur.tantra_max_mode) ? cur.tantra_max_mode : "autopilot"),
    };
    db.prepare(
      "UPDATE studio_governance SET local_only_ai=?, local_only_project=?, cloud_consent_granted=?, training_opt_out=?, monthly_budget_usd=?, tantra_max_mode=?, updated_at=? WHERE project_id=?",
    ).run(Number(next.local_only_ai), Number(next.local_only_project), Number(next.cloud_consent_granted), Number(next.training_opt_out), next.monthly_budget_usd, next.tantra_max_mode, ts, pid);
    appendAuditLog(db, c.get("userId"), "project.governance.update", `project:${pid}`, parsed.data);
    return c.json({ project_id: pid, role, ...next, monthly_spent_usd: monthlySpendUsd(db, pid), updated_at: ts });
  });

  // --- QC Reports ---
  app.post("/api/v1/projects/:projectId/qc", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const gate = editGate(c, pid, c.get("userId"));
    if (gate) return gate;
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        sequence_name: z.string().min(1),
        integrated_lufs: z.number().default(-14.0),
        true_peak_db: z.number().default(-1.0),
        black_frames: z.number().int().default(0),
        frozen_frames: z.number().int().default(0),
        caption_issues: z.number().int().default(0),
        passed: z.boolean().default(true),
        sha256: z.string().default(""),
        issues: z.array(z.record(z.string(), z.unknown())).default([]),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const id = makeId();
    const ts = nowIso();
    db.prepare(
      "INSERT INTO qc_reports (id, project_id, sequence_name, integrated_lufs, true_peak_db, black_frames, frozen_frames, caption_issues, passed, sha256, issues, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      id,
      pid,
      parsed.data.sequence_name,
      parsed.data.integrated_lufs,
      parsed.data.true_peak_db,
      parsed.data.black_frames,
      parsed.data.frozen_frames,
      parsed.data.caption_issues,
      Number(parsed.data.passed),
      parsed.data.sha256,
      JSON.stringify(parsed.data.issues),
      ts,
    );
    return c.json({ id, project_id: pid, ...parsed.data, created_at: ts }, 201);
  });

  app.get("/api/v1/projects/:projectId/qc", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const gate = readGate(c, pid, c.get("userId"));
    if (gate) return gate;
    const rows = db
      .prepare("SELECT * FROM qc_reports WHERE project_id = ? ORDER BY created_at DESC")
      .all(pid) as Array<Record<string, unknown>>;
    return c.json(rows.map((r) => ({ ...r, passed: Boolean(r.passed), issues: JSON.parse(String(r.issues || "[]")) })));
  });

  // --- Media Assets (upload / list / download) ---
  app.post("/api/v1/projects/:projectId/media", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const role = projectRole(db, pid, c.get("userId"));
    if (!role) return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    if (!canEdit(role)) return c.json({ error: tantraError("PERMISSION_DENIED", "Reviewers cannot add media") }, 403);
    const declared = Number(c.req.header("content-length") ?? "0");
    if (declared > maxMediaBytes) return c.json({ error: tantraError("INVALID_ARGUMENT", "The file is too large") }, 413);
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) {
      return c.json({ error: tantraError("INVALID_ARGUMENT", "Multipart 'file' field is required") }, 400);
    }
    const safeName = basename(file.name || "upload.bin");
    const relKey = join(pid, `${makeId()}_${safeName}`);
    const fullPath = join(mediaStorageDir, relKey);
    mkdirSync(join(mediaStorageDir, pid), { recursive: true });
    const bytes = new Uint8Array(await file.arrayBuffer());
    writeFileSync(fullPath, bytes);

    const id = makeId();
    const ts = nowIso();
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    db.prepare(
      "INSERT INTO media_assets (id, project_id, filename, content_type, size_bytes, storage_key, sha256, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(id, pid, safeName, file.type || "application/octet-stream", bytes.byteLength, relKey, sha256, c.get("userId"), ts);
    emitCollab(pid, "media.added", { id, filename: safeName });
    return c.json(
      { id, project_id: pid, filename: safeName, content_type: file.type || "application/octet-stream", size_bytes: bytes.byteLength, sha256, tags: [], prod_meta: {}, created_at: ts },
      201,
    );
  });

  // A large file, sent as the raw request body and written to disk as it arrives (no multipart,
  // nothing held in memory); its SHA-256 is computed on the way.
  app.post("/api/v1/projects/:projectId/media/file", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const userId = c.get("userId");
    const role = projectRole(db, pid, userId);
    if (!role || !/^[A-Za-z0-9_-]+$/.test(pid)) return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    if (!canEdit(role)) return c.json({ error: tantraError("PERMISSION_DENIED", "Reviewers cannot add media") }, 403);
    const safeName = basename((c.req.query("name") ?? "").replace(/[\\/"\r\n]/g, "_")).trim().slice(0, 200);
    if (!safeName) return c.json({ error: tantraError("INVALID_ARGUMENT", "A file name is required") }, 400);
    const contentType = (c.req.query("type") ?? "").trim().slice(0, 100) || "application/octet-stream";
    const fingerprint = cleanFingerprint(c.req.query("fingerprint"));
    const prodMeta = fingerprint ? { fingerprint } : {};
    const tags = (c.req.query("tags") ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter((t) => t && t.length <= 64)
      .slice(0, 50);
    const declared = Number(c.req.header("content-length") ?? "0");
    if (declared > maxMediaBytes) return c.json({ error: tantraError("INVALID_ARGUMENT", "The file is too large") }, 413);
    const body = c.req.raw.body;
    if (!body) return c.json({ error: tantraError("INVALID_ARGUMENT", "The file is empty") }, 400);
    const id = makeId();
    const relKey = join(pid, `${id}_${safeName}`);
    const fullPath = join(mediaStorageDir, relKey);
    const partial = `${fullPath}.part`;
    mkdirSync(join(mediaStorageDir, pid), { recursive: true });
    const hash = createHash("sha256");
    const out = createWriteStream(partial);
    let size = 0;
    let tooLarge = false;
    try {
      const reader = body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxMediaBytes) {
          tooLarge = true;
          await reader.cancel().catch(() => undefined);
          break;
        }
        hash.update(value);
        if (!out.write(value)) await new Promise<void>((resolve) => out.once("drain", () => resolve()));
      }
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    } catch {
      out.destroy();
      rmSync(partial, { force: true });
      return c.json({ error: tantraError("INVALID_ARGUMENT", "The upload stopped before the end") }, 400);
    }
    if (tooLarge || size === 0) {
      rmSync(partial, { force: true });
      return tooLarge
        ? c.json({ error: tantraError("INVALID_ARGUMENT", "The file is too large") }, 413)
        : c.json({ error: tantraError("INVALID_ARGUMENT", "The file is empty") }, 400);
    }
    renameSync(partial, fullPath);
    const sha256 = hash.digest("hex");
    const ts = nowIso();
    db.prepare(
      "INSERT INTO media_assets (id, project_id, filename, content_type, size_bytes, storage_key, tags, prod_meta, sha256, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(id, pid, safeName, contentType, size, relKey, JSON.stringify(tags), JSON.stringify(prodMeta), sha256, userId, ts);
    emitCollab(pid, "media.added", { id, filename: safeName });
    return c.json({ id, project_id: pid, filename: safeName, content_type: contentType, size_bytes: size, sha256, tags, prod_meta: prodMeta, created_at: ts }, 201);
  });

  // Resumable uploads (`media-uploads.ts`): an upload is opened, filled from an offset, and
  // continued after a stopped transfer.
  app.route(
    "/",
    createMediaUploadRoutes({ db, requireAuth, readJsonSafe, badJson, badSchema, tantraError, mediaStorageDir, maxMediaBytes, emitCollab }),
  );

  app.delete("/api/v1/projects/:projectId/media/:assetId", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const role = projectRole(db, pid, c.get("userId"));
    if (!role) return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    if (!canEdit(role)) return c.json({ error: tantraError("PERMISSION_DENIED", "Reviewers cannot remove media") }, 403);
    const asset = db.prepare("SELECT storage_key FROM media_assets WHERE id = ? AND project_id = ?").get(c.req.param("assetId")!, pid) as
      | { storage_key: string }
      | undefined;
    if (!asset) return c.json({ error: tantraError("INVALID_ARGUMENT", "Asset not found") }, 404);
    db.prepare("DELETE FROM media_assets WHERE id = ? AND project_id = ?").run(c.req.param("assetId")!, pid);
    rmSync(join(mediaStorageDir, asset.storage_key), { force: true });
    emitCollab(pid, "media.removed", { id: c.req.param("assetId")! });
    return c.json({ ok: true });
  });

  app.get("/api/v1/projects/:projectId/media", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    if (!canAccessProject(pid, c.get("userId"))) return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    const rows = db
      .prepare("SELECT id, project_id, filename, content_type, size_bytes, sha256, tags, prod_meta, created_at FROM media_assets WHERE project_id = ? ORDER BY created_at DESC")
      .all(pid) as Array<Record<string, unknown>>;
    return c.json(rows.map((r) => ({ ...r, tags: JSON.parse(String(r.tags || "[]")), prod_meta: JSON.parse(String(r.prod_meta || "{}")) })));
  });

  app.get("/api/v1/projects/:projectId/media/search", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    if (!canAccessProject(pid, c.get("userId"))) return c.json({ error: tantraError("PERMISSION_DENIED", "Project access denied") }, 403);
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    const originFilter = (c.req.query("origin") ?? "").trim().toLowerCase();
    const rows = db
      .prepare("SELECT id, project_id, filename, content_type, size_bytes, tags, prod_meta, created_at FROM media_assets WHERE project_id = ? ORDER BY created_at DESC")
      .all(pid) as Array<Record<string, unknown>>;
    const results = rows
      .map((r) => ({
        ...r,
        filename: String(r.filename ?? ""),
        tags: JSON.parse(String(r.tags || "[]")) as string[],
        prod_meta: JSON.parse(String(r.prod_meta || "{}")) as Record<string, unknown>,
      }))
      .filter((r) => {
        if (originFilter) {
          const origin = String(r.prod_meta.origin ?? "uploaded").toLowerCase();
          if (origin !== originFilter) return false;
        }
        if (!q) return true;
        const haystack = `${r.filename} ${r.tags.join(" ")} ${JSON.stringify(r.prod_meta)}`.toLowerCase();
        return haystack.includes(q);
      });
    return c.json({ query: q, count: results.length, items: results });
  });

  app.patch("/api/v1/projects/:projectId/media/:assetId/tags", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const aid = c.req.param("assetId")!;
    if (!canEditProject(pid, c.get("userId"))) return c.json({ error: tantraError("PERMISSION_DENIED", "Project access denied") }, 403);
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        tags: z.array(z.string().min(1).max(64)).max(50).optional(),
        prod_meta: z.record(z.string(), z.unknown()).optional(),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const cur = db.prepare("SELECT tags, prod_meta FROM media_assets WHERE id = ? AND project_id = ?").get(aid, pid) as
      | { tags: string; prod_meta: string }
      | undefined;
    if (!cur) return c.json({ error: tantraError("INVALID_ARGUMENT", "Asset not found") }, 404);
    const nextTags = parsed.data.tags ?? (JSON.parse(cur.tags || "[]") as string[]);
    const nextMeta = parsed.data.prod_meta
      ? { ...(JSON.parse(cur.prod_meta || "{}") as Record<string, unknown>), ...parsed.data.prod_meta }
      : (JSON.parse(cur.prod_meta || "{}") as Record<string, unknown>);
    db.prepare("UPDATE media_assets SET tags = ?, prod_meta = ? WHERE id = ? AND project_id = ?").run(
      JSON.stringify(nextTags),
      JSON.stringify(nextMeta),
      aid,
      pid,
    );
    emitCollab(pid, "media.updated", { id: aid, tags: nextTags });
    return c.json({ id: aid, project_id: pid, tags: nextTags, prod_meta: nextMeta });
  });

  app.get("/api/v1/projects/:projectId/media/:assetId/download", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    if (!canAccessProject(pid, c.get("userId"))) return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    const asset = db
      .prepare("SELECT * FROM media_assets WHERE id = ? AND project_id = ?")
      .get(c.req.param("assetId")!, pid) as Record<string, unknown> | undefined;
    if (!asset) return c.json({ error: tantraError("INVALID_ARGUMENT", "Asset not found") }, 404);
    const fullPath = join(mediaStorageDir, String(asset.storage_key));
    if (!existsSync(fullPath)) return c.json({ error: tantraError("INTERNAL_ERROR", "Asset file missing on disk") }, 404);
    return streamFile(c, fullPath, asset, "attachment");
  });

  // --- Shared Auth & Project Membership Check (owner or collaborator) ---
  // Owners and collaborators who accepted an invite; editing (and spending) needs owner or editor.
  const canAccessProject = (projectId: string, userId: string): boolean => projectRole(db, projectId, userId) !== null;
  const canEditProject = (projectId: string, userId: string): boolean => canEdit(projectRole(db, projectId, userId));
  /** 404 without access; with `editGate`, 403 for reviewers. Undefined when the caller may go on. */
  const readGate = (c: Context, pid: string, userId: string) =>
    canAccessProject(pid, userId) ? undefined : c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
  const editGate = (c: Context, pid: string, userId: string) =>
    readGate(c, pid, userId) ?? (canEditProject(pid, userId) ? undefined : c.json({ error: tantraError("PERMISSION_DENIED", "Reviewers cannot do this") }, 403));

  const sessionFromRequest = (req: Request): { userId: string; sessionId: string; projectId?: string } | null => {
    const auth = req.headers.get("authorization");
    if (!auth?.startsWith("Bearer ")) return null;
    const sess = db
      .prepare("SELECT id, user_id, expires_at FROM user_sessions WHERE token_hash = ? AND revoked = 0")
      .get(hashToken(auth.slice(7).trim())) as { id: string; user_id: string; expires_at: string } | undefined;
    if (!sess || Date.parse(sess.expires_at) <= Date.now()) return null;
    const headerProj = req.headers.get("x-kalantra-project-id")?.trim();
    return { userId: sess.user_id, sessionId: sess.id, ...(headerProj ? { projectId: headerProj } : {}) };
  };

  const authorize: Authorize = (req, ctx) => {
    const sess = sessionFromRequest(req);
    if (!sess) return null;
    const projectId = ctx?.projectId ?? sess.projectId;
    if (projectId && !canAccessProject(projectId, sess.userId)) return null;
    // Reviewers read Tantra's history; writing it is editing.
    if (projectId && req.method !== "GET" && !canEditProject(projectId, sess.userId)) return null;
    return { id: sess.userId, ...(projectId ? { projectId } : {}) };
  };

  // Persist generated media files into `media_assets` so they show in the library & survive restarts.
  const persistGeneratedAssets = (projectId: string, _jobId: string, result: { assetIds: string[] }) => {
    if (!mediaService) return;
    for (const assetId of result.assetIds) {
      void (async () => {
        try {
          const metaRes = await mediaService.routes.request(`/v1/projects/${projectId}/assets/${assetId}`);
          if (!metaRes.ok) return;
          const meta = (await metaRes.json()) as { id: string; label?: string; type?: string; provenance?: Record<string, unknown> };
          const fileRes = await mediaService.routes.request(`/v1/projects/${projectId}/assets/${assetId}/file`);
          if (!fileRes.ok) return;
          const contentType = fileRes.headers.get("content-type") ?? "application/octet-stream";
          const ext = contentType.includes("png")
            ? ".png"
            : contentType.includes("jpeg")
              ? ".jpg"
              : contentType.includes("wav")
                ? ".wav"
                : contentType.includes("mpeg")
                  ? ".mp3"
                  : contentType.includes("mp4")
                    ? ".mp4"
                    : ".bin";
          const safeName = basename(`${meta.label || assetId}${ext}`).replace(/[^a-zA-Z0-9._-]/g, "_");
          const relKey = join(projectId, `gen_${assetId}_${safeName}`);
          mkdirSync(join(mediaStorageDir, projectId), { recursive: true });
          const bytes = new Uint8Array(await fileRes.arrayBuffer());
          writeFileSync(join(mediaStorageDir, relKey), bytes);
          const already = db.prepare("SELECT id FROM media_assets WHERE id = ?").get(assetId);
          if (!already) {
            db.prepare(
              "INSERT INTO media_assets (id, project_id, filename, content_type, size_bytes, storage_key, tags, prod_meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            ).run(
              assetId,
              projectId,
              safeName,
              contentType,
              bytes.byteLength,
              relKey,
              JSON.stringify(["generated", "ai"]),
              JSON.stringify({ origin: "generated", type: meta.type ?? "unknown", provenance: meta.provenance ?? {} }),
              nowIso(),
            );
          }
        } catch {
          // Non-fatal: asset stays downloadable through /v1/projects/:id/assets/:assetId/file.
        }
      })();
    }
  };

  // --- Standard Tantra Media Job API (`/v1/jobs`, `/v1/projects/:projectId/jobs/events`, media snapshot/assets) ---
  const mediaPort = createDbMediaToolsPort(db, {
    ...(mediaService ? { service: mediaService, onJobSucceeded: persistGeneratedAssets } : {}),
    allowQueuedWithoutEngine: options.allowQueuedWithoutEngine ?? false,
    onSpend: (projectId) => checkSpendAlerts(db, projectId, alertWebhook),
  });

  app.use("/v1/*", async (c, next) => {
    if (c.req.method === "OPTIONS") return next();
    return requireAuth(c, next);
  });
  app.use("/v1/projects/:projectId/*", async (c, next) => {
    if (c.req.method === "OPTIONS") return next();
    const pid = c.req.param("projectId")!;
    if (!canAccessProject(pid, c.get("userId"))) {
      return c.json({ error: tantraError("PERMISSION_DENIED", "Project access denied") }, 403);
    }
    // Snapshots, Tantra writes and the like change the project: owners and editors only.
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && !canEditProject(pid, c.get("userId"))) {
      return c.json({ error: tantraError("PERMISSION_DENIED", "Reviewers can only read this project") }, 403);
    }
    await next();
  });
  app.use("/v1/jobs", async (c, next) => {
    if (c.req.method === "POST") {
      const cloned = (await c.req.raw.clone().json().catch(() => null)) as {
        projectId?: string;
        kind?: MediaJobKind;
        maxCostUsd?: number;
      } | null;
      if (cloned?.projectId && !canEditProject(String(cloned.projectId), c.get("userId"))) {
        return c.json({ error: tantraError("PERMISSION_DENIED", "Project access denied") }, 403);
      }
      // Tantra's jobs: a job with a spend cap is Autopilot running it without asking (the panel
      // sets one only then); without one, the user approved it.
      if (cloned?.projectId && cloned.kind) {
        const refused = tantraRefusal(
          c,
          String(cloned.projectId),
          jobActionClass(cloned.kind),
          cloned.maxCostUsd === undefined,
        );
        if (refused) return refused;
      }
    }
    await next();
  });
  const checkJobAccess = async (c: Context<{ Variables: Vars }>, next: () => Promise<void>) => {
    if (c.req.method === "OPTIONS") return next();
    const jid = c.req.param("jobId")!;
    const row = db.prepare("SELECT project_id FROM gen_jobs WHERE id = ?").get(jid) as { project_id: string } | undefined;
    // Every job this backend runs has a gen_jobs row: an id without one is refused here, before
    // any other route could answer for it.
    if (!row) return c.json({ error: tantraError("JOB_NOT_FOUND", `Job ${jid} does not exist.`) }, 404);
    if (!canAccessProject(row.project_id, c.get("userId"))) {
      return c.json({ error: tantraError("PERMISSION_DENIED", "Project access denied") }, 403);
    }
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && !canEditProject(row.project_id, c.get("userId"))) {
      return c.json({ error: tantraError("PERMISSION_DENIED", "Reviewers can only read this project") }, 403);
    }
    await next();
  };
  app.use("/v1/jobs/:jobId", checkJobAccess);
  app.use("/v1/jobs/:jobId/*", checkJobAccess);

  app.route("/", createJobRoutes(mediaPort, { estimateCostUsd: (r) => estimateJobCostUsd(r, mediaService) }));
  if (mediaService) {
    app.route("/", mediaService.routes);
  }

  // --- Persistent Tantra Storage API (`/v1/projects/:projectId/tantra/*`) ---
  const storagePort = createDbStoragePort(db);
  app.route("/", createStorageRoutes(storagePort, { authorize }));

  // --- Phase 5 Enterprise, Marketplace, Remote Rooms & Plugin Registry ---
  app.route(
    "/",
    createEnterpriseRoutes({
      db,
      requireAuth,
      canAccessProject,
      ownedProject,
      readJsonSafe,
      badJson,
      badSchema,
      tantraError,
    }),
  );

  // --- Organisation controls: spending cap, SCIM tokens, alerts ---
  app.route("/", createOrgControlRoutes({ db, requireAuth, readJsonSafe, badJson, badSchema, tantraError }));

  // --- Unified Model Gateway & Voice Routes (`/v1/tantra/model`, `/v1/voice/*`) ---
  if (options.gateway) {
    // Every cloud call (a model prompt, speech to text, text to speech) needs a project the caller
    // may use, with cloud consent given, local-only off and budget left. A call without a project,
    // or for a project whose settings were never saved, is refused: there is nothing to check it against.
    const cloudPolicy = (
      projectId: unknown,
      what: { use: string; blocked: string },
    ): { code: "PERMISSION_DENIED" | "BUDGET_EXCEEDED"; message: string } | undefined => {
      const pid = typeof projectId === "string" ? projectId : undefined;
      if (!pid) {
        return { code: "PERMISSION_DENIED", message: `Link this editor project to Kalantra Studio before using ${what.use}.` };
      }
      const gov = db.prepare("SELECT * FROM studio_governance WHERE project_id = ?").get(pid) as
        | Record<string, unknown>
        | undefined;
      if (!gov || !Boolean(gov.cloud_consent_granted)) {
        return { code: "PERMISSION_DENIED", message: "Cloud AI consent has not been granted for this project." };
      }
      if (Boolean(gov.local_only_ai) || Boolean(gov.local_only_project)) {
        return { code: "PERMISSION_DENIED", message: `${what.blocked} blocked by local-only AI policy.` };
      }
      const budget = Number(gov.monthly_budget_usd ?? 0);
      const spent = monthlySpendUsd(db, pid);
      if (spent >= budget) {
        return {
          code: "BUDGET_EXCEEDED",
          message: `Monthly USD budget (${budget.toFixed(2)}) reached (spent ${spent.toFixed(2)}).`,
        };
      }
      const capProblem = orgCapProblem(db, pid);
      if (capProblem) return { code: "BUDGET_EXCEEDED", message: capProblem };
      return undefined;
    };
    const modelGovernance: ModelGovernance = {
      beforeCall: (call) =>
        cloudPolicy(call.principal?.projectId, { use: "the AI model", blocked: "Cloud AI model calls are" }),
      beforeVoice: (call) => cloudPolicy(call.principal?.projectId, { use: "voice", blocked: "Cloud voice is" }),
      afterCall: (call) => {
        const pid = typeof call.principal?.projectId === "string" ? call.principal.projectId : null;
        db.prepare(
          `INSERT INTO tantra_model_calls (id, project_id, user_id, route, provider, model, input_tokens, output_tokens, cost_usd, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          makeId(),
          pid,
          call.principal?.id ?? null,
          call.route,
          call.provider,
          call.model,
          call.usage.inputTokens ?? 0,
          call.usage.outputTokens ?? 0,
          call.usage.costUsd ?? 0,
          nowIso(),
        );
        if (pid) checkSpendAlerts(db, pid, alertWebhook);
      },
    };
    app.route(
      "/",
      createGateway({
        ...options.gateway,
        allowedOrigins: [...allowedOrigins],
        authorize,
        governance: modelGovernance,
      }),
    );
  }

  return app;
}
