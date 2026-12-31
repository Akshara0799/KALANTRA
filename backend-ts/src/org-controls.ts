/**
 * Organisation controls (Phase C):
 * - **Spending cap:** a project may belong to an organisation (its owner moves it in or out); the
 *   organisation's owners set a monthly AI cap over all its projects, on top of each project's
 *   own budget. Model calls, voice and media jobs are refused once it is reached.
 * - **SCIM tokens:** each organisation's owners and admins make their own SCIM bearer tokens
 *   (shown once, kept as a hash, revocable); a token reaches only its organisation's directory.
 * - **Alerts:** repeated failed sign-ins on an account, spend reaching 80% and 100% of a project's
 *   budget or an organisation's cap, and server errors are recorded once per period, listed for
 *   the people concerned, and posted to `ALERT_WEBHOOK_URL` when it is set (no mail provider yet).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { tantraError as TantraErrorFn } from "@kalantra/tantra-contracts";
import { appendAuditLog, monthlySpendUsd } from "./db.js";

type Vars = { userId: string; sessionId: string };
type OrgRole = "owner" | "admin" | "member";

const nowIso = () => new Date().toISOString();
export const hashScimToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function orgRole(db: DatabaseSync, orgId: string, userId: string): OrgRole | undefined {
  return (db.prepare("SELECT role FROM org_members WHERE org_id = ? AND user_id = ?").get(orgId, userId) as { role: OrgRole } | undefined)?.role;
}
const isOrgAdmin = (role: OrgRole | undefined) => role === "owner" || role === "admin";

// --- Spending cap ---

/** The organisation's AI spend this calendar month (UTC), over all its projects. */
export function orgSpendUsd(db: DatabaseSync, orgId: string, now = new Date()): number {
  const projects = db.prepare("SELECT id FROM projects WHERE org_id = ?").all(orgId) as Array<{ id: string }>;
  return projects.reduce((sum, p) => sum + monthlySpendUsd(db, p.id, now), 0);
}

/** Why the project's organisation refuses more spend (`extraUsd` more, for a job's estimate), or undefined. */
export function orgCapProblem(db: DatabaseSync, projectId: string, extraUsd = 0): string | undefined {
  const row = db
    .prepare("SELECT o.id, o.name, o.monthly_cap_usd FROM projects p JOIN organizations o ON o.id = p.org_id WHERE p.id = ?")
    .get(projectId) as { id: string; name: string; monthly_cap_usd: number | null } | undefined;
  if (!row || row.monthly_cap_usd === null || row.monthly_cap_usd === undefined) return undefined;
  const cap = Number(row.monthly_cap_usd);
  const spent = orgSpendUsd(db, row.id);
  const over = extraUsd > 0 ? spent + extraUsd > cap : spent >= cap;
  return over ? `${row.name}'s monthly AI cap ($${cap.toFixed(2)}) is reached (spent $${spent.toFixed(2)}).` : undefined;
}

// --- Alerts ---

export interface AlertInput {
  kind: "signin.failures" | "spend.project" | "spend.org" | "server.error";
  message: string;
  userId?: string | null;
  orgId?: string | null;
  details?: Record<string, unknown>;
  /** One alert per key: repeats within the same period are dropped. */
  dedupeKey: string;
}

export type AlertWebhook = (alert: Record<string, unknown>) => void;

/** Posts alerts to ALERT_WEBHOOK_URL as JSON, without waiting and without retrying. */
export function webhookFromEnv(url = process.env.ALERT_WEBHOOK_URL): AlertWebhook | undefined {
  if (!url) return undefined;
  return (alert) => {
    void fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source: "kalantra-studio", ...alert }),
      signal: AbortSignal.timeout(3000),
    }).catch(() => undefined);
  };
}

/** Records an alert once per `dedupeKey`; returns whether it was new. */
export function raiseAlert(db: DatabaseSync, input: AlertInput, webhook?: AlertWebhook): boolean {
  const id = randomUUID();
  const createdAt = nowIso();
  const info = db
    .prepare(
      `INSERT INTO alerts (id, kind, message, user_id, org_id, details_json, dedupe_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(dedupe_key) DO NOTHING`,
    )
    .run(id, input.kind, input.message, input.userId ?? null, input.orgId ?? null, JSON.stringify(input.details ?? {}), input.dedupeKey, createdAt);
  if (Number(info.changes) === 0) return false;
  webhook?.({ id, kind: input.kind, message: input.message, org_id: input.orgId ?? null, created_at: createdAt });
  return true;
}

const month = (now = new Date()) => now.toISOString().slice(0, 7);

