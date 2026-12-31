/**
 * Tantra storage over HTTP (INTEGRATION.md 3.4): the conversation and the action
 * ledger kept per project on the server, behind the backend's own check. The
 * client is `createHttpStorage` in @kalantra/tantra-core.
 *
 *   GET    /v1/projects/:projectId/tantra/values/:name           -> { value? }
 *   PUT    /v1/projects/:projectId/tantra/values/:name           { value } -> 204
 *   DELETE /v1/projects/:projectId/tantra/values/:name           -> 204
 *   POST   /v1/projects/:projectId/tantra/streams/:name          { record } -> 204
 *   GET    /v1/projects/:projectId/tantra/streams/:name?limit=N  -> { records }
 *
 * Values are stored under `tantra:<projectId>:<name>` in the StoragePort given
 * (Person 2: one over the project database). Errors: { error: TantraError }.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { tantraError, type TantraError } from "@kalantra/tantra-contracts";
import type { StoragePort } from "@kalantra/tantra-core";
import type { Authorize } from "./hooks";

/** Project ids and names: letters, digits and `_ . : -` (names at most 64 characters). */
export const STORAGE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
export const STORAGE_PROJECT_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
/** Largest value or record accepted, in bytes. A long conversation fits easily. */
export const MAX_STORAGE_BODY_BYTES = 4 * 1024 * 1024;
/** Most records one read returns. */
export const MAX_STREAM_READ = 1000;

export interface StorageRoutesOptions {
  /** Required: the conversation is private to the people on the project. */
  authorize: Authorize;
  maxBodyBytes?: number;
}

const fail = (c: Context, error: TantraError, status: 400 | 401 | 413 | 500) => c.json({ error }, status);

export function createStorageRoutes(store: StoragePort, options: StorageRoutesOptions): Hono {
  const app = new Hono();
  const base = "/v1/projects/:projectId/tantra";

  app.use(
    `${base}/*`,
    bodyLimit({
      maxSize: options.maxBodyBytes ?? MAX_STORAGE_BODY_BYTES,
      onError: (c) => fail(c, tantraError("INVALID_ARGUMENT", "The value is too large."), 413),
    }),
  );
  app.use(`${base}/*`, async (c, next) => {
    const projectId = c.req.param("projectId") ?? "";
    const name = c.req.path.split("/").pop() ?? "";
    if (!STORAGE_PROJECT_ID.test(projectId) || !STORAGE_NAME.test(decodeURIComponent(name))) {
      return fail(c, tantraError("INVALID_ARGUMENT", "Invalid project id or name."), 400);
    }
    if (!(await options.authorize(c.req.raw, { projectId }))) {
      return fail(c, tantraError("PERMISSION_DENIED", "Sign in to use this project."), 401);
    }
    return next();
  });

  const keyOf = (c: Context) => `tantra:${c.req.param("projectId")}:${c.req.param("name")}`;
  const body = async (c: Context, field: "value" | "record"): Promise<{ ok: boolean; data?: unknown }> => {
    const json = (await c.req.json().catch(() => undefined)) as Record<string, unknown> | undefined;
    if (!json || typeof json !== "object" || !(field in json)) return { ok: false };
    return { ok: true, data: json[field] };
  };
  const guarded =
    (handler: (c: Context) => Promise<Response>) =>
    async (c: Context): Promise<Response> => {
      try {
        return await handler(c);
      } catch (error) {
        return fail(c, tantraError("INTERNAL_ERROR", `Storage failed: ${String(error)}`), 500);
      }
    };

  app.get(
    `${base}/values/:name`,
    guarded(async (c) => {
      const value = await store.get(keyOf(c));
      return c.json(value === undefined ? {} : { value });
    }),
  );
  app.put(
    `${base}/values/:name`,
    guarded(async (c) => {
      const parsed = await body(c, "value");
      if (!parsed.ok) return fail(c, tantraError("INVALID_ARGUMENT", "Send { value }."), 400);
      await store.set(keyOf(c), parsed.data);
      return c.body(null, 204);
    }),
  );
  app.delete(
    `${base}/values/:name`,
    guarded(async (c) => {
      await store.delete(keyOf(c));
      return c.body(null, 204);
    }),
  );
  app.post(
    `${base}/streams/:name`,
    guarded(async (c) => {
      const parsed = await body(c, "record");
      if (!parsed.ok) return fail(c, tantraError("INVALID_ARGUMENT", "Send { record }."), 400);
      await store.append(keyOf(c), parsed.data);
      return c.body(null, 204);
    }),
  );
  app.get(
    `${base}/streams/:name`,
    guarded(async (c) => {
      const raw = c.req.query("limit");
      const limit = raw === undefined ? MAX_STREAM_READ : Number(raw);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_STREAM_READ) {
        return fail(c, tantraError("INVALID_ARGUMENT", `limit must be 1 to ${MAX_STREAM_READ}.`), 400);
      }
      return c.json({ records: await store.read(keyOf(c), { limit }) });
    }),
  );
  return app;
}
