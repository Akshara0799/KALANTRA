import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { tantraError } from "@kalantra/tantra-contracts";
import { appendAuditLog, verifyAuditChain } from "./db.js";
import { hashScimToken } from "./org-controls.js";

type Vars = { userId: string; sessionId: string };

export interface EnterpriseDeps {
  db: DatabaseSync;
  requireAuth: MiddlewareHandler<{ Variables: Vars }>;
  canAccessProject: (projectId: string, userId: string) => boolean;
  ownedProject: (projectId: string, userId: string) => Record<string, unknown> | undefined;
  readJsonSafe: (c: Context) => Promise<{ ok: true; data: unknown } | { ok: false }>;
  badJson: (c: Context) => Response;
  badSchema: (c: Context, issues: z.ZodIssue[]) => Response;
  tantraError: typeof tantraError;
}

const makeId = () => randomUUID();
const nowIso = () => new Date().toISOString();
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

function safeEqualString(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Phase 5 Enterprise, Ecosystem & Broadcast sub-router:
 * - SOC 2 hash-chained audit logs (`/api/v1/enterprise/audit*`)
 * - SAML 2.0 / OIDC SSO configs (`/api/v1/enterprise/sso*`)
 * - SCIM 2.0 directory provisioning (`/scim/v2/*`)
 * - Creator `.fcgt` template marketplace (`/api/v1/marketplace/templates*`)
 * - Remote recording rooms (`/api/v1/projects/:id/rooms*`, `/api/v1/rooms/:token`)
 * - Plugin registry for VST3 / AU / OpenFX (`/api/v1/projects/:id/plugins*`)
 */
export function createEnterpriseRoutes(deps: EnterpriseDeps): Hono<{ Variables: Vars }> {
  const { db, requireAuth, canAccessProject, ownedProject, readJsonSafe, badJson, badSchema, tantraError } = deps;
  const app = new Hono<{ Variables: Vars }>();

  // --- Organisations: owners and admins manage SSO and read the organisation's audit log ---
  type Role = "owner" | "admin" | "member";
  const roleOf = (orgId: string, userId: string): Role | undefined =>
    (db.prepare("SELECT role FROM org_members WHERE org_id = ? AND user_id = ?").get(orgId, userId) as { role: Role } | undefined)
      ?.role;
  const isAdmin = (role: Role | undefined) => role === "owner" || role === "admin";
  const denied = (c: Context, message: string) => c.json({ error: tantraError("PERMISSION_DENIED", message) }, 403);
  const owners = (orgId: string) =>
    (db.prepare("SELECT COUNT(*) AS n FROM org_members WHERE org_id = ? AND role = 'owner'").get(orgId) as { n: number }).n;

  app.post("/api/v1/orgs", requireAuth, async (c) => {
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z.object({ name: z.string().trim().min(1).max(120) }).safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const id = makeId();
    const ts = nowIso();
    const userId = c.get("userId");
    db.prepare("INSERT INTO organizations (id, name, created_by, created_at) VALUES (?, ?, ?, ?)").run(id, parsed.data.name, userId, ts);
    db.prepare("INSERT INTO org_members (org_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(id, userId, ts);
    appendAuditLog(db, userId, "org.create", `org:${id}`, { name: parsed.data.name }, id);
    return c.json({ id, name: parsed.data.name, role: "owner", created_at: ts }, 201);
  });

  app.get("/api/v1/orgs", requireAuth, (c) => {
    const rows = db
      .prepare(
        `SELECT o.id, o.name, o.created_at, m.role FROM organizations o
         JOIN org_members m ON m.org_id = o.id WHERE m.user_id = ? ORDER BY o.created_at ASC`,
      )
      .all(c.get("userId"));
    return c.json({ orgs: rows });
  });

  app.get("/api/v1/orgs/:orgId/members", requireAuth, (c) => {
    const orgId = c.req.param("orgId")!;
    if (!roleOf(orgId, c.get("userId"))) return denied(c, "Not a member of this organisation");
    const rows = db
      .prepare(
        `SELECT u.id AS user_id, u.name, u.email, m.role, m.created_at FROM org_members m
         JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY m.created_at ASC`,
      )
      .all(orgId);
    return c.json({ members: rows });
  });

  // Adds an existing account by email, or changes its role. Admins manage members; only an owner
  // grants or takes away the owner role, and an organisation always keeps one owner.
  app.post("/api/v1/orgs/:orgId/members", requireAuth, async (c) => {
    const orgId = c.req.param("orgId")!;
    const myRole = roleOf(orgId, c.get("userId"));
    if (!isAdmin(myRole)) return denied(c, "Only an owner or admin manages members");
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({ email: z.string().trim().toLowerCase().email(), role: z.enum(["owner", "admin", "member"]).default("member") })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const user = db.prepare("SELECT id FROM users WHERE email = ?").get(parsed.data.email) as { id: string } | undefined;
    if (!user) return c.json({ error: tantraError("INVALID_ARGUMENT", "No account with that email") }, 404);
    const current = roleOf(orgId, user.id);
    if ((parsed.data.role === "owner" || current === "owner") && myRole !== "owner") {
      return denied(c, "Only an owner grants or takes away the owner role");
    }
    if (current === "owner" && parsed.data.role !== "owner" && owners(orgId) <= 1) {
      return c.json({ error: tantraError("INVALID_ARGUMENT", "An organisation keeps at least one owner") }, 409);
    }
    const ts = nowIso();
    db.prepare(
      `INSERT INTO org_members (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(org_id, user_id) DO UPDATE SET role = excluded.role`,
    ).run(orgId, user.id, parsed.data.role, ts);
    appendAuditLog(db, c.get("userId"), current ? "org.member.role" : "org.member.add", `user:${user.id}`, { role: parsed.data.role }, orgId);
    return c.json({ org_id: orgId, user_id: user.id, role: parsed.data.role }, current ? 200 : 201);
  });

  // Admins remove members (an owner only by an owner); anyone may leave; the last owner may not.
  app.delete("/api/v1/orgs/:orgId/members/:userId", requireAuth, (c) => {
    const orgId = c.req.param("orgId")!;
    const target = c.req.param("userId")!;
    const me = c.get("userId");
    const myRole = roleOf(orgId, me);
    const theirRole = roleOf(orgId, target);
    if (!myRole) return denied(c, "Not a member of this organisation");
    if (!theirRole) return c.json({ error: tantraError("INVALID_ARGUMENT", "Not a member") }, 404);
    if (target !== me && (!isAdmin(myRole) || (theirRole === "owner" && myRole !== "owner"))) {
      return denied(c, "Not allowed to remove this member");
    }
    if (theirRole === "owner" && owners(orgId) <= 1) {
      return c.json({ error: tantraError("INVALID_ARGUMENT", "An organisation keeps at least one owner") }, 409);
    }
    db.prepare("DELETE FROM org_members WHERE org_id = ? AND user_id = ?").run(orgId, target);
    appendAuditLog(db, me, "org.member.remove", `user:${target}`, {}, orgId);
    return c.json({ ok: true });
  });

  // --- SOC 2 hash-chained audit log: an organisation's log for its owners and admins, and each
  // account's own activity for itself ---
  const auditEntry = (r: Record<string, unknown>) => ({
    seq: Number(r.seq),
    id: String(r.id),
    org_id: r.org_id == null ? null : String(r.org_id),
    actor_user_id: r.actor_user_id == null ? null : String(r.actor_user_id),
    action: String(r.action),
    resource: String(r.resource),
    details: JSON.parse(String(r.details_json ?? "{}")),
    prev_hash: String(r.prev_hash),
    entry_hash: String(r.entry_hash),
    created_at: String(r.created_at),
  });

  app.get("/api/v1/enterprise/audit", requireAuth, (c) => {
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 100) || 100, 1), 500);
    const orgId = c.req.query("org");
    const userId = c.get("userId");
    if (orgId !== undefined && !isAdmin(roleOf(orgId, userId))) return denied(c, "Only an owner or admin reads the audit log");
    const rows = (
      orgId !== undefined
        ? db.prepare("SELECT * FROM audit_logs WHERE org_id = ? ORDER BY seq DESC LIMIT ?").all(orgId, limit)
        : db.prepare("SELECT * FROM audit_logs WHERE actor_user_id = ? ORDER BY seq DESC LIMIT ?").all(userId, limit)
    ) as Array<Record<string, unknown>>;
    return c.json({ entries: rows.map(auditEntry) });
  });

  app.get("/api/v1/enterprise/audit/verify", requireAuth, (c) => {
    const orgId = c.req.query("org");
    if (orgId === undefined) return c.json({ error: tantraError("INVALID_ARGUMENT", "org is required") }, 400);
    if (!isAdmin(roleOf(orgId, c.get("userId")))) return denied(c, "Only an owner or admin checks the audit log");
    return c.json(verifyAuditChain(db, orgId));
  });

  // An entry from a client (an editor action worth recording) goes to an organisation's log, by one
  // of its admins, named "client." so it is never mistaken for one the server wrote.
  app.post("/api/v1/enterprise/audit", requireAuth, async (c) => {
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        org_id: z.string().min(1),
        action: z.string().min(1).max(120),
        resource: z.string().min(1).max(200),
        details: z.record(z.string(), z.unknown()).default({}),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    if (!isAdmin(roleOf(parsed.data.org_id, c.get("userId")))) return denied(c, "Only an owner or admin writes to the audit log");
    const action = parsed.data.action.startsWith("client.") ? parsed.data.action : `client.${parsed.data.action}`;
    const entry = appendAuditLog(db, c.get("userId"), action, parsed.data.resource, parsed.data.details, parsed.data.org_id);
    return c.json(entry, 201);
  });

  // --- SAML 2.0 / OIDC SSO configurations, one organisation's, for its owners and admins ---
  // (Domain ownership is not verified yet: a domain goes to the first organisation that claims it.)
  const ssoConfig = (r: Record<string, unknown>) => ({ ...r, enforce_sso: Boolean(r.enforce_sso), enabled: Boolean(r.enabled) });

  app.get("/api/v1/enterprise/sso", requireAuth, (c) => {
    const orgId = c.req.query("org");
    if (orgId === undefined) return c.json({ error: tantraError("INVALID_ARGUMENT", "org is required") }, 400);
    if (!isAdmin(roleOf(orgId, c.get("userId")))) return denied(c, "Only an owner or admin manages SSO");
    const rows = db.prepare("SELECT * FROM sso_configs WHERE org_id = ? ORDER BY domain ASC").all(orgId) as Array<Record<string, unknown>>;
    return c.json({ configs: rows.map(ssoConfig) });
  });

  app.post("/api/v1/enterprise/sso", requireAuth, async (c) => {
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        org_id: z.string().min(1),
        domain: z.string().min(3).max(255).toLowerCase(),
        protocol: z.enum(["saml2", "oidc"]),
        issuer_url: z.string().url(),
        sso_url: z.string().url(),
        client_id: z.string().max(255).default(""),
        enforce_sso: z.boolean().default(false),
        enabled: z.boolean().default(true),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const d = parsed.data;
    if (!isAdmin(roleOf(d.org_id, c.get("userId")))) return denied(c, "Only an owner or admin manages SSO");
    const existing = db.prepare("SELECT id, org_id FROM sso_configs WHERE domain = ?").get(d.domain) as
      | { id: string; org_id: string | null }
      | undefined;
    if (existing && existing.org_id !== d.org_id) {
      return c.json({ error: tantraError("INVALID_ARGUMENT", "This domain belongs to another organisation") }, 409);
    }
    const id = existing?.id ?? makeId();
    const ts = nowIso();
    if (existing) {
      db.prepare(
        `UPDATE sso_configs SET protocol=?, issuer_url=?, sso_url=?, client_id=?, enforce_sso=?, enabled=?, updated_at=? WHERE id=?`,
      ).run(d.protocol, d.issuer_url, d.sso_url, d.client_id, Number(d.enforce_sso), Number(d.enabled), ts, id);
    } else {
      db.prepare(
        `INSERT INTO sso_configs (id, domain, protocol, issuer_url, sso_url, client_id, enforce_sso, enabled, updated_at, org_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, d.domain, d.protocol, d.issuer_url, d.sso_url, d.client_id, Number(d.enforce_sso), Number(d.enabled), ts, d.org_id);
    }
    appendAuditLog(db, c.get("userId"), "sso.configure", `domain:${d.domain}`, { protocol: d.protocol, enforce_sso: d.enforce_sso }, d.org_id);
    const { org_id: _org, ...config } = d;
    return c.json({ id, org_id: d.org_id, ...config, updated_at: ts }, existing ? 200 : 201);
  });

  app.delete("/api/v1/enterprise/sso/:id", requireAuth, (c) => {
    const id = c.req.param("id")!;
    const row = db.prepare("SELECT org_id, domain FROM sso_configs WHERE id = ?").get(id) as
      | { org_id: string | null; domain: string }
      | undefined;
    // Another organisation's configuration answers as missing: its id says nothing.
    if (!row || row.org_id == null || !isAdmin(roleOf(row.org_id, c.get("userId")))) {
      return c.json({ error: tantraError("INVALID_ARGUMENT", "SSO configuration not found") }, 404);
    }
    db.prepare("DELETE FROM sso_configs WHERE id = ?").run(id);
    appendAuditLog(db, c.get("userId"), "sso.delete", `domain:${row.domain}`, {}, row.org_id);
    return c.json({ ok: true, deleted: true });
  });

  // --- SCIM 2.0 Provisioning ---
  // A token from an organisation (`/api/v1/orgs/:orgId/scim-tokens`) reaches that organisation's
  // directory only. The older server-wide SCIM_BEARER_TOKEN still works, for entries that belong
  // to no organisation.
  const scimScope = new WeakMap<Request, string | null>();
  const scimOrgOf = (c: Context): string | null => scimScope.get(c.req.raw) ?? null;
  const scimError = (c: Context, detail: string, status: 401 | 404 | 409 | 503) =>
    c.json({ schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"], detail, status: String(status) }, status);
  const scimAuth: MiddlewareHandler = async (c, next) => {
    const auth = c.req.header("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!token) return scimError(c, "Invalid SCIM bearer token", 401);
    const row = db.prepare("SELECT id, org_id FROM scim_tokens WHERE token_hash = ? AND revoked_at IS NULL").get(hashScimToken(token)) as
      | { id: string; org_id: string }
      | undefined;
    if (row) {
      db.prepare("UPDATE scim_tokens SET last_used_at = ? WHERE id = ?").run(nowIso(), row.id);
      scimScope.set(c.req.raw, row.org_id);
      return next();
    }
    const legacy = process.env.SCIM_BEARER_TOKEN;
    if (legacy && safeEqualString(token, legacy)) {
      scimScope.set(c.req.raw, null);
      return next();
    }
    if (!legacy && !db.prepare("SELECT 1 FROM scim_tokens LIMIT 1").get()) {
      return scimError(c, "No SCIM token is set up: an organisation admin makes one, or set SCIM_BEARER_TOKEN", 503);
    }
    return scimError(c, "Invalid SCIM bearer token", 401);
  };
  const scimRow = (c: Context, id: string) =>
    db.prepare("SELECT * FROM scim_users WHERE id = ? AND org_id IS ?").get(id, scimOrgOf(c)) as Record<string, unknown> | undefined;

  // Offboarding: a directory entry turned inactive or deleted takes that address out of the
  // organisation (owners stay: they hand the organisation over first). Nobody is added from the
  // directory: addresses are not verified yet, so an account's email does not prove who it is.
  const offboard = (orgId: string | null, email: string) => {
    if (!orgId) return;
    const members = db
      .prepare("SELECT m.user_id FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND lower(u.email) = lower(?) AND m.role != 'owner'")
      .all(orgId, email) as Array<{ user_id: string }>;
    for (const m of members) {
      db.prepare("DELETE FROM org_members WHERE org_id = ? AND user_id = ?").run(orgId, m.user_id);
      appendAuditLog(db, "scim", "org.member.remove", `org:${orgId}`, { user_id: m.user_id, by: "scim" }, orgId);
    }
  };

  const scimResource = (r: Record<string, unknown>) => ({
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
    id: String(r.id),
    externalId: r.external_id == null ? undefined : String(r.external_id),
    userName: String(r.user_name),
    displayName: String(r.display_name),
    active: Boolean(r.active),
    emails: [{ value: String(r.email), primary: true }],
    groups: JSON.parse(String(r.groups_json ?? "[]")),
    meta: { resourceType: "User", lastModified: String(r.updated_at) },
  });

  app.get("/scim/v2/ServiceProviderConfig", (c) => {
    return c.json({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: false, maxResults: 100 },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [{ type: "oauthbearertoken", name: "SCIM Bearer Token", primary: true }],
    });
  });

  app.get("/scim/v2/Users", scimAuth, (c) => {
    const rows = db.prepare("SELECT * FROM scim_users WHERE org_id IS ? ORDER BY updated_at DESC").all(scimOrgOf(c)) as Array<Record<string, unknown>>;
    return c.json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
      totalResults: rows.length,
      startIndex: 1,
      itemsPerPage: rows.length,
      Resources: rows.map(scimResource),
    });
  });

  app.post("/scim/v2/Users", scimAuth, async (c) => {
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        externalId: z.string().optional(),
        userName: z.string().min(1),
        displayName: z.string().min(1),
        active: z.boolean().default(true),
        emails: z.array(z.object({ value: z.string().email(), primary: z.boolean().optional() })).min(1),
        groups: z.array(z.string()).default([]),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const id = makeId();
    const ts = nowIso();
    const orgId = scimOrgOf(c);
    const fallbackEmail = parsed.data.emails[0]?.value;
    if (!fallbackEmail) return badSchema(c, [{ code: "custom", path: ["emails"], message: "At least one email is required" }]);
    const primaryEmail = parsed.data.emails.find((e) => e.primary)?.value ?? fallbackEmail;
    try {
      db.prepare(
        `INSERT INTO scim_users (id, external_id, user_name, display_name, email, active, groups_json, org_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        parsed.data.externalId ?? null,
        parsed.data.userName,
        parsed.data.displayName,
        primaryEmail,
        Number(parsed.data.active),
        JSON.stringify(parsed.data.groups),
        orgId,
        ts,
      );
    } catch {
      return scimError(c, "userName already exists", 409);
    }
    appendAuditLog(db, "scim", "scim.user.create", `scim:${id}`, { userName: parsed.data.userName }, orgId);
    const row = db.prepare("SELECT * FROM scim_users WHERE id = ?").get(id) as Record<string, unknown>;
    return c.json(scimResource(row), 201);
  });

  app.patch("/scim/v2/Users/:id", scimAuth, async (c) => {
    const id = c.req.param("id")!;
    const orgId = scimOrgOf(c);
    const existing = scimRow(c, id);
    if (!existing) return scimError(c, "User not found", 404);
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        displayName: z.string().min(1).optional(),
        active: z.boolean().optional(),
        groups: z.array(z.string()).optional(),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const ts = nowIso();
    db.prepare("UPDATE scim_users SET display_name=?, active=?, groups_json=?, updated_at=? WHERE id=?").run(
      parsed.data.displayName ?? String(existing.display_name),
      Number(parsed.data.active ?? Boolean(existing.active)),
      parsed.data.groups ? JSON.stringify(parsed.data.groups) : String(existing.groups_json),
      ts,
      id,
    );
    appendAuditLog(db, "scim", "scim.user.update", `scim:${id}`, { active: parsed.data.active }, orgId);
    if (parsed.data.active === false) offboard(orgId, String(existing.email));
    const updated = db.prepare("SELECT * FROM scim_users WHERE id = ?").get(id) as Record<string, unknown>;
    return c.json(scimResource(updated));
  });

  app.delete("/scim/v2/Users/:id", scimAuth, (c) => {
    const id = c.req.param("id")!;
    const orgId = scimOrgOf(c);
    const existing = scimRow(c, id);
    if (!existing) return scimError(c, "User not found", 404);
    db.prepare("DELETE FROM scim_users WHERE id = ?").run(id);
    appendAuditLog(db, "scim", "scim.user.delete", `scim:${id}`, {}, orgId);
    offboard(orgId, String(existing.email));
    return c.body(null, 204);
  });

  // --- Creator .fcgt Template Marketplace ---
  const formatTemplate = (r: Record<string, unknown>) => ({
    id: String(r.id),
    author_id: String(r.author_id),
    author_name: String(r.author_name),
    name: String(r.name),
    category: String(r.category),
    description: String(r.description),
    aspect: String(r.aspect),
    version: String(r.version),
    tags: JSON.parse(String(r.tags_json ?? "[]")),
    payload: JSON.parse(String(r.payload_json ?? "{}")),
    installs: Number(r.installs),
    price_usd: Number(r.price_usd),
    created_at: String(r.created_at),
  });

  app.get("/api/v1/marketplace/templates", (c) => {
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    const category = (c.req.query("category") ?? "").trim();
    let rows = db.prepare("SELECT * FROM marketplace_templates ORDER BY installs DESC, created_at DESC").all() as Array<Record<string, unknown>>;
    if (category && category !== "All") {
      rows = rows.filter((r) => String(r.category).toLowerCase() === category.toLowerCase());
    }
    if (q) {
      rows = rows.filter(
        (r) =>
          String(r.name).toLowerCase().includes(q) ||
          String(r.description).toLowerCase().includes(q) ||
          String(r.tags_json).toLowerCase().includes(q),
      );
    }
    return c.json({ templates: rows.map(formatTemplate) });
  });

  app.post("/api/v1/marketplace/templates", requireAuth, async (c) => {
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        name: z.string().min(1).max(160),
        category: z.enum(["Title", "Lower Third", "Callout", "Transition", "LUT", "Caption Style", "Audio Preset"]).default("Title"),
        description: z.string().max(1000).default(""),
        aspect: z.enum(["16:9", "9:16", "1:1", "4:5", "2.39:1"]).default("16:9"),
        version: z.string().max(32).default("1.0.0"),
        tags: z.array(z.string().max(40)).default([]),
        payload: z.record(z.string(), z.unknown()).default({}),
        price_usd: z.number().min(0).max(999).default(0),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const userId = c.get("userId");
    const user = db.prepare("SELECT name FROM users WHERE id = ?").get(userId) as { name: string } | undefined;
    const id = makeId();
    const ts = nowIso();
    db.prepare(
      `INSERT INTO marketplace_templates (id, author_id, author_name, name, category, description, aspect, version, tags_json, payload_json, installs, price_usd, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(
      id,
      userId,
      user?.name ?? "Creator",
      parsed.data.name,
      parsed.data.category,
      parsed.data.description,
      parsed.data.aspect,
      parsed.data.version,
      JSON.stringify(parsed.data.tags),
      JSON.stringify(parsed.data.payload),
      parsed.data.price_usd,
      ts,
    );
    appendAuditLog(db, userId, "marketplace.publish", `template:${id}`, { name: parsed.data.name, category: parsed.data.category });
    const row = db.prepare("SELECT * FROM marketplace_templates WHERE id = ?").get(id) as Record<string, unknown>;
    return c.json(formatTemplate(row), 201);
  });

  app.post("/api/v1/marketplace/templates/:id/install", requireAuth, (c) => {
    const id = c.req.param("id")!;
    const info = db.prepare("UPDATE marketplace_templates SET installs = installs + 1 WHERE id = ?").run(id);
    if (info.changes === 0) return c.json({ error: tantraError("INVALID_ARGUMENT", "Template not found") }, 404);
    const row = db.prepare("SELECT * FROM marketplace_templates WHERE id = ?").get(id) as Record<string, unknown>;
    appendAuditLog(db, c.get("userId"), "marketplace.install", `template:${id}`);
    return c.json(formatTemplate(row));
  });

  app.delete("/api/v1/marketplace/templates/:id", requireAuth, (c) => {
    const id = c.req.param("id")!;
    const row = db.prepare("SELECT author_id FROM marketplace_templates WHERE id = ?").get(id) as { author_id: string } | undefined;
    if (!row) return c.json({ error: tantraError("INVALID_ARGUMENT", "Template not found") }, 404);
    if (row.author_id !== c.get("userId")) return c.json({ error: tantraError("PERMISSION_DENIED", "Only author may remove template") }, 403);
    db.prepare("DELETE FROM marketplace_templates WHERE id = ?").run(id);
    return c.json({ ok: true, deleted: true });
  });

  // --- Remote Recording Rooms ---
  app.get("/api/v1/projects/:projectId/rooms", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    if (!canAccessProject(pid, c.get("userId"))) return c.json({ error: tantraError("PERMISSION_DENIED", "Project access denied") }, 403);
    const rows = db
      .prepare(
        "SELECT id, project_id, host_user_id, title, status, max_guests, record_resolution, fps, created_at, ended_at FROM recording_rooms WHERE project_id = ? ORDER BY created_at DESC",
      )
      .all(pid);
    return c.json({ rooms: rows });
  });

  app.post("/api/v1/projects/:projectId/rooms", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const userId = c.get("userId");
    if (!ownedProject(pid, userId)) return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        title: z.string().min(1).max(160),
        max_guests: z.number().int().min(1).max(16).default(4),
        record_resolution: z.enum(["720p", "1080p", "4k"]).default("1080p"),
        fps: z.number().int().min(24).max(60).default(30),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const id = makeId();
    const token = randomBytes(24).toString("hex");
    const ts = nowIso();
    db.prepare(
      `INSERT INTO recording_rooms (id, project_id, host_user_id, title, status, room_token_hash, max_guests, record_resolution, fps, created_at)
       VALUES (?, ?, ?, ?, 'live', ?, ?, ?, ?, ?)`,
    ).run(id, pid, userId, parsed.data.title, hashToken(token), parsed.data.max_guests, parsed.data.record_resolution, parsed.data.fps, ts);
    appendAuditLog(db, userId, "room.create", `project:${pid}/room:${id}`, { title: parsed.data.title });
    return c.json({ id, project_id: pid, ...parsed.data, status: "live", guest_token: token, join_path: `/api/v1/rooms/${token}`, created_at: ts }, 201);
  });

  app.post("/api/v1/projects/:projectId/rooms/:roomId/end", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const rid = c.req.param("roomId")!;
    const userId = c.get("userId");
    if (!ownedProject(pid, userId)) return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    const ts = nowIso();
    const info = db.prepare("UPDATE recording_rooms SET status = 'ended', ended_at = ? WHERE id = ? AND project_id = ?").run(ts, rid, pid);
    if (info.changes === 0) return c.json({ error: tantraError("INVALID_ARGUMENT", "Room not found") }, 404);
    appendAuditLog(db, userId, "room.end", `project:${pid}/room:${rid}`);
    return c.json({ ok: true, id: rid, status: "ended", ended_at: ts });
  });

  app.get("/api/v1/rooms/:token", (c) => {
    const token = c.req.param("token")!;
    const row = db
      .prepare(
        "SELECT id, project_id, title, status, max_guests, record_resolution, fps, created_at, ended_at FROM recording_rooms WHERE room_token_hash = ?",
      )
      .get(hashToken(token)) as Record<string, unknown> | undefined;
    if (!row) return c.json({ error: tantraError("PERMISSION_DENIED", "Room token invalid") }, 401);
    if (String(row.status) === "ended") return c.json({ error: tantraError("PERMISSION_DENIED", "Recording room has ended") }, 410);
    return c.json({ room: row, signaling: "webrtc-ready-requires-turn-server" });
  });

  // --- Third-Party Plugin Manifest Registry (VST3 / AU / OpenFX) ---
  app.get("/api/v1/projects/:projectId/plugins", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    if (!canAccessProject(pid, c.get("userId"))) return c.json({ error: tantraError("PERMISSION_DENIED", "Project access denied") }, 403);
    const rows = db.prepare("SELECT * FROM plugin_registry WHERE project_id = ? ORDER BY plugin_type, name").all(pid) as Array<Record<string, unknown>>;
    return c.json({ plugins: rows.map((r) => ({ ...r, enabled: Boolean(r.enabled) })) });
  });

  app.post("/api/v1/projects/:projectId/plugins", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const userId = c.get("userId");
    if (!ownedProject(pid, userId)) return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        plugin_type: z.enum(["vst3", "au", "openfx"]),
        name: z.string().min(1).max(160),
        vendor: z.string().max(120).default("Unknown"),
        version: z.string().max(40).default("1.0.0"),
        enabled: z.boolean().default(true),
        sandbox_mode: z.enum(["out-of-process", "isolated-wasm"]).default("out-of-process"),
        sha256: z.string().max(64).default(""),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const ts = nowIso();
    const existing = db
      .prepare("SELECT id FROM plugin_registry WHERE project_id = ? AND plugin_type = ? AND name = ?")
      .get(pid, parsed.data.plugin_type, parsed.data.name) as { id: string } | undefined;
    const id = existing?.id ?? makeId();
    if (existing) {
      db.prepare("UPDATE plugin_registry SET vendor=?, version=?, enabled=?, sandbox_mode=?, sha256=?, updated_at=? WHERE id=?").run(
        parsed.data.vendor,
        parsed.data.version,
        Number(parsed.data.enabled),
        parsed.data.sandbox_mode,
        parsed.data.sha256,
        ts,
        id,
      );
    } else {
      db.prepare(
        `INSERT INTO plugin_registry (id, project_id, plugin_type, name, vendor, version, enabled, sandbox_mode, sha256, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, pid, parsed.data.plugin_type, parsed.data.name, parsed.data.vendor, parsed.data.version, Number(parsed.data.enabled), parsed.data.sandbox_mode, parsed.data.sha256, ts);
    }
    appendAuditLog(db, userId, "plugin.register", `project:${pid}/plugin:${id}`, { name: parsed.data.name, type: parsed.data.plugin_type });
    return c.json({ id, project_id: pid, ...parsed.data, updated_at: ts }, existing ? 200 : 201);
  });

  app.patch("/api/v1/projects/:projectId/plugins/:pluginId", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const plid = c.req.param("pluginId")!;
    if (!ownedProject(pid, c.get("userId"))) return c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z.object({ enabled: z.boolean() }).safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const ts = nowIso();
    const info = db.prepare("UPDATE plugin_registry SET enabled=?, updated_at=? WHERE id=? AND project_id=?").run(Number(parsed.data.enabled), ts, plid, pid);
    if (info.changes === 0) return c.json({ error: tantraError("INVALID_ARGUMENT", "Plugin not found") }, 404);
    return c.json({ id: plid, enabled: parsed.data.enabled, updated_at: ts });
  });

  return app;
}