/** Alerts when the project's spend or its organisation's reaches 80% or 100% this month. */
export function checkSpendAlerts(db: DatabaseSync, projectId: string, webhook?: AlertWebhook): void {
  const project = db
    .prepare(
      `SELECT p.id, p.name, p.owner_id, p.org_id, g.monthly_budget_usd FROM projects p
       LEFT JOIN studio_governance g ON g.project_id = p.id WHERE p.id = ?`,
    )
    .get(projectId) as { id: string; name: string; owner_id: string; org_id: string | null; monthly_budget_usd: number | null } | undefined;
  if (!project) return;
  const levels = (spent: number, limit: number) => [100, 80].filter((pct) => limit > 0 && spent >= (limit * pct) / 100);
  const budget = Number(project.monthly_budget_usd ?? 0);
  const spent = monthlySpendUsd(db, project.id);
  const [projectLevel] = levels(spent, budget);
  if (projectLevel) {
    raiseAlert(
      db,
      {
        kind: "spend.project",
        message: `“${project.name}” has used ${projectLevel}% of its monthly AI budget ($${spent.toFixed(2)} of $${budget.toFixed(2)}).`,
        userId: project.owner_id,
        details: { project_id: project.id, spent_usd: spent, budget_usd: budget },
        dedupeKey: `spend.project:${project.id}:${month()}:${projectLevel}`,
      },
      webhook,
    );
  }
  if (!project.org_id) return;
  const org = db.prepare("SELECT id, name, monthly_cap_usd FROM organizations WHERE id = ?").get(project.org_id) as
    | { id: string; name: string; monthly_cap_usd: number | null }
    | undefined;
  if (!org || org.monthly_cap_usd === null) return;
  const cap = Number(org.monthly_cap_usd);
  const orgSpent = orgSpendUsd(db, org.id);
  const [orgLevel] = levels(orgSpent, cap);
  if (orgLevel) {
    raiseAlert(
      db,
      {
        kind: "spend.org",
        message: `${org.name} has used ${orgLevel}% of its monthly AI cap ($${orgSpent.toFixed(2)} of $${cap.toFixed(2)}).`,
        orgId: org.id,
        details: { spent_usd: orgSpent, cap_usd: cap },
        dedupeKey: `spend.org:${org.id}:${month()}:${orgLevel}`,
      },
      webhook,
    );
  }
}

// --- Routes ---

export interface OrgControlDeps {
  db: DatabaseSync;
  requireAuth: MiddlewareHandler<{ Variables: Vars }>;
  readJsonSafe: (c: Context) => Promise<{ ok: true; data: unknown } | { ok: false }>;
  badJson: (c: Context) => Response;
  badSchema: (c: Context, issues: z.ZodIssue[]) => Response;
  tantraError: typeof TantraErrorFn;
}

