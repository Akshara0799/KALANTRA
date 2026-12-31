/**
 * Resumable media uploads. The desktop opens an upload (`POST …/media/uploads` with the file's
 * name, type, size, tags and content fingerprint), sends the bytes from an offset
 * (`PUT …/media/uploads/:id?offset=N`, raw body, appended to a part file), and after a stopped
 * transfer asks how much arrived (`GET …/media/uploads/:id`) and continues from there. When the
 * last byte arrives the part becomes a library file, with the SHA-256 of all its bytes.
 * Uploads not finished within a day are dropped.
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { tantraError as TantraErrorFn } from "@kalantra/tantra-contracts";
import { canEdit, projectRole } from "./collab.js";

type Vars = { userId: string; sessionId: string };

export interface MediaUploadDeps {
  db: DatabaseSync;
  requireAuth: MiddlewareHandler<{ Variables: Vars }>;
  readJsonSafe: (c: Context) => Promise<{ ok: true; data: unknown } | { ok: false }>;
  badJson: (c: Context) => Response;
  badSchema: (c: Context, issues: z.ZodIssue[]) => Response;
  tantraError: typeof TantraErrorFn;
  mediaStorageDir: string;
  maxMediaBytes: number;
  emitCollab: (projectId: string, type: string, data: unknown) => void;
}

const DAY_MS = 86_400_000;

/** A file name safe to store: no folders, quotes or line breaks. */
export function safeMediaName(name: string): string {
  return basename(name.replace(/[\\/"\r\n]/g, "_"))
    .trim()
    .slice(0, 200);
}

/** The content fingerprint the editor records for a file (16 hex digits), or undefined. */
export function cleanFingerprint(value: string | undefined | null): string | undefined {
  const v = (value ?? "").trim().toLowerCase();
  return /^[0-9a-f]{1,32}$/.test(v) ? v : undefined;
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export function createMediaUploadRoutes(deps: MediaUploadDeps): Hono<{ Variables: Vars }> {
  const { db, requireAuth, readJsonSafe, badJson, badSchema, tantraError, mediaStorageDir, maxMediaBytes, emitCollab } = deps;
  const app = new Hono<{ Variables: Vars }>();
  const notFound = (c: Context, what = "Project") => c.json({ error: tantraError("INVALID_ARGUMENT", `${what} not found`) }, 404);
  const editorGate = (c: Context, pid: string) => {
    const role = projectRole(db, pid, c.get("userId"));
    if (!role || !/^[A-Za-z0-9_-]+$/.test(pid)) return notFound(c);
    if (!canEdit(role)) return c.json({ error: tantraError("PERMISSION_DENIED", "Reviewers cannot add media") }, 403);
    return undefined;
  };
  const partPath = (row: { project_id: string; id: string }) => join(mediaStorageDir, row.project_id, "uploads", `${row.id}.part`);
  const sweep = () => {
    const old = db.prepare("SELECT id, project_id FROM media_uploads WHERE created_at < ?").all(new Date(Date.now() - DAY_MS).toISOString()) as Array<{
      id: string;
      project_id: string;
    }>;
    for (const row of old) {
      rmSync(partPath(row), { force: true });
      db.prepare("DELETE FROM media_uploads WHERE id = ?").run(row.id);
    }
  };
  type UploadRow = {
    id: string;
    project_id: string;
    user_id: string;
    filename: string;
    content_type: string;
    tags: string;
    prod_meta: string;
    size_total: number;
    received: number;
  };
  const uploadRow = (c: Context, pid: string) =>
    db.prepare("SELECT * FROM media_uploads WHERE id = ? AND project_id = ? AND user_id = ?").get(c.req.param("uploadId")!, pid, c.get("userId")) as
      | UploadRow
      | undefined;

  app.post("/api/v1/projects/:projectId/media/uploads", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const gate = editorGate(c, pid);
    if (gate) return gate;
    const raw = await readJsonSafe(c);
    if (!raw.ok) return badJson(c);
    const parsed = z
      .object({
        name: z.string().min(1).max(400),
        type: z.string().max(100).optional(),
        size: z.number().int().positive(),
        tags: z.array(z.string().min(1).max(64)).max(50).default([]),
        fingerprint: z.string().max(64).optional(),
      })
      .safeParse(raw.data);
    if (!parsed.success) return badSchema(c, parsed.error.issues);
    if (parsed.data.size > maxMediaBytes) return c.json({ error: tantraError("INVALID_ARGUMENT", "The file is too large") }, 413);
    const filename = safeMediaName(parsed.data.name);
    if (!filename) return c.json({ error: tantraError("INVALID_ARGUMENT", "A file name is required") }, 400);
    sweep();
    const id = randomUUID().replace(/-/g, "");
    const fingerprint = cleanFingerprint(parsed.data.fingerprint);
    db.prepare(
      `INSERT INTO media_uploads (id, project_id, user_id, filename, content_type, tags, prod_meta, size_total, received, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    ).run(
      id,
      pid,
      c.get("userId"),
      filename,
      parsed.data.type?.trim() || "application/octet-stream",
      JSON.stringify(parsed.data.tags),
      JSON.stringify(fingerprint ? { fingerprint } : {}),
      parsed.data.size,
      new Date().toISOString(),
    );
    mkdirSync(join(mediaStorageDir, pid, "uploads"), { recursive: true });
    return c.json({ upload_id: id, received: 0, size: parsed.data.size }, 201);
  });

  app.get("/api/v1/projects/:projectId/media/uploads/:uploadId", requireAuth, (c) => {
    const pid = c.req.param("projectId")!;
    const gate = editorGate(c, pid);
    if (gate) return gate;
    const row = uploadRow(c, pid);
    if (!row) return notFound(c, "Upload");
    return c.json({ upload_id: row.id, received: row.received, size: row.size_total });
  });

  app.put("/api/v1/projects/:projectId/media/uploads/:uploadId", requireAuth, async (c) => {
    const pid = c.req.param("projectId")!;
    const gate = editorGate(c, pid);
    if (gate) return gate;
    const row = uploadRow(c, pid);
    if (!row) return notFound(c, "Upload");
    const offset = Number(c.req.query("offset") ?? "-1");
    if (offset !== row.received) {
      return c.json({ error: tantraError("INVALID_ARGUMENT", `Send from byte ${row.received}`), received: row.received }, 409);
    }
    const body = c.req.raw.body;
    if (!body) return c.json({ error: tantraError("INVALID_ARGUMENT", "No bytes sent") }, 400);
    const part = partPath(row);
    const out = createWriteStream(part, { flags: "a" });
    let received = row.received;
    let tooLarge = false;
    try {
      const reader = body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (received + value.byteLength > row.size_total) {
          tooLarge = true;
          await reader.cancel().catch(() => undefined);
          break;
        }
        received += value.byteLength;
        if (!out.write(value)) await new Promise<void>((resolve) => out.once("drain", () => resolve()));
      }
    } catch {
      // The connection dropped: keep what arrived, so the next try continues from there.
    } finally {
      await new Promise<void>((resolve) => out.end(() => resolve()));
    }
    // What is on disk is what counts (a write may have failed part-way).
    received = existsSync(part) ? Math.min(statSync(part).size, row.size_total) : 0;
    db.prepare("UPDATE media_uploads SET received = ? WHERE id = ?").run(received, row.id);
    if (tooLarge) return c.json({ error: tantraError("INVALID_ARGUMENT", "More bytes than the upload's size"), received }, 413);
    if (received < row.size_total) return c.json({ upload_id: row.id, received, size: row.size_total });

    // Complete: the part becomes a library file.
    const assetId = randomUUID().replace(/-/g, "");
    const relKey = join(pid, `${assetId}_${row.filename}`);
    renameSync(part, join(mediaStorageDir, relKey));
    const sha256 = await sha256File(join(mediaStorageDir, relKey));
    const ts = new Date().toISOString();
    db.prepare(
      `INSERT INTO media_assets (id, project_id, filename, content_type, size_bytes, storage_key, tags, prod_meta, sha256, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(assetId, pid, row.filename, row.content_type, row.size_total, relKey, row.tags, row.prod_meta, sha256, row.user_id, ts);
    db.prepare("DELETE FROM media_uploads WHERE id = ?").run(row.id);
    emitCollab(pid, "media.added", { id: assetId, filename: row.filename });
    return c.json(
      {
        id: assetId,
        project_id: pid,
        filename: row.filename,
        content_type: row.content_type,
        size_bytes: row.size_total,
        sha256,
        tags: JSON.parse(row.tags) as string[],
        prod_meta: JSON.parse(row.prod_meta) as Record<string, unknown>,
        created_at: ts,
        received: row.size_total,
        complete: true,
      },
      201,
    );
  });

  return app;
}
