/**
 * Reference job API (docs/tantra/INTEGRATION.md section 3.2): the HTTP shape
 * Tantra's HttpMediaTools client expects, served over any MediaToolsPort.
 *
 * Long term it is mounted inside backend-ts over Person 3's media engine, with
 * `authorize`, `estimateCostUsd` and `governance` from the backend
 * (INTEGRATION.md 3.0). Prove any other implementation with the conformance
 * checks (packages/tantra-conformance). It is not mounted by `pnpm gateway`: in the
 * playground, generated assets must land in the browser's editor, so the
 * playground uses the in-browser media simulator instead.
 *
 *   POST /v1/jobs                              MediaJobRequest -> MediaJobStatus
 *   GET  /v1/jobs/:jobId                       -> MediaJobStatus
 *   POST /v1/jobs/:jobId/cancel                -> MediaJobStatus
 *   GET  /v1/projects/:projectId/jobs/events   SSE `job.updated` events for that project
 * Errors: { error: TantraError } with an HTTP status from the error code.
 */
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import {
  MediaJobRequestSchema,
  tantraError,
  type MediaJobRequest,
  type ErrorCode,
  type JobId,
  type TantraError,
} from "@kalantra/tantra-contracts";
import { isPortError, type MediaToolsPort } from "@kalantra/tantra-core";
import type { Authorize, JobGovernance, Principal } from "./hooks";

const HTTP_STATUS: Partial<Record<ErrorCode, 400 | 402 | 403 | 404 | 429 | 503 | 504>> = {
  INVALID_ARGUMENT: 400,
  BUDGET_EXCEEDED: 402,
  PERMISSION_DENIED: 403,
  JOB_NOT_FOUND: 404,
  RATE_LIMITED: 429,
  PROVIDER_QUOTA_EXCEEDED: 429,
  TOOL_UNAVAILABLE: 503,
  PROVIDER_TIMEOUT: 504,
};

const toError = (error: unknown): TantraError =>
  isPortError(error) ? error.error : tantraError("INTERNAL_ERROR", String(error));

const fail = (c: Context, error: TantraError) => c.json({ error }, HTTP_STATUS[error.code] ?? 500);

export interface JobRoutesOptions {
  /** Interval for SSE keep-alive comments, so proxies keep the stream open. Default 15 s. */
  keepAliveMs?: number;
  /**
   * The backend's session and project check (INTEGRATION.md 3.0). Called with the
   * job's project on every route; null answers 401. Without it the routes trust
   * whoever can reach them, so mount them behind it.
   */
  authorize?: Authorize;
  /** The server's own cost estimate for a request (e.g. Person 3's ENGINE_COST_USD). */
  estimateCostUsd?: (request: MediaJobRequest) => number;
  /** Governance before each submission (local-only AI, consent, monthly budget). */
  governance?: JobGovernance;
}

const unauthorized = (c: Context) =>
  c.json({ error: tantraError("PERMISSION_DENIED", "Sign in to use media jobs.") }, 401);

export function createJobRoutes(media: MediaToolsPort, options: JobRoutesOptions = {}): Hono {
  const app = new Hono();
  /** Which project each job belongs to, for per-project event streams. */
  const projectOf = new Map<string, string>();

  app.post("/v1/jobs", async (c) => {
    const parsed = MediaJobRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) {
      return fail(
        c,
        tantraError(
          "INVALID_ARGUMENT",
          `Invalid job request: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        ),
      );
    }
    const request = parsed.data;
    let principal: Principal | undefined;
    if (options.authorize) {
      const allowed = await options.authorize(c.req.raw, { projectId: request.projectId });
      if (!allowed) return unauthorized(c);
      principal = allowed;
    }
    const estimatedCostUsd = options.estimateCostUsd?.(request);
    if (
      estimatedCostUsd !== undefined &&
      request.maxCostUsd !== undefined &&
      estimatedCostUsd > request.maxCostUsd
    ) {
      return fail(
        c,
        tantraError(
          "BUDGET_EXCEEDED",
          `This job is estimated at $${estimatedCostUsd.toFixed(2)}, above its limit of $${request.maxCostUsd.toFixed(2)}.`,
        ),
      );
    }
    try {
      const denial = await options.governance?.beforeSubmit?.({ principal, request, estimatedCostUsd });
      if (denial) return fail(c, tantraError(denial.code, denial.message));
      const status = await media.submit(request);
      projectOf.set(status.jobId, request.projectId);
      return c.json(estimatedCostUsd === undefined ? status : { ...status, estimatedCostUsd });
    } catch (error) {
      return fail(c, toError(error));
    }
  });

  /** With `authorize`, a job is visible only through its own project; unknown ones are not found. */
  const guard = async (c: Context, jobId: string): Promise<Response | undefined> => {
    if (!options.authorize) return undefined;
    const projectId = projectOf.get(jobId);
    if (!projectId) return fail(c, tantraError("JOB_NOT_FOUND", `Job ${jobId} does not exist.`));
    return (await options.authorize(c.req.raw, { projectId })) ? undefined : unauthorized(c);
  };

  app.get("/v1/jobs/:jobId", async (c) => {
    const refused = await guard(c, c.req.param("jobId"));
    if (refused) return refused;
    try {
      return c.json(await media.get(c.req.param("jobId") as JobId));
    } catch (error) {
      return fail(c, toError(error));
    }
  });

  app.post("/v1/jobs/:jobId/cancel", async (c) => {
    const refused = await guard(c, c.req.param("jobId"));
    if (refused) return refused;
    try {
      return c.json(await media.cancel(c.req.param("jobId") as JobId));
    } catch (error) {
      return fail(c, toError(error));
    }
  });

  app.get("/v1/projects/:projectId/jobs/events", async (c) => {
    const projectId = c.req.param("projectId");
    if (options.authorize && !(await options.authorize(c.req.raw, { projectId }))) return unauthorized(c);
    return streamSSE(c, async (stream) => {
      const closed = new Promise<void>((resolve) => stream.onAbort(resolve));
      const unsubscribe = media.subscribe((event) => {
        if (projectOf.get(event.status.jobId) !== projectId) return;
        void stream.writeSSE({ event: "job.updated", data: JSON.stringify(event) }).catch(() => undefined);
      });
      const keepAlive = setInterval(
        () => void stream.write(": keep-alive\n\n").catch(() => undefined),
        options.keepAliveMs ?? 15_000,
      );
      try {
        await closed;
      } finally {
        clearInterval(keepAlive);
        unsubscribe();
      }
    });
  });

  return app;
}