export function createOrgControlRoutes(deps: OrgControlDeps): Hono<{ Variables: Vars }> {
  const { db, requireAuth, readJsonSafe, badJson, badSchema, tantraError } = deps;
  const app = new Hono<{ Variables: Vars }>();
  const notFound = (c: Context, what = "Organisation") => c.json({ error: tantraError("INVALID_ARGUMENT", `${what} not found`) }, 404);
  const denied = (c: Context, why: string) => c.json({ error: tantraError("PERMISSION_DENIED", why) }, 403);

  // The cap and the month's spend, per project (owners and admins).
  app.get("/api/v1/orgs/:orgId/spend", requireAuth, (c) => {
    const orgId = c.req.param("orgId")!;
    const role = orgRole(db, orgId, c.get("userId"));
    if (!role) return notFound(c);
    if (!isOrgAdmin(role)) return denied(c, "Only the organisation's owners and admins see its spend");
    const org = db.prepare("SELECT id, name, monthly_cap_usd FROM organizations WHERE id = ?").get(orgId) as { monthly_cap_usd: number | null };
    const projects = (db.prepare("SELECT id, name FROM projects WHERE org_id = ? ORDER BY name").all(orgId) as Array<{ id: string; name: string }>).map(
      (p) => ({ ...p, spent_usd: monthlySpendUsd(db, p.id) }),
    );
    return c.json({
      org_id: orgId,
      month: month(),
      monthly_cap_usd: org.monthly_cap_usd ?? null,
      spent_usd: projects.reduce((s, p) => s + p.spent_usd, 0),
      projects,
    });
  });

  // Only owners set the cap (null removes it).
  app.patch("/api/v1/orgs/:orgId/cap", requireAuth, async (c) => {
    const orgId = c.req.param("orgId")!;
    const userId = c.get("userId");
    const role = orgRole(db, orgId, userId);
    if (!role) return notFound(c);
    if (role !== "owner") return denied(c, "Only the organisation's owners set its spending cap");
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z.object({ monthly_cap_usd: z.number().min(0).max(1_000_000).nullable() }).safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    db.prepare("UPDATE organizations SET monthly_cap_usd = ? WHERE id = ?").run(parsed.data.monthly_cap_usd, orgId);
    appendAuditLog(db, userId, "org.cap.update", `org:${orgId}`, { monthly_cap_usd: parsed.data.monthly_cap_usd }, orgId);
    return c.json({ org_id: orgId, monthly_cap_usd: parsed.data.monthly_cap_usd, spent_usd: orgSpendUsd(db, orgId) });
  });

  // The project's owner moves it into an organisation they belong to, or out of it (null).
  app.put("/api/v1/projects/:projectId/org", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const userId = c.get("userId");
    const project = db.prepare("SELECT id, owner_id, org_id FROM projects WHERE id = ?").get(pid) as
      | { id: string; owner_id: string; org_id: string | null }
      | undefined;
    if (!project || project.owner_id !== userId) return notFound(c, "Project");
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z.object({ org_id: z.string().min(1).max(64).nullable() }).safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const next = parsed.data.org_id;
    if (next !== null && !orgRole(db, next, userId)) return notFound(c);
    db.prepare("UPDATE projects SET org_id = ? WHERE id = ?").run(next, pid);
    for (const orgId of new Set([project.org_id, next].filter((o): o is string => Boolean(o)))) {
      appendAuditLog(db, userId, "project.org.update", `project:${pid}`, { from: project.org_id, to: next }, orgId);
    }
    return c.json({ project_id: pid, org_id: next });
  });

  // --- SCIM tokens (owners and admins) ---
  app.post("/api/v1/orgs/:orgId/scim-tokens", requireAuth, async (c) => {
    const orgId = c.req.param("orgId")!;
    const userId = c.get("userId");
    const role = orgRole(db, orgId, userId);
    if (!role) return notFound(c);
    if (!isOrgAdmin(role)) return denied(c, "Only the organisation's owners and admins manage SCIM tokens");
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z.object({ label: z.string().trim().min(1).max(120).default("Directory sync") }).safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const id = randomUUID();
    const token = `scim_${randomBytes(32).toString("hex")}`;
    const ts = nowIso();
    db.prepare("INSERT INTO scim_tokens (id, org_id, label, token_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      id,
      orgId,
      parsed.data.label,
      hashScimToken(token),
      userId,
      ts,
    );
    appendAuditLog(db, userId, "scim.token.create", `org:${orgId}`, { token_id: id, label: parsed.data.label }, orgId);
    // The token is returned this once; only its hash is kept.
    return c.json({ id, label: parsed.data.label, token, created_at: ts }, 201);
  });

  app.get("/api/v1/orgs/:orgId/scim-tokens", requireAuth, (c) => {
    const orgId = c.req.param("orgId")!;
    const role = orgRole(db, orgId, c.get("userId"));
    if (!role) return notFound(c);
    if (!isOrgAdmin(role)) return denied(c, "Only the organisation's owners and admins manage SCIM tokens");
    const rows = db
      .prepare("SELECT id, label, created_by, created_at, last_used_at, revoked_at FROM scim_tokens WHERE org_id = ? ORDER BY created_at DESC")
      .all(orgId);
    return c.json({ tokens: rows });
  });

  app.delete("/api/v1/orgs/:orgId/scim-tokens/:tokenId", requireAuth, (c) => {
    const orgId = c.req.param("orgId")!;
    const userId = c.get("userId");
    const role = orgRole(db, orgId, userId);
    if (!role) return notFound(c);
    if (!isOrgAdmin(role)) return denied(c, "Only the organisation's owners and admins manage SCIM tokens");
    const info = db
      .prepare("UPDATE scim_tokens SET revoked_at = ? WHERE id = ? AND org_id = ? AND revoked_at IS NULL")
      .run(nowIso(), c.req.param("tokenId")!, orgId);
    if (Number(info.changes) === 0) return notFound(c, "Token");
    appendAuditLog(db, userId, "scim.token.revoke", `org:${orgId}`, { token_id: c.req.param("tokenId")! }, orgId);
    return c.json({ ok: true });
  });

  // --- Alerts: yours, and your organisations' for their owners and admins ---
  // Two parameters: the user id twice.
  const VISIBLE = `(user_id = ? OR org_id IN (SELECT org_id FROM org_members WHERE user_id = ? AND role IN ('owner', 'admin')))`;

  app.get("/api/v1/alerts", requireAuth, (c) => {
    const userId = c.get("userId");
    const open = c.req.query("all") !== "1";
    const rows = (
      db
        .prepare(
          `SELECT id, kind, message, org_id, details_json, created_at, acknowledged_at FROM alerts
           WHERE ${VISIBLE} ${open ? "AND acknowledged_at IS NULL" : ""} ORDER BY created_at DESC LIMIT 100`,
        )
        .all(userId, userId) as Array<Record<string, unknown>>
    ).map(({ details_json, ...r }) => ({ ...r, details: JSON.parse(String(details_json || "{}")) }));
    return c.json({ alerts: rows });
  });

  app.post("/api/v1/alerts/:alertId/ack", requireAuth, (c) => {
    const userId = c.get("userId");
    const info = db
      .prepare(`UPDATE alerts SET acknowledged_at = ? WHERE id = ? AND acknowledged_at IS NULL AND ${VISIBLE}`)
      .run(nowIso(), c.req.param("alertId")!, userId, userId);
    if (Number(info.changes) === 0) return notFound(c, "Alert");
    return c.json({ ok: true });
  });

  return app;
}
