import { createReadStream, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { DatabaseSync } from "node:sqlite";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { tantraError } from "@kalantra/tantra-contracts";
import { hashToken, makeId, makeToken } from "./crypto.js";

type Vars = { userId: string; sessionId: string };

/** What someone may do on a project: owners manage it, editors change it, reviewers read it. */
export type ProjectRole = "owner" | "editor" | "reviewer";
export const INVITE_ROLES = ["editor", "reviewer"] as const;

/** The role of `userId` on `projectId`, or null. Collaborators count once they accepted an invite. */
export function projectRole(db: DatabaseSync, projectId: string, userId: string): ProjectRole | null {
  if (db.prepare("SELECT 1 FROM projects WHERE id = ? AND owner_id = ?").get(projectId, userId)) return "owner";
  const row = db.prepare("SELECT role FROM collaborators WHERE project_id = ? AND user_id = ?").get(projectId, userId) as
    | { role: string }
    | undefined;
  if (!row) return null;
  return row.role === "editor" ? "editor" : "reviewer";
}

export const canEdit = (role: ProjectRole | null) => role === "owner" || role === "editor";

/** The largest project file a revision keeps. */
export const MAX_REVISION_BYTES = 200 * 1024 * 1024;
const INVITE_DAYS = 7;

export interface CollabDeps {
  db: DatabaseSync;
  requireAuth: MiddlewareHandler<{ Variables: Vars }>;
  readJsonSafe: (c: Context) => Promise<{ ok: true; data: unknown } | { ok: false }>;
  badJson: (c: Context) => Response;
  badSchema: (c: Context, issues: z.ZodIssue[]) => Response;
  tantraError: typeof tantraError;
  mediaStorageDir: string;
  emitCollab: (projectId: string, type: string, data: unknown) => void;
}

const nowIso = () => new Date().toISOString();

/** A collaborator as others see it: never the invite's hash. */
function publicMember(r: Record<string, unknown>) {
  return {
    id: r.id,
    project_id: r.project_id,
    name: r.name,
    email: r.email,
    role: r.role,
    joined: Boolean(r.user_id),
    invite_expires_at: r.user_id ? null : r.invite_expires_at,
    accepted_at: r.accepted_at ?? null,
    created_at: r.created_at,
  };
}

function publicRevision(r: Record<string, unknown>) {
  return {
    id: r.id,
    project_id: r.project_id,
    branch: r.branch,
    label: r.label,
    author_id: r.author_id ?? null,
    author_name: r.author_name ?? null,
    has_file: Boolean(r.file_key),
    size_bytes: r.size_bytes ?? null,
    snapshot_json: JSON.parse(String(r.snapshot_json || "{}")),
    created_at: r.created_at,
  };
}

/**
 * Collaboration: invites with roles, members, revisions that keep the project file, and the
 * projects shared with the signed-in account.
 *
 * - Owners invite (`POST /collaborators`): the answer carries an invite code once; the person
 *   accepts it while signed in (`POST /api/v1/invites/accept`), and access belongs to that account.
 * - Editors save revisions with the project file (`POST /revisions/file`); members list and
 *   download them.
 */
export function createCollabRoutes(deps: CollabDeps): Hono<{ Variables: Vars }> {
  const { db, requireAuth, readJsonSafe, badJson, badSchema, tantraError, mediaStorageDir, emitCollab } = deps;
  const app = new Hono<{ Variables: Vars }>();
  const notFound = (c: Context) => c.json({ error: tantraError("INVALID_ARGUMENT", "Project not found") }, 404);
  const denied = (c: Context, why: string) => c.json({ error: tantraError("PERMISSION_DENIED", why) }, 403);

  // --- Members and invites ---
  app.post("/api/v1/projects/:projectId/collaborators", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const role = projectRole(db, pid, c.get("userId"));
    if (!role) return notFound(c);
    if (role !== "owner") return denied(c, "Only the project owner invites people");
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({ name: z.string().trim().min(1).max(120), email: z.string().email().max(254), role: z.enum(INVITE_ROLES).default("reviewer") })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const email = parsed.data.email.toLowerCase();
    if (db.prepare("SELECT id FROM collaborators WHERE project_id = ? AND email = ?").get(pid, email)) {
      return c.json({ error: tantraError("INVALID_ARGUMENT", "This address is already invited") }, 409);
    }
    const id = makeId();
    const code = makeToken();
    const ts = nowIso();
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
    db.prepare(
      "INSERT INTO collaborators (id, project_id, name, email, role, invite_hash, invite_expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(id, pid, parsed.data.name, email, parsed.data.role, hashToken(code), expiresAt, ts);
    const row = db.prepare("SELECT * FROM collaborators WHERE id = ?").get(id) as Record<string, unknown>;
    // The code is returned this once; only its hash is kept.
    return c.json({ ...publicMember(row), invite_code: code }, 201);
  });

  app.get("/api/v1/projects/:projectId/collaborators", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    if (!projectRole(db, pid, c.get("userId"))) return notFound(c);
    const rows = db.prepare("SELECT * FROM collaborators WHERE project_id = ? ORDER BY created_at DESC").all(pid) as Array<Record<string, unknown>>;
    return c.json(rows.map(publicMember));
  });

  app.patch("/api/v1/projects/:projectId/collaborators/:memberId", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const role = projectRole(db, pid, c.get("userId"));
    if (!role) return notFound(c);
    if (role !== "owner") return denied(c, "Only the project owner changes roles");
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z.object({ role: z.enum(INVITE_ROLES) }).safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const res = db.prepare("UPDATE collaborators SET role = ? WHERE id = ? AND project_id = ?").run(parsed.data.role, c.req.param("memberId")!, pid);
    if (Number(res.changes) === 0) return c.json({ error: tantraError("INVALID_ARGUMENT", "No such collaborator") }, 404);
    const row = db.prepare("SELECT * FROM collaborators WHERE id = ?").get(c.req.param("memberId")!) as Record<string, unknown>;
    emitCollab(pid, "member.updated", publicMember(row));
    return c.json(publicMember(row));
  });

  // The owner removes anyone; a member removes themself (leaves the project).
  app.delete("/api/v1/projects/:projectId/collaborators/:memberId", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const userId = c.get("userId");
    const role = projectRole(db, pid, userId);
    if (!role) return notFound(c);
    const row = db.prepare("SELECT * FROM collaborators WHERE id = ? AND project_id = ?").get(c.req.param("memberId")!, pid) as
      | Record<string, unknown>
      | undefined;
    if (!row) return c.body(null, 204);
    if (role !== "owner" && row.user_id !== userId) return denied(c, "Only the project owner removes other people");
    db.prepare("DELETE FROM collaborators WHERE id = ?").run(row.id as string);
    if (row.user_id) db.prepare("DELETE FROM project_locks WHERE project_id = ? AND holder_user_id = ?").run(pid, row.user_id as string);
    emitCollab(pid, "member.removed", { id: row.id });
    return c.body(null, 204);
  });

  app.post("/api/v1/invites/accept", requireAuth, async (c) => {
    const userId = c.get("userId");
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z.object({ code: z.string().trim().min(16).max(200) }).safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const row = db.prepare("SELECT * FROM collaborators WHERE invite_hash = ?").get(hashToken(parsed.data.code)) as Record<string, unknown> | undefined;
    if (!row || Date.parse(String(row.invite_expires_at)) <= Date.now()) {
      return c.json({ error: tantraError("INVALID_ARGUMENT", "This invite code is not valid or has expired") }, 404);
    }
    const pid = String(row.project_id);
    if (projectRole(db, pid, userId)) {
      return c.json({ error: tantraError("INVALID_ARGUMENT", "You already have access to this project") }, 409);
    }
    db.prepare("UPDATE collaborators SET user_id = ?, accepted_at = ?, invite_hash = NULL WHERE id = ?").run(userId, nowIso(), row.id as string);
    const project = db.prepare("SELECT id, name FROM projects WHERE id = ?").get(pid) as { id: string; name: string };
    const updated = db.prepare("SELECT * FROM collaborators WHERE id = ?").get(row.id as string) as Record<string, unknown>;
    emitCollab(pid, "member.joined", publicMember(updated));
    return c.json({ project, role: row.role });
  });

  app.get("/api/v1/shared-projects", requireAuth, (c) => {
    const rows = db
      .prepare(
        `SELECT p.id, p.name, p.updated_at, m.role, u.name AS owner_name,
                (SELECT r.id FROM project_revisions r WHERE r.project_id = p.id AND r.file_key IS NOT NULL ORDER BY r.created_at DESC LIMIT 1) AS latest_revision_id,
                (SELECT r.label FROM project_revisions r WHERE r.project_id = p.id AND r.file_key IS NOT NULL ORDER BY r.created_at DESC LIMIT 1) AS latest_revision_label
           FROM collaborators m JOIN projects p ON p.id = m.project_id JOIN users u ON u.id = p.owner_id
          WHERE m.user_id = ? ORDER BY p.updated_at DESC`,
      )
      .all(c.get("userId"));
    return c.json(rows);
  });

  // --- Revisions ---
  app.post("/api/v1/projects/:projectId/revisions", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const userId = c.get("userId");
    const role = projectRole(db, pid, userId);
    if (!role) return notFound(c);
    if (!canEdit(role)) return denied(c, "Reviewers cannot save revisions");
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({ branch: z.string().max(80).default("main"), label: z.string().min(1).max(160), snapshot_json: z.record(z.string(), z.unknown()).default({}) })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    const id = makeId();
    const author = db.prepare("SELECT name FROM users WHERE id = ?").get(userId) as { name: string } | undefined;
    db.prepare(
      "INSERT INTO project_revisions (id, project_id, branch, label, author_id, author_name, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(id, pid, parsed.data.branch, parsed.data.label, userId, author?.name ?? null, JSON.stringify(parsed.data.snapshot_json), nowIso());
    const row = db.prepare("SELECT * FROM project_revisions WHERE id = ?").get(id) as Record<string, unknown>;
    emitCollab(pid, "revision.created", publicRevision(row));
    return c.json(publicRevision(row), 201);
  });

  // The project file itself, as the request body; label and branch in the query.
  app.post("/api/v1/projects/:projectId/revisions/file", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const userId = c.get("userId");
    const role = projectRole(db, pid, userId);
    if (!role) return notFound(c);
    if (!canEdit(role)) return denied(c, "Reviewers cannot save revisions");
    if (!/^[A-Za-z0-9_-]+$/.test(pid)) return notFound(c);
    const label = (c.req.query("label") ?? "").trim().slice(0, 160);
    const branch = (c.req.query("branch") ?? "main").trim().slice(0, 80) || "main";
    if (!label) return c.json({ error: tantraError("INVALID_ARGUMENT", "A label is required") }, 400);
    const declared = Number(c.req.header("content-length") ?? "0");
    if (declared > MAX_REVISION_BYTES) return c.json({ error: tantraError("INVALID_ARGUMENT", "The project file is too large") }, 413);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength === 0) return c.json({ error: tantraError("INVALID_ARGUMENT", "The project file is empty") }, 400);
    if (bytes.byteLength > MAX_REVISION_BYTES) return c.json({ error: tantraError("INVALID_ARGUMENT", "The project file is too large") }, 413);
    const id = makeId();
    const fileKey = join(pid, "revisions", `${id}.fcproj`);
    mkdirSync(join(mediaStorageDir, pid, "revisions"), { recursive: true });
    writeFileSync(join(mediaStorageDir, fileKey), bytes);
    const author = db.prepare("SELECT name FROM users WHERE id = ?").get(userId) as { name: string } | undefined;
    db.prepare(
      `INSERT INTO project_revisions (id, project_id, branch, label, author_id, author_name, snapshot_json, file_key, size_bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)`,
    ).run(id, pid, branch, label, userId, author?.name ?? null, fileKey, bytes.byteLength, nowIso());
    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(nowIso(), pid);
    const row = db.prepare("SELECT * FROM project_revisions WHERE id = ?").get(id) as Record<string, unknown>;
    emitCollab(pid, "revision.created", publicRevision(row));
    return c.json(publicRevision(row), 201);
  });

  app.get("/api/v1/projects/:projectId/revisions", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    if (!projectRole(db, pid, c.get("userId"))) return notFound(c);
    const rows = db.prepare("SELECT * FROM project_revisions WHERE project_id = ? ORDER BY created_at DESC").all(pid) as Array<Record<string, unknown>>;
    return c.json(rows.map(publicRevision));
  });

  app.get("/api/v1/projects/:projectId/revisions/:revisionId/file", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    if (!projectRole(db, pid, c.get("userId"))) return notFound(c);
    const row = db.prepare("SELECT file_key FROM project_revisions WHERE id = ? AND project_id = ?").get(c.req.param("revisionId")!, pid) as
      | { file_key: string | null }
      | undefined;
    if (!row?.file_key) return c.json({ error: tantraError("INVALID_ARGUMENT", "This revision has no project file") }, 404);
    const path = join(mediaStorageDir, row.file_key);
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      return c.json({ error: tantraError("INVALID_ARGUMENT", "The project file is missing") }, 404);
    }
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, {
      headers: { "content-type": "application/octet-stream", "content-length": String(size), "cache-control": "no-store" },
    });
  });

  return app;
}
